# How it works

Four phases, each solving one hostile-environment problem. The browser does not
want you doing this — it isolates your memory, kills your background process, and
blocks your scripts via CSP. Each phase is the counter-move.

---

## Phase 1 — MAIN-world injection (defeat CSP, win the cold start)

**Problem.** Normal content scripts run in an *isolated world*: same DOM,
different JS context. Patch `window.fetch` there and the page never sees it.

**Move.** `manifest.json` declares the hook as a content script with
`"world": "MAIN"` and `"run_at": "document_start"`. The browser injects it into
the page's real JS context *before the page bundle runs*.

```json
{ "js": ["src/assembler.js", "src/hook.js"], "run_at": "document_start", "world": "MAIN" }
```

- **CSP doesn't apply** — browser-injected scripts aren't subject to the page's
  `script-src`. (Injecting an inline `<script>` string would be blocked; we don't.)
- **We win the race** — running before the bundle means we own `window.fetch`
  before the app captures a reference.
- `assembler.js` is listed first so `window.OximyAssembler` exists when
  `hook.js` runs. Files in one content-script entry run in array order, same scope.

> MAIN-world content scripts can't call `chrome.*` — hence Phase 3's bridge.

## Phase 2 — Tee the network primitives (`src/hook.js`)

We wrap, never replace:

```js
const orig = window.fetch;
window.fetch = function (input, init) {
  const p = orig.apply(this, arguments);        // app's call, untouched
  p.then(res => {
    if ((res.headers.get("content-type")||"").includes("event-stream"))
      teeStream(res.clone(), ...);              // clone — app keeps the original
  });
  return p;
};
```

- **`res.clone()`** gives a second readable stream. A body reads once; the app
  drinks the original, we drink the clone.
- **Content-type gate** (`event-stream`) means we tee any vendor's SSE without
  hardcoding URLs.
- **WebSocket**: wrap the constructor, capture `send` (prompt) and `message`
  frames (deltas). One socket multiplexes many conversations.
- **Fail open**: every tap is wrapped in `try/catch`. Rule — *drop the
  telemetry, save the user session.* A telemetry bug must never crash the app.

## Phase 3 — Survive the hostile runtime

Two boundaries to cross:

1. **MAIN → isolated** (`hook.js` → `content.js`): MAIN can't call `chrome.*`.
   The only primitive present in every browser is `window.postMessage`. The hook
   posts `{__oximy: nonce, record}`; `content.js` checks `source`/`origin` and
   relays via `chrome.runtime.sendMessage`.

2. **Isolated → service worker** (`content.js` → `sw.js`): MV3 kills the worker
   after ~30s idle. `sendMessage` auto-wakes it; if the message bounces
   (`chrome.runtime.lastError`), `content.js` requeues and retries every 5s.

The worker (`sw.js`) keeps **no** in-memory state — reassembly lives in the page.
On every message it reopens IndexedDB, persists, then ships. Set `ENDPOINT` in
`sw.js` to POST to your collector (`keepalive: true` so in-flight survives
teardown).

## Phase 4 — Delta assembler (`src/assembler.js`)

A pure, connection-keyed state machine — **no DOM, no `chrome.*`** — so it runs
identically in the page and in Node tests.

- `parseSSEBuffer(buf)` → complete events + the unconsumed tail (handles a JSON
  event split across two network reads).
- `createAccumulator(meta)` → one per stream; `meta` carries prompt/url/ts.
- `applyEvent(acc, evt)` → appends `delta.text` (Anthropic) or
  `choices[0].delta.content` (OpenAI); records model + usage; returns `true` on
  the terminal signal (`message_stop` or `[DONE]`).
- `finalize(acc)` → `{ prompt, response, model, usage, app, url, ts }` for the
  parser layer.

Because it's pure, its whole correctness is provable offline — see
[setup-and-test.md](setup-and-test.md).

---

## Record shape handed to the parser

```json
{
  "app": "claude",
  "url": "https://claude.ai/api/.../completion",
  "prompt": "capital of France?",
  "response": "The capital of France is Paris.",
  "model": "claude-opus-4",
  "usage": { "input_tokens": 10, "output_tokens": 8 },
  "ts": 1718668800000
}
```
