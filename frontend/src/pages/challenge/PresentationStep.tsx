// Closed-book Presentation Mode: a one-line briefing, then only the topic, a large countdown, real microphone
// activity, recording status and Finish. While the learner speaks, examiner notes (an "exam plan") are built in the
// background from finalized speech so the first defense question is ready sooner — nothing is shown on screen.
// When time is up (or the learner finishes), every pending recognition result is flushed before Defense starts.
import { useEffect, useRef, useState } from "react";
import { usePrefs } from "../../app/prefs";
import { db, type ChallengeRec } from "../../db/db";
import { llm } from "../../llm/api";
import type { SpeechApi } from "../../speech/useSpeech";
import { Button, Notice, Spinner, Waveform, fmtClock } from "../../ui/ui";
import { Stage } from "./Stage";
import { useCountdown } from "./useTimer";

const PLAN_EVERY_MS = 45_000;
const PLAN_MIN_NEW_WORDS = 40;

export function PresentationStep({ ch, sp, onDone }: { ch: ChallengeRec; sp: SpeechApi; onDone: (transcript: string, usedS: number) => void }) {
  const { prefs } = usePrefs();
  const [phase, setPhase] = useState<"ready" | "starting" | "speaking" | "finalizing">("ready");
  const [err, setErr] = useState<string | null>(null);
  const finishing = useRef(false);
  const t = useCountdown(ch.presentationPlannedS, { onEnd: () => void finish() });
  const planned = useRef({ words: 0, at: 0, busy: false });

  // warm the examiner model while the learner reads the briefing (no generation, no CPU-heavy work)
  useEffect(() => { void llm.warm(); }, []);

  // background examiner notes from FINALIZED segments only
  const words = sp.transcript.segments.reduce((n, s) => n + s.text.split(/\s+/).length, 0);
  useEffect(() => {
    if (phase !== "speaking") return;
    const p = planned.current;
    if (p.busy || words - p.words < PLAN_MIN_NEW_WORDS || Date.now() - p.at < PLAN_EVERY_MS) return;
    p.busy = true;
    const text = sp.transcript.segments.map((s) => s.text).join(" ");
    void llm.plan({ keyword: ch.keyword, presentation: text, provider: ch.testProvider, key: ch.id }).then(async (r) => {
      if (r.ok && r.data) await db.challenges.update(ch.id, { examPlan: r.data });
      planned.current = { words, at: Date.now(), busy: false };
    });
  }, [words, phase]); // eslint-disable-line react-hooks/exhaustive-deps

  const begin = async () => {
    setErr(null);
    setPhase("starting");
    try {
      await sp.start({ language: prefs.language, translationMode: "off", micId: prefs.micId, termHint: prefs.termHint, draft: prefs.draftEngine, final: prefs.finalEngine });
      planned.current = { words: 0, at: Date.now(), busy: false };
      setPhase("speaking");
      t.start();
    } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
      setErr(e?.message ?? String(e));
      setPhase("ready");
    }
  };

  async function finish() {
    if (finishing.current) return;
    finishing.current = true;
    t.pause();
    setPhase("finalizing");
    const res = await sp.stop(); // resolves only after the final pass flushed every utterance
    onDone(res.segments.map((s) => s.text).join(" ").trim(), Math.round(t.used));
  }

  useEffect(() => () => { if (sp.state !== "idle" && !finishing.current) void sp.stop(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const langName = prefs.language === "vi" ? "Vietnamese" : prefs.language === "en" ? "English" : "English or Vietnamese";
  const minutes = Math.round(ch.presentationPlannedS / 60);

  if (phase === "ready") {
    return (
      <Stage left="Knowledge challenge" right="Presentation">
        <p className="text-[15px] text-mute">Your topic</p>
        <h1 className="mt-2 max-w-3xl text-[34px] leading-tight font-semibold tracking-tight">{ch.keyword}</h1>
        <p className="mt-8 max-w-xl text-[19px] leading-relaxed text-ink-2">
          Explain the selected topic in your own words. When you finish, the AI examiner will ask you follow-up questions.
        </p>
        <p className="mt-3 text-[14px] text-mute">{minutes} minute{minutes === 1 ? "" : "s"} · speak in {langName} · notes and transcript stay hidden</p>
        <Button variant="primary" size="lg" className="mt-10 h-14 px-10 text-[16px]" onClick={begin}>Start presentation</Button>
        {(err || sp.error) && <div className="mt-6 max-w-md"><Notice tone="rec">{err ?? sp.error}</Notice></div>}
      </Stage>
    );
  }
  return (
    <Stage left="Knowledge challenge" right="Presentation">
      <p className="text-[15px] text-mute">Your topic</p>
      <h1 className="mt-2 max-w-3xl text-[34px] leading-tight font-semibold tracking-tight">{ch.keyword}</h1>
      <div className={`mt-8 text-[96px] leading-none font-bold tracking-tight tabular-nums ${t.remaining < 30 && phase === "speaking" ? "text-rec" : "text-ink"}`}>{fmtClock(t.remaining)}</div>
      <div className="mt-8 w-full max-w-[520px]"><Waveform level={sp.level} active={phase === "speaking"} /></div>
      <div className="mt-6 flex h-6 items-center gap-2.5 text-[15px] text-mute">
        {phase === "speaking" && <><span className="h-2.5 w-2.5 rounded-full bg-rec rec-dot" />Recording your explanation</>}
        {phase === "starting" && <><Spinner />Opening the microphone…</>}
        {phase === "finalizing" && <><Spinner />Finalizing your explanation — the examiner is getting ready…</>}
      </div>
      <div className="mt-8">
        {phase === "speaking" && <Button variant="primary" size="lg" className="h-14 px-10 text-[16px]" onClick={() => void finish()}>Finish presentation</Button>}
      </div>
      {(err || sp.error) && <div className="mt-6 max-w-md"><Notice tone="rec">{err ?? sp.error}</Notice></div>}
    </Stage>
  );
}
