# Learning notes — the browser internals behind each decision

Read this to understand *why* the code is shaped the way it is. Every choice is a
counter to something the browser does on purpose.

## Isolated vs MAIN world

Content scripts get a separate JS heap from the page (the "isolated world"). They
share the DOM, not the `window` object graph. So a content script patching
`window.fetch` patches *its own* `fetch`, not the app's. To intercept the app's
network calls you must run in the **MAIN** world — the page's real context.

- Modern path (used here): `"world": "MAIN"` in `manifest.json` (Chrome 111+).
- Legacy path: inject `chrome-extension://ID/hook.js` declared in
  `web_accessible_resources`. Needed for older Chrome; costs a fetch round-trip
  and complicates the cold-start race. Skipped for now.

## Why CSP doesn't stop us

A strict page CSP (`script-src 'self'`) blocks inline `<script>` and most
cross-origin scripts. But **extension-injected MAIN-world scripts are not subject
to the page's CSP** — the browser injects them out-of-band. The thing CSP *would*
block is `script.textContent = "..."` from a content script; we never do that.

## The cold-start race

Apps often do `const f = window.fetch` early, then call `f` forever. If they copy
before we patch, our wrapper is invisible to them. Defenses, in order:

1. `run_at: document_start` + `world: MAIN` — run before the bundle. Wins almost
   always.
2. If a specific target still beats us, patch **lower in the stack** where the
   copy can't escape: wrap `Response.prototype` getters or the `ReadableStream`
   reader, which the app must go through regardless of which `fetch` ref it holds.
3. Re-assert with `Object.defineProperty(window, "fetch", { configurable: true })`
   if an app tries to restore the original.

## Why clone the stream

`Response.body` is a `ReadableStream` — single-consumer. Read it and the app's
copy is drained (empty UI). `res.clone()` forks the stream into two independent
readers *before* anyone reads. App → original, us → clone. Cloning must happen
before the app starts reading, which is why we tee inside the `fetch` `.then`.

## WebSocket multiplexing

One socket carries many conversations interleaved. We wrap the constructor,
proxy `send` (the prompt) and listen on `message` (deltas). Real apps tag frames
with a stream/conversation id — production code keys an accumulator per id rather
than one per socket. The current hook keeps one accumulator per socket as a
starting point; extend `applyEvent` keying when you target a WS app.

## MV3 service-worker lifecycle

MV2 had a persistent background page; MV3 replaced it with a service worker the
browser **terminates after ~30s idle** to save memory. Consequences:

- **No in-memory state.** Anything the worker holds is gone on the next tick.
  Reassembly therefore lives in the page (MAIN world, tab-scoped lifetime); the
  worker only persists finished records.
- **Wake on demand.** `chrome.runtime.sendMessage` wakes a dead worker, but
  there's a window where the message bounces — hence the requeue loop in
  `content.js`.
- **`keepalive: true`** on the ship `fetch` lets an in-flight request finish even
  if the worker is torn down mid-send.
- `chrome.alarms` (min 30s) can heartbeat the worker awake if you ever need it
  proactive — avoided here; the design is fully stateless-relay.

## Failing open

The interceptor shares the page's event loop. An uncaught throw inside our
`fetch` wrapper would surface as the app's error. Every tap is `try/catch`-wrapped
and the worst case is a dropped record. Never the user's session.

## Field notes (claude.ai, verified)

Things that only showed up against the live site:

- **CRLF SSE framing.** claude.ai separates events with `\r\n\r\n`, not `\n\n`.
  A splitter keyed on `\n\n` finds zero events and silently assembles nothing —
  data flows, parser never fires. `parseSSEBuffer` normalizes `\r\n` → `\n`
  before splitting. Locked by `test/fixtures/claude-crlf-sse.txt`.
- **Datadog RUM re-wraps `fetch`.** It initializes after us and wraps our
  `fetch` as its inner callee, so `window.fetch` no longer reads as our function
  in the console — but our tee still runs underneath. Don't panic when the
  console shows someone else's wrapper; check `window.__oximyHooked` instead.
- **Endpoint:** `POST /api/organizations/{org}/chat_conversations/{id}/completion2`,
  `content-type: text/event-stream`, plain `fetch` (despite a `mode=legacy`
  console log — that's app-internal, not the transport).
- **Request URL is relative** (`/api/...`), so host-substring checks for app
  name must fall back to `location.hostname`.
- **`usage` often null** on the web stream — `message_delta` doesn't always carry
  token counts the way the public API does. Enrich downstream if needed.
- **Debug switch:** `DEBUG` at the top of `hook.js` (and `sw.js`) gates all
  tracing. `false` for normal use; flip to `true` to watch transport +
  reassembly + worker arrival in the consoles.

## Parity (deferred)

Firefox uses `browser.*` and partial MV3; Safari needs an Xcode wrapper and has
its own quirks. The portable seam is `window.postMessage` (present everywhere) +
`webextension-polyfill` to normalize `chrome.*` vs `browser.*`. We're
Chromium-only for now, so the polyfill isn't wired in yet — the bridge is already
shaped to drop it in.

## Where to extend next

- More targets: add a `matches` host + a fixture + (if a new delta shape) a case
  in `applyEvent`.
- Per-conversation keying for multiplexed WS.
- Backpressure / batching in `content.js` if a chatty app floods records.
- Auth/session metadata enrichment in the record before it hits the parser.
