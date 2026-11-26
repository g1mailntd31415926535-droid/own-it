// Regression (0.7.1): Vietnamese/Japanese/Chinese chat text must be decoded exactly once, even when a network chunk
// ends in the middle of a multi-byte UTF-8 character.
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatStream, type ChatEvent } from "./api";

const TEXTS = ["Chào bạn! Tôi có thể giúp gì?", "こんにちは、元気ですか", "你好，我们开始吧", "Hello — ready? ✓"];

function oneByteStream(bytes: Uint8Array) {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (i >= bytes.length) c.close();
      else c.enqueue(bytes.slice(i, ++i)); // one byte per chunk: splits every multi-byte character
    },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("chatStream UTF-8", () => {
  it("reassembles multi-byte characters split across chunks", async () => {
    const body = [JSON.stringify({ type: "meta", provider: "gemini", model: "m" }), ...TEXTS.map((t) => JSON.stringify({ type: "delta", text: t })), JSON.stringify({ type: "done" })]
      .join("\n") + "\n";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(oneByteStream(new TextEncoder().encode(body)), { status: 200 })));
    const events: ChatEvent[] = [];
    await chatStream([{ role: "user", text: "Xin chào" }], [], (e) => events.push(e));
    const text = events.filter((e): e is Extract<ChatEvent, { type: "delta" }> => e.type === "delta").map((e) => e.text).join("");
    expect(text).toBe(TEXTS.join(""));
    expect(text).not.toContain("Ã");
    expect(events.at(-1)).toEqual({ type: "done" });
  });
});
