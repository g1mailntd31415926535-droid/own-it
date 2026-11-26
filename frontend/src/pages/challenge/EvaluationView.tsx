// Evaluation report: knowledge rubric with quoted evidence, issues by type, gaps, corrections, speaking skills
// (separate), mastery decision, and transcript corrections -> reassessment (original text preserved).
import { useLiveQuery } from "dexie-react-hooks";
import { useState } from "react";
import { db, type EvaluationRec } from "../../db/db";
import { saveKeyword } from "../../db/repo";
import { decideMastery, MASTERY_RULES, STATUS_LABEL } from "../../domain/concepts";
import { isReliableEvaluator } from "../../llm/api";
import { Badge, Button, Kicker, Notice, TextArea, fmtDate } from "../../ui/ui";

const CRIT: { key: keyof EvaluationRec["report"]["criteria"]; label: string; w: number }[] = [
  { key: "accuracy", label: "Knowledge accuracy", w: 35 },
  { key: "understanding", label: "Conceptual understanding", w: 30 },
  { key: "application", label: "Application", w: 20 },
  { key: "critical_thinking", label: "Critical thinking", w: 15 },
];
const ISSUE_LABEL = { incorrect: "Incorrect", incomplete: "Incomplete", not_discussed: "Not discussed", unverifiable: "Cannot be verified" } as const;
const LEVELS = ["Recognition", "Understanding", "Application", "Critical thinking", "Creation"];

