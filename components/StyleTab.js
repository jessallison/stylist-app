"use client";

import { useEffect, useRef, useState } from "react";
import {
  SEASONS,
  OCCASIONS,
  COLOURS,
  CATEGORIES,
  FORMALITY,
  ONE_PER_OUTFIT_CATEGORIES,
} from "../lib/style-identity";
import {
  newId,
  norm,
  PhotoButton,
  Thumb,
  TileToggle,
  uploadImage,
  deleteImage,
  FilterGroup,
  FilterButton,
  FilterSheet,
  ItemPicker,
  toggleIn,
  outfitFacets,
  sortItemIdsByCategory,
} from "./shared";
import { fetchToday, seasonFromWeather, summarise } from "../lib/weather";

// The three AI entry flows of the suggestion engine, plus one manual one:
//   A - match an inspo image (from the library, or a fresh upload)
//   B - filters only ("what should I wear" with no source image)
//   C - style an anchor piece (an owned or wanted item, or a just-bought photo)
//   M - build my own: pick pieces by hand, no AI call at all

// Shown while a suggestion run is in flight. Starts on a random one so
// repeat runs don't always open the same way, then advances every few
// seconds - a message that changes is what stops a ten-second AI wait from
// reading as frozen (see StylingLoader).
const STYLING_MESSAGES = [
  "Building the outfit from the inside out",
  "Checking what goes with what",
  "Making the case for each piece",
  "Weighing colour against colour",
  "Ruling things in, ruling things out",
  "Testing combinations that shouldn't work but do",
];

