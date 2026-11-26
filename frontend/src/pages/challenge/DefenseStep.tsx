// Knowledge Defense: N adaptive questions. Each question is shown as text AND spoken (browser TTS).
// Microphone gating: no recognition session exists while the examiner speaks; during a replay the explicit gate
// drops all microphone frames. The answer timer starts only after the question has been spoken.
import { useCallback, useEffect, useRef, useState } from "react";
import { usePrefs } from "../../app/prefs";
import { db, type ChallengeRec } from "../../db/db";
import { llm, type SampleQuality } from "../../llm/api";
import type { SpeechApi } from "../../speech/useSpeech";
import { speak, stopSpeaking, voiceOpts } from "../../speech/tts";
import { Button, Notice, Spinner, TextArea, Waveform, fmtClock } from "../../ui/ui";
import { Stage } from "./Stage";

export interface QA { question: string; level: number; focus: string; referencedClaim: string; answer: string; provider?: string; model?: string; objective?: string; genSeconds?: number; answerSource?: string;
  target?: string; verdict?: string; demonstrated?: string; misconception?: string }

type Phase = "generating" | "speaking" | "tts_failed" | "mic_failed" | "starting_mic" | "answering" | "finalizing" | "gen_failed";

export function DefenseStep({ ch, presentation, sp, onComplete, samples }: { ch: ChallengeRec; presentation: string; sp: SpeechApi; onComplete: (qa: QA[]) => void; samples?: Record<SampleQuality, string[]> }) {
  const { prefs } = usePrefs();
  const [adapt, setAdapt] = useState(false);
  const [sampleBusy, setSampleBusy] = useState<SampleQuality | null>(null);
  const [qa, setQa] = useState<QA[]>([]);
  const [current, setCurrent] = useState<Omit<QA, "answer"> | null>(null);
  const [phase, setPhase] = useState<Phase>("generating");
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [now, setNow] = useState(Date.now());
  const endsAt = useRef<number | null>(null);
  const pausedLeft = useRef<number | null>(null);
  const finishingRef = useRef(false);
  const qaRef = useRef<QA[]>([]);
  qaRef.current = qa;
  const index = qa.length;

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, []);

  const genFor = useRef(-1); // guards against double generation (React StrictMode re-runs effects in dev)
  const generate = useCallback(async () => {
    if (genFor.current === qaRef.current.length && phase !== "gen_failed") return;
    genFor.current = qaRef.current.length;
    setPhase("generating");
    setError(null);
    // defense state: each earlier question carries what it tested and the examiner's reading of its answer
    const prev = qaRef.current.map((x) => ({ question: x.question, level: x.level, answer: x.answer, objective: x.objective, target: x.target,
      verdict: x.verdict, demonstrated: x.demonstrated, misconception: x.misconception }));
    const t0 = performance.now();
    const latest = await db.challenges.get(ch.id); // pick up the exam plan built in the background during the presentation
    const needPlan = prev.length === 0 && ch.questionCount > 1 && !latest?.examPlan;
    const r = await llm.defenseQuestion({ keyword: ch.keyword, presentation, qa: prev, index: prev.length, total: ch.questionCount, provider: ch.testProvider,
      plan: latest?.examPlan ?? undefined, build_plan: needPlan });
    if (!r.ok || !r.data) {
      setError(r.error ?? "AI unavailable");
      setPhase("gen_failed");
      return;
    }
    const builtPlan = r.meta?.plan; // a fast cloud provider builds the plan before Q1
    if (builtPlan) await db.challenges.update(ch.id, { examPlan: builtPlan });
    if (prev.length > 0) {
      // record the examiner's reading of the previous answer on that answer (carried into later questions)
      const assess = { verdict: r.data.previous_answer, demonstrated: r.data.answer_shows || undefined, misconception: r.data.answer_error || undefined };
      const lastIdx = prev.length - 1;
      qaRef.current = qaRef.current.map((x, i) => (i === lastIdx ? { ...x, ...assess } : x));
      setQa(qaRef.current);
      const prevRec = await db.defense.where("[challengeId+index]").equals([ch.id, lastIdx]).first();
      if (prevRec?.id) await db.defense.update(prevRec.id, assess);
    }
    const q = { question: r.data.question, level: r.data.level, focus: r.data.focus, referencedClaim: r.data.referenced_claim, provider: r.meta?.provider, model: r.meta?.model,
      objective: r.data.objective, target: r.meta?.assigned_objective ?? undefined, genSeconds: Math.round((performance.now() - t0) / 100) / 10 };
    await db.defense.add({ challengeId: ch.id, index: prev.length, question: q.question, level: q.level, focus: q.focus, referencedClaim: q.referencedClaim, askedAt: Date.now(),
      provider: q.provider, model: q.model, objective: q.objective, previousAnswer: r.data.previous_answer, target: q.target, buildsOn: r.data.builds_on || undefined });
    setCurrent(q);
    finishingRef.current = false; // new question: not answered yet
    void ask(q.question);
    // No examiner notes yet (testing mode skips the presentation, or the background plan never ran): build them while
    // the learner listens and answers, so the next questions get distinct, deliberately assigned objectives.
    if (needPlan && !builtPlan) {
      void llm.plan({ keyword: ch.keyword, presentation, provider: ch.testProvider, key: ch.id }).then((p) => {
        if (p.ok && p.data) void db.challenges.update(ch.id, { examPlan: p.data });
      });
    }
  }, [ch, presentation]); // eslint-disable-line react-hooks/exhaustive-deps

  const startAnswer = async () => {
    setPhase("starting_mic");
    try {
      sp.setGate(true);
      await sp.start({ language: prefs.language, translationMode: "off", micId: prefs.micId, termHint: prefs.termHint, draft: prefs.draftEngine, final: prefs.finalEngine });
      endsAt.current = Date.now() + ch.answerSeconds * 1000; // timer starts after the examiner finished speaking
      finishingRef.current = false;
      setPhase("answering");
    } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
      setError(e?.message ?? String(e));
      setPhase("mic_failed"); // offer: retry microphone, or type the answer
    }
  };

  const ask = async (text: string) => {
    setPhase("speaking");
    sp.setGate(false);
    try {
      await speak(text, voiceOpts(prefs));
      if (!finishingRef.current) await startAnswer(); // skip if already answered (e.g. sample answer during TTS)
    } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
      setError(e?.message ?? "Text-to-speech failed");
      setPhase("tts_failed");
    }
  };

  const replay = async () => {
    if (!current) return;
    if (phase === "answering" && endsAt.current) {
      pausedLeft.current = endsAt.current - Date.now();
      endsAt.current = null;
      sp.setGate(false); // explicit gate: drop microphone frames while the examiner's voice plays
      setPhase("speaking");
      try {
        await speak(current.question, voiceOpts(prefs));
      } catch {
        /* text stays visible */
      }
      sp.setGate(true);
      endsAt.current = Date.now() + (pausedLeft.current ?? 0);
      setPhase("answering");
    } else {
      void ask(current.question);
    }
  };

  /** Ends the answer. `override` (Testing Mode only) replaces the spoken answer with a predefined sample text. */
  const finishAnswer = useCallback(async (override?: string, source?: string) => {
    if (finishingRef.current || !current) return;
    finishingRef.current = true;
    endsAt.current = null;
    stopSpeaking();
    setPhase("finalizing");
    const res = await sp.stop();
    const answer = override ?? res.segments.map((s) => s.text).join(" ").trim();
    const answerSource = source ?? (override != null ? "typed" : "speech");
    const done: QA = { ...current, answer, answerSource };
    const rec = await db.defense.where("[challengeId+index]").equals([ch.id, qaRef.current.length]).first();
    if (rec?.id) await db.defense.update(rec.id, { answer, answeredAt: Date.now(), answerSource });
    const next = [...qaRef.current, done];
    setQa(next);
    setCurrent(null);
    if (next.length >= ch.questionCount) onComplete(next);
  }, [current, sp, ch, onComplete]);

  // start/continue the question loop
  useEffect(() => {
    if (!current && qa.length < ch.questionCount && phase !== "gen_failed") void generate();
  }, [qa.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // answer time-out
  const left = phase === "answering" && endsAt.current ? Math.max(0, (endsAt.current - now) / 1000) : phase === "speaking" && pausedLeft.current ? pausedLeft.current / 1000 : ch.answerSeconds;
  useEffect(() => {
    if (phase === "answering" && endsAt.current && now >= endsAt.current) void finishAnswer();
  }, [now, phase, finishAnswer]);

  useEffect(() => () => {
    stopSpeaking();
    sp.setGate(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const canInsert = !!samples && !!current && (phase === "answering" || phase === "tts_failed" || phase === "mic_failed" || phase === "speaking");
  const insertSample = async (quality: SampleQuality) => {
    if (!samples || !current) return;
    let text = samples[quality][index % samples[quality].length];
    let source = `sample:${quality}`;
    if (adapt) {
      setSampleBusy(quality);
      const r = await llm.sampleAnswer({ keyword: ch.keyword, question: current.question, quality, presentation, provider: ch.testProvider, hint: text });
      setSampleBusy(null);
      if (r.ok && r.data?.answer) { text = r.data.answer; source = `sample-ai:${quality}`; }
      else setError(`Could not generate an adapted test answer (${r.error ?? "unavailable"}); used the predefined one.`);
    }
    void finishAnswer(text, source);
  };
  return (
    <Stage left={ch.dataset === "test" ? "Testing mode · Knowledge defense" : "Knowledge defense"} right={`Question ${Math.min(index + 1, ch.questionCount)} of ${ch.questionCount}`}
      footer={ch.dataset === "test" ? <>Test attempt — kept out of your learning history.{current?.provider ? ` Question by ${current.provider} · ${current.model} in ${current.genSeconds}s.` : ""}{current?.objective ? ` Objective: ${current.objective}.` : ""}</> : "Answers are assessed on knowledge, not on accent or fluency."}>
      <div className="flex min-h-[220px] max-w-3xl flex-col items-center justify-center">
        {phase === "generating" ? (
          <div className="flex flex-col items-center gap-4 fade-in">
            <div className="flex gap-1.5">{[0, 1, 2].map((i) => <span key={i} className="h-2 w-2 animate-bounce rounded-full bg-gold" style={{ animationDelay: `${i * 140}ms` }} />)}</div>
            <p className="font-display text-[24px] text-ink-2">{index ? "Considering your answer…" : "Preparing your first question…"}</p>
            <p className="text-[14px] text-mute">The examiner is reading your explanation{index ? " and your previous answer" : ""}.</p>
          </div>
        ) : current ? (
          <p className="font-display text-[34px] leading-[1.25] font-medium fade-in">{current.question}</p>
        ) : null}
      </div>
      <div className="mt-6 w-full max-w-[460px]"><Waveform level={sp.level} active={phase === "answering"} height={56} /></div>
      <div className="mt-4 flex h-8 items-center gap-3 text-[15px] text-mute">
        {phase === "speaking" && <><span className="h-2.5 w-2.5 rounded-full bg-gold rec-dot" />Examiner speaking · microphone muted</>}
        {phase === "starting_mic" && <><Spinner />Opening the microphone…</>}
        {phase === "answering" && <><span className="h-2.5 w-2.5 rounded-full bg-rec rec-dot" />Your answer<span className={`ml-1 font-mono text-[20px] font-semibold tabular-nums ${left < 20 ? "text-rec" : "text-ink"}`}>{fmtClock(left)}</span></>}
        {phase === "finalizing" && <><Spinner />Finalizing your answer…</>}
      </div>
      <div className="mt-7 flex flex-wrap justify-center gap-3">
        {current && (phase === "answering" || phase === "tts_failed") && <Button size="lg" onClick={replay}>Replay question</Button>}
        {phase === "answering" && <Button size="lg" variant="primary" onClick={() => void finishAnswer()}>I've answered</Button>}
        {phase === "tts_failed" && <Button size="lg" variant="primary" onClick={startAnswer}>Answer without audio</Button>}
        {phase === "gen_failed" && <Button size="lg" variant="primary" onClick={() => void generate()}>Retry</Button>}
        {phase === "gen_failed" && qa.length > 0 && <Button size="lg" onClick={() => onComplete(qaRef.current)}>Evaluate with {qa.length} answer{qa.length === 1 ? "" : "s"}</Button>}
        {phase === "mic_failed" && <Button size="lg" variant="primary" onClick={startAnswer}>Retry microphone</Button>}
      </div>
      {canInsert && (
        <div className="mt-6 flex flex-col items-center gap-2 rounded-2xl bg-wash/70 px-5 py-3">
          <div className="flex flex-wrap items-center justify-center gap-2 text-[13px] text-mute">
            <span>Insert test answer:</span>
            {(["correct", "incomplete", "incorrect"] as const).map((q) => (
              <Button key={q} size="sm" variant="subtle" disabled={!!sampleBusy} onClick={() => void insertSample(q)}>
                {sampleBusy === q ? <Spinner /> : q[0].toUpperCase() + q.slice(1)}
              </Button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-[12.5px] text-mute">
            <input type="checkbox" checked={adapt} onChange={(e) => setAdapt(e.target.checked)} className="accent-[var(--color-accent)]" />
            Adapt to this question (AI-generated test input, labelled in the report)
          </label>
        </div>
      )}
      {phase === "mic_failed" && current && (
        <div className="mt-6 w-full max-w-xl text-left">
          <TextArea rows={4} value={typed} placeholder="Or type your answer here…" onChange={(e) => setTyped(e.target.value)} className="w-full" />
          <div className="mt-2 flex justify-end"><Button variant="primary" disabled={!typed.trim()} onClick={() => { const t = typed.trim(); setTyped(""); void finishAnswer(t); }}>Submit typed answer</Button></div>
        </div>
      )}
      {error && (
        <div className="mt-6 max-w-lg">
          <Notice tone={phase === "gen_failed" ? "rec" : "warn"}>
            {phase === "gen_failed" ? <>Could not generate the next question: {error} Your explanation is saved; retry when the AI is available.</> : phase === "mic_failed" ? <>{error} You can retry the microphone or type your answer.</> : <>{error} The question stays on screen — replay the audio or answer without it.</>}
          </Notice>
        </div>
      )}
    </Stage>
  );
}
