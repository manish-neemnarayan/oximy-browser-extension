# Setup & testing

## Install

```bash
cd oximy-extension
npm install
```

## Layer 1 — Offline assembler tests (no browser)

The assembler is a pure function `(chunks[]) → record`. Its entire correctness is
testable in Node. This is where you spend most of your time.

```bash
npm test          # one shot
npm run test:watch
```

What the suite proves (`test/assembler.test.js`):

- Anthropic deltas reassemble to the exact response string + model + usage.
- OpenAI deltas reassemble and stop on `[DONE]`.
- **Chunk-size robustness** — same result feeding 1 byte at a time (the real
  failure mode: a JSON event arriving split across two network reads).
- Keep-alive / non-JSON lines are ignored.

**Adding a new target** = capture real traffic once, drop it in
`test/fixtures/`, assert the expected record. No live API calls in CI.

```mermaid
flowchart LR
    Cap["DevTools → Network<br/>copy raw SSE"] --> Fix["test/fixtures/x.txt"]
    Fix --> Test["assert record<br/>npm test"]
    classDef a fill:#EEEDFE,stroke:#534AB7,color:#26215C;
    class Cap,Fix,Test a;
```

## Layer 2 — Load the extension

1. Open `chrome://extensions`.
2. Toggle **Developer mode** (top right).
3. **Load unpacked** → select the `oximy-extension` folder.
4. After editing `src/*`, click the **reload ⟳** icon on the card, then reload
   the target tab.

## Layer 3 — Verify in a real page

Open `claude.ai`, send a message, then check each guarantee:

| Check | How | Pass looks like |
|---|---|---|
| Hook injected | Page DevTools console: `window.__oximyHooked` | `true` |
| MAIN world won | Console → no `Content-Security-Policy` violation for our script | clean |
| Stream teed | Add a `console.log` in `teeStream`, or watch records arrive | deltas logged |
| Record correct | Compare assembled `response` to what the UI rendered | char-for-char match |
| Reached the SW | `chrome://extensions` → **Inspect views: service worker** → console | record logged |
| Persisted | SW devtools → Application → IndexedDB → `oximy` → `records` | rows present |

## Layer 4 — Lifecycle & race tests (the hard ones)

**Service-worker death**

1. `chrome://extensions` → your card → **service worker** link → it shows
   "active". Click **stop** (or wait ~30s).
2. Send a prompt. `content.js` should wake the worker; the record still lands in
   IndexedDB.

**Cold-start race (first prompt)**

1. Hard-reload the target tab (Cmd-Shift-R).
2. Fire a prompt **immediately**, before the UI fully settles.
3. Confirm the *first* prompt was captured. If it's missing, the page grabbed
   `fetch` before us → see [learning.md](learning.md) on patching lower.

## Fast iteration

- Use [`web-ext`](https://github.com/mozilla/web-ext) for auto-reload:
  `npx web-ext run --target=chromium --source-dir=.`
- Record real SSE once, then iterate against fixtures — never hammer the live API
  while developing the assembler.

## Debug checklist when nothing arrives

```mermaid
flowchart TD
    Q{No records?}
    Q --> A["window.__oximyHooked true?"]
    A -->|no| A1["MAIN script didn't run →<br/>check manifest matches + reload"]
    A -->|yes| B["response content-type<br/>event-stream?"]
    B -->|no| B1["non-SSE transport →<br/>widen gate / add WS"]
    B -->|yes| C["postMessage reaching content.js?"]
    C -->|no| C1["origin/nonce mismatch"]
    C -->|yes| D["SW console shows record?"]
    D -->|no| D1["SW asleep → check requeue"]
    classDef n fill:#FCEBEB,stroke:#A32D2D,color:#501313;
    class A1,B1,C1,D1 n;
```