export default function StyleTab({
  data,
  save,
  unlocked,
  needAuth,
  adminKey,
  flash,
  flashAction,
  request,
  clearRequest,
  goToTab,
}) {
  const [flow, setFlow] = useState("B");
  const [inspoId, setInspoId] = useState("");
  const [anchorId, setAnchorId] = useState("");
  const [image, setImage] = useState(null); // fresh upload for A or C
  const [filters, setFilters] = useState({
    season: "",
    occasion: "",
    colour: "",
    justMe: false,
  });
  const [busy, setBusy] = useState(false);
  // Progress through a "pack for a trip" run (runPacking below) - several
  // small requests rather than one big one, so there's genuine progress to
  // show rather than one long silent wait.
  const [packProgress, setPackProgress] = useState(null);
  const [loadingMsgIdx, setLoadingMsgIdx] = useState(0);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  // Indices dismissed via "Not my thing" - hidden from view immediately,
  // reset whenever a fresh set of suggestions comes back.
  const [dismissed, setDismissed] = useState(new Set());
  const ranRequest = useRef(null);
  // Scroll target for the loading/results block below - see the comment in
  // run() for why this replaced scrolling to the page's absolute top.
  const resultsAnchorRef = useRef(null);
  // The in-flight request, so Stop (see stopStyling below) can abort it -
  // one slot is enough since run() and runPacking() are mutually exclusive
  // (both gate on busy, and the Style me / Pack button is disabled while
  // busy is true).
  const abortRef = useRef(null);
  // Scroll target for a piece arriving from another tab ("Style this"): the
  // loaded piece, the filters and the Style me button, so on a phone you
  // land looking at exactly what to press next.
  const configAnchorRef = useRef(null);

  // Today's weather for the home city (Profile tab). Fetched once per visit
  // to this tab, straight from the browser to Open-Meteo. Absent home city,
  // absent network, or a failed call all resolve to "no line shown" - the
  // filters work exactly as before, nothing depends on this succeeding.
  const home = data.settings?.home || null;
  const [weather, setWeather] = useState(null);
  const [weatherFailed, setWeatherFailed] = useState(false);
  // Whether the season filter's current value came from the weather rather
  // than the person - drives the "set from today" note, and stops a later
  // weather load from overriding a season they've since chosen by hand.
  const [seasonFromToday, setSeasonFromToday] = useState(false);
  const seasonTouched = useRef(false);
  useEffect(() => {
    if (!home?.lat) {
      setWeather(null);
      return;
    }
    let cancelled = false;
    setWeatherFailed(false);
    fetchToday(home)
      .then((w) => {
        if (cancelled) return;
        setWeather(w);
        const s = seasonFromWeather(w);
        if (s && !seasonTouched.current) {
          setFilters((f) => (f.season ? f : { ...f, season: s }));
          setSeasonFromToday(true);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setWeather(null);
        setWeatherFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [home?.lat, home?.lon]);

  // Cycle the loading message while a run is in flight.
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(
      () => setLoadingMsgIdx((i) => (i + 1) % STYLING_MESSAGES.length),
      2800
    );
    return () => clearInterval(t);
  }, [busy]);
  // Accumulates feedback entries recorded this session, seeded from the
  // loaded data. Not React state - nothing reads it back for display - but
  // it needs to be readable and updatable synchronously, immediately, so
  // two feedback clicks close together each see the other's entry rather
  // than racing to overwrite one another.
  const feedbackRef = useRef(data.feedback || []);

  // Saved looks display in a random order rather than newest-first, so the
  // section feels fresh on repeat visits instead of always leading with the
  // same handful. Each look's position is rolled once, the first time it's
  // seen, and cached here - re-sorting on every render would make cards
  // swap places while you're mid-scroll.
  const lookOrderRef = useRef(new Map());
  function shuffleKey(id) {
    if (!lookOrderRef.current.has(id)) {
      lookOrderRef.current.set(id, Math.random());
    }
    return lookOrderRef.current.get(id);
  }

  // Saved-looks density: "large" (current full-detail cards) vs "compact"
  // (name, item photos and styling notes only - no item names, no "why"
  // paragraph, four per row instead of two) - for scanning a big saved-looks
  // list rather than reading one at a time. A separate preference from
  // Wardrobe/Inspo's tile toggle (see TileToggle in shared.js): this tab is
  // the only thing that reads it, so it's local state, not lifted to page.js
  // - but still persisted, the same way, since a 29-look review session is
  // exactly the kind of thing a reload shouldn't reset.
  // Saved-looks Filters panel - same season/formality facets a worn outfit
  // uses (see outfitFacets in shared.js), since a saved look is the same
  // item_ids shape and neither stores these directly. "Formality" is the
  // stand-in for the "occasion" Jess originally asked for - it's the only
  // comparable field wardrobe items actually carry; the AI's own
  // "occasion" filter (above) is a generation-time input, not a per-item
  // attribute, so it can't be derived after the fact from item_ids alone.
  // No colour filter here (unlike Wardrobe's): colour there is one item's
  // own tag, a precise narrower; here it'd be the union of every piece in
  // the look, which most looks match several of - low signal, and Jess's
  // own usage skips straight from Season/Formality to the results.
  const [showLookFilters, setShowLookFilters] = useState(false);
  const [lookSeas, setLookSeas] = useState(new Set());
  const [lookForm, setLookForm] = useState(new Set());
  // Narrows Saved looks to just the pack list - separate from the
  // season/formality filters above (and from their "Clear filters"), since
  // it's a different question: not "what kind of look is this" but "is it
  // in the trip I'm packing right now".
  const [packOnly, setPackOnly] = useState(false);

  const [looksView, setLooksViewState] = useState("large");
  useEffect(() => {
    try {
      const stored = localStorage.getItem("stylist-looks-view");
      if (stored === "compact" || stored === "large") setLooksViewState(stored);
    } catch {
      /* localStorage unavailable - just keep the default */
    }
  }, []);
  function setLooksView(next) {
    setLooksViewState(next);
    try {
      localStorage.setItem("stylist-looks-view", next);
    } catch {
      /* best-effort persistence only */
    }
  }

  // Which saved look is open in the inline editor (one at a time).
  const [editingLookId, setEditingLookId] = useState(null);
  const [editSaving, setEditSaving] = useState(false);

  // Manual builder (flow M): no AI, just a picker.
  const [manualIds, setManualIds] = useState([]);
  const [manualTitle, setManualTitle] = useState("");
  const [manualSearch, setManualSearch] = useState("");
  const [manualCat, setManualCat] = useState("");
  const [manualSaving, setManualSaving] = useState(false);

  const wardrobe = data.wardrobe;
  const byId = Object.fromEntries(wardrobe.map((w) => [w.id, w]));
  const owned = wardrobe.filter((w) => w.status === "owned");
  const anchorable = owned.filter((w) => w.fitStatus !== "not_current");

  async function run(overrides = {}) {
    if (!unlocked) {
      needAuth();
      return;
    }
    const f = overrides.flow || flow;
    // Styling a specific anchor piece while a trip's already underway:
    // steer the suggestion to reuse what's already packed (same
    // packReuseIds field the "Pack for a trip" batch uses) rather than
    // handing back something that clashes with - or duplicates the role
    // of - a piece already committed to the trip. Only flow C (a single
    // anchored piece) does this; the batch flow manages its own reuse set
    // across its own run, and an unanchored "Style me" isn't building
    // around any one piece for this to attach to.
    const packReuseIds =
      f === "C" && packListIds.length > 0
        ? [
            ...new Set(
              looks
                .filter((l) => packListIds.includes(l.id))
                .flatMap((l) => l.item_ids)
            ),
          ].filter((id) => id !== "NEW")
        : [];
    const body = {
      flow: f,
      filters: {
        ...(overrides.filters || filters),
        ...(packReuseIds.length > 0 ? { packReuseIds } : {}),
      },
      inspoId: f === "A" ? overrides.inspoId ?? inspoId : undefined,
      anchorId: f === "C" ? overrides.anchorId ?? anchorId : undefined,
      image: overrides.image !== undefined ? overrides.image : image,
      // Today's conditions, when known - the stylist is told them so it can
      // reason about rain and in-between days, not just the season bucket.
      weather:
        weather && home
          ? {
              city: home.city,
              tempC: weather.tempC,
              feelsC: weather.feelsC,
              highC: weather.highC,
              lowC: weather.lowC,
              rainProb: weather.rainProb,
              description: weather.description,
              wet: weather.wet,
            }
          : undefined,
    };
    if (f === "A" && !body.inspoId && !body.image) {
      flash("Pick an inspo image or upload one first");
      return;
    }
    if (f === "C" && !body.anchorId && !body.image) {
      flash("Pick a piece to style or upload a photo of it");
      return;
    }
    setBusy(true);
    setLoadingMsgIdx(Math.floor(Math.random() * STYLING_MESSAGES.length));
    setError(null);
    setResult(null);
    setDismissed(new Set());
    // Scroll to the loading state (and the result once it lands), not the
    // page's absolute top - on mobile the flow tiles and filter row above it
    // are tall enough that scrolling to top still left the loading message
    // below the fold. Scrolling the anchor into view works regardless of
    // how much sits above it, on any screen size.
    //
    // The setTimeout is load-bearing, not decorative: calling scrollIntoView
    // synchronously here - in the same tick as the setState calls above -
    // silently no-ops in Chromium. Deferring it one tick, after React has
    // flushed the re-render those setState calls trigger, is what actually
    // makes it scroll. Confirmed empirically (Playwright, mobile viewport)
    // before landing this - without the deferral the page never moved.
    setTimeout(() => {
      resultsAnchorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 0);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch("/api/suggest", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": adminKey || "",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      let j;
      try {
        j = await res.json();
      } catch {
        // A platform-level timeout or dropped connection comes back as a
        // non-JSON error page rather than one of our own { error } bodies -
        // res.json() throws on that, which used to fall into the catch
        // below and show the same generic message as an actual network
        // failure. Worth telling apart: this one almost always means the
        // request simply ran too long.
        setError("That took too long to come back - try again");
        abortRef.current = null;
        setBusy(false);
        return;
      }
      if (!res.ok) setError(j.error || "Something went wrong");
      else setResult({ ...j, flow: f, image: body.image });
    } catch (err) {
      // AbortError means stopStyling() fired - it's already reset busy,
      // result and error, so there's nothing left to show for this call.
      if (err?.name !== "AbortError") setError("Something went wrong - try again");
    }
    abortRef.current = null;
    setBusy(false);
  }

  // Wired to the Stop button shown alongside the loading state (see
  // StylingLoader below) - aborts whichever request is in flight (run() or
  // runPacking()) and discards it entirely, rather than keeping whatever
  // came back first. The scenario this is for is realising the season or
  // occasion filter was wrong *after* already pressing Style me / Pack -
  // the fix is to go change the filter and try again, not to see outfits
  // built from the wrong brief.
  function stopStyling() {
    abortRef.current?.abort();
    setBusy(false);
    setPackProgress(null);
    setResult(null);
    setError(null);
    flash("Stopped - nothing saved");
  }

  // "Pack for a trip" asks for more outfits than the ordinary call ever
  // has, and one AI call for a whole week's worth risked outrunning
  // Vercel's function time limit - the connection just gets dropped, which
  // lands here as a bare "Something went wrong" with no real error to show
  // for it. Fixed by breaking the trip into several small requests, each
  // sized the same as the ordinary 3-outfit call (which has always come
  // back reliably fast), run one after another. Each batch is told which
  // pieces earlier batches already used, so the trip still reads as a
  // small reusable set rather than several unrelated ones stitched
  // together - see packReuseIds server-side.
  const PACK_BATCH_SIZE = 3;

  async function runPacking() {
    if (!unlocked) {
      needAuth();
      return;
    }
    const totalDays = Math.max(1, Math.min(7, Math.floor(Number(filters.days) || 0)));
    const totalOutfits = totalDays * 2;
    setBusy(true);
    setLoadingMsgIdx(Math.floor(Math.random() * STYLING_MESSAGES.length));
    setError(null);
    setResult(null);
    setDismissed(new Set());
    setPackProgress({ done: 0, total: totalOutfits });
    setTimeout(() => {
      resultsAnchorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 0);

    const weatherBody =
      weather && home
        ? {
            city: home.city,
            tempC: weather.tempC,
            feelsC: weather.feelsC,
            highC: weather.highC,
            lowC: weather.lowC,
            rainProb: weather.rainProb,
            description: weather.description,
            wet: weather.wet,
          }
        : undefined;

    const allOutfits = [];
    const notes = [];
    let remaining = totalOutfits;

    // One controller for the whole trip, not one per batch - Stop should
    // cut the run off wherever it currently is, and since a fresh batch
    // only starts after the previous one resolves, there's never more than
    // one fetch using it at a time.
    const controller = new AbortController();
    abortRef.current = controller;

    while (remaining > 0) {
      const batchSize = Math.min(PACK_BATCH_SIZE, remaining);
      try {
        const res = await fetch("/api/suggest", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-admin-key": adminKey || "" },
          body: JSON.stringify({
            flow: "B",
            filters: {
              ...filters,
              packCount: batchSize,
              packReuseIds: [...new Set(allOutfits.flatMap((o) => o.item_ids))],
              // packReuseIds only tells the next batch which PIECES are
              // already in play, not which exact COMBINATIONS - with a
              // small wardrobe and the prompt above actively steering every
              // batch back towards the same reused pieces, two batches
              // landing on the identical outfit was common enough on a
              // longer trip to be the actual reported bug, not a fluke.
              // Each batch's own outfits are sent on as an exclude list for
              // every batch after it.
              packExcludeCombos: allOutfits.map((o) => [...o.item_ids].sort()),
            },
            weather: weatherBody,
          }),
          signal: controller.signal,
        });
        let j;
        try {
          j = await res.json();
        } catch {
          // Same non-JSON-body case as run() above - a platform timeout or
          // dropped connection, not one of our own { error } responses.
          if (allOutfits.length === 0) setError("That took too long to come back - try again");
          else notes.push("Couldn't finish the rest of the trip - try again to fill it out.");
          break;
        }
        if (!res.ok) {
          if (allOutfits.length === 0) setError(j.error || "Something went wrong");
          else notes.push("Couldn't finish the rest of the trip - try again to fill it out.");
          break;
        }
        allOutfits.push(...(j.outfits || []));
        if (j.overall_note) notes.push(j.overall_note);
        remaining -= batchSize;
        setPackProgress({ done: allOutfits.length, total: totalOutfits });
      } catch (err) {
        // stopStyling() already reset busy/result/error/packProgress and
        // flashed its own message - the outfits packed so far are exactly
        // what it's discarding, so there's nothing left to do but leave.
        if (err?.name === "AbortError") {
          abortRef.current = null;
          return;
        }
        if (allOutfits.length === 0) setError("Something went wrong - try again");
        else notes.push("Couldn't finish the rest of the trip - try again to fill it out.");
        break;
      }
    }

    abortRef.current = null;
    setPackProgress(null);
    if (allOutfits.length) {
      setResult({ outfits: allOutfits, overall_note: [...new Set(notes)].join(" "), flow: "B" });
    }
    setBusy(false);
  }

  // Requests arriving from other tabs ("Style this", "I bought it",
  // "Match my wardrobe to this") load the right flow with the piece
  // selected and stop there - they used to fire the AI call immediately,
  // which meant the season/occasion/colour filters were applied from
  // whatever they were last set to, with no chance to change them first.
  // Now you land looking at the loaded piece and the filter row, and press
  // Style me when it's set the way you want. One extra tap, no surprises.
  useEffect(() => {
    if (!request || ranRequest.current === request) return;
    ranRequest.current = request;
    if (request.anchorId) {
      setFlow("C");
      setAnchorId(request.anchorId);
      setImage(null);
    } else if (request.inspoId) {
      setFlow("A");
      setInspoId(request.inspoId);
      setImage(null);
    }
    setResult(null);
    setError(null);
    // Same one-tick deferral as the scroll in run(): the target only exists
    // after React has flushed the flow change above.
    setTimeout(() => {
      configAnchorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 0);
    clearRequest();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  // Same combo of items, regardless of order, counts as the same look -
  // dedupe on that rather than title, since a re-roll can suggest an
  // identical outfit under a different name. A "NEW" (uncatalogued) anchor
  // never matches: the literal id is shared by every uncatalogued photo, so
  // two different NEW anchors with the same rest-of-outfit would otherwise
  // look like duplicates when they aren't.
  function findExistingLook(itemIds) {
    if (!itemIds || itemIds.includes("NEW")) return null;
    const key = itemIds.slice().sort().join("|");
    return (data.looks || []).find(
      (l) => (l.item_ids || []).slice().sort().join("|") === key
    );
  }

  // Keep a suggestion around: item ids + the stylist's reasoning. If the
  // outfit was built on an uncatalogued "NEW" anchor, its photo is copied
  // into the image store so the look still renders later.
  async function saveLook(o, { silent } = {}) {
    if (!unlocked) {
      needAuth();
      return;
    }
    const existing = findExistingLook(o.item_ids);
    if (existing) {
      if (!silent) flash(`Already saved as "${existing.title}"`);
      return existing.id;
    }
    let anchorPhotoId;
    if (o.item_ids.includes("NEW") && result?.image) {
      anchorPhotoId = newId("lp");
      const up = await uploadImage(adminKey, anchorPhotoId, result.image);
      if (!up.ok) {
        flash(up.error);
        return;
      }
    }
    const look = {
      id: newId("l"),
      title: o.title,
      item_ids: o.item_ids,
      formula: o.formula,
      why: o.why,
      styling_notes: o.styling_notes,
      gaps: o.gaps || [],
      anchorPhotoId,
      savedAt: Date.now(),
    };
    const ok = await save("looks", (cur) => [...(cur || []), look]);
    if (ok) {
      if (!silent) flash(`"${o.title}" saved to your looks`);
    } else if (anchorPhotoId) deleteImage(adminKey, anchorPhotoId);
    return ok ? look.id : null;
  }

  // The pack list is a single standing list (not one per trip) of saved-
  // look ids, stored as settings.packListIds rather than a field on each
  // look - keeps it a trip-planning concern layered on top of looks,
  // not an attribute of the look itself. "Clear pack list" is just
  // resetting it to empty once the trip's done.
  //
  // Filtered down to ids that still match a saved look: removeLook() prunes
  // packListIds when you delete a packed look, but this also self-heals any
  // id that went stale before that existed (or some other path manages to
  // orphan one) - without it, "Packing (N looks)" counts dead ids that no
  // card can ever represent, so the number on screen stops matching what's
  // actually there to look at.
  const packListIds = (data.settings?.packListIds || []).filter((id) =>
    (data.looks || []).some((l) => l.id === id)
  );

  // What-to-pack display groups items under their wardrobe category
  // (same head-to-toe order as an outfit card) rather than one run-on
  // sentence - a packing list reads the way a person actually packs,
  // by type, not as prose.
  function groupPackItemsByCategory(itemIds, byId) {
    const groups = [];
    let current = null;
    for (const id of sortItemIdsByCategory(itemIds, byId)) {
      const name = byId[id]?.name;
      if (!name) continue;
      const category = byId[id]?.category || "Other";
      if (!current || current.category !== category) {
        current = { category, names: [] };
        groups.push(current);
      }
      current.names.push(name);
    }
    return groups;
  }

  async function togglePacked(lookId) {
    if (!unlocked) {
      needAuth();
      return;
    }
    const cur = data.settings?.packListIds || [];
    const next = cur.includes(lookId) ? cur.filter((id) => id !== lookId) : [...cur, lookId];
    await save("settings", (s) => ({ ...s, packListIds: next }));
  }

  // No confirmation step before this one - it's a single tap sitting right
  // next to the pack list's other controls, which read as risky with
  // nothing to undo it. flashAction gives it a few seconds to put back
  // rather than making the person re-tap "Add to pack list" on every look
  // by hand. Snapshots packListIds up front since `data` (and so the
  // closure here) is stale by the time Undo might actually be tapped.
  async function clearPackList() {
    if (!unlocked) {
      needAuth();
      return;
    }
    const prev = data.settings?.packListIds || [];
    if (!prev.length) return;
    await save("settings", (s) => ({ ...s, packListIds: [] }));
    flashAction(
      `Pack list cleared - ${prev.length} ${prev.length === 1 ? "look" : "looks"}`,
      "Undo",
      () => save("settings", (s) => ({ ...s, packListIds: prev }))
    );
  }

  // For a fresh, not-yet-saved suggestion: save it then pack it in one
  // step, same as ticking "Save this look" followed by the pack toggle.
  async function addToPackList(o) {
    const existing = findExistingLook(o.item_ids);
    const id = await saveLook(o, { silent: true });
    if (!id) return;
    const wasPacked = packListIds.includes(id);
    if (!wasPacked) await togglePacked(id);
    if (existing) {
      flash(
        wasPacked
          ? `"${existing.title}" is already saved and packed`
          : `"${existing.title}" already saved - added to pack list`
      );
    } else {
      flash(`"${o.title}" saved and packed`);
    }
  }

  // Feedback on a fresh suggestion. Stored per-outfit but mined pair-by-pair
  // by the suggestion engine (see deriveFeedbackPairs in app/api/suggest) -
  // an exact combo rarely repeats verbatim, but a pairing of two pieces
  // does, so that's the signal that actually steers future suggestions.
  // Posted directly rather than through the shared save() helper: this can
  // fire right alongside another state update (dismissing the card), and
  // save() computes its payload inside a setState updater that isn't
  // guaranteed to run before it's read back in that situation. Nothing
  // reads data.feedback back in the UI, so a plain best-effort POST -
  // computed from the current props, not from save()'s deferred read -
  // sidesteps that rather than risk it losing an entry.
  async function recordFeedback(o, verdict) {
    const entry = {
      id: newId("fb"),
      verdict,
      itemIds: o.item_ids.filter((id) => id !== "NEW"),
      flow: result?.flow,
      createdAt: Date.now(),
    };
    const next = [...feedbackRef.current, entry];
    feedbackRef.current = next;
    try {
      await fetch("/api/save", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-key": adminKey || "" },
        body: JSON.stringify({ type: "feedback", data: next }),
      });
    } catch (e) {
      console.error("feedback save failed", e);
    }
  }

  function notMyThing(o, idx) {
    setDismissed((cur) => new Set(cur).add(idx));
    recordFeedback(o, "not_for_me");
    flash("Noted - I'll steer away from that pairing");
  }

  function loveThis(o) {
    recordFeedback(o, "loved");
    flash("Noted - more like this");
  }

  function toggleManual(id) {
    setManualIds((cur) =>
      cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
    );
  }

  async function saveManualLook() {
    if (!unlocked) {
      needAuth();
      return;
    }
    if (manualIds.length < 1) {
      flash("Pick at least one piece first");
      return;
    }
    const existing = findExistingLook(manualIds);
    if (existing) {
      flash(`Already saved as "${existing.title}"`);
      return;
    }
    setManualSaving(true);
    const look = {
      id: newId("l"),
      title: manualTitle.trim() || "Untitled look",
      item_ids: manualIds,
      source: "manual",
      savedAt: Date.now(),
    };
    const ok = await save("looks", (cur) => [...(cur || []), look]);
    setManualSaving(false);
    if (ok) {
      flash(`"${look.title}" saved to your looks`);
      setManualIds([]);
      setManualTitle("");
    }
  }

  async function removeLook(look) {
    if (!unlocked) {
      needAuth();
      return;
    }
    if (!confirm(`Remove "${look.title}" from saved looks?`)) return;
    const ok = await save("looks", (cur) =>
      (cur || []).filter((l) => l.id !== look.id)
    );
    // Drop it from the pack list too if it was in one - otherwise the id
    // lingers in settings.packListIds with no look left to match it, and
    // "Packing (N looks)" keeps counting a card that can never show again.
    if (ok && (data.settings?.packListIds || []).includes(look.id)) {
      await save("settings", (s) => ({
        ...s,
        packListIds: (s.packListIds || []).filter((id) => id !== look.id),
      }));
    }
    if (ok && look.anchorPhotoId) deleteImage(adminKey, look.anchorPhotoId);
  }

  async function renameLook(look) {
    if (!unlocked) {
      needAuth();
      return;
    }
    const next = prompt("Rename this look", look.title);
    if (next === null) return;
    const trimmed = next.trim();
    if (!trimmed || trimmed === look.title) return;
    const ok = await save("looks", (cur) =>
      (cur || []).map((l) => (l.id === look.id ? { ...l, title: trimmed } : l))
    );
    if (ok) flash(`Renamed to "${trimmed}"`);
  }

  // Edit a saved look in place: name, pieces, styling notes. Pieces changed =
  // the AI's "why" and formula label described a different outfit, so they
  // are dropped rather than left lying about it (the caller says so in the
  // toast). An uncatalogued "NEW" anchor isn't in the picker; it is carried
  // through untouched via `keepNew`.
  async function saveLookEdit(look, { title, itemIds, notes, keepNew }) {
    if (!unlocked) {
      needAuth();
      return;
    }
    if (itemIds.length + (keepNew ? 1 : 0) < 1) {
      flash("A look needs at least one piece");
      return;
    }
    const finalIds = keepNew ? [...itemIds, "NEW"] : itemIds;
    const key = (ids) => ids.slice().sort().join("|");
    const piecesChanged = key(finalIds) !== key(look.item_ids || []);
    if (piecesChanged && !finalIds.includes("NEW")) {
      const clash = looks.find(
        (l) => l.id !== look.id && key(l.item_ids || []) === key(finalIds)
      );
      if (clash) {
        flash(`That's the same set of pieces as "${clash.title}"`);
        return;
      }
    }
    setEditSaving(true);
    const trimmedTitle = title.trim() || look.title || "Untitled look";
    const ok = await save("looks", (cur) =>
      (cur || []).map((l) => {
        if (l.id !== look.id) return l;
        const next = {
          ...l,
          title: trimmedTitle,
          item_ids: finalIds,
          styling_notes: notes.trim(),
        };
        if (piecesChanged) {
          delete next.formula;
          delete next.why;
        }
        return next;
      })
    );
    setEditSaving(false);
    if (ok) {
      setEditingLookId(null);
      flash(
        piecesChanged && (look.why || look.formula)
          ? `"${trimmedTitle}" updated - the old stylist explanation was cleared because the pieces changed`
          : `"${trimmedTitle}" updated`
      );
    }
  }

  async function dismissGap(lookId, gapIndex) {
    await save("looks", (cur) =>
      (cur || []).map((l) =>
        l.id === lookId
          ? { ...l, gaps: (l.gaps || []).filter((_, i) => i !== gapIndex) }
          : l
      )
    );
  }

  const looks = data.looks || [];

  const lookFacets = Object.fromEntries(
    looks.map((l) => [l.id, outfitFacets(l.item_ids, byId)])
  );
  function lookPasses(l, skip) {
    const f = lookFacets[l.id];
    if (
      skip !== "sea" &&
      lookSeas.size &&
      ![...lookSeas].some(
        (v) => f.seasons.has(v) || (v !== "All seasons" && f.seasons.has("All seasons"))
      )
    )
      return false;
    if (skip !== "form" && lookForm.size && ![...lookForm].some((v) => f.formality.has(v)))
      return false;
    if (packOnly && !packListIds.includes(l.id)) return false;
    return true;
  }
  const lookCountsFor = (group, values, has, selected) => {
    const pool = looks.filter((l) => lookPasses(l, group));
    return values
      .map((v) => [v, v, pool.filter((l) => has(lookFacets[l.id], v)).length])
      .filter(([v, , count]) => count > 0 || selected.has(v));
  };
  const activeLookFilterCount = lookSeas.size + lookForm.size;
  const filteredLooks = looks.filter((l) => lookPasses(l, null));

  const flowBtn = (id, label, sub) => (
    <button
      className={`flow-btn ${flow === id ? "on" : ""}`}
      onClick={() => {
        setFlow(id);
        setResult(null);
        setError(null);
        setImage(null);
      }}
    >
      <span className="flow-label">{label}</span>
      <span className="flow-sub">{sub}</span>
    </button>
  );

  const isPacking = flow === "B" && Number(filters.days) > 0;

  return (
    <div>
      {!data.ai && (
        <div className="notice">
          No <code>ANTHROPIC_API_KEY</code> configured, so suggestions are a random
          shuffle rather than styled - still respects hard rules like season and no
          doubling up on shoes. Matching an inspo image needs the key.
        </div>
      )}
      <div className="flow-row">
        {flowBtn("B", "Suggest outfits", "by season, occasion or colour")}
        {flowBtn("A", "Match an inspo image", "recreate a saved look")}
        {flowBtn("C", "Style a piece", "something from my wardrobe")}
        {flowBtn("M", "Build my own", "create an outfit from scratch")}
      </div>

      {flow === "A" && (
        <div className="flow-config" ref={configAnchorRef}>
          <div className="row">
            <button type="button" className="btn ghost" onClick={() => goToTab("inspo")}>
              Pick from the inspo library
            </button>
            <span className="count" style={{ margin: 0 }}>or</span>
            <PhotoButton
              className="btn ghost"
              label={image ? "Photo ready ✓" : "Upload one"}
              onPhoto={(d) => {
                setImage(d);
                setInspoId("");
              }}
              onError={flash}
            />
          </div>
          {(inspoId || image) && (
            <div className="src-preview">
              <Thumb
                dataUrl={image}
                photoId={inspoId ? data.inspo.find((i) => i.id === inspoId)?.photoId : null}
                className="src-thumb"
              />
            </div>
          )}
        </div>
      )}

      {flow === "C" && (
        <div className="flow-config" ref={configAnchorRef}>
          <div className="row">
            <button type="button" className="btn ghost" onClick={() => goToTab("wardrobe")}>
              Pick a piece I own
            </button>
            <span className="count" style={{ margin: 0 }}>or</span>
            <PhotoButton
              className="btn ghost"
              label={image ? "Photo ready ✓" : "Upload a new buy"}
              onPhoto={(d) => {
                setImage(d);
                setAnchorId("");
              }}
              onError={flash}
            />
          </div>
          {(anchorId || image) && (
            <div className="src-preview">
              <Thumb
                dataUrl={image}
                photoId={anchorId ? byId[anchorId]?.photoId : null}
                className="src-thumb"
              />
            </div>
          )}
        </div>
      )}

      {flow === "M" && (
        <ManualBuilder
          owned={anchorable}
          byId={byId}
          selected={manualIds}
          onToggle={toggleManual}
          title={manualTitle}
          onTitle={setManualTitle}
          search={manualSearch}
          onSearch={setManualSearch}
          cat={manualCat}
          onCat={setManualCat}
          onSave={saveManualLook}
          saving={manualSaving}
        />
      )}

      {flow !== "M" && (
      <div className="flow-config action-panel">
        {/* filter-row narrows the three selects (globally they flex to fill
            their row, which is right for the single-select rows above but
            leaves no room here) so Style me and YOLO sit on the same line,
            YOLO pushed to the far right via margin-left: auto. */}
        {home && !weatherFailed && (
          <div className="weather-line">
            {weather ? (
              <>
                {summarise(home.city, weather)}
                {seasonFromToday && filters.season && (
                  <span className="weather-note">
                    {" "}· season set to {filters.season.toLowerCase()} from this
                  </span>
                )}
              </>
            ) : (
              <span className="weather-note">Checking today&rsquo;s weather in {home.city}…</span>
            )}
          </div>
        )}
        <div className="row filter-row">
          <select
            value={filters.season}
            onChange={(e) => {
              seasonTouched.current = true;
              setSeasonFromToday(false);
              setFilters({ ...filters, season: e.target.value });
            }}
          >
            <option value="">Any season</option>
            {SEASONS.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <select
            value={filters.occasion}
            disabled={filters.justMe}
            onChange={(e) => setFilters({ ...filters, occasion: e.target.value })}
          >
            <option value="">Any occasion</option>
            {OCCASIONS.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
          <select
            value={filters.colour}
            onChange={(e) => setFilters({ ...filters, colour: e.target.value })}
          >
            <option value="">Any colour</option>
            {COLOURS.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          {/* Only Flow A (matching an inspo image) genuinely needs the AI -
              B and C fall back to a random shuffle server-side (see the
              no-ANTHROPIC_API_KEY branch in app/api/suggest/route.js), so
              gating this button on data.ai for every flow silently made
              that fallback unreachable from here. */}
          <button
            className="btn"
            onClick={() => (isPacking ? runPacking() : run())}
            disabled={busy || (flow === "A" && !data.ai)}
          >
            {busy
              ? "Styling…"
              : isPacking
                ? `Pack ${Number(filters.days) * 2} outfits`
                : "Style me"}
          </button>
          <button
            className={`chip yolo-btn ${filters.justMe ? "sel" : ""}`}
            onClick={() =>
              setFilters({ ...filters, justMe: !filters.justMe, occasion: "" })
            }
            title="No occasion - dressing purely for myself"
          >
            ✦ YOLO MODE
          </button>
        </div>
        {flow === "B" && (
          <div className="row pack-row">
            <label className="pack-days-label">
              Pack for a trip
              <input
                type="number"
                min="0"
                max="7"
                placeholder="0"
                value={filters.days || ""}
                onChange={(e) => setFilters({ ...filters, days: e.target.value })}
                className="pack-days-input"
              />
              {/* The placeholder says "days" too, but only while the box is
                  empty - once a number's typed in, nothing on screen said
                  what it was a count OF. A trailing label doesn't have that
                  problem, same pattern as a quantity field with a fixed
                  unit. */}
              days
            </label>
            {Number(filters.days) > 0 && (
              <span className="weather-note">
                {Number(filters.days) * 2} outfits (morning + evening per day), reusing pieces
                across the trip where it can
              </span>
            )}
          </div>
        )}
      </div>
      )}

      <div ref={resultsAnchorRef} className="results-anchor">
      {busy && packProgress && (
        <div className="weather-note" style={{ marginBottom: 8 }}>
          Packed {packProgress.done} of {packProgress.total} outfits so far…
        </div>
      )}
      {busy && (
        <StylingLoader
          message={STYLING_MESSAGES[loadingMsgIdx]}
          heading={
            packProgress
              ? "Packing for your trip"
              : flow === "C"
                ? `Styling ${anchorId && byId[anchorId] ? byId[anchorId].name : "your new piece"}`
                : flow === "A"
                  ? "Matching your inspo"
                  : "Styling from your wardrobe"
          }
          thumb={
            flow === "C"
              ? { dataUrl: image, photoId: anchorId ? byId[anchorId]?.photoId : null }
              : flow === "A"
                ? { dataUrl: image, photoId: inspoId ? data.inspo.find((i) => i.id === inspoId)?.photoId : null }
                : null
          }
          onStop={stopStyling}
        />
      )}
      {error && <div className="notice err-notice">{error}</div>}

      {result && (
        <div className="results">
          {result.overall_note && <div className="stylist-note">{result.overall_note}</div>}
          {result.outfits.map((o, idx) =>
            dismissed.has(idx) ? null : (
              <OutfitCard
                key={idx}
                o={o}
                byId={byId}
                newThumb={{ dataUrl: result.image }}
                actions={
                  <>
                    <button className="chip" onClick={() => saveLook(o)}>
                      Save this look
                    </button>
                    <button className="chip" onClick={() => addToPackList(o)}>
                      Add to pack list
                    </button>
                    <button className="chip" onClick={() => loveThis(o)}>
                      Love this
                    </button>
                    <button className="chip" onClick={() => notMyThing(o, idx)}>
                      Not my thing
                    </button>
                  </>
                }
              />
            )
          )}
          {dismissed.size > 0 && dismissed.size === result.outfits.length && (
            <div className="empty">That was everything from this round.</div>
          )}
          <div className="try-again-row">
            <button
              className="chip"
              onClick={() => (isPacking ? runPacking() : run())}
              disabled={busy}
            >
              {busy ? "Styling…" : "Let's try some other options"}
            </button>
          </div>
        </div>
      )}
      </div>

      {flow !== "M" && !result && !busy && !error && owned.length < 2 && (
        <div className="empty">
          Add a few wardrobe pieces first
        </div>
      )}

      {looks.length > 0 && (
        <>
          <div className="section-h">
            Saved looks (
            {activeLookFilterCount ? `${filteredLooks.length} of ${looks.length}` : looks.length}
            )
          </div>
          <div className="saved-looks-head">
            <div className="section-sub">
              Suggestions you&rsquo;ve kept, showing current wardrobe photos.
            </div>
            <TileToggle
              size={looksView}
              onChange={setLooksView}
              smallTitle="Compact - name, photos and styling notes only"
              largeTitle="Full detail"
            />
          </div>
          <div className="toolbar">
            <FilterButton
              count={activeLookFilterCount}
              open={showLookFilters}
              onClick={() => setShowLookFilters(!showLookFilters)}
            />
            {activeLookFilterCount > 0 && (
              <button
                type="button"
                className="chip"
                onClick={() => {
                  setLookSeas(new Set());
                  setLookForm(new Set());
                  setLookCols(new Set());
                }}
              >
                Clear filters
              </button>
            )}
            <button
              type="button"
              className={`chip ${packOnly ? "sel" : ""}`}
              disabled={packListIds.length === 0}
              onClick={() => setPackOnly(!packOnly)}
            >
              Pack list ({packListIds.length})
            </button>
          </div>
          {showLookFilters && (
            <FilterSheet
              open={showLookFilters}
              onClose={() => setShowLookFilters(false)}
              canClear={activeLookFilterCount > 0}
              onClear={() => {
                setLookSeas(new Set());
                setLookForm(new Set());
                setLookCols(new Set());
              }}
              resultCount={filteredLooks.length}
              nouns={["look", "looks"]}
            >
              <FilterGroup
                title="Season"
                options={lookCountsFor(
                  "sea",
                  SEASONS,
                  (f, v) => f.seasons.has(v) || (v !== "All seasons" && f.seasons.has("All seasons")),
                  lookSeas
                )}
                selected={lookSeas}
                onToggle={(v) => toggleIn(lookSeas, v, setLookSeas)}
              />
              <FilterGroup
                title="Formality"
                options={lookCountsFor("form", FORMALITY, (f, v) => f.formality.has(v), lookForm)}
                selected={lookForm}
                onToggle={(v) => toggleIn(lookForm, v, setLookForm)}
              />
            </FilterSheet>
          )}
          {packListIds.length > 0 && (
            <div className="pack-summary">
              <div className="pack-summary-head">
                <div className="section-sub">
                  Packing ({packListIds.length} {packListIds.length === 1 ? "look" : "looks"})
                </div>
                <button type="button" className="chip" onClick={clearPackList}>
                  Clear pack list
                </button>
              </div>
              {(() => {
                const groups = groupPackItemsByCategory(
                  [
                    ...new Set(
                      looks
                        .filter((l) => packListIds.includes(l.id))
                        .flatMap((l) => l.item_ids)
                    ),
                  ].filter((id) => id !== "NEW"),
                  byId
                );
                return groups.length > 0 ? (
                  <div className="pack-groups">
                    {groups.map((g) => (
                      <div className="pack-group" key={g.category}>
                        <div className="pack-group-title">{g.category}</div>
                        <ul className="pack-group-list">
                          {g.names.map((name, i) => (
                            <li key={`${g.category}-${i}`}>{name}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="empty">Nothing catalogued to pack yet.</div>
                );
              })()}
            </div>
          )}
          {filteredLooks.length === 0 ? (
            <div className="empty">No saved looks match these filters.</div>
          ) : (
            <div className={`results saved-looks ${looksView === "compact" ? "compact" : ""}`}>
              {[...filteredLooks]
                .sort((a, b) => shuffleKey(a.id) - shuffleKey(b.id))
                .map((l) =>
                  editingLookId === l.id ? (
                    <LookEditor
                      key={l.id}
                      look={l}
                      pool={wardrobe.filter(
                        (w) =>
                          (w.status === "owned" && w.fitStatus !== "not_current") ||
                          (l.item_ids || []).includes(w.id)
                      )}
                      byId={byId}
                      saving={editSaving}
                      onSave={(vals) => saveLookEdit(l, vals)}
                      onCancel={() => setEditingLookId(null)}
                    />
                  ) : (
                  <OutfitCard
                    key={l.id}
                    o={l}
                    byId={byId}
                    newThumb={{ photoId: l.anchorPhotoId }}
                    onDismissGap={(gapIndex) => dismissGap(l.id, gapIndex)}
                    actions={
                      <>
                        <button
                          className={`chip ${packListIds.includes(l.id) ? "sel" : ""}`}
                          onClick={() => togglePacked(l.id)}
                        >
                          {packListIds.includes(l.id) ? "In pack list ✓" : "Add to pack list"}
                        </button>
                        <button className="chip" onClick={() => setEditingLookId(l.id)}>
                          Edit
                        </button>
                        <button className="chip" onClick={() => renameLook(l)}>
                          Rename
                        </button>
                        <button className="chip" onClick={() => removeLook(l)}>
                          Remove from saved
                        </button>
                      </>
                    }
                  />
                  )
                )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// Inline editor for a saved look: swaps in for the card. Local draft state
// only - nothing is written until Save. Warns (never blocks) when the draft
// has two pieces from a one-per-outfit category, e.g. two jumpers.
function LookEditor({ look, pool, byId, saving, onSave, onCancel }) {
  const keepNew = (look.item_ids || []).includes("NEW");
  const [title, setTitle] = useState(look.title || "");
  const [ids, setIds] = useState(
    [...new Set((look.item_ids || []).filter((id) => id !== "NEW"))]
  );
  const [notes, setNotes] = useState(look.styling_notes || "");
  const piecesChanged =
    ids.slice().sort().join("|") !==
    (look.item_ids || []).filter((id) => id !== "NEW").slice().sort().join("|");

  const clashes = ONE_PER_OUTFIT_CATEGORIES.map((c) => ({
    category: c,
    names: ids.filter((id) => byId[id]?.category === c).map((id) => byId[id].name),
  })).filter((g) => g.names.length > 1);

  return (
    <div className="card outfit-card look-editor">
      <div className="section-sub" style={{ marginTop: 0 }}>
        Editing this look
      </div>
      <label className="meta" htmlFor={`le-title-${look.id}`}>
        Name
      </label>
      <input
        id={`le-title-${look.id}`}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Name this look"
      />
      <div className="meta" style={{ marginTop: 14 }}>
        Pieces - tap one to remove it, search to add
      </div>
      <ItemPicker items={pool} selectedIds={ids} onChange={setIds} />
      {keepNew && (
        <p className="meta" style={{ marginTop: 8 }}>
          The uncatalogued piece from the original photo stays in this look.
        </p>
      )}
      {clashes.map((g) => (
        <p className="look-editor-warn" key={g.category} role="status">
          {g.names.length} pieces from {g.category} ({g.names.join(", ")}). That
          is usually not wearable at once - fine if you know better.
        </p>
      ))}
      <label className="meta" htmlFor={`le-notes-${look.id}`} style={{ marginTop: 14, display: "block" }}>
        Styling notes
      </label>
      <textarea
        id={`le-notes-${look.id}`}
        rows={3}
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        placeholder="Optional - a tuck, a belt, what to swap in"
      />
      {piecesChanged && (look.why || look.formula) && (
        <p className="meta" style={{ marginTop: 8 }}>
          Changing the pieces clears the original stylist explanation, since it
          described a different outfit.
        </p>
      )}
      <div className="row" style={{ marginTop: 14, marginBottom: 0, flexWrap: "wrap" }}>
        <button
          type="button"
          className="btn"
          disabled={saving}
          onClick={() => onSave({ title, itemIds: ids, notes, keepNew })}
        >
          {saving ? "Saving…" : "Save changes"}
        </button>
        <button type="button" className="btn ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
      </div>
    </div>
  );
}

// One outfit, as a card - used for fresh suggestions and saved looks alike.
// `newThumb` is the image for an uncatalogued "NEW" anchor piece. `onDismissGap`
// is only passed for saved looks - gaps are a snapshot frozen at save time
// (see saveLook), so once you've actually bought the missing piece there's no
// way to tell automatically; dismissing just clears the stale note. Fresh,
// unsaved suggestions don't get a dismiss control - those gaps are
// regenerated on every run anyway.
// The in-flight state for a suggestion run. Three layers, because an AI
// call is a long wait by web standards (five to fifteen seconds) and no
// single cue carries that on its own:
//   - what it's working on: the piece's own thumbnail and name up top, the
//     strongest "yes, it heard you" signal there is, and free since the
//     image is already loaded;
//   - what's coming: skeleton cards the same shape as the real outfit
//     cards, so the eye knows where to look and what to expect;
//   - that it's still alive: the message cycles, and a coat hanger swings.
// Everything is inline SVG and CSS - no animation library, no image file,
// nothing to download - and the motion switches off under
// prefers-reduced-motion (see globals.css).
function StylingLoader({ message, heading, thumb, onStop }) {
  return (
    <div className="styling-loader" role="status" aria-live="polite">
      <div className="styling-head">
        {thumb && (thumb.dataUrl || thumb.photoId) ? (
          <Thumb dataUrl={thumb.dataUrl} photoId={thumb.photoId} className="styling-thumb" />
        ) : (
          <div className="styling-thumb styling-thumb-empty" aria-hidden="true" />
        )}
        <div className="styling-text">
          <div className="styling-title">
            <span>{heading}</span>
          </div>
          <div className="styling-msg" key={message}>
            {message}…
          </div>
        </div>
        {/* Covers both a wrong season/occasion filter noticed right after
            pressing Style me / Pack, and just changing your mind mid-run -
            aborts whichever request is in flight (see stopStyling in
            StyleTab) and discards it, rather than showing what it had
            built from the wrong brief. */}
        <button type="button" className="chip styling-stop-btn" onClick={onStop}>
          Stop
        </button>
      </div>
      <div className="results skeleton-results" aria-hidden="true">
        {[0, 1, 2].map((n) => (
          <div key={n} className="card outfit-card skeleton-card">
            <div className="outfit-head">
              <div className="sk sk-title" />
            </div>
            <div className="outfit-items">
              {[0, 1, 2, 3].map((m) => (
                <div key={m} className="outfit-item">
                  <div className="sk sk-thumb" />
                  <div className="sk sk-name" />
                </div>
              ))}
            </div>
            <div className="sk sk-line" />
            <div className="sk sk-line short" />
          </div>
        ))}
      </div>
    </div>
  );
}

function OutfitCard({ o, byId, newThumb, actions, onDismissGap }) {
  return (
    <div className="card outfit-card">
      <div className="outfit-head">
        <h3>{o.title}</h3>
        {o.formula && <span className="badge formula">{o.formula}</span>}
      </div>
      <div className="outfit-items">
        {/* De-duped defensively at render time too, so a look saved before
            the API-level fix (or anything hand-edited in storage) never
            shows the same item twice. Sorted head-to-toe (see
            sortItemIdsByCategory) so an outfit always reads top-to-bottom
            regardless of what order the pieces were picked or generated
            in. */}
        {sortItemIdsByCategory([...new Set(o.item_ids)], byId).map((id) =>
          id === "NEW" ? (
            <div key={id} className="outfit-item">
              <Thumb
                dataUrl={newThumb?.dataUrl}
                photoId={newThumb?.photoId}
                className="thumb sq"
              />
              <div className="oi-name">The new piece</div>
            </div>
          ) : (
            <div key={id} className="outfit-item">
              <Thumb photoId={byId[id]?.photoId} className="thumb sq" />
              <div className="oi-name">{byId[id]?.name || "No longer in wardrobe"}</div>
            </div>
          )
        )}
      </div>
      {o.why && <p className="outfit-why">{o.why}</p>}
      {o.styling_notes && <p className="outfit-notes">↳ {o.styling_notes}</p>}
      {o.gaps?.length > 0 && (
        <div className="gaps">
          {o.gaps.map((g, gi) => (
            <div key={gi} className="gap">
              <span>
                Missing: {g.need}
                {g.wanted_id && byId[g.wanted_id] && (
                  <span className="gap-wanted">
                    {" "}
                    - you&rsquo;ve already got your eye on{" "}
                    <b>{byId[g.wanted_id].name}</b>
                  </span>
                )}
              </span>
              {onDismissGap && (
                <button
                  type="button"
                  className="chip gap-dismiss"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDismissGap(gi);
                  }}
                  title="I've got this now - clear the note"
                >
                  Got it
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {actions && <div className="card-actions">{actions}</div>}
    </div>
  );
}

// Manual look builder (flow M): tap pieces to add/remove, no AI involved.
// Order of selection is the order of the outfit - tap a picked piece again
// (in the grid or the build strip) to drop it.
function ManualBuilder({
  owned,
  byId,
  selected,
  onToggle,
  title,
  onTitle,
  search,
  onSearch,
  cat,
  onCat,
  onSave,
  saving,
}) {
  const q = norm(search);
  const picked = new Set(selected);
  const shown = owned.filter(
    (w) =>
      (!cat || w.category === cat) &&
      (!q || norm(w.name).includes(q) || norm(w.brand).includes(q))
  );
  // One-tap category filter, same pattern as Wardrobe's (see categoryCounts
  // in WardrobeTab.js) - only categories actually present, counted against
  // the whole `owned` pool passed in, not narrowed by the search box.
  const categoryCounts = CATEGORIES.map((c) => [
    c,
    owned.filter((w) => w.category === c).length,
  ]).filter(([, n]) => n > 0);

  return (
    <div>
      {selected.length > 0 && (
        <div className="flow-config">
          <div className="section-sub" style={{ marginTop: 0 }}>
            Building ({selected.length} piece{selected.length === 1 ? "" : "s"}) -
            tap a piece again to drop it
          </div>
          <div className="outfit-items">
            {selected.map((id) => (
              <div
                key={id}
                className="outfit-item"
                onClick={() => onToggle(id)}
                style={{ cursor: "pointer" }}
                title="Remove from this look"
              >
                <Thumb photoId={byId[id]?.photoId} className="thumb sq" />
                <div className="oi-name">
                  {byId[id]?.name || "No longer in wardrobe"}
                </div>
              </div>
            ))}
          </div>
          <div className="row" style={{ flexWrap: "wrap" }}>
            <input
              placeholder="Name this look (optional)"
              value={title}
              onChange={(e) => onTitle(e.target.value)}
              style={{ maxWidth: 280 }}
            />
            <button className="btn" onClick={onSave} disabled={saving}>
              {saving ? "Saving…" : "Save this look"}
            </button>
          </div>
        </div>
      )}

      <div className="flow-config">
        {categoryCounts.length > 1 && (
          <div className="chip-pick" style={{ marginBottom: 12 }}>
            <button
              type="button"
              className={`chip ${!cat ? "sel" : ""}`}
              onClick={() => onCat("")}
            >
              All
            </button>
            {categoryCounts.map(([c, n]) => (
              <button
                type="button"
                key={c}
                className={`chip ${cat === c ? "sel" : ""}`}
                onClick={() => onCat(cat === c ? "" : c)}
              >
                {c} ({n})
              </button>
            ))}
          </div>
        )}
        <div className="row" style={{ flexWrap: "wrap" }}>
          <input
            placeholder="Search wardrobe…"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
          />
        </div>
      </div>

      {owned.length === 0 ? (
        <div className="empty">
          Add a few wardrobe pieces first
        </div>
      ) : (
        <div className="grid">
          {shown.map((w) => (
            <div
              key={w.id}
              className={`card item-card clickable ${picked.has(w.id) ? "picked" : ""}`}
              onClick={() => onToggle(w.id)}
            >
              <Thumb photoId={w.photoId} alt={w.name} />
              <div className="card-body">
                <h3>{w.name}</h3>
                <div className="meta">
                  {[w.brand, w.category].filter(Boolean).join(" · ")}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {shown.length === 0 && owned.length > 0 && (
        <div className="empty">Nothing matches.</div>
      )}
    </div>
  );
}
