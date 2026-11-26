// Pure transcript state reducer (unit-tested). Finalized segments are append-only and ordered by id.

export interface Segment {
  id: number;
  text: string;
  start: number;
  end: number;
  language: string | null;
  final_latency_s: number;
  source?: "stream" | "final" | "draft";
}

export interface Translation {
  id: number;
  text: string;
  latency_s: number;
  src: string;
  tgt: string;
}

export interface TranscriptState {
  segments: Segment[];
  translations: Record<number, Translation>;
  committed: string;
  provisional: string;
  /** two-pass: draft text of finished sentences waiting for the accurate final pass */
  pending: string;
  previewTranslation: string;
  language: string | null;
}

export const emptyTranscript: TranscriptState = {
  segments: [],
  translations: {},
  committed: "",
  provisional: "",
  pending: "",
  previewTranslation: "",
  language: null,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function applyEvent(s: TranscriptState, ev: any): TranscriptState {
  switch (ev.type) {
    case "partial":
      return { ...s, committed: ev.committed, provisional: ev.provisional, pending: ev.pending ?? "", language: ev.language ?? s.language };
    case "segment": {
      const seg: Segment = ev.segment;
      if (s.segments.some((x) => x.id === seg.id)) return s; // idempotent (resent after reconnect)
      const segments = [...s.segments, seg].sort((a, b) => a.id - b.id);
      return { ...s, segments, previewTranslation: "" };
    }
    case "translation": {
      if (ev.kind === "final") {
        return {
          ...s,
          translations: { ...s.translations, [ev.id]: { id: ev.id, text: ev.text, latency_s: ev.latency_s, src: ev.src, tgt: ev.tgt } },
        };
      }
      // a preview belongs to the open sentence (id = next segment id); ignore stale ones
      const lastId = s.segments.at(-1)?.id ?? -1;
      if (ev.id <= lastId) return s;
      return { ...s, previewTranslation: ev.text };
    }
    case "snapshot": {
      const translations: Record<number, Translation> = {};
      for (const t of ev.translations ?? []) translations[t.id] = t;
      return {
        ...s,
        segments: ev.segments ?? [],
        translations,
        committed: ev.committed ?? "",
        provisional: ev.provisional ?? "",
        pending: ev.pending ?? "",
        language: ev.language ?? null,
      };
    }
    default:
      return s;
  }
}

export function fmtTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function exportTxt(s: TranscriptState, meta: string): string {
  const lines = [`# ${meta}`, ""];
  for (const seg of s.segments) {
    lines.push(`[${fmtTime(seg.start)}] (${seg.language ?? "?"}) ${seg.text}`);
    const t = s.translations[seg.id];
    if (t) lines.push(`        -> (${t.tgt}) ${t.text}`);
  }
  return lines.join("\n") + "\n";
}
