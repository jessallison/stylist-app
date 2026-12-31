"use client";

import { useEffect, useRef, useState } from "react";
import WardrobeTab from "../components/WardrobeTab";
import InspoTab from "../components/InspoTab";
import StyleTab from "../components/StyleTab";
import ProfileTab from "../components/ProfileTab";
import { newId, uploadImage, deleteImage, fetchImageAsDataUrl } from "../components/shared";
import { CATEGORIES, COLOURS, SEASONS, FORMALITY } from "../lib/style-identity";

const KEY_STORAGE = "stylist-admin-key";

export default function Home() {
  const [data, setData] = useState(null);
  // Always-current mirror of `data`, for any async task (backfillHashes,
  // save() - see its own comment below) that needs to read whatever's
  // actually in state right before it writes back, not a stale snapshot.
  //
  // Every setData() call site below also assigns dataRef.current directly,
  // synchronously, in the same statement - this effect is a backstop, not
  // the primary sync. It runs too late for one real case: a tab's own
  // mount effect (a migration, say) can call save() before this effect has
  // fired even once for the newly-loaded data, because child mount effects
  // run before their parent's - dataRef.current would still be null from
  // its initial value. Found 29 Aug via a season-rename migration crashing
  // on first load with real stale data to migrate.
  const dataRef = useRef(data);
  useEffect(() => {
    dataRef.current = data;
  }, [data]);
  // The version each type was at when this tab last loaded or saved it -
  // save() sends it along so the server can reject a write that would
  // clobber a change made elsewhere since (a second tab, a second device,
  // this same tab hours later after Jess edited it on her phone). See
  // setData() in lib/store.js.
  const versionsRef = useRef({});
  const [loadErr, setLoadErr] = useState(null);
  const [tab, setTab] = useState("style");
  const [adminKey, setAdminKey] = useState(null);
  const [showLogin, setShowLogin] = useState(false);
  const [toast, setToast] = useState(null);
  const [locked, setLocked] = useState(false);
  // A styling request handed over from another tab:
  // { anchorId } runs Flow C, { inspoId } runs Flow A.
  const [styleRequest, setStyleRequest] = useState(null);
  // Wardrobe/Inspo tile density - lifted up here (rather than living in each
  // tab) because both tabs stay mounted for the whole session, so a local
  // hook in each would drift out of sync with the other.
  const [tileSize, setTileSizeState] = useState("large");
  useEffect(() => {
    try {
      const stored = localStorage.getItem("stylist-tile-size");
      if (stored === "compact" || stored === "large") setTileSizeState(stored);
    } catch {
      /* localStorage unavailable - just keep the default */
    }
  }, []);
  function setTileSize(next) {
    setTileSizeState(next);
    try {
      localStorage.setItem("stylist-tile-size", next);
    } catch {
      /* best-effort persistence only */
    }
  }

  // Dark mode. `theme` only tracks the CURRENT APPEARANCE, for the toggle
  // button's own label/state - it's not "has she made an explicit choice".
  // Until she taps the toggle, no data-theme attribute is set at all, and
  // globals.css's @media (prefers-color-scheme: dark) block does the actual
  // work, so the site already opens dark for a dark-OS visitor with zero JS
  // needed. This effect only reads matchMedia once, on mount, to get that
  // same starting point into the button's own state (so "Dark"/"Light"
  // shows the right next action from the first render) - it doesn't keep
  // listening for the OS preference changing later, since once she's
  // toggled explicitly her choice should stick regardless of the OS.
  const [theme, setThemeState] = useState("light");
  useEffect(() => {
    try {
      const stored = localStorage.getItem("stylist-theme");
      if (stored === "light" || stored === "dark") {
        setThemeState(stored);
        document.documentElement.setAttribute("data-theme", stored);
      } else if (window.matchMedia("(prefers-color-scheme: dark)").matches) {
        setThemeState("dark");
      }
    } catch {
      /* localStorage/matchMedia unavailable - stay on the light default */
    }
  }, []);
  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setThemeState(next);
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem("stylist-theme", next);
    } catch {
      /* best-effort persistence only */
    }
  }

  // Collapses the sticky header to a single compact row once you've
  // scrolled a little, so a long Wardrobe or Saved looks list doesn't
  // spend a quarter of the screen on the wordmark the whole time you're
  // scrolling it. 36px of scroll (not 0) so an ordinary small bounce/
  // overscroll at the top doesn't flicker it in and out.
  //
  // Also keeps a --header-h custom property in sync with the header's
  // actual rendered height in each state (measured, not guessed, so it
  // can't quietly drift out of date if the header's padding changes later)
  // - StyleTab's results-anchor div (see .results-anchor in globals.css)
  // reads this as its scroll-margin-top. Without it, the "Style me"/"Pack
  // for a trip" auto-scroll-to-results (resultsAnchorRef.scrollIntoView)
  // has no idea the sticky header is sitting on top of whatever it scrolls
  // to, and lands the loading card tucked almost flush against the
  // header's bottom edge instead of clear of it - found via a report that
  // the space above "Packing for your trip" felt too tight, which is
  // exactly that overlap, not an actual padding shortfall.
  const [navCollapsed, setNavCollapsed] = useState(false);
  const headerRef = useRef(null);
  useEffect(() => {
    function onScroll() {
      setNavCollapsed(window.scrollY > 36);
      if (headerRef.current) {
        document.documentElement.style.setProperty(
          "--header-h",
          `${headerRef.current.getBoundingClientRect().height}px`
        );
      }
    }
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  // Viewing needs the password too. First load tries the stored key; a 401
  // means the whole app stays behind the gate until login succeeds (which
  // also sets the cookie that authenticates <img> requests).
  async function load(key) {
    try {
      const res = await fetch("/api/data", {
        headers: { "x-admin-key": key || "" },
      });
      if (res.status === 401) {
        dataRef.current = null;
        setData(null);
        setLocked(true);
        return;
      }
      if (!res.ok) throw new Error();
      const loaded = await res.json();
      dataRef.current = loaded;
      versionsRef.current = loaded.versions || {};
      setData(loaded);
      setLocked(false);
    } catch {
      setLoadErr("Couldn't load data. Refresh to try again.");
    }
  }

  useEffect(() => {
    const k = localStorage.getItem(KEY_STORAGE);
    if (k) setAdminKey(k);
    load(k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [backupBusy, setBackupBusy] = useState(false);
  const [backupProgress, setBackupProgress] = useState(null); // { done, total }

  // "Download data" only exports the JSON records - photos live separately
  // in Redis and are only ever served one at a time via /api/image/{id}, so
  // there's no single export that already includes them. This walks every
  // photoId referenced anywhere in the data, pulls each photo down as a
  // data URL, and bundles it all (records + an images map) into one JSON
  // file for the browser to download. Best-effort per photo - one bad fetch
  // shouldn't sink the whole backup.
  async function backupWithPhotos() {
    if (!data || backupBusy) return;
    setBackupBusy(true);
    setBackupProgress(null);
    try {
      const ids = new Set();
      data.wardrobe.forEach((w) => w.photoId && ids.add(w.photoId));
      data.inspo.forEach((i) => i.photoId && ids.add(i.photoId));
      data.styleProfile.forEach((p) => p.photoId && ids.add(p.photoId));
      data.looks.forEach((l) => l.anchorPhotoId && ids.add(l.anchorPhotoId));
      const idList = Array.from(ids);
      const images = {};
      let failed = 0;
      setBackupProgress({ done: 0, total: idList.length });
      for (let i = 0; i < idList.length; i++) {
        try {
          images[idList[i]] = await fetchImageAsDataUrl(adminKey, idList[i]);
        } catch {
          failed++;
        }
        setBackupProgress({ done: i + 1, total: idList.length });
      }
      const payload = {
        wardrobe: data.wardrobe,
        inspo: data.inspo,
        styleProfile: data.styleProfile,
        looks: data.looks,
        feedback: data.feedback,
        settings: data.settings,
        images,
        exportedAt: new Date().toISOString(),
      };
      const blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `stylist-backup-photos-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      flash(
        failed
          ? `Backup downloaded - ${failed} photo${failed === 1 ? "" : "s"} couldn't be included`
          : "Backup downloaded"
      );
    } catch {
      flash("Backup failed - try again");
    } finally {
      setBackupBusy(false);
      setBackupProgress(null);
    }
  }

  function flash(msg) {
    setToast({ message: msg });
    setTimeout(() => setToast(null), 2600);
  }

  // Same toast, plus a tappable action - for a destructive one-tap button
  // with no confirmation step (Clear pack list, below), so "I didn't mean
  // to do that" has somewhere to go that isn't retyping the whole list by
  // hand. Left up longer than a plain flash() (6s vs 2.6s) since reading
  // the message AND deciding whether to act on it takes longer than just
  // reading it.
  function flashAction(msg, actionLabel, onAction) {
    setToast({ message: msg, actionLabel, onAction });
    setTimeout(() => setToast(null), 6000);
  }

  // save("wardrobe", nextArray) or save("inspo", (cur) => next). Rolls back
  // local state if the server rejects the write.
  //
  // `computed` is deliberately worked out here, synchronously, rather than
  // inside the setData() updater below - React doesn't guarantee an updater
  // runs before the very next line reads a variable it assigned, so
  // `computed` would intermittently still be undefined when the fetch body
  // was built, failing the save outright with no visible cause. That's what
  // broke a plain first-time wardrobe save on 27 Aug: every tab now
  // backfills photo hashes on mount (see backfillHashes in shared.js),
  // which fires a setData of its own in the background and was often
  // enough to trigger the timing gap on an ordinary save shortly after
  // page load.
  //
  // `prev` reads dataRef.current, not the `data` closed over by this render,
  // for the same reason backfillHashes does (see the dataRef comment above):
  // any call site that fires save() more than once without an await on a
  // fresh render in between - a multi-photo picker, a multi-URL paste -
  // would otherwise have every call after the first compute `prev` from the
  // same stale snapshot the first call started from, silently dropping
  // everything but the last item written. Found 29 Aug via a multi-URL
  // inspo import that kept ending up with one photo instead of several;
  // the exact same loop shape already existed in PhotoButton's multi-file
  // picker, so this had been quietly dropping photos from any multi-select
  // upload since it shipped.
  //
  // Every setData() call below writes dataRef.current in the same line,
  // plainly, not via the mirroring effect up top - a tab's own mount effect
  // (a data migration, say) can call save() before that effect has run even
  // once for freshly-loaded data, since child mount effects fire before
  // their parent's. Relying on the effect here meant dataRef.current was
  // still null the first time real stale data existed to migrate - found
  // the same day as the bug above, by the fix for it.
  async function save(type, next) {
    const prev = dataRef.current[type];
    const computed = typeof next === "function" ? next(prev) : next;
    dataRef.current = { ...dataRef.current, [type]: computed };
    setData(dataRef.current);
    let res;
    try {
      res = await fetch("/api/save", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": adminKey || "",
        },
        body: JSON.stringify({ type, data: computed, version: versionsRef.current[type] }),
      });
    } catch {
      // Offline / connection dropped: roll back so the screen never shows
      // state the database doesn't have.
      dataRef.current = { ...dataRef.current, [type]: prev };
      setData(dataRef.current);
      flash("No connection - change not saved");
      return false;
    }
    if (res.status === 401) {
      dataRef.current = { ...dataRef.current, [type]: prev };
      setData(dataRef.current);
      setShowLogin(true);
      return false;
    }
    if (res.status === 409) {
      // Someone else (another tab, another device) saved this type since we
      // last loaded it. Our change never went in - roll back to their
      // version rather than the stale one we started from, so this tab
      // doesn't turn around and clobber it on the very next save.
      const j = await res.json().catch(() => ({}));
      if (j.current !== undefined) {
        dataRef.current = { ...dataRef.current, [type]: j.current };
        setData(dataRef.current);
      }
      if (j.currentVersion !== undefined) {
        versionsRef.current = { ...versionsRef.current, [type]: j.currentVersion };
      }
      flash(j.error || "This was changed elsewhere just now - try your change again");
      return false;
    }
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      dataRef.current = { ...dataRef.current, [type]: prev };
      setData(dataRef.current);
      flash(j.error || "Save failed - try again");
      return false;
    }
    const j = await res.json().catch(() => ({}));
    if (j.version !== undefined) {
      versionsRef.current = { ...versionsRef.current, [type]: j.version };
    }
    return true;
  }

  const unlocked = adminKey !== null;

  async function lockToggle() {
    if (unlocked) {
      localStorage.removeItem(KEY_STORAGE);
      setAdminKey(null);
      // Clear the cookie server-side, then reload - if a password is set
      // this drops straight back to the gate. Best-effort: if the network's
      // down mid-logout, the local key is still cleared (so the app doesn't
      // read as unlocked when it isn't), and load(null) still runs so the
      // screen doesn't keep showing data behind a lock that no longer holds
      // a valid cookie server-side.
      try {
        await fetch("/api/auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ logout: true }),
        });
      } catch {
        /* cookie clear is best-effort - local state still resets below */
      }
      load(null);
    } else {
      setShowLogin(true);
    }
  }

  function styleItem(anchorId) {
    setStyleRequest({ anchorId, at: Date.now() });
    setTab("style");
  }

  function matchInspo(inspoId) {
    setStyleRequest({ inspoId, at: Date.now() });
    setTab("style");
  }

  // A product/resale pin becomes a `wanted` wardrobe item: copy its photo to
  // a wardrobe image, let Claude tag the garment, and file it for approval.
  async function addWanted(inspoItem) {
    if (!unlocked) {
      setShowLogin(true);
      return;
    }
    flash("Adding to wardrobe…");
    try {
      const res = await fetch(`/api/image/${inspoItem.photoId}`);
      if (!res.ok) throw new Error("no image");
      const blob = await res.blob();
      const rawDataUrl = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onerror = reject;
        r.onload = () => resolve(r.result);
        r.readAsDataURL(blob);
      });
      // Same wardrobe-only background cleanup as WardrobeTab - a wanted pin
      // becomes a wardrobe item, so it gets the catalogue treatment too.
      // Best-effort: falls back to the original photo on any failure.
      let dataUrl = rawDataUrl;
      if (data.bgRemoval) {
        try {
          const bgRes = await fetch("/api/bg-remove", {
            method: "POST",
            // A hung request must not block the tagging that follows.
            signal: AbortSignal.timeout(40_000),
            headers: {
              "Content-Type": "application/json",
              "x-admin-key": adminKey || "",
            },
            body: JSON.stringify({ dataUrl: rawDataUrl }),
          });
          if (bgRes.ok) dataUrl = (await bgRes.json()).dataUrl;
        } catch {
          /* keep the original photo */
        }
      }
      const photoId = newId("wp");
      const up = await uploadImage(adminKey, photoId, dataUrl);
      if (!up.ok) throw new Error(up.error);

      let t = {};
      if (data.ai) {
        const tagRes = await fetch("/api/tag", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-admin-key": adminKey || "",
          },
          body: JSON.stringify({ image: dataUrl, kind: "wardrobe" }),
        });
        if (tagRes.ok) t = await tagRes.json();
      }
      const item = {
        id: newId("w"),
        name: t.name || inspoItem.productName || "New wanted piece",
        brand: t.brand || "",
        photoId,
        category: CATEGORIES.includes(t.category) ? t.category : "Other",
        colours: (t.colours || inspoItem.colours || []).filter((c) =>
          COLOURS.includes(c)
        ),
        season: SEASONS.includes(t.season)
          ? t.season
          : SEASONS.includes(inspoItem.season)
          ? inspoItem.season
          : "All seasons",
        formality: FORMALITY.includes(t.formality) ? t.formality : "Casual",
        tags: [],
        status: "wanted",
        fitStatus: "current",
        needsStyling: false,
        notes: t.notes || "",
        addedAt: Date.now(),
      };
      const ok = await save("wardrobe", (cur) => [...cur, item]);
      if (ok) {
        flash(`"${item.name}" added as wanted - check its tags in Wardrobe`);
        // Mark this pin as actioned so its "I want this" button turns into a
        // done state instead of staying live - without this, clicking it
        // again created a second wardrobe item every time (see InspoTab's
        // wantedItemId check). Best-effort: if this particular save loses a
        // 409 race, the wardrobe item above is already safely saved either
        // way - only the button's own state would stay stale until reload.
        save("inspo", (cur) =>
          (cur || []).map((x) =>
            x.id === inspoItem.id ? { ...x, wantedItemId: item.id } : x
          )
        );
      } else {
        deleteImage(adminKey, photoId);
      }
    } catch (e) {
      flash(e?.message || "Couldn't add it - try again");
    }
  }

  if (loadErr) {
    return (
      <div className="wrap empty">
        <div>{loadErr}</div>
        <button
          className="btn"
          style={{ marginTop: 14 }}
          onClick={() => {
            setLoadErr(null);
            load(localStorage.getItem(KEY_STORAGE));
          }}
        >
          Try again
        </button>
      </div>
    );
  }

  // The gate: nothing renders until the password checks out.
  if (locked) {
    return (
      <div className="wrap">
        <LoginModal
          noClose
          title="Personal Stylist is private"
          onSuccess={(pw) => {
            localStorage.setItem(KEY_STORAGE, pw);
            setAdminKey(pw);
            load(pw);
          }}
        />
      </div>
    );
  }

  // First paint after the JS loads: /api/data hasn't come back yet. Echoes
  // the real header (static - doesn't depend on data, so it's not a lie)
  // plus a tile grid in the shimmer already used for AI suggestion loading
  // (.sk / .sk-thumb / .sk-name, see globals.css) rather than bare text, so
  // the one moment every visit sits through has some shape to it.
  if (!data) {
    return (
      <div className="wrap">
        <header className="top">
          <div className="brand">
            <h1 className="b-name-wrap">
              <span className="b-name">Personal Stylist</span>
            </h1>
            <span className="f-plus">+</span>
            <span className="b-divider" />
            <span className="b-by">by Producing Paradise</span>
          </div>
        </header>
        <div className="grid skeleton-grid" aria-hidden="true">
          {[0, 1, 2, 3, 4, 5].map((n) => (
            <div key={n} className="card skeleton-card">
              <div className="sk sk-thumb tile" />
              <div className="sk sk-name" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  // Nothing catalogued anywhere yet - a brand-new instance (a friend's fresh
  // fork, or Jess's mum's first visit) rather than an established wardrobe
  // with just one section empty. Swaps for the welcome panel below instead
  // of a first-unlock flag, so it needs no dismiss state and reappears on
  // its own for any future empty instance.
  const isFreshStart =
    data.wardrobe.length === 0 &&
    data.looks.length === 0 &&
    data.inspo.length === 0 &&
    data.styleProfile.length === 0;

  const tabProps = {
    data,
    save,
    // Direct state access for the rare call site that can't safely go
    // through save() - see backfillHashes in shared.js for why.
    setData,
    dataRef,
    versionsRef,
    unlocked,
    needAuth: () => setShowLogin(true),
    adminKey,
    flash,
    flashAction,
    tileSize,
    setTileSize,
  };

  return (
    <div className="wrap">
      <header ref={headerRef} className={`top ${navCollapsed ? "collapsed" : ""}`}>
        <div className="brand">
          <h1 className="b-name-wrap">
            <button type="button" className="b-name" onClick={() => setTab("style")}>
              Personal Stylist
            </button>
          </h1>
          <span className="f-plus">+</span>
          <span className="b-divider" />
          <a
            className="b-by"
            href="https://producingparadise.com"
            target="_blank"
            rel="noreferrer"
          >
            by Producing Paradise
          </a>
        </div>
        <div className="header-row">
          {/* Stands in for the wordmark once it's folded away below - just
              the coat hanger, enough of a mark to say "you're still in
              Personal Stylist" without spending the width on the full
              name. Hidden from screen readers since the real heading
              (.b-name, above) is still in the DOM either way. */}
          <div className="brand-mini" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 4.3a1.4 1.4 0 1 1 1.7 1.37L12 7" />
              <path d="M12 7 2.6 14.2c-.7.5-.3 1.6.6 1.6h17.6c.9 0 1.3-1.1.6-1.6L12 7Z" />
            </svg>
          </div>
          <nav className="top-nav">
            {[
              ["style", "Style me"],
              ["wardrobe", "Wardrobe"],
              ["inspo", "Inspo"],
              ["profile", "Profile"],
            ].map(([id, label]) => (
              <button
                key={id}
                className={tab === id ? "active" : ""}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
            <button
              className="theme-btn"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              title={theme === "dark" ? "Light mode" : "Dark mode"}
            >
              {theme === "dark" ? (
                <svg viewBox="0 0 16 16" fill="none">
                  <circle cx="8" cy="8" r="3.33" stroke="currentColor" />
                  <line x1="8" y1="0.67" x2="8" y2="2" stroke="currentColor" strokeLinecap="round" />
                  <line x1="8" y1="14" x2="8" y2="15.33" stroke="currentColor" strokeLinecap="round" />
                  <line x1="2.81" y1="2.81" x2="3.76" y2="3.76" stroke="currentColor" strokeLinecap="round" />
                  <line x1="12.24" y1="12.24" x2="13.19" y2="13.19" stroke="currentColor" strokeLinecap="round" />
                  <line x1="0.67" y1="8" x2="2" y2="8" stroke="currentColor" strokeLinecap="round" />
                  <line x1="14" y1="8" x2="15.33" y2="8" stroke="currentColor" strokeLinecap="round" />
                  <line x1="2.81" y1="13.19" x2="3.76" y2="12.24" stroke="currentColor" strokeLinecap="round" />
                  <line x1="12.24" y1="3.76" x2="13.19" y2="2.81" stroke="currentColor" strokeLinecap="round" />
                </svg>
              ) : (
                <svg viewBox="0 0 16 16" fill="none">
                  <path
                    d="M14 8.53A6 6 0 1 1 7.47 2 4.67 4.67 0 0 0 14 8.53z"
                    stroke="currentColor"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </button>
            <button
              className={`lock-btn ${unlocked ? "unlocked" : ""}`}
              onClick={lockToggle}
            >
              {unlocked ? "Lock" : "Unlock"}
            </button>
          </nav>
        </div>
      </header>

      {unlocked && isFreshStart && (
        <div className="welcome-panel">
          <h2>Welcome! Here&rsquo;s how this works</h2>
          <p>
            <strong>Wardrobe</strong> is everything you own, all in one place -
            start here, and add a few things by photo.
          </p>
          <p>
            <strong>Style me</strong> gives you an outfit idea any time you want
            one, from what&rsquo;s already in your wardrobe.
          </p>
          <p>
            <strong>Inspo</strong> is for saving a photo of a look you love -
            it can help build outfit ideas later.
          </p>
          <p>
            <strong>Profile</strong> keeps a few outfits you&rsquo;ve actually
            worn, just for your own reference.
          </p>
          <button className="btn" onClick={() => setTab("wardrobe")}>
            Start with Wardrobe →
          </button>
        </div>
      )}

      {/* All tabs stay mounted so filters, forms and results survive switching. */}
      <div style={{ display: tab === "style" ? undefined : "none" }}>
        <StyleTab
          {...tabProps}
          request={styleRequest}
          clearRequest={() => setStyleRequest(null)}
          goToTab={setTab}
        />
      </div>
      <div style={{ display: tab === "wardrobe" ? undefined : "none" }}>
        <WardrobeTab {...tabProps} onStyle={styleItem} />
      </div>
      <div style={{ display: tab === "inspo" ? undefined : "none" }}>
        <InspoTab {...tabProps} onMatch={matchInspo} onAddWanted={addWanted} />
      </div>
      <div style={{ display: tab === "profile" ? undefined : "none" }}>
        <ProfileTab {...tabProps} />
      </div>

      <footer className="site-footer">
        <button
          className="f-top"
          aria-label="Back to top"
          onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
        >
          ^
        </button>
        <div className="f-main">
          <div className="f-title-row">
            <span className="f-name">Personal Stylist</span>
            <span className="f-plus">+</span>
            <a
              className="f-by"
              href="https://producingparadise.com"
              target="_blank"
              rel="noreferrer"
            >
              by Producing Paradise
            </a>
          </div>
          <p>
            A styling and inspiration layer over my real wardrobe: outfit ideas
            matched to inspo images, filtered by season or occasion, or built
            around one piece I don&rsquo;t know how to wear yet.
          </p>
        </div>
        <div className="f-side">
          <div className="f-links-h">Quick links</div>
          <a href="/faq">FAQ &amp; how to get your own</a>
          <a href="https://producingparadise.com/contact" target="_blank" rel="noreferrer">
            Contact
          </a>
          <a href="/api/data" download="stylist-backup.json">
            Download data
          </a>
          <button
            type="button"
            className="f-link-btn"
            onClick={backupWithPhotos}
            disabled={backupBusy || !data}
          >
            {backupBusy
              ? `Backing up photos… (${backupProgress?.done ?? 0}/${backupProgress?.total ?? 0})`
              : "Download data + photos"}
          </button>
          <div className="f-powered">
            <span className="f-plus">+</span> Powered by Claude and Vercel
          </div>
        </div>
      </footer>

      {showLogin && (
        <LoginModal
          onClose={() => setShowLogin(false)}
          onSuccess={(pw) => {
            localStorage.setItem(KEY_STORAGE, pw);
            setAdminKey(pw);
            setShowLogin(false);
            flash("Editing unlocked");
          }}
        />
      )}
      {toast && (
        <div className="toast">
          {toast.message}
          {toast.actionLabel && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                toast.onAction?.();
                setToast(null);
              }}
            >
              {toast.actionLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function LoginModal({ onClose, onSuccess, noClose = false, title = "Unlock" }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    // Every other fetch in this app is wrapped like this - this one wasn't,
    // so a dropped connection mid-login threw past setBusy(false) and left
    // the button reading "Checking…" forever with no way out but a refresh.
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: pw }),
      });
      if (res.ok) onSuccess(pw);
      else {
        // 429 carries its own message (too many attempts) - show that rather
        // than "Wrong password", which would send someone who's now typing
        // the right one round in circles.
        const j = await res.json().catch(() => ({}));
        setErr(j.error || "Wrong password");
      }
    } catch {
      setErr("No connection - try again");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className={`modal-bg ${noClose ? "gate" : ""}`}
      onClick={noClose ? undefined : onClose}
    >
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>{title}</h2>
        <input
          type="password"
          placeholder="Password"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          autoFocus
        />
        {err && <div className="err">{err}</div>}
        <div className="row" style={{ marginBottom: 0 }}>
          <button className="btn" type="submit" disabled={busy}>
            {busy ? "Checking…" : "Unlock"}
          </button>
          {noClose && (
            <a className="gate-faq-link" href="/faq">
              What is this? · FAQ
            </a>
          )}
          {!noClose && (
            <button className="btn ghost" type="button" onClick={onClose}>
              Cancel
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
