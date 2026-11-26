// Module B — Knowledge Mastery challenge: select (reel) -> research -> closed-book presentation -> defense -> evaluation.
import { useLiveQuery } from "dexie-react-hooks";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useNavGuard } from "../../app/guard";
import { usePrefs } from "../../app/prefs";
import { db, uid, type ChallengeRec, type ConceptRec, type ConceptStatus, type EvaluationRec } from "../../db/db";
import { setConceptStatus } from "../../db/repo";
import { decideMastery, eligible, rng, selectConcept, STATUS_LABEL } from "../../domain/concepts";
import { scenarioById, TEST_SCENARIOS } from "../../domain/testScenarios";
import { isReliableEvaluator, llm } from "../../llm/api";
import { useSpeech } from "../../speech/useSpeech";
import { Badge, Button, Empty, Field, Input, Kicker, Notice, Page, PageHeader, Select, Tabs } from "../../ui/ui";
import { StatusBadge } from "../library/LibraryPage";
import { DemoLibraryButton } from "../../app/DemoLibrary";
import { DefenseStep, type QA } from "./DefenseStep";
import { EvaluationView } from "./EvaluationView";
import { PresentationStep } from "./PresentationStep";
import { Reel } from "./Reel";
import { ResearchStep } from "./ResearchStep";

type Mode = "smart" | "random" | "direct";

