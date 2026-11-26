import { useLiveQuery } from "dexie-react-hooks";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { db, type EvaluationRec } from "../../db/db";
import { setConceptStatus } from "../../db/repo";
import { knowledgeDebt } from "../../domain/concepts";
import { Badge, Button, Empty, Page, PageHeader, Tabs, fmtDate } from "../../ui/ui";
import { EvaluationView } from "../challenge/EvaluationView";
import { StatusBadge } from "../library/LibraryPage";
import { DemoLibraryButton } from "../../app/DemoLibrary";

const words = (s: string) => new Set(s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 3));
function similar(a: string, b: string) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return false;
  let n = 0;
  A.forEach((w) => B.has(w) && n++);
  return n / Math.min(A.size, B.size) >= 0.5;
}

function Trend({ values }: { values: (number | null)[] }) {
  const pts = values.map((v, i) => [i, v] as const).filter((p) => p[1] != null) as [number, number][];
  if (pts.length < 2) return null;
  const w = 132, h = 34, n = Math.max(1, values.length - 1);
  const x = (i: number) => 4 + (i / n) * (w - 8);
  const y = (v: number) => h - 3 - (v / 100) * (h - 6);
  const d = pts.map(([i, v], k) => `${k ? "L" : "M"}${x(i)},${y(v)}`).join(" ");
  return (
    <svg width={w} height={h} className="overflow-visible" aria-label="Score trend">
      <line x1="0" x2={w} y1={y(80)} y2={y(80)} stroke="var(--color-line)" strokeDasharray="2 3" />
      <path d={d} fill="none" stroke="var(--color-gold)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      {pts.map(([i, v]) => <circle key={i} cx={x(i)} cy={y(v)} r="2.6" fill="var(--color-paper)" stroke="var(--color-gold)" strokeWidth="1.6" />)}
    </svg>
  );
}

