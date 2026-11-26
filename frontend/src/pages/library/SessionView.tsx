// Session Report: transcript, translation, AI summary (generated on stop, or later if AI was unavailable),
// saved keywords, exports. Historical sessions keep the AI workspace so more keywords can be saved later.
import { useLiveQuery } from "dexie-react-hooks";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { usePrefs } from "../../app/prefs";
import { db } from "../../db/db";
import { llm, type Summary } from "../../llm/api";
import { useLLMStatus } from "../../llm/useLLMStatus";
import { Badge, Button, Kicker, Notice, Skeleton, Spinner, Tabs, fmtClock, fmtDate } from "../../ui/ui";
import { AIWorkspace } from "../listen/AIWorkspace";
import { TranscriptView, downloadText, transcriptToText, type DisplayMode } from "../listen/TranscriptView";
import { useAnalysis } from "../listen/useAnalysis";

export default function SessionView() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const fresh = params.get("fresh") === "1";
  const { prefs } = usePrefs();
  const llmStatus = useLLMStatus();
  const session = useLiveQuery(() => db.sessions.get(id), [id]);
  const segments = useLiveQuery(() => db.segments.where("sessionId").equals(id).sortBy("segId"), [id]) ?? [];
  const summaryRec = useLiveQuery(() => db.analyses.where("[sessionId+kind]").equals([id, "summary"]).last(), [id]);
  const saved = useLiveQuery(async () => {
    const src = await db.conceptSources.where("sessionId").equals(id).toArray();
    const cs = await db.concepts.bulkGet([...new Set(src.map((s) => s.conceptId))]);
    return cs.filter(Boolean).map((c) => ({ c: c! }));
  }, [id]) ?? [];
  const concepts = useLiveQuery(() => db.concepts.toArray(), []) ?? [];
  const savedKeys = useMemo(() => new Set(concepts.map((c) => c.keyword.toLowerCase())), [concepts]);
  const savedList = useMemo(() => [...savedKeys], [savedKeys]);
  const an = useAnalysis(id, segments, { enabled: false, intervalMin: 999, minNewWords: 0, savedKeywords: savedList });
  const [mode, setMode] = useState<DisplayMode>(prefs.displayMode);
  const [gen, setGen] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [focusSeg, setFocusSeg] = useState<number | null>(null);
  const tried = useRef(false);
  const onCite = useCallback((sid: number) => setFocusSeg(sid), []);

  const generate = useCallback(async () => {
    if (!session || !segments.length) return;
    setGen({ busy: true, error: null });
    const r = await llm.summary(session.title, segments.map((s) => ({ id: s.segId, text: s.text, start: s.start, language: s.language })));
    if (r.ok && r.data) {
      await db.analyses.add({ sessionId: id, kind: "summary", createdAt: Date.now(), provider: r.meta?.provider ?? "", model: r.meta?.model ?? "", coveredSegId: segments.at(-1)!.segId, data: r.data });
      setGen({ busy: false, error: null });
    } else setGen({ busy: false, error: r.error ?? "AI unavailable" });
  }, [session, segments, id]);

  useEffect(() => {
    if (fresh && !tried.current && session && segments.length && summaryRec === undefined && llmStatus.ok &&
        (prefs.llmNoticeAccepted || llmStatus.primary === "ollama")) {
      tried.current = true;
      void generate();
    }
  }, [fresh, session, segments.length, summaryRec, llmStatus.ok, llmStatus.primary, prefs.llmNoticeAccepted, generate]);

  if (session === undefined) return <div className="p-12"><Skeleton className="h-10 w-80" /></div>;
  if (!session) return <div className="p-12 text-mute">Session not found. <Link className="underline" to="/library?tab=sessions">Back to sessions</Link></div>;
  const sm = summaryRec?.data as Summary | undefined;
  const name = session.title.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "session";
  const exportMd = () => {
    const lines = [`# ${session.title}`, ``, `${fmtDate(session.createdAt)} · ${fmtClock(session.durationS)}`, ``];
    if (sm) lines.push(`## Summary (AI, ${summaryRec?.provider})`, sm.overview, ``, `### Main arguments`, ...sm.main_arguments.map((x) => `- ${x}`), ``,
      `### Important concepts`, ...sm.important_concepts.map((x) => `- ${x}`), ``, `### Suggested research`, ...sm.research_topics.map((x) => `- ${x}`), ``);
    if (saved.length) lines.push(`## Saved keywords`, ...saved.map((s) => `- **${s.c.keyword}**${s.c.description ? `: ${s.c.description}` : ""}`), ``);
    lines.push(`## Transcript`, ...segments.map((s) => `- [${fmtClock(s.start)}] ${s.text}${s.translation ? `\n  - _${s.translation}_` : ""}`));
    downloadText(`${name}.md`, lines.join("\n") + "\n", "text/markdown;charset=utf-8");
  };

  return (
    <div className="flex h-full flex-col">
      <div className="px-8 pt-6 pb-4">
        <Link to="/library?tab=sessions" className="text-[13px] text-mute hover:text-ink">← Sessions</Link>
        <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <Kicker>Session report{session.dataset === "sample" ? " · sample" : ""}</Kicker>
            <input defaultValue={session.title} onBlur={(e) => e.target.value.trim() && db.sessions.update(id, { title: e.target.value.trim() })}
              className="mt-1 w-[640px] max-w-full bg-transparent font-display text-[32px] leading-tight outline-none" aria-label="Session title" />
            <p className="mt-1 text-[13.5px] text-mute">{fmtDate(session.createdAt)} · {fmtClock(session.durationS)} · {segments.length} segments{session.status === "recording" && " · interrupted"}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => downloadText(`${name}.txt`, transcriptToText(session.title, segments, false))} disabled={!segments.length}>Original .txt</Button>
            <Button size="sm" onClick={() => downloadText(`${name}-bilingual.txt`, transcriptToText(session.title, segments, true))} disabled={!segments.length}>Bilingual .txt</Button>
            <Button size="sm" variant="primary" onClick={exportMd} disabled={!segments.length}>Report .md</Button>
          </div>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 gap-4 px-5 pb-5">
        <section className="scroll-thin flex min-w-0 flex-1 flex-col overflow-y-auto rounded-[28px] bg-paper shadow-soft">
          <div className="px-8 pt-7 pb-6">
            {sm ? (
              <div className="fade-in">
                <div className="mb-3 flex items-center gap-2"><Kicker>Summary</Kicker><Badge>AI · {summaryRec?.provider}</Badge>
                  <button className="text-[12px] text-faint hover:text-ink" onClick={generate} disabled={gen.busy}>Regenerate</button></div>
                <p className="max-w-3xl text-[16px] leading-relaxed text-ink">{sm.overview}</p>
                <div className="mt-6 grid gap-8 md:grid-cols-3">
                  {([["Main arguments", sm.main_arguments], ["Key concepts", sm.important_concepts], ["Research next", sm.research_topics]] as const).map(([t, xs]) => (
                    <div key={t}>
                      <h3 className="mb-2 font-display text-[17px]">{t}</h3>
                      <ul className="flex flex-col gap-1.5 text-[14px] leading-relaxed text-ink-2">{xs.map((x, i) => <li key={i} className="flex gap-2"><span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-gold" />{x}</li>)}</ul>
                    </div>
                  ))}
                </div>
              </div>
            ) : gen.busy ? (
              <div className="flex flex-col gap-3"><p className="flex items-center gap-2 text-[14px] text-mute"><Spinner /> Writing the summary… the session is already saved.</p><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-2/3" /></div>
            ) : (
              <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-wash px-5 py-4">
                <Button size="sm" variant="primary" onClick={generate} disabled={!segments.length || !llmStatus.ok}>Generate summary</Button>
                <span className="text-[13.5px] text-mute">{gen.error ? `AI unavailable (${gen.error}). Saved — try again later.` : llmStatus.ok ? "Session saved." : "AI is unavailable right now; the session is saved and can be summarised later."}</span>
              </div>
            )}
            {saved.length > 0 && (
              <div className="mt-6 flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[12.5px] text-mute">Saved concepts</span>
                {saved.map((s) => <Link key={s.c.id} to={`/library?concept=${s.c.id}`}><Badge tone="accent">{s.c.keyword}</Badge></Link>)}
              </div>
            )}
          </div>
          <div className="flex items-center border-t border-line-2 px-6 pt-4"><Tabs size="sm" value={mode} onChange={setMode} items={[{ id: "original", label: "Original" }, { id: "translation", label: "Translation" }, { id: "bilingual", label: "Bilingual" }]} /></div>
          {segments.length === 0 && <div className="px-8 pt-4"><Notice>No finalized speech was captured in this session.</Notice></div>}
          <div className="flex min-h-[420px] flex-col"><TranscriptView segments={segments} mode={mode} focusSeg={focusSeg} onFocusDone={() => setFocusSeg(null)} /></div>
        </section>
        <aside className="flex w-[38%] min-w-[340px] flex-col rounded-[28px] bg-paper shadow-soft">
          <AIWorkspace sessionId={id} sessionTitle={session.title} segments={segments} an={an} savedKeys={savedKeys} onCite={onCite} llmReady={llmStatus} />
        </aside>
      </div>
    </div>
  );
}