export default function ChallengePage() {
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const sp = useSpeech();
  const [chId, setChId] = useState<string | null>(null);
  const ch = useLiveQuery(() => (chId ? db.challenges.get(chId) : undefined), [chId]);
  const [presentation, setPresentation] = useState("");
  const [evalState, setEvalState] = useState<{ busy: boolean; error: string | null; ev: EvaluationRec | null }>({ busy: false, error: null, ev: null });
  const unfinished = useLiveQuery(async () => (await db.challenges.where("phase").anyOf("research", "presentation", "defense", "evaluating").reverse().sortBy("createdAt")).filter((c) => c.dataset !== "test" && c.dataset !== "sample"), []) ?? [];

  const active = ch && ch.phase !== "done" && ch.phase !== "abandoned";
  useNavGuard(active ? (ch.phase === "research" ? "Your research notes are saved; you can resume later from Challenge." : "A challenge is in progress. Leaving now ends the current recording.") : null);

  const evaluate = useCallback(async (c: ChallengeRec, pres: string, qa: { question: string; level?: number; answer?: string }[], usedCorrections: boolean) => {
    setEvalState({ busy: true, error: null, ev: null });
    await db.challenges.update(c.id, { phase: "evaluating" });
    const r = await llm.evaluate({ keyword: c.keyword, presentation: pres, qa, provider: c.testProvider });
    if (!r.ok || !r.data) {
      setEvalState({ busy: false, error: r.error ?? "AI unavailable", ev: null });
      return;
    }
    const report = r.data;
    const d = decideMastery(report);
    const rec: EvaluationRec = {
      dataset: c.dataset, challengeId: c.id, conceptId: c.conceptId, keyword: c.keyword, createdAt: Date.now(), provider: r.meta?.provider ?? "",
      model: r.meta?.model ?? "", rubricVersion: report.rubric_version, usedCorrections, overall: report.overall, complete: report.complete,
      report, proposedStatus: d.status,
    };
    rec.id = (await db.evaluations.add(rec)) as number;
    const concept = c.dataset ? undefined : await db.concepts.get(c.conceptId); // test attempts never touch mastery
    if (concept) {
      if (d.complete && isReliableEvaluator(rec.provider) && report.confidence !== "low") {
        await setConceptStatus(c.conceptId, d.status, d.reasons.join("; "), rec.id);
        rec.appliedStatus = d.status;
        await db.evaluations.update(rec.id!, { appliedStatus: d.status });
      } else {
        await db.concepts.update(c.conceptId, { lastPracticedAt: Date.now(), status: concept.status === "new" ? "in_progress" : concept.status });
      }
    }
    await db.challenges.update(c.id, { phase: "done", finishedAt: Date.now() });
    setEvalState({ busy: false, error: null, ev: rec });
  }, []);

  const resume = useCallback(async (c: ChallengeRec) => {
    if (c.phase === "defense") await db.defense.where("challengeId").equals(c.id).delete(); // restart the defense cleanly
    setPresentation(c.presentationCorrected ?? c.presentationTranscript ?? "");
    setEvalState({ busy: false, error: null, ev: null });
    setChId(c.id);
    if (c.phase === "evaluating") {
      const qa = await db.defense.where("challengeId").equals(c.id).sortBy("index");
      void evaluate(c, c.presentationTranscript ?? "", qa.map((q) => ({ question: q.question, level: q.level, answer: q.answer })), false);
    }
  }, [evaluate]);

  // deep link: /challenge?resume=<id> (used by Settings → Testing mode)
  useEffect(() => {
    const id = params.get("resume");
    if (!id) return;
    setParams({}, { replace: true });
    void db.challenges.get(id).then((c) => c && resume(c));
  }, [params, setParams, resume]);

  const startChallenge = async (concept: ConceptRec, mode: Mode, cfg: { research: number; presentation: number; questions: number; answer: number; language: string }) => {
    const id = uid();
    await db.challenges.add({
      id, conceptId: concept.id, keyword: concept.keyword, mode, phase: "research", createdAt: Date.now(), language: cfg.language,
      researchPlannedS: cfg.research * 60, researchUsedS: 0, presentationPlannedS: cfg.presentation * 60, questionCount: cfg.questions,
      answerSeconds: cfg.answer, notes: "", objectives: {}, dataset: concept.dataset,
    });
    setEvalState({ busy: false, error: null, ev: null });
    setChId(id);
  };

  // -------------------------------------------------------------- phases
  if (ch && ch.phase === "research") {
    return (
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between px-8 pt-5">
          <Kicker>Knowledge challenge · {ch.keyword}</Kicker>
          <button className="text-[12.5px] text-faint transition hover:text-rec" onClick={async () => { await db.challenges.update(ch.id, { phase: "abandoned" }); setChId(null); }}>Abandon</button>
        </div>
        <ResearchStep ch={ch} onFinish={(used) => db.challenges.update(ch.id, { phase: "presentation", researchUsedS: used })} />
      </div>
    );
  }
  if (ch && ch.phase === "presentation") {
    return (
      <div className="flex h-full flex-col">
        <PresentationStep ch={ch} sp={sp} onDone={async (text, used) => {
          setPresentation(text);
          await db.challenges.update(ch.id, { phase: "defense", presentationTranscript: text, presentationUsedS: used });
        }} />
      </div>
    );
  }
  if (ch && ch.phase === "defense") {
    return (
      <div className="flex h-full flex-col">
        <DefenseStep ch={ch} presentation={presentation || ch.presentationTranscript || ""} sp={sp}
          samples={ch.dataset === "test" ? (scenarioById(ch.scenario) ?? TEST_SCENARIOS[2]).answers : undefined}
          onComplete={(qa: QA[]) => void evaluate(ch, presentation || ch.presentationTranscript || "", qa.map((q) => ({ question: q.question, level: q.level, answer: q.answer })), false)} />
      </div>
    );
  }
  if (ch && (ch.phase === "evaluating" || ch.phase === "done") && (evalState.busy || evalState.error || evalState.ev)) {
    if (evalState.busy) return (
      <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
        <div className="flex gap-1.5">{[0, 1, 2].map((i) => <span key={i} className="h-2 w-2 animate-bounce rounded-full bg-gold" style={{ animationDelay: `${i * 140}ms` }} />)}</div>
        <p className="font-display text-[24px]">Assessing your understanding…</p>
        <p className="text-[14px] text-mute">Checking every claim against what you actually said.</p>
      </div>
    );
    if (evalState.error) return (
      <Page>
        <div className="mx-auto max-w-lg pt-16">
          <Notice tone="rec">Evaluation failed: {evalState.error}. Everything you said is saved. Retry now, or later from the Challenge page.</Notice>
          <div className="mt-5 flex gap-2"><Button variant="primary" onClick={() => resume(ch)}>Retry evaluation</Button><Button onClick={() => setChId(null)}>Later</Button></div>
        </div>
      </Page>
    );
    const ev = evalState.ev!;
    return (
      <div>
        <div className="mx-auto flex max-w-[860px] justify-between px-8 pt-8">
          <Button variant="ghost" size="sm" onClick={() => (ch.dataset === "test" ? nav("/settings#testing") : setChId(null))}>← {ch.dataset === "test" ? "Back to testing" : "New challenge"}</Button>
          {!ch.dataset && <Link to="/progress"><Button variant="ghost" size="sm">View progress</Button></Link>}
        </div>
        <EvaluationView ev={ev} busy={evalState.busy}
          onApply={ev.dataset ? undefined : async () => {
            await setConceptStatus(ev.conceptId, ev.proposedStatus, "Applied by user after review", ev.id);
            await db.evaluations.update(ev.id!, { appliedStatus: ev.proposedStatus });
            setEvalState((s) => ({ ...s, ev: { ...ev, appliedStatus: ev.proposedStatus } }));
          }}
          onReassess={async (pres, answers) => {
            await db.challenges.update(ch.id, { presentationCorrected: pres });
            const qa = await db.defense.where("challengeId").equals(ch.id).sortBy("index");
            for (let i = 0; i < qa.length; i++) if ((answers[i] ?? "") !== (qa[i].answer ?? "")) await db.defense.update(qa[i].id!, { answerCorrected: answers[i] });
            void evaluate(ch, pres, qa.map((q, i) => ({ question: q.question, level: q.level, answer: answers[i] ?? q.answer })), true);
          }} />
      </div>
    );
  }
  return <Selection initialConcept={params.get("concept")} onStart={startChallenge} unfinished={unfinished} onResume={resume} />;
}

