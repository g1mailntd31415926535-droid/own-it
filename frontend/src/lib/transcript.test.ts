import { describe, expect, it } from "vitest";
import { applyEvent, emptyTranscript, exportTxt } from "./transcript";

const seg = (id: number, text: string) => ({ type: "segment", segment: { id, text, start: id * 2, end: id * 2 + 1.5, language: "en", final_latency_s: 1 } });

describe("transcript reducer", () => {
  it("keeps segments ordered and ignores duplicates", () => {
    let s = applyEvent(emptyTranscript, seg(1, "second"));
    s = applyEvent(s, seg(0, "first"));
    s = applyEvent(s, seg(1, "second"));
    expect(s.segments.map((x) => x.text)).toEqual(["first", "second"]);
  });

  it("replaces provisional text on each partial", () => {
    let s = applyEvent(emptyTranscript, { type: "partial", committed: "hello", provisional: "wor", language: "en" });
    s = applyEvent(s, { type: "partial", committed: "hello world", provisional: "", language: "en" });
    expect(s.committed).toBe("hello world");
    expect(s.provisional).toBe("");
  });

  it("drops stale previews and clears preview on new segment", () => {
    let s = applyEvent(emptyTranscript, seg(0, "a"));
    s = applyEvent(s, { type: "translation", kind: "preview", id: 0, text: "stale" });
    expect(s.previewTranslation).toBe("");
    s = applyEvent(s, { type: "translation", kind: "preview", id: 1, text: "fresh" });
    expect(s.previewTranslation).toBe("fresh");
    s = applyEvent(s, seg(1, "b"));
    expect(s.previewTranslation).toBe("");
  });

  it("restores state from snapshot and exports finalized text only", () => {
    const s = applyEvent(emptyTranscript, {
      type: "snapshot",
      segments: [seg(0, "Hello there.").segment],
      translations: [{ id: 0, text: "Xin chào.", latency_s: 0.2, src: "en", tgt: "vi" }],
      committed: "partial words",
      provisional: "maybe",
    });
    const txt = exportTxt(s, "meta");
    expect(txt).toContain("[00:00] (en) Hello there.");
    expect(txt).toContain("Xin chào.");
    expect(txt).not.toContain("maybe");
  });
});
