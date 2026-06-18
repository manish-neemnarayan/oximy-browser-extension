// Pure, browser-agnostic stream assembler.
// Runs in the page (MAIN world) AND in Node for tests — no DOM, no chrome.* here.
// Attaches itself to the global as `OximyAssembler`.
(function (root) {
  "use strict";

  // Split an SSE text buffer into complete events. Returns the events plus the
  // unconsumed tail (a half-arrived event), which the caller feeds back next read.
  function parseSSEBuffer(buffer) {
    var events = [];
    var idx;
    // Normalize CRLF → LF. claude.ai frames its SSE with \r\n, so events are
    // separated by \r\n\r\n which contains no "\n\n" substring. Re-normalizing
    // the whole buffer each call also stitches a \r split across reads.
    buffer = buffer.replace(/\r\n/g, "\n");
    while ((idx = buffer.indexOf("\n\n")) !== -1) {
      var raw = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      var event = null;
      var dataLines = [];
      var lines = raw.split("\n");
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (line.indexOf("event:") === 0) {
          event = line.slice(6).trim();
        } else if (line.indexOf("data:") === 0) {
          dataLines.push(line.slice(5).replace(/^ /, ""));
        }
      }
      if (dataLines.length) {
        events.push({ event: event, data: dataLines.join("\n") });
      }
    }
    return { events: events, rest: buffer };
  }

  // One accumulator per in-flight stream. meta carries prompt/url/ts captured up front.
  function createAccumulator(meta) {
    return { meta: meta || {}, text: "", model: null, usage: null, done: false };
  }

  // Apply a single SSE event. Understands Anthropic and OpenAI delta shapes.
  // Returns true when the stream has terminated.
  function applyEvent(acc, evt) {
    var data = evt.data;
    var event = evt.event;

    if (data === "[DONE]") {
      acc.done = true;
      return true;
    }

    var json;
    try {
      json = JSON.parse(data);
    } catch (e) {
      return false; // not JSON (comment/keep-alive) — ignore
    }

    var type = json.type || event;

    // --- Anthropic (claude.ai) ---
    if (type === "message_start" && json.message) {
      acc.model = json.message.model || acc.model;
      if (json.message.usage) acc.usage = Object.assign(acc.usage || {}, json.message.usage);
    } else if (type === "content_block_delta" && json.delta) {
      if (typeof json.delta.text === "string") acc.text += json.delta.text;
    } else if (type === "message_delta") {
      if (json.usage) acc.usage = Object.assign(acc.usage || {}, json.usage);
    } else if (type === "message_stop") {
      acc.done = true;
      return true;
    }

    // --- OpenAI (chatgpt.com) ---
    if (json.model) acc.model = acc.model || json.model;
    if (json.choices && json.choices.length) {
      var ch = json.choices[0];
      if (ch.delta && typeof ch.delta.content === "string") acc.text += ch.delta.content;
    }
    if (json.usage && !acc.usage) acc.usage = json.usage;

    return acc.done;
  }

  // Package the accumulated state into the record handed to the parser layer.
  function finalize(acc, extra) {
    var out = {
      model: acc.model,
      response: acc.text,
      usage: acc.usage
    };
    return Object.assign(out, acc.meta, extra || {});
  }

  root.OximyAssembler = {
    parseSSEBuffer: parseSSEBuffer,
    createAccumulator: createAccumulator,
    applyEvent: applyEvent,
    finalize: finalize
  };
})(typeof window !== "undefined" ? window : globalThis);
