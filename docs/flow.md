# Flow diagrams

> GitHub renders Mermaid. In VS Code use the "Markdown Preview Mermaid Support"
> extension. Colors encode the execution world each piece lives in.

## 1. The whole pipeline

```mermaid
flowchart TD
    subgraph MAIN["🌐 Page — MAIN world (lives with the tab)"]
        F["window.fetch / WebSocket<br/>patched at document_start"]
        T["tee: res.clone()<br/>read deltas in parallel"]
        ASM["assembler.js<br/>accumulate per stream"]
        F --> T --> ASM
    end

    subgraph ISO["🛡️ Isolated content script"]
        B["bridge + buffer<br/>requeue if SW asleep"]
    end

    subgraph SW["👻 Service worker (dies after ~30s idle)"]
        R["stateless relay"]
        DB[("IndexedDB")]
        R --> DB
    end

    BE["☁️ Backend → parser layer"]

    ASM -->|"window.postMessage(nonce)"| B
    B -->|"chrome.runtime.sendMessage"| R
    R -->|"keepalive POST"| BE

    classDef main fill:#EEEDFE,stroke:#534AB7,color:#26215C;
    classDef iso fill:#E1F5EE,stroke:#0F6E56,color:#04342C;
    classDef sw fill:#FAECE7,stroke:#993C1D,color:#4A1B0C;
    classDef be fill:#E6F1FB,stroke:#185FA5,color:#042C53;
    class F,T,ASM main;
    class B iso;
    class R,DB sw;
    class BE be;
```

Why three worlds: the **MAIN** world is the only place that can see the page's
real `fetch`; only the **isolated** world can call `chrome.*`; the **service
worker** is the only place that can reach the network cross-origin and persist.
They can't be collapsed — each boundary exists because the browser enforces it.

## 2. Teeing one streamed response

```mermaid
sequenceDiagram
    participant App as Page app code
    participant Hook as Patched fetch (MAIN)
    participant Orig as Real fetch
    participant Asm as Assembler

    App->>Hook: fetch(/completion)
    Hook->>Orig: call original, return its promise
    Orig-->>App: Response (app reads res.body)
    Hook->>Hook: res.clone()  ← second tap
    loop each chunk
        Orig-->>Asm: delta token
        Asm->>Asm: append to buffer
    end
    Orig-->>Asm: message_stop / [DONE]
    Asm->>Hook: emit({prompt,response,model,usage})
```

The clone is load-bearing: a `ReadableStream` can only be read once. The app
drinks the original; we drink the clone. No clone = we'd steal the app's tokens
and the page would render nothing.

## 3. Surviving the service-worker lifecycle

```mermaid
stateDiagram-v2
    [*] --> Asleep
    Asleep --> Waking: sendMessage from content.js
    Waking --> Alive: onMessage fires
    Alive --> Persist: save to IndexedDB
    Persist --> Ship: keepalive POST
    Ship --> Asleep: ~30s idle → terminated
    Asleep --> Buffered: message bounced (lastError)
    Buffered --> Waking: content.js retries every 5s
```

The worker holds **no** reassembly state — that lives in the page (MAIN world,
which survives as long as the tab). The worker is a disposable relay. If it's
dead when a record arrives, `content.js` requeues and retries.

## 4. Cold-start race (the first prompt)

```mermaid
flowchart LR
    A["Tab opens"] --> B{"Who grabs<br/>window.fetch first?"}
    B -->|"hook.js at<br/>document_start"| WIN["✅ We own fetch<br/>capture first prompt"]
    B -->|"page bundle"| LOSE["❌ App copied fetch<br/>we see nothing"]

    classDef ok fill:#EAF3DE,stroke:#3B6D11,color:#173404;
    classDef bad fill:#FCEBEB,stroke:#A32D2D,color:#501313;
    class WIN ok;
    class LOSE bad;
```

`run_at: document_start` + `world: MAIN` is how we win. If a target app still
copies `fetch` into module scope before us, the fallback is to patch lower in
the stack (`Response.prototype` / `ReadableStream`) — see
[learning.md](learning.md).