function Selection({ initialConcept, onStart, unfinished, onResume }: {
  initialConcept: string | null;
  onStart: (c: ConceptRec, mode: Mode, cfg: { research: number; presentation: number; questions: number; answer: number; language: string }) => void;
  unfinished: ChallengeRec[];
  onResume: (c: ChallengeRec) => void;
}) {
  const { prefs } = usePrefs();
  const concepts = useLiveQuery(() => db.concepts.toArray(), []) ?? [];
  const [mode, setMode] = useState<Mode>(initialConcept ? "direct" : "smart");
  const [cat, setCat] = useState("");
  const [status, setStatus] = useState<"" | ConceptStatus>("");
  const [includeSample, setIncludeSample] = useState(true);
  const [picked, setPicked] = useState<ConceptRec | null>(null);
  const [rolling, setRolling] = useState(false);
  const [spinKey, setSpinKey] = useState(0);
  const [target, setTarget] = useState<ConceptRec | null>(null);
  const [cfg, setCfg] = useState({ research: prefs.researchMinutes, presentation: prefs.presentationMinutes, questions: prefs.defenseQuestions, answer: prefs.answerSeconds });
  const hasSample = concepts.some((c) => c.dataset === "sample");
  const pool = useMemo(() => eligible(concepts, (c) => (includeSample || c.dataset !== "sample") && (!cat || c.category === cat) && (!status || c.status === status)), [concepts, cat, status, includeSample]);
  const direct = initialConcept ? concepts.find((c) => c.id === initialConcept) : null;
  const chosen = mode === "direct" ? picked ?? direct ?? null : !rolling ? target : null;

  const roll = () => {
    const sel = selectConcept(pool, mode === "random" ? "random" : "smart", rng((Date.now() ^ (Math.random() * 1e9)) >>> 0));
    if (!sel) return;
    setTarget(sel); // decided BEFORE the animation starts
    setRolling(true);
    setSpinKey((k) => k + 1);
  };

  if (!concepts.length) {
    return (
      <Page>
        <PageHeader title="Challenge" />
        <Empty title="Nothing to practise yet" action={<div className="flex gap-2"><DemoLibraryButton variant="primary" /><Link to="/library"><Button>Open the Library</Button></Link></div>}>
          Save concepts while listening or add them in the Library — or load the demo library to try a challenge now.
        </Empty>
      </Page>
    );
  }
  return (
    <Page>
      <PageHeader kicker="Knowledge mastery" title="Challenge" subtitle="Pick a concept. Research it, explain it from memory, then defend it."
        actions={<><DemoLibraryButton size="sm" /><Tabs value={mode} onChange={(m) => { setMode(m); setTarget(null); }} items={[{ id: "smart", label: "Smart" }, { id: "random", label: "Random" }, { id: "direct", label: "Direct" }]} /></>} />

      {unfinished.length > 0 && (
        <div className="mb-8 flex flex-col gap-2">
          {unfinished.slice(0, 3).map((u) => (
            <div key={u.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-paper px-5 py-3.5 shadow-soft">
              <span className="text-[14px]"><span className="text-mute">Continue </span><b className="font-semibold">{u.keyword}</b><span className="text-mute"> · {u.phase === "evaluating" ? "awaiting evaluation" : u.phase}</span></span>
              <div className="flex gap-2">
                <Button size="sm" variant="primary" onClick={() => onResume(u)}>{u.phase === "evaluating" ? "Evaluate now" : "Resume"}</Button>
                <Button size="sm" variant="ghost" onClick={() => db.challenges.update(u.id, { phase: "abandoned" })}>Discard</Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {mode !== "direct" ? (
        <>
          <div className="mb-5 flex flex-wrap items-center gap-2">
            <Select value={cat} onChange={(e) => setCat(e.target.value)} className="w-[190px]"><option value="">All categories</option>{[...new Set(concepts.map((c) => c.category))].sort().map((c) => <option key={c}>{c}</option>)}</Select>
            <Select value={status} onChange={(e) => setStatus(e.target.value as ConceptStatus | "")} className="w-[170px]"><option value="">All statuses</option>{(Object.keys(STATUS_LABEL) as ConceptStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</Select>
            {hasSample && <label className="ml-1 flex items-center gap-2 text-[13px] text-mute"><input type="checkbox" checked={includeSample} onChange={(e) => setIncludeSample(e.target.checked)} className="accent-[var(--color-gold)]" />Include sample concepts</label>}
            <span className="ml-auto text-[13px] text-mute">{pool.length} in the pool</span>
          </div>
          <Reel items={pool.map((p) => p.keyword)} target={target?.keyword ?? null} spinKey={spinKey} disabled={!pool.length} onRoll={roll} onDone={() => setRolling(false)} />
          <p className="mt-4 text-[13px] leading-relaxed text-mute">
            {mode === "smart" ? "Smart mode favours what needs review (weight 5) and new concepts (4), then overdue mastered (3) and recently mastered (1)." : "Random mode gives every eligible concept the same chance."} Rolling again is never penalised.
          </p>
        </>
      ) : (
        <ul className="max-h-[420px] overflow-y-auto rounded-[24px] bg-paper p-2 shadow-soft scroll-thin">
          {eligible(concepts).map((c) => (
            <li key={c.id}>
              <button onClick={() => setPicked(c)} className={`flex w-full items-center justify-between gap-3 rounded-2xl px-4 py-3 text-left transition ${chosen?.id === c.id ? "bg-accent-soft" : "hover:bg-wash"}`}>
                <span className="text-[15px]">{c.keyword}{c.dataset === "sample" && <span className="ml-2 text-[11.5px] text-faint">sample</span>}</span><StatusBadge s={c.status} />
              </button>
            </li>
          ))}
        </ul>
      )}

      {chosen && (
        <div className="mt-8 rounded-[28px] bg-paper px-8 py-7 shadow-soft fade-in">
          <div className="flex flex-wrap items-center justify-between gap-5">
            <div>
              <Kicker>Selected{chosen.dataset === "sample" ? " · sample concept" : ""}</Kicker>
              <div className="mt-1.5 font-display text-[30px] leading-tight">{chosen.keyword}</div>
              <div className="mt-1.5 flex items-center gap-2"><StatusBadge s={chosen.status} />{chosen.description && <span className="text-[13.5px] text-mute">{chosen.description}</span>}</div>
            </div>
            <div className="flex gap-2">
              {mode !== "direct" && <Button onClick={roll}>Roll again</Button>}
              <Button variant="primary" size="lg" onClick={() => onStart(chosen, mode, { ...cfg, language: prefs.language })}>Start research</Button>
            </div>
          </div>
          <div className="mt-7 grid grid-cols-2 gap-4 border-t border-line-2 pt-6 md:grid-cols-4">
            <Field label="Research (min)"><Input type="number" min={1} max={240} value={cfg.research} onChange={(e) => setCfg({ ...cfg, research: Math.max(1, +e.target.value || 1) })} /></Field>
            <Field label="Explanation (min)"><Input type="number" min={1} max={30} value={cfg.presentation} onChange={(e) => setCfg({ ...cfg, presentation: Math.max(1, +e.target.value || 1) })} /></Field>
            <Field label="Defense questions"><Input type="number" min={1} max={6} value={cfg.questions} onChange={(e) => setCfg({ ...cfg, questions: Math.min(6, Math.max(1, +e.target.value || 1)) })} /></Field>
            <Field label="Answer time (s)"><Input type="number" min={30} max={600} step={15} value={cfg.answer} onChange={(e) => setCfg({ ...cfg, answer: Math.max(30, +e.target.value || 120) })} /></Field>
          </div>
        </div>
      )}
      {chosen?.dataset === "sample" && <p className="mt-3 text-[12.5px] text-faint"><Badge tone="sample">sample</Badge> Practising a sample concept keeps the result out of your real progress.</p>}
    </Page>
  );
}
