// Research Mode: deliberately minimal: the topic, a countdown, optional notes and one "Ready to present" action.
// Source context and suggested objectives are collapsed by default. Research itself happens wherever the learner likes.
import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useRef, useState } from "react";
import { db, type ChallengeRec } from "../../db/db";
import { Button, Kicker, Notice, fmtClock } from "../../ui/ui";
import { useCountdown } from "./useTimer";

export const OBJECTIVES = [
  { id: "definition", label: "Definition", hint: "What is it, in one sentence?" },
  { id: "mechanism", label: "Mechanism", hint: "How does it actually work?" },
  { id: "applications", label: "Applications", hint: "Where is it used in the real world?" },
  { id: "limits", label: "Limits & trade-offs", hint: "When does it fail, and what does it cost?" },
];

const Chevron = () => <span className="mr-2 inline-block text-faint transition group-open:rotate-90">›</span>;

export function ResearchStep({ ch, onFinish }: { ch: ChallengeRec; onFinish: (usedS: number) => void }) {
  const t = useCountdown(ch.researchPlannedS, { autostart: true, usedS: ch.researchUsedS });
  const [notes, setNotes] = useState(ch.notes);
  const [saved, setSaved] = useState(true);
  const sources = useLiveQuery(() => db.conceptSources.where("conceptId").equals(ch.conceptId).toArray(), [ch.conceptId]) ?? [];
  const concept = useLiveQuery(() => db.concepts.get(ch.conceptId), [ch.conceptId]);
  const ended = t.remaining <= 0;

  // autosave notes (debounced) and the used research time
  const saveTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    setSaved(false);
    clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(async () => {
      await db.challenges.update(ch.id, { notes, researchUsedS: Math.round(t.used) });
      setSaved(true);
    }, 600);
  }, [notes]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const id = setInterval(() => db.challenges.update(ch.id, { researchUsedS: Math.round(t.used) }), 10000);
    return () => clearInterval(id);
  });

  const toggleObj = (id: string) => db.challenges.update(ch.id, { objectives: { ...ch.objectives, [id]: !ch.objectives[id] } });
  const finish = async () => {
    await db.challenges.update(ch.id, { notes, researchUsedS: Math.round(t.used) });
    onFinish(Math.round(t.used));
  };
  const words = notes.trim() ? notes.trim().split(/\s+/).length : 0;
  const done = OBJECTIVES.filter((o) => ch.objectives[o.id]).length;

  return (
    <div className="scroll-thin flex min-h-0 flex-1 justify-center overflow-y-auto p-5">
      <div className="flex w-full max-w-[880px] flex-col gap-5">
        {/* topic + countdown */}
        <header className="flex flex-wrap items-center gap-x-8 gap-y-5 rounded-[28px] bg-paper px-9 py-7 shadow-soft">
          {/* basis keeps the title from shrinking under the timer: in a narrow window the timer wraps below it */}
          <div className="min-w-0 flex-1 basis-64">
            <Kicker>Research</Kicker>
            <h1 className="mt-1.5 font-display text-[36px] leading-[1.1] font-medium [overflow-wrap:anywhere]">{ch.keyword}</h1>
          </div>
          <div className="text-right">
            <div className={`font-display text-[56px] leading-none tabular-nums ${t.remaining < 60 && !ended ? "text-rec" : ""}`}>{fmtClock(t.remaining)}</div>
            <div className="mt-2 flex items-center justify-end gap-3 text-[12.5px] text-mute">
              <span>{ended ? "Time is up" : t.running ? "remaining" : "paused"}</span>
              {!ended && <button className="font-medium text-ink-2 underline-offset-4 hover:underline" onClick={t.running ? t.pause : t.start}>{t.running ? "Pause" : "Resume"}</button>}
            </div>
          </div>
          <div className="h-1 w-full overflow-hidden rounded-full bg-wash">
            <div className="h-full rounded-full bg-gold transition-all duration-1000" style={{ width: `${Math.min(100, (t.used / t.planned) * 100)}%` }} />
          </div>
        </header>

        {ended && <Notice tone="warn">Research time is up. Explain what you know now.</Notice>}

        {/* optional notes */}
        <section className="flex min-h-[340px] flex-1 flex-col rounded-[28px] bg-paper shadow-soft">
          <div className="flex items-center justify-between px-9 pt-6">
            <Kicker>Notes · optional</Kicker>
            <span className="text-[12px] text-faint">{words} words · {saved ? "saved" : "saving…"} · hidden while you present</span>
          </div>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} spellCheck
            placeholder="Research anywhere you like: articles, videos, books, other AI tools. Jot down anything that helps you explain it in your own words."
            className="scroll-thin min-h-0 w-full flex-1 resize-none bg-transparent px-9 pt-3 pb-8 text-[16px] leading-[1.8] text-ink outline-none placeholder:text-faint" />
        </section>

        {/* collapsed context */}
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <details className="group rounded-2xl bg-paper px-6 py-4 shadow-soft">
            <summary className="cursor-pointer list-none text-[13.5px] font-medium text-ink-2"><Chevron />Where you heard it{sources.length ? ` (${sources.length})` : ""}</summary>
            <div className="mt-3">
              {concept?.description && <p className="mb-3 text-[13.5px] leading-relaxed text-ink-2">{concept.description}</p>}
              {sources.length === 0 && !concept?.description && <p className="text-[13px] text-mute">No recorded context for this topic.</p>}
              {sources.slice(0, 3).map((s) => (
                <figure key={s.id} className="mb-3">
                  <blockquote className="border-l-2 border-gold/60 pl-3 text-[13.5px] leading-relaxed text-ink-2 italic">“{s.context}”</blockquote>
                  <figcaption className="mt-1 pl-3 text-[12px] text-faint">{s.sessionTitle ?? "Added manually"}{s.timestamp != null ? ` · ${fmtClock(s.timestamp)}` : ""}</figcaption>
                </figure>
              ))}
            </div>
          </details>
          <details className="group rounded-2xl bg-paper px-6 py-4 shadow-soft">
            <summary className="cursor-pointer list-none text-[13.5px] font-medium text-ink-2"><Chevron />Suggested objectives <span className="text-faint">· {done}/{OBJECTIVES.length}</span></summary>
            <ul className="mt-2 flex flex-col">
              {OBJECTIVES.map((o) => {
                const on = !!ch.objectives[o.id];
                return (
                  <li key={o.id}>
                    <button onClick={() => toggleObj(o.id)} className="flex w-full items-start gap-3 rounded-xl px-1 py-1.5 text-left transition hover:bg-wash">
                      <span className={`mt-0.5 grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border transition ${on ? "border-gold bg-gold text-white" : "border-[#cfc7bb]"}`}>
                        {on && <svg width="9" height="9" viewBox="0 0 10 10"><path d="M2 5.2 4.1 7.3 8 3" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>}
                      </span>
                      <span className="text-[13.5px]"><span className={on ? "text-mute line-through decoration-faint" : "text-ink"}>{o.label}</span> <span className="text-mute">· {o.hint}</span></span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </details>
        </div>

        <div className="flex flex-col items-center gap-2 pb-4">
          <Button variant="primary" size="lg" className="min-w-[260px]" onClick={finish}>Ready to present</Button>
          <p className="text-[12.5px] text-mute">Next: {Math.round(ch.presentationPlannedS / 60)} min closed-book explanation · {ch.questionCount} follow-up question{ch.questionCount === 1 ? "" : "s"}</p>
        </div>
      </div>
    </div>
  );
}
