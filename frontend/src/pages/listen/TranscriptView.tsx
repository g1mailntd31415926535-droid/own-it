// Transcript renderer shared by the live Listen workspace and the Session report.
// Original text, translation and AI output are separate channels; only the user can edit the original.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { db, type SegmentRec } from "../../db/db";
import { Button, Input, TextArea, fmtClock } from "../../ui/ui";

export type DisplayMode = "original" | "translation" | "bilingual";

const LANG: Record<string, string> = { en: "EN", vi: "VI" };

function highlight(text: string, q: string): React.ReactNode {
  if (!q) return text;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark className="rounded bg-amber-100 px-0.5 text-ink">{text.slice(i, i + q.length)}</mark>
      {highlight(text.slice(i + q.length), q)}
    </>
  );
}

const Row = memo(function Row({ s, mode, query, editable, focused }: { s: SegmentRec; mode: DisplayMode; query: string; editable: boolean; focused: boolean }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(s.text);
  const save = async () => {
    const t = draft.trim();
    if (t && t !== s.text) {
      await db.segments.update(s.key!, { text: t, originalText: s.originalText ?? s.text });
    }
    setEditing(false);
  };
  const showOrig = mode !== "translation";
  const showTr = mode !== "original";
  return (
    <div id={`seg-${s.segId}`} className={`seg group grid grid-cols-[52px_1fr] gap-x-4 rounded-2xl px-3 py-2.5 transition-colors ${focused ? "bg-accent-soft" : "hover:bg-canvas"}`}>
      <div className="pt-[5px] font-mono text-[11px] text-faint tabular-nums">
        {fmtClock(s.start)}
        <div className="mt-0.5 text-[10px] font-sans font-medium">{s.language ? LANG[s.language] ?? s.language : ""}</div>
      </div>
      <div className="min-w-0">
        {showOrig &&
          (editing ? (
            <div className="flex flex-col gap-2">
              <TextArea rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus />
              <div className="flex gap-2">
                <Button size="sm" variant="primary" onClick={save}>Save correction</Button>
                <Button size="sm" onClick={() => { setDraft(s.text); setEditing(false); }}>Cancel</Button>
              </div>
            </div>
          ) : (
            <p className="text-[16px] leading-[1.7] text-ink">
              {highlight(s.text, query)}
              {s.originalText && <span className="ml-1.5 align-middle text-[10.5px] text-mute" title={`Recognised as: ${s.originalText}`}>edited</span>}
              {editable && (
                <button onClick={() => { setDraft(s.text); setEditing(true); }} className="ml-2 align-middle text-[11.5px] text-faint opacity-0 transition group-hover:opacity-100 hover:text-ink">
                  Edit
                </button>
              )}
            </p>
          ))}
        {showTr && (
          <p className={`${showOrig ? "mt-1 text-[14.5px] text-mute" : "text-[16px] text-ink"} leading-[1.65]`}>
            {s.translation ? highlight(s.translation, query) : showOrig ? null : <span className="text-faint">…</span>}
          </p>
        )}
      </div>
    </div>
  );
});

export function TranscriptView({ segments, mode, live, editable = true, emptyText, focusSeg, onFocusDone }: {
  segments: SegmentRec[];
  mode: DisplayMode;
  live?: { pending: string; committed: string; provisional: string; previewTranslation: string; language: string | null } | null;
  editable?: boolean;
  emptyText?: string;
  focusSeg?: number | null;
  onFocusDone?: () => void;
}) {
  const [query, setQuery] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const filtered = useMemo(() => {
    if (!query) return segments;
    const q = query.toLowerCase();
    return segments.filter((s) => s.text.toLowerCase().includes(q) || (s.translation ?? "").toLowerCase().includes(q));
  }, [segments, query]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && follow && !query) el.scrollTop = el.scrollHeight;
  });

  useEffect(() => {
    if (focusSeg == null) return;
    setQuery("");
    setFollow(false);
    requestAnimationFrame(() => document.getElementById(`seg-${focusSeg}`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
    const t = setTimeout(() => onFocusDone?.(), 2500);
    return () => clearTimeout(t);
  }, [focusSeg, onFocusDone]);

  const liveText = live && (live.pending || live.committed || live.provisional);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-6 pt-2 pb-2">
        <Input placeholder="Search transcript" value={query} onChange={(e) => setQuery(e.target.value)} className="h-9 w-[260px] rounded-full bg-canvas px-4 py-1 text-[13px] shadow-none ring-0 focus:ring-2" />
        {query && <span className="text-[12px] text-mute">{filtered.length} match{filtered.length === 1 ? "" : "es"}</span>}
      </div>
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          if (atBottom !== follow) setFollow(atBottom);
        }}
        className="scroll-thin min-h-0 flex-1 overflow-y-auto px-3 pb-12"
      >
        {filtered.map((s) => (
          <Row key={s.key} s={s} mode={mode} query={query} editable={editable} focused={focusSeg === s.segId} />
        ))}
        {liveText && !query && (
          <div className="grid grid-cols-[52px_1fr] gap-x-4 px-3 py-2.5">
            <div className="pt-[3px] text-[10px] font-medium text-faint">{live!.language ? LANG[live!.language] ?? "" : ""}</div>
            <div>
              {mode !== "translation" && (
                <p className="text-[16px] leading-[1.7]">
                  {live!.pending && <span className="text-ink-2/80">{live!.pending} </span>}
                  {live!.committed && <span className="text-ink-2/80">{live!.committed} </span>}
                  <span className="text-faint italic">{live!.provisional}</span>
                </p>
              )}
              {mode !== "original" && live!.previewTranslation && (
                <p className="mt-1 text-[14.5px] leading-[1.65] text-faint italic">{live!.previewTranslation}</p>
              )}
            </div>
          </div>
        )}
        {!segments.length && !liveText && <div className="flex flex-col items-center gap-3 px-6 pt-24 text-center"><div className="h-px w-10 bg-gold/60" /><p className="max-w-xs font-display text-[19px] leading-snug text-ink-2">{emptyText}</p></div>}
      </div>
      {!follow && !query && (
        <button
          onClick={() => {
            setFollow(true);
            const el = scroller.current;
            if (el) el.scrollTop = el.scrollHeight;
          }}
          className="absolute bottom-5 left-1/2 -translate-x-1/2 rounded-full bg-ink px-4 py-2 text-[12.5px] font-medium text-white shadow-lift fade-in"
        >
          Resume auto-scroll ↓
        </button>
      )}
    </div>
  );
}

export function transcriptToText(title: string, segments: SegmentRec[], includeTranslation: boolean): string {
  const lines = [`${title}`, ""];
  for (const s of segments) {
    lines.push(`[${fmtClock(s.start)}] (${s.language ?? "?"}) ${s.text}`);
    if (includeTranslation && s.translation) lines.push(`        ${s.translation}`);
  }
  return lines.join("\n") + "\n";
}

export function downloadText(name: string, text: string, mime = "text/plain;charset=utf-8") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
