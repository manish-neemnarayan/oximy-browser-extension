# Oximy Interceptor

Reads AI conversations from **inside the browser**. Auth-gated, JS-rendered,
WebSocket-multiplexed traffic is cleaner to capture in the page than at the
network layer (pinned TLS, opaque auth). So we tee the browser's own network
calls and reassemble the streamed token deltas into clean records.

```
prompt + response + model + usage  →  parser layer
```

Chromium only for now (Chrome / Edge / Brave / Arc). Targets `claude.ai` and
`chatgpt.com`.

## Layout

```
oximy-extension/
├─ manifest.json          MV3 config: MAIN-world inject + isolated bridge
├─ src/
│  ├─ assembler.js        pure delta→record state machine (also unit-tested in Node)
│  ├─ hook.js             MAIN world: patches fetch / WebSocket, tees streams
│  ├─ content.js          isolated world: postMessage bridge → service worker
│  └─ sw.js               service worker: IndexedDB + ship to backend
├─ test/                  vitest specs + raw SSE fixtures
└─ docs/                  how it works, flow diagrams, setup & testing, learning
```

## Quick start

```bash
npm install
npm test              # proves the assembler offline — no browser needed
```

Load in browser: `chrome://extensions` → enable **Developer mode** →
**Load unpacked** → pick this folder.

Read the docs in order:

1. [docs/how-it-works.md](docs/how-it-works.md) — the four phases, end to end
2. [docs/flow.md](docs/flow.md) — colorful flow diagrams
3. [docs/setup-and-test.md](docs/setup-and-test.md) — load it, test it, debug it
4. [docs/learning.md](docs/learning.md) — the browser internals behind each decision