function H({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-4 font-display text-[22px]">{children}</h2>;
}

export function EvaluationView({ ev, onApply, onReassess, busy }: {
  ev: EvaluationRec;
  onApply?: () => void;
  onReassess?: (presentation: string, answers: string[]) => void;
  busy?: boolean;
}) {
  const r = ev.report;
  const decision = decideMastery(r);
  const ch = useLiveQuery(() => db.challenges.get(ev.challengeId), [ev.challengeId]);
  const qa = useLiveQuery(() => db.defense.where("challengeId").equals(ev.challengeId).sortBy("index"), [ev.challengeId]) ?? [];
  const [editing, setEditing] = useState(false);
  const [pres, setPres] = useState("");
  const [ans, setAns] = useState<string[]>([]);
  const [added, setAdded] = useState<string[]>([]);
  const sample = ev.dataset === "sample";
  const test = ev.dataset === "test";
  const reliable = isReliableEvaluator(ev.provider);

  const list = (title: string, items: string[]) => items.length > 0 && (
    <section className="mt-12">
      <H>{title}</H>
      <ul className="flex flex-col gap-2.5">{items.map((t, i) => <li key={i} className="flex gap-3 text-[15px] leading-relaxed"><span className="mt-[10px] h-1 w-1 shrink-0 rounded-full bg-gold" />{t}</li>)}</ul>
    </section>
  );

  return (
    <div className="mx-auto max-w-[860px] px-8 py-10">
      {sample && <div className="mb-6"><Notice>Sample data — an illustrative example written for the demo, <b>not an AI assessment</b>. Not counted in your progress.</Notice></div>}
      {test && <div className="mb-6"><Notice>Testing mode — a real assessment by {ev.provider} ({ev.model}) of a sample presentation. Kept out of your learning history and mastery.</Notice></div>}
      <Kicker>Evaluation · {fmtDate(ev.createdAt)}</Kicker>
      <h1 className="mt-2 font-display text-[40px] leading-tight">{ev.keyword}</h1>

      <div className="mt-8 grid gap-8 rounded-[28px] bg-paper px-8 py-8 shadow-soft md:grid-cols-[auto_1fr]">
        <div className="md:border-r md:border-line-2 md:pr-10">
          <div className="text-[13px] text-mute">Knowledge score</div>
          <div className="mt-1 font-display text-[84px] leading-none tabular-nums">{r.overall ?? "—"}</div>
          {r.overall == null && <div className="mt-2 max-w-[220px] text-[13px] text-mute">{r.partial ? `Partial ${r.partial.score} over ${Math.round(r.partial.weight_covered * 100)}% of the rubric — not every criterion could be assessed.` : "Not enough evidence to score this attempt."}</div>}
        </div>
        <div className="flex flex-col justify-center gap-3 text-[14.5px] text-ink-2">
          {r.confidence && (
            <div className="flex items-center gap-2">
              <span>Examiner confidence</span>
              <Badge tone={r.confidence === "high" ? "ok" : r.confidence === "low" ? "warn" : "neutral"}>{r.confidence}</Badge>
              {r.confidence === "low" && <span className="text-[12.5px] text-mute">(status not changed automatically)</span>}
            </div>
          )}
          {r.highest_level_demonstrated && <p>Highest level demonstrated <b className="text-ink">{r.highest_level_demonstrated} · {LEVELS[r.highest_level_demonstrated - 1]}</b></p>}
          <div className="flex flex-wrap items-center gap-2">
            <span>Proposed status</span><b className="text-ink">{STATUS_LABEL[ev.proposedStatus]}</b>
            {ev.appliedStatus ? <Badge tone="ok">applied</Badge> : decision.complete && onApply && <Button size="sm" onClick={onApply}>Apply to concept</Button>}
          </div>
          <ul className="text-[13px] text-mute">{decision.reasons.map((x, i) => <li key={i}>{x}</li>)}</ul>
        </div>
      </div>
      {!reliable && !sample && (
        <div className="mt-4"><Notice tone="warn">Assessed by a small local model ({ev.model}). Local models can be factually wrong{test ? "" : ", so the concept status was not changed automatically"}. Read the feedback critically, or reassess with Gemini.</Notice></div>
      )}

      <section className="mt-12">
        <H>Knowledge rubric</H>
        <div className="flex flex-col">
          {CRIT.map((k) => {
            const c = r.criteria[k.key];
            const scored = c.status === "assessed" && c.score != null;
            return (
              <div key={k.key} className="border-t border-line-2 py-5">
                <div className="flex items-baseline justify-between gap-4">
                  <div className="text-[15.5px] font-medium">{k.label} <span className="ml-1 text-[12px] font-normal text-faint">{k.w}%</span></div>
                  {scored ? <div className="font-display text-[26px] tabular-nums">{c.score}</div> : <Badge tone="warn">{c.status === "unverified" ? "Unverified" : "Not assessed"}</Badge>}
                </div>
                {scored && <div className="mt-2 h-1 overflow-hidden rounded-full bg-wash"><div className="h-full rounded-full bg-gold" style={{ width: `${c.score}%` }} /></div>}
                {c.comment && <p className="mt-3 text-[14.5px] leading-relaxed text-ink-2">{c.comment}</p>}
                {c.evidence.map((q, i) => <p key={i} className="mt-2 border-l-2 border-gold/50 pl-3 text-[13.5px] text-mute italic">“{q}”</p>)}
              </div>
            );
          })}
        </div>
      </section>

      {list("What you demonstrated", r.demonstrated_understanding)}

      {r.issues.length > 0 && (
        <section className="mt-12">
          <H>Issues found</H>
          <ul className="flex flex-col gap-6">
            {r.issues.map((i, k) => (
              <li key={k} className="text-[15px] leading-relaxed">
                <div className="flex items-center gap-2"><Badge tone={i.type === "incorrect" ? "rec" : i.type === "incomplete" ? "warn" : "neutral"}>{ISSUE_LABEL[i.type]}</Badge>{i.serious && <Badge tone="rec">serious</Badge>}</div>
                {i.quote && <p className="mt-2 border-l-2 border-rec/40 pl-3 text-[14px] text-mute italic">You said: “{i.quote}”</p>}
                <p className="mt-2 text-ink-2">{i.explanation}</p>
                {i.correction && <p className="mt-2 rounded-2xl bg-[#e9f2ec] px-4 py-2.5 text-[14.5px] text-[#1f4f34]"><b className="font-semibold">Correction · </b>{i.correction}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {list("Knowledge gaps", r.knowledge_gaps)}
      {list("Corrected explanations", r.corrected_explanations)}
      {r.next_topics.length > 0 && (
        <section className="mt-12">
          <H>Research next</H>
          <ul className="flex flex-col divide-y divide-line-2">
            {r.next_topics.map((t) => (
              <li key={t} className="flex items-center justify-between gap-3 py-2.5 text-[15px]">
                {t}
                {sample || test ? null : added.includes(t) ? <Badge tone="ok">Added</Badge> : (
                  <Button size="sm" variant="ghost" onClick={async () => { await saveKeyword({ keyword: t, category: "Follow-up", source: { context: `Suggested after the “${ev.keyword}” challenge`, origin: "ai" } }); setAdded((a) => [...a, t]); }}>Add to library</Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {list("Recommended actions", r.improvement_actions)}

      <section className="mt-12 rounded-[24px] bg-wash px-7 py-6">
        <Kicker>Speaking skills · separate from the knowledge score</Kicker>
        <dl className="mt-3 grid gap-2 text-[14.5px] text-ink-2">
          {r.speaking.structure && <div><dt className="inline font-medium text-ink">Structure · </dt><dd className="inline">{r.speaking.structure}</dd></div>}
          {r.speaking.clarity && <div><dt className="inline font-medium text-ink">Clarity · </dt><dd className="inline">{r.speaking.clarity}</dd></div>}
          {r.speaking.fluency && <div><dt className="inline font-medium text-ink">Fluency · </dt><dd className="inline">{r.speaking.fluency}</dd></div>}
        </dl>
      </section>

      <section className="mt-12">
        <div className="mb-4 flex items-center justify-between">
          <H>What was assessed</H>
          {onReassess && !editing && !sample && <Button size="sm" onClick={() => { setPres(ch?.presentationCorrected ?? ch?.presentationTranscript ?? ""); setAns(qa.map((q) => q.answerCorrected ?? q.answer ?? "")); setEditing(true); }}>Correct transcription errors</Button>}
        </div>
        {editing ? (
          <div className="flex flex-col gap-4">
            <Notice>Fix only genuine speech-recognition mistakes. The original recognised text is kept as a separate version.</Notice>
            <label className="flex flex-col gap-1.5 text-[13px] text-mute">Your explanation<TextArea rows={7} value={pres} onChange={(e) => setPres(e.target.value)} /></label>
            {qa.map((q, i) => (
              <label key={q.id} className="flex flex-col gap-1.5 text-[13px] text-mute">Q{i + 1}: {q.question}<TextArea rows={3} value={ans[i] ?? ""} onChange={(e) => setAns((a) => a.map((x, j) => (j === i ? e.target.value : x)))} /></label>
            ))}
            <div className="flex gap-2">
              <Button variant="primary" disabled={busy} onClick={() => { onReassess?.(pres, ans); setEditing(false); }}>{busy ? "Reassessing…" : "Save corrections and reassess"}</Button>
              <Button variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-6 text-[15px] leading-relaxed text-ink-2">
            <div><Kicker className="mb-1.5">Your explanation{ev.usedCorrections && " · corrected"}</Kicker><p>{(ev.usedCorrections ? ch?.presentationCorrected : ch?.presentationTranscript) || <i className="text-faint">No speech captured.</i>}</p></div>
            {qa.map((q, i) => (
              <div key={q.id}>
                <Kicker className="mb-1.5">Question {i + 1} · level {q.level} · {q.focus.replace(/_/g, " ")}{q.objective ? ` · tests: ${q.objective}` : ""}</Kicker>
                <p className="font-display text-[18px] text-ink">{q.question}</p>
                {q.answerSource?.startsWith("sample") && (
                  <div className="mt-1.5"><Badge tone="sample">{q.answerSource.startsWith("sample-ai") ? "AI-generated" : "Predefined"} test input · {q.answerSource.split(":")[1]}</Badge></div>
                )}
                <p className="mt-1.5">{(ev.usedCorrections ? q.answerCorrected ?? q.answer : q.answer) || <i className="text-faint">No answer captured.</i>}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      <p className="mt-14 border-t border-line-2 pt-6 text-[12.5px] leading-relaxed text-faint">
        {sample ? "Sample data" : `Assessed by ${ev.provider} · ${ev.model}`} · {ev.rubricVersion}. The rubric (accuracy 35%, understanding 30%, application 20%, critical thinking 15%) and the
        mastery thresholds (overall ≥ {MASTERY_RULES.overall}, accuracy ≥ {MASTERY_RULES.accuracy}, application ≥ {MASTERY_RULES.application}, no serious misconception)
        are this app's heuristics, not a scientifically validated measurement. Evidence that could not be matched to your words was removed ({r.unmatched_evidence_removed}).
      </p>
    </div>
  );
}
