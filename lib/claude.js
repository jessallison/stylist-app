// Thin server-side wrapper around the Anthropic Messages API. No SDK - just
// one fetch call.

const API_URL = "https://api.anthropic.com/v1/messages";

export function hasClaude() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

// One automatic retry on rate limits / transient upstream errors, and a hard
// timeout so a hung call fails cleanly instead of riding out the function's
// whole execution window.
//
// 50s, not the 90s this started on: the route that calls this
// (app/api/suggest) declares `maxDuration = 120`, and a worst case here is
// two full timeouts plus the 2s backoff between them - at 90s that's up to
// 182s, which comfortably outruns the function's own 120s window. When that
// happens Vercel kills the function mid-call and the client gets back a
// non-JSON timeout page instead of a real error, which read as a bare
// "Something went wrong - try again" with nothing to explain it (found via
// a "Pack for a trip" report, Oct 2026 - packing's bigger maxTokens budget
// made it the likeliest flow to run long enough to hit this). 50s keeps the
// worst case at 102s, with a buffer left for the route's own data-fetch and
// validation work either side of this call.
export async function claude({
  system,
  messages,
  maxTokens = 3000,
  timeoutMs = 50_000,
}) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(API_URL, {
        method: "POST",
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          "x-api-key": process.env.ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: process.env.CLAUDE_MODEL || "claude-sonnet-5-6",
          // Thinking is always on for this model and counts towards max_tokens,
          // so leave room for it on top of the reply budget the caller asked for.
          max_tokens: maxTokens + 2000,
          // Low effort keeps replies inside the timeout above.
          output_config: { effort: "low" },
          system,
          messages,
        }),
      });
      if (!res.ok) {
        const retryable = res.status === 429 || res.status >= 500;
        const err = new Error(`Claude API ${res.status}: ${await res.text()}`);
        if (retryable && attempt === 0) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 2000));
          continue;
        }
        throw err;
      }
      const data = await res.json();
      const text = data.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("");
      if (!text) throw new Error("Claude API returned an empty reply");
      return text;
    } catch (e) {
      // Network failures and timeouts get the same single retry.
      if (attempt === 0 && !String(e.message).startsWith("Claude API")) {
        lastErr = e;
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      throw e;
    }
  }
  throw lastErr;
}

// Turn a stored data-URL image into an API image block.
export function imageBlock(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/.exec(
    dataUrl || ""
  );
  if (!m) return null;
  return {
    type: "image",
    source: { type: "base64", media_type: m[1], data: m[2] },
  };
}

// Extract the first JSON object from a model reply (tolerates fences/preamble).
export function parseJson(text) {
  const start = text.indexOf("{");
  if (start === -1) throw new Error("No JSON in model reply");
  // Walk to the matching close brace so trailing prose doesn't break parsing.
  let depth = 0;
  let inStr = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return JSON.parse(text.slice(start, i + 1));
    }
  }
  throw new Error("Unbalanced JSON in model reply");
}
