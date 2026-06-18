// MAIN-world hook. Runs at document_start, BEFORE the page bundle, so it owns
// window.fetch / window.WebSocket before the app captures a reference.
// Tees streamed responses, never drains the app's copy. Fails open: telemetry
// errors must never crash the host page.
(function () {
  "use strict";
  if (window.__oximyHooked) return;
  window.__oximyHooked = true;

  // Flip to true to trace transport + reassembly in the page console.
  var DEBUG = true;
  function dbg() {
    if (!DEBUG) return;
    try {
      console.log.apply(console, arguments);
    } catch (e) {}
  }

  var A = window.OximyAssembler;
  if (!A) return; // assembler.js must load first (see manifest js order)

  // Per-page nonce — lets the isolated bridge ignore stray postMessages.
  var NONCE = "oximy:" + Math.random().toString(36).slice(2);

  function emit(record) {
    try {
      dbg("%c[oximy]", "color:#534AB7;font-weight:bold", record);
      window.postMessage({ __oximy: NONCE, record: record }, location.origin);
    } catch (e) {}
  }

  // url may be a relative path (claude.ai uses /api/...), so fall back to host.
  function appName(url) {
    var hay = (url || "") + " " + location.hostname;
    if (hay.indexOf("claude.ai") !== -1) return "claude";
    if (hay.indexOf("openai.com") !== -1 || hay.indexOf("chatgpt.com") !== -1)
      return "chatgpt";
    return location.hostname;
  }

  // Best-effort prompt extraction from the request body.
  function extractPrompt(body) {
    if (!body || typeof body !== "string") return null;
    try {
      var j = JSON.parse(body);
      if (typeof j.prompt === "string") return j.prompt;
      if (Array.isArray(j.messages) && j.messages.length) {
        var last = j.messages[j.messages.length - 1];
        if (typeof last.content === "string") return last.content;
        if (Array.isArray(last.content)) {
          return last.content
            .map(function (p) {
              return p.text || "";
            })
            .join("");
        }
      }
    } catch (e) {}
    return null;
  }

  function teeStream(res, url, reqBody) {
    dbg(
      "%c[oximy:fetch-stream]",
      "color:#1D9E75",
      url,
      "body?",
      !!(res && res.body),
    );
    if (!res || !res.body) return;
    var reader = res.body.getReader();
    var dec = new TextDecoder();
    var buf = "";
    var reads = 0,
      evCount = 0;
    var acc = A.createAccumulator({
      url: url,
      app: appName(url),
      prompt: extractPrompt(reqBody),
      ts: Date.now(),
    });

    function pump() {
      reader
        .read()
        .then(function (r) {
          if (r.done) {
            dbg(
              "%c[oximy:stream-done]",
              "color:#993C1D",
              "reads=",
              reads,
              "events=",
              evCount,
              "text=",
              acc.text.length,
              "done=",
              acc.done,
            );
            // Stream closed without an explicit terminal event — emit what we have.
            if (!acc.done && acc.text) emit(A.finalize(acc, { partial: true }));
            return;
          }
          reads++;
          var decoded = dec.decode(r.value, { stream: true });
          if (reads <= 2)
            dbg(
              "%c[oximy:chunk]",
              "color:#888780",
              reads,
              JSON.stringify(decoded.slice(0, 120)),
            );
          buf += decoded;
          var parsed = A.parseSSEBuffer(buf);
          buf = parsed.rest;
          evCount += parsed.events.length;
          for (var i = 0; i < parsed.events.length; i++) {
            if (A.applyEvent(acc, parsed.events[i])) {
              emit(A.finalize(acc));
              acc.done = true;
            }
          }
          pump();
        })
        .catch(function () {});
    }
    pump();
  }

  // --- fetch ---
  var origFetch = window.fetch;
  window.fetch = function (input, init) {
    var url = typeof input === "string" ? input : (input && input.url) || "";
    var reqBody = init && init.body;
    if (url.indexOf("completion") !== -1)
      dbg("%c[oximy:fetch-entry]", "color:#D4537E", url);
    var p = origFetch.apply(this, arguments);
    try {
      // Separate tee chain — must swallow its own rejection so a failed/aborted
      // request (normal: app cancels requests constantly) never surfaces as an
      // unhandled rejection. The app's own copy of `p` is returned untouched.
      p.then(
        function (res) {
          try {
            var ct = res.headers.get("content-type") || "";
            if (ct.indexOf("event-stream") === -1) return; // only stream responses
            teeStream(res.clone(), url, reqBody); // clone: app keeps the original
          } catch (e) {}
        },
        function () {},
      ).catch(function () {});
    } catch (e) {}
    return p;
  };

  // --- WebSocket (lighter: capture send + message frames) ---
  var OrigWS = window.WebSocket;
  if (OrigWS) {
    var Wrapped = function (url, protocols) {
      var ws =
        protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
      var acc = A.createAccumulator({
        url: String(url),
        app: appName(String(url)),
        ts: Date.now(),
      });
      var origSend = ws.send;
      ws.send = function (data) {
        try {
          if (!acc.prompt) acc.meta.prompt = String(data).slice(0, 4000);
        } catch (e) {}
        return origSend.apply(ws, arguments);
      };
      ws.addEventListener("message", function (ev) {
        try {
          var line = typeof ev.data === "string" ? ev.data : "";
          var parsed = A.parseSSEBuffer(line + "\n\n");
          for (var i = 0; i < parsed.events.length; i++) {
            if (A.applyEvent(acc, parsed.events[i])) {
              emit(A.finalize(acc));
            }
          }
        } catch (e) {}
      });
      ws.addEventListener("close", function () {
        if (acc.text) emit(A.finalize(acc, { partial: !acc.done }));
      });
      return ws;
    };
    Wrapped.prototype = OrigWS.prototype;
    Wrapped.CONNECTING = OrigWS.CONNECTING;
    Wrapped.OPEN = OrigWS.OPEN;
    Wrapped.CLOSING = OrigWS.CLOSING;
    Wrapped.CLOSED = OrigWS.CLOSED;
    window.WebSocket = Wrapped;
  }

  // --- XMLHttpRequest (claude.ai "legacy" completion mode streams over XHR) ---
  var XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    var origOpen = XHR.prototype.open;
    var origSend = XHR.prototype.send;

    XHR.prototype.open = function (method, url) {
      this.__oximyUrl = url;
      if (String(url).indexOf("completion") !== -1)
        dbg("%c[oximy:xhr-entry]", "color:#993556", url);
      return origOpen.apply(this, arguments);
    };

    XHR.prototype.send = function (body) {
      var xhr = this;
      try {
        var url = xhr.__oximyUrl || "";
        var acc = A.createAccumulator({
          url: url,
          app: appName(url),
          prompt: extractPrompt(body),
          ts: Date.now(),
        });
        var seen = 0; // chars of responseText already consumed
        var emitted = false;

        var drain = function () {
          try {
            // event-stream responses fill responseText incrementally
            var ct =
              (xhr.getResponseHeader &&
                xhr.getResponseHeader("content-type")) ||
              "";
            if (!acc.__logged) {
              dbg("%c[oximy:xhr]", "color:#BA7517", url, "ct=", ct);
              acc.__logged = true;
            }
            if (ct.indexOf("event-stream") === -1) return false;
            var text = xhr.responseText || "";
            if (text.length <= seen) return true;
            var chunk = text.slice(seen);
            seen = text.length;
            var buf = (acc.__buf || "") + chunk;
            var parsed = A.parseSSEBuffer(buf);
            acc.__buf = parsed.rest;
            for (var i = 0; i < parsed.events.length; i++) {
              if (A.applyEvent(acc, parsed.events[i]) && !emitted) {
                emitted = true;
                emit(A.finalize(acc));
              }
            }
            return true;
          } catch (e) {
            return false;
          }
        };

        xhr.addEventListener("progress", drain);
        xhr.addEventListener("readystatechange", function () {
          if (xhr.readyState === 4) {
            var wasStream = drain();
            if (wasStream && !emitted && acc.text)
              emit(A.finalize(acc, { partial: true }));
          }
        });
      } catch (e) {}
      return origSend.apply(this, arguments);
    };
  }
})();
