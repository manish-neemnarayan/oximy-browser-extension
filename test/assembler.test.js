import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// Loading the assembler attaches OximyAssembler to globalThis.
import "../src/assembler.js";

const A = globalThis.OximyAssembler;
const dir = path.dirname(fileURLToPath(import.meta.url));

// Feed the fixture in tiny chunks to prove split-mid-event handling works —
// this is the real failure mode (a JSON event arriving across two reads).
function assemble(file, meta, chunkSize = 7) {
  const raw = readFileSync(path.join(dir, "fixtures", file), "utf8");
  const acc = A.createAccumulator(meta);
  let buf = "";
  for (let i = 0; i < raw.length; i += chunkSize) {
    buf += raw.slice(i, i + chunkSize);
    const { events, rest } = A.parseSSEBuffer(buf);
    buf = rest;
    for (const e of events) {
      if (A.applyEvent(acc, e)) acc.done = true;
    }
  }
  return { record: A.finalize(acc), done: acc.done };
}

describe("assembler", () => {
  it("reassembles Anthropic (claude.ai) deltas", () => {
    const { record, done } = assemble("claude-sse.txt", { prompt: "capital of France?" });
    expect(record.response).toBe("The capital of France is Paris.");
    expect(record.model).toBe("claude-opus-4");
    expect(record.prompt).toBe("capital of France?");
    expect(record.usage).toMatchObject({ input_tokens: 10, output_tokens: 8 });
    expect(done).toBe(true);
  });

  it("reassembles OpenAI (chatgpt) deltas and stops on [DONE]", () => {
    const { record, done } = assemble("openai-sse.txt", { prompt: "capital of France?" });
    expect(record.response).toBe("The capital of France is Paris.");
    expect(record.model).toBe("gpt-4o");
    expect(done).toBe(true);
  });

  it("handles CRLF-framed SSE (claude.ai uses \\r\\n)", () => {
    const { record, done } = assemble("claude-crlf-sse.txt", { prompt: "how are you?" });
    expect(record.response).toBe("I'm doing well.");
    expect(record.model).toBe("claude-opus-4");
    expect(done).toBe(true);
  });

  it("handles CRLF split 1 byte at a time", () => {
    const { record, done } = assemble("claude-crlf-sse.txt", {}, 1);
    expect(record.response).toBe("I'm doing well.");
    expect(done).toBe(true);
  });

  it("is robust to chunk size (1 byte at a time)", () => {
    const { record } = assemble("claude-sse.txt", {}, 1);
    expect(record.response).toBe("The capital of France is Paris.");
  });

  it("ignores non-JSON keep-alive lines", () => {
    const acc = A.createAccumulator({});
    expect(A.applyEvent(acc, { event: null, data: ": ping" })).toBe(false);
    expect(acc.text).toBe("");
  });
});