export default function ProgressPage() {
  const [params, setParams] = useSearchParams();
  const evId = params.get("evaluation");
  const [view, setView] = useState<"real" | "sample">("real");
  const conceptsAll = useLiveQuery(() => db.concepts.toArray(), []);
  const evalsAll = useLiveQuery(() => db.evaluations.orderBy("createdAt").toArray(), []) ?? [];
  const historyAll = useLiveQuery(() => db.masteryHistory.orderBy("at").reverse().limit(60).toArray(), []) ?? [];
  const hasSample = (conceptsAll ?? []).some((c) => c.dataset === "sample");
  const v = hasSample ? view : "real";
  const inView = (x: { dataset?: string }) => (v === "real" ? !x.dataset : x.dataset === "sample"); // test attempts never shown here
  const concepts = (conceptsAll ?? []).filter(inView);
  const evals = evalsAll.filter(inView);
  const history = historyAll.filter(inView).slice(0, 20);
  const d = knowledgeDebt(concepts);
  const byConcept = useMemo(() => {
    const m = new Map<string, EvaluationRec[]>();
    for (const e of evals) m.set(e.conceptId, [...(m.get(e.conceptId) ?? []), e]);
    return m;
  }, [evals]);
  const selected = evId ? evalsAll.find((e) => String(e.id) === evId) : null;

  if (selected) {
    return (
      <div>
        <div className="mx-auto max-w-[860px] px-8 pt-8"><Button variant="ghost" size="sm" onClick={() => setParams({})}>← Progress</Button></div>
        <EvaluationView ev={selected} onApply={selected.appliedStatus || selected.dataset ? undefined : async () => {
          await setConceptStatus(selected.conceptId, selected.proposedStatus, "Applied by user after review", selected.id);
          await db.evaluations.update(selected.id!, { appliedStatus: selected.proposedStatus });
        }} />
      </div>
    );
  }
  if (conceptsAll === undefined) return null;

  return (
    <Page>
      <PageHeader kicker="Learning progress" title="Progress" subtitle="How your understanding changes — not a leaderboard."
        actions={hasSample ? <Tabs value={view} onChange={setView} items={[{ id: "real", label: "My progress" }, { id: "sample", label: "Demo data" }]} /> : <DemoLibraryButton size="sm" />} />
      {v === "sample" && <div className="-mt-3 mb-6 text-[13px] text-mute">Showing the demo dataset. These records are illustrative examples, not real AI assessments, and never mix with your progress.</div>}

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {([["Active concepts", d.active, ""], ["Mastered", d.mastered, ""], ["Knowledge debt", d.debt, "active − mastered"], ["Mastery rate", `${Math.round(d.masteryRate * 100)}%`, ""]] as const).map(([l, val, hint]) => (
          <div key={l} className="rounded-[24px] bg-paper px-6 py-5 shadow-soft">
            <div className="text-[13px] text-mute">{l}</div>
            <div className="mt-2 font-display text-[44px] leading-none tabular-nums">{val}</div>
            {hint && <div className="mt-1.5 text-[11.5px] text-faint">{hint}</div>}
          </div>
        ))}
      </div>
      <p className="mt-4 text-[13px] text-mute">Archived concepts don't count. There are no quotas — archive what no longer matters to you.</p>

      <h2 className="mt-14 mb-5 font-display text-[26px]">Concepts you have practised</h2>
      {![...byConcept.keys()].length ? (
        <Empty title="No assessments yet" action={<Link to="/challenge"><Button variant="primary">Start a challenge</Button></Link>}>
          Complete a challenge to see how your understanding develops over time.
        </Empty>
      ) : (
        <ul className="overflow-hidden rounded-[28px] bg-paper shadow-soft">
          {[...byConcept.entries()].map(([cid, list], idx) => {
            const c = (conceptsAll ?? []).find((x) => x.id === cid);
            const latest = list[list.length - 1];
            const first = list[0];
            const change = latest.overall != null && first.overall != null && list.length > 1 ? latest.overall - first.overall : null;
            const prevMis = list.slice(0, -1).flatMap((e) => e.report.issues.filter((i) => i.type === "incorrect").map((i) => ({ ...i, at: e.createdAt })));
            const latestText = latest.report.issues.map((i) => `${i.quote} ${i.explanation}`).join(" ");
            return (
              <li key={cid} className={`px-7 py-6 ${idx ? "border-t border-line-2" : ""}`}>
                <div className="flex flex-wrap items-center justify-between gap-5">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-display text-[21px]">{c?.keyword ?? latest.keyword}</span>
                    {c ? <StatusBadge s={c.status} /> : <Badge>deleted</Badge>}
                    {change != null && <span className={`text-[13px] font-medium ${change >= 0 ? "text-ok" : "text-rec"}`}>{change >= 0 ? "+" : ""}{change} since first attempt</span>}
                  </div>
                  <div className="flex items-center gap-5">
                    <Trend values={list.map((e) => e.overall)} />
                    <div className="flex gap-1.5">
                      {list.map((e) => (
                        <Link key={e.id} to={`/progress?evaluation=${e.id}`} title={fmtDate(e.createdAt)}
                          className="min-w-10 rounded-full bg-wash px-2.5 py-1 text-center text-[13px] font-semibold tabular-nums transition hover:bg-accent-soft">
                          {e.overall ?? (e.report.partial ? `${e.report.partial.score}*` : "—")}
                        </Link>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="mt-4 grid gap-6 text-[14px] md:grid-cols-2">
                  {latest.report.knowledge_gaps.length > 0 && (
                    <div><div className="mb-1.5 text-[12.5px] font-medium text-mute">Remaining weaknesses</div><ul className="flex flex-col gap-1 text-ink-2">{latest.report.knowledge_gaps.slice(0, 4).map((g, i) => <li key={i}>· {g}</li>)}</ul></div>
                  )}
                  {prevMis.length > 0 && (
                    <div><div className="mb-1.5 text-[12.5px] font-medium text-mute">Earlier misconceptions</div>
                      <ul className="flex flex-col gap-1.5 text-ink-2">
                        {prevMis.slice(-4).map((m, i) => (
                          <li key={i} className="flex items-start gap-2">
                            {similar(`${m.quote} ${m.explanation}`, latestText) ? <Badge tone="warn">still present</Badge> : <Badge tone="ok">not repeated</Badge>}
                            <span className="line-clamp-2">{m.correction || m.explanation}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {evals.length > 0 && (
        <p className="mt-4 text-[12.5px] leading-relaxed text-faint">
          * partial score. Each attempt used different, adaptive questions, so compare scores as rough signals rather than exact measurements.
          “Not repeated” is a text-similarity heuristic, not proof a misconception is resolved. Dashed line: mastery threshold (80).
        </p>
      )}

      {history.length > 0 && (
        <>
          <h2 className="mt-14 mb-5 font-display text-[26px]">Status changes</h2>
          <ul className="flex flex-col gap-2 text-[14px]">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap gap-x-4 text-ink-2">
                <span className="w-44 shrink-0 text-mute">{fmtDate(h.at)}</span>
                <span><b className="font-semibold text-ink">{(conceptsAll ?? []).find((c) => c.id === h.conceptId)?.keyword ?? "Deleted concept"}</b> · {h.from.replace("_", " ")} → {h.to.replace("_", " ")}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Page>
  );
}
