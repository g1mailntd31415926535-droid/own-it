// Right-hand AI workspace: Analysis, Keywords, Chat. AI output is always visually separate from the transcript.
import { memo, useState } from "react";
import type { SegmentRec } from "../../db/db";
import type { KeywordSuggestion, Point } from "../../llm/api";
import { Badge, Button, Notice, Skeleton, Spinner, Tabs, fmtClock } from "../../ui/ui";
import { useSaveKeyword } from "../library/SaveKeyword";
import { Chat } from "./Chat";
import type { useAnalysis } from "./useAnalysis";

type Tab = "analysis" | "keywords" | "chat";

export const AIWorkspace = memo(function AIWorkspace({ sessionId, sessionTitle, segments, an, savedKeys, onCite, llmReady }: {
  sessionId: string | null;
  sessionTitle: string;
  segments: SegmentRec[];
  an: ReturnType<typeof useAnalysis>;
  savedKeys: Set<string>;
  onCite: (segId: number) => void;
  llmReady: { ok: boolean; label: string };
}) {
  const [tab, setTab] = useState<Tab>("analysis");
  const nSug = an.suggestions.filter((k) => !savedKeys.has(k.keyword.toLowerCase())).length;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-3 px-6 pt-5 pb-4">
        <Tabs value={tab} onChange={setTab} size="sm" items={[
          { id: "analysis", label: "Analysis" },
          { id: "keywords", label: <>Keywords{nSug ? <span className="ml-1.5 rounded-full bg-gold px-1.5 text-[10.5px] text-white">{nSug}</span> : null}</> },
          { id: "chat", label: "Chat" },
        ]} />
        <span className={`flex items-center gap-1.5 truncate text-[11.5px] ${llmReady.ok ? "text-faint" : "text-warn"}`} title={llmReady.label}>
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${llmReady.ok ? "bg-ok" : "bg-warn"}`} />
          <span className="truncate">{llmReady.label}</span>
        </span>
      </div>
      {tab === "chat" ? (
        <Chat scope={`session:${sessionId ?? "none"}`} segments={segments} onCite={onCite} placeholder="Ask anything, or about this session…" />
      ) : (
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-6 pb-8">
          {tab === "analysis" && <AnalysisTab an={an} segments={segments} onCite={onCite} />}
          {tab === "keywords" && <KeywordsTab an={an} sessionId={sessionId} sessionTitle={sessionTitle} segments={segments} savedKeys={savedKeys} onCite={onCite} />}
        </div>
      )}
    </div>
  );
});

function Cites({ ids, segments, onCite }: { ids: number[]; segments: SegmentRec[]; onCite: (id: number) => void }) {
  const valid = ids.filter((id) => segments.some((s) => s.segId === id)).slice(0, 4);
  if (!valid.length) return null;
  return (
    <span className="ml-1.5 inline-flex gap-1 align-middle">
      {valid.map((id) => {
        const s = segments.find((x) => x.segId === id)!;
        return <button key={id} onClick={() => onCite(id)} className="rounded-md bg-accent-soft px-1.5 font-mono text-[11px] text-accent hover:brightness-95" title={s.text}>{fmtClock(s.start)}</button>;
      })}
    </span>
  );
}

function H({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-2.5 font-display text-[17px]">{children}</h3>;
}

function AnalysisTab({ an, segments, onCite }: { an: ReturnType<typeof useAnalysis>; segments: SegmentRec[]; onCite: (id: number) => void }) {
  const a = an.analysis;
  const section = (title: string, items: Point[]) => items.length > 0 && (
    <section className="mb-7">
      <H>{title}</H>
      <ul className="flex flex-col gap-2.5">
        {items.map((p, i) => <li key={i} className="flex gap-2.5 text-[14.5px] leading-relaxed text-ink"><span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-gold" /><span>{p.text}<Cites ids={p.segment_ids} segments={segments} onCite={onCite} /></span></li>)}
      </ul>
    </section>
  );
  const list = (title: string, items: string[]) => items.length > 0 && (
    <section className="mb-7">
      <H>{title}</H>
      <ul className="flex flex-col gap-2">{items.map((t, i) => <li key={i} className="flex gap-2.5 text-[14.5px] leading-relaxed"><span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-faint" />{t}</li>)}</ul>
    </section>
  );
  return (
    <div>
      <div className="mb-6 flex items-center justify-between gap-3 rounded-2xl bg-wash px-4 py-2.5">
        <p className="text-[12.5px] text-mute">
          {an.running ? "Reading the finalized transcript…" : an.lastRunAt ? `Updated ${new Date(an.lastRunAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "Updates every few minutes from finalized text."}
          {an.nextRunAt && !an.running && <> · next ~{new Date(an.nextRunAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</>}
        </p>
        <Button size="sm" variant="secondary" onClick={an.analyzeNow} disabled={an.running || !segments.length}>{an.running ? <Spinner /> : "Analyze now"}</Button>
      </div>
      {an.error && <div className="mb-5"><Notice tone="warn">AI unavailable: {an.error}. Recording continues; try again later.</Notice></div>}
      {an.running && !a && <div className="flex flex-col gap-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-4" />)}</div>}
      {a ? (
        <div className="fade-in">
          {section("Main arguments", a.main_arguments)}
          {section("Key concepts", a.important_concepts)}
          {list("Worth researching", a.worth_researching)}
          {list("Questions to explore", a.open_questions)}
          <p className="text-[11.5px] text-faint">AI interpretation · {an.provider ?? "AI"} · check it against the transcript.</p>
        </div>
      ) : !an.running && (
        <p className="pt-12 text-center text-[14px] text-mute">Insights appear here as the talk unfolds.</p>
      )}
    </div>
  );
}

function KeywordsTab({ an, sessionId, sessionTitle, segments, savedKeys, onCite }: {
  an: ReturnType<typeof useAnalysis>; sessionId: string | null; sessionTitle: string; segments: SegmentRec[]; savedKeys: Set<string>; onCite: (id: number) => void;
}) {
  const { save, dialog } = useSaveKeyword();
  const [justSaved, setJustSaved] = useState<string[]>([]);
  const doSave = async (k: KeywordSuggestion) => {
    const seg = segments.find((s) => s.segId === k.segment_id);
    const id = await save({
      keyword: k.keyword, category: k.category, description: k.explanation,
      source: { sessionId: sessionId ?? undefined, sessionTitle, segId: k.segment_id ?? undefined, timestamp: seg?.start, context: k.context_quote || seg?.text || "", origin: k.source === "local" ? "local" : "ai" },
    });
    if (id) setJustSaved((x) => [...x, k.keyword.toLowerCase()]);
  };
  const isSaved = (k: string) => savedKeys.has(k.toLowerCase()) || justSaved.includes(k.toLowerCase());
  const row = (k: KeywordSuggestion) => {
    const seg = segments.find((s) => s.segId === k.segment_id);
    const saved = isSaved(k.keyword);
    return (
      <li key={k.keyword} className="group py-4">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-display text-[18px] leading-snug">{k.keyword}</span>
              {k.category && k.source !== "local" && <span className="text-[12px] text-mute">{k.category}</span>}
            </div>
            {k.explanation && <p className="mt-1 text-[14px] leading-relaxed text-ink-2">{k.explanation}</p>}
            {k.context_quote && <p className="mt-2 text-[13px] leading-relaxed text-mute italic">“{k.context_quote}”</p>}
            {seg && <button className="mt-1.5 text-[12px] text-faint hover:text-ink" onClick={() => onCite(seg.segId)}>{sessionTitle} · {fmtClock(seg.start)}</button>}
          </div>
          <div className="flex shrink-0 items-center gap-1 pt-0.5">
            {saved ? <Badge tone="ok">Saved</Badge> : (
              <>
                <Button size="sm" variant="primary" onClick={() => doSave(k)}>Save</Button>
                <button onClick={() => an.dismiss(k.keyword)} aria-label="Dismiss" className="grid h-8 w-8 place-items-center rounded-full text-faint opacity-0 transition group-hover:opacity-100 hover:bg-wash hover:text-ink">✕</button>
              </>
            )}
          </div>
        </div>
      </li>
    );
  };
  const locals = an.local.filter((l) => !an.suggestions.some((s) => s.keyword.toLowerCase() === l.keyword.toLowerCase()));
  return (
    <div>
      {dialog}
      {an.suggestions.length > 0 && <ul className="divide-y divide-line-2">{an.suggestions.map(row)}</ul>}
      {locals.length > 0 && (
        <div className="mt-6">
          <p className="mb-1 text-[12px] text-faint">Detected terms · local heuristic, no AI</p>
          <ul className="divide-y divide-line-2">{locals.map(row)}</ul>
        </div>
      )}
      {!an.suggestions.length && !locals.length && <p className="pt-12 text-center text-[14px] text-mute">Concepts worth studying will appear here.<br /><span className="text-faint">Nothing is saved until you choose.</span></p>}
    </div>
  );
}
