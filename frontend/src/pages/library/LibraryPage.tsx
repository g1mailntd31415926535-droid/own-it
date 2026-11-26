import { useLiveQuery } from "dexie-react-hooks";
import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { db, type ConceptRec, type ConceptStatus } from "../../db/db";
import { deleteConcept, setConceptStatus } from "../../db/repo";
import { STATUS_LABEL } from "../../domain/concepts";
import { Badge, Button, Dialog, Empty, Field, Input, Kicker, Page, PageHeader, Select, Tabs, TextArea, fmtClock, fmtDate } from "../../ui/ui";
import { useSaveKeyword } from "./SaveKeyword";
import { DemoLibraryButton } from "../../app/DemoLibrary";

const TONE: Record<ConceptStatus, "neutral" | "accent" | "warn" | "ok"> = { new: "neutral", in_progress: "accent", needs_review: "warn", mastered: "ok" };

export function StatusBadge({ s }: { s: ConceptStatus }) {
  return <Badge tone={TONE[s]}>{STATUS_LABEL[s]}</Badge>;
}

export default function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as "concepts" | "sessions") ?? "concepts";
  return (
    <Page>
      <PageHeader kicker="Knowledge library" title="Library" subtitle="Everything you chose to keep — practise it until you own it."
        actions={<><DemoLibraryButton size="sm" /><Tabs value={tab} onChange={(t) => setParams({ tab: t })} items={[{ id: "concepts", label: "Concepts" }, { id: "sessions", label: "Sessions" }]} /></>} />
      {tab === "concepts" ? <Concepts openId={params.get("concept")} /> : <Sessions />}
    </Page>
  );
}

function Concepts({ openId }: { openId: string | null }) {
  const nav = useNavigate();
  const concepts = useLiveQuery(() => db.concepts.orderBy("createdAt").reverse().toArray(), []);
  const sources = useLiveQuery(() => db.conceptSources.toArray(), []) ?? [];
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | ConceptStatus>("");
  const [cat, setCat] = useState("");
  const [origin, setOrigin] = useState("");
  const [archived, setArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const [openState, setOpen] = useState<string | null>(openId);
  const all = concepts ?? [];
  const open = openState ? all.find((c) => c.id === openState) : null;
  const cats = useMemo(() => [...new Set(all.map((c) => c.category))].sort(), [all]);
  const originsOf = useMemo(() => {
    const m: Record<string, Set<string>> = {};
    for (const s of sources) (m[s.conceptId] ??= new Set()).add(s.origin);
    return m;
  }, [sources]);
  const list = all.filter((c) =>
    c.archived === archived && (!status || c.status === status) && (!cat || c.category === cat) &&
    (!origin || (origin === "sample" ? c.dataset === "sample" : c.dataset !== "sample" && (originsOf[c.id]?.has(origin) || (origin === "manual" && !originsOf[c.id])))) &&
    (!q || `${c.keyword} ${c.description} ${c.category}`.toLowerCase().includes(q.toLowerCase())));

  if (concepts === undefined) return null;
  return (
    <>
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <Input placeholder="Search concepts" value={q} onChange={(e) => setQ(e.target.value)} className="w-[220px] rounded-full pl-4" />
        <Select value={status} onChange={(e) => setStatus(e.target.value as ConceptStatus | "")} className="w-[148px] rounded-full">
          <option value="">All statuses</option>
          {(Object.keys(STATUS_LABEL) as ConceptStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </Select>
        <Select value={cat} onChange={(e) => setCat(e.target.value)} className="w-[168px] rounded-full">
          <option value="">All categories</option>
          {cats.map((c) => <option key={c}>{c}</option>)}
        </Select>
        <Select value={origin} onChange={(e) => setOrigin(e.target.value)} className="w-[150px] rounded-full">
          <option value="">All sources</option>
          <option value="ai">AI suggestion</option>
          <option value="local">Detected term</option>
          <option value="manual">Added manually</option>
          <option value="sample">Sample data</option>
        </Select>
        <label className="ml-1 flex items-center gap-2 text-[13px] text-mute"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} className="accent-[var(--color-gold)]" />Archived</label>
        <div className="ml-auto"><Button variant="primary" onClick={() => setAdding(true)}>Add concept</Button></div>
      </div>
      {!all.length ? (
        <Empty title="Your library is empty" action={<div className="flex gap-2"><Button variant="primary" onClick={() => setAdding(true)}>Add your first concept</Button><DemoLibraryButton /></div>}>
          Save concepts while listening, add one manually, or load the demo library to explore.
        </Empty>
      ) : !list.length ? (
        <Empty title="Nothing matches these filters" />
      ) : (
        <ul className="overflow-hidden rounded-[28px] bg-paper shadow-soft">
          {list.map((c, i) => (
            <li key={c.id} className={i ? "border-t border-line-2" : ""}>
              <button onClick={() => setOpen(c.id)} className="grid w-full grid-cols-[1fr_auto] items-center gap-6 px-7 py-5 text-left transition hover:bg-canvas/60">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-3">
                    <span className="font-display text-[20px] leading-snug">{c.keyword}</span>
                    <span className="text-[12.5px] text-mute">{c.category}</span>
                    {c.dataset === "sample" && <Badge tone="sample">sample</Badge>}
                  </div>
                  {c.description && <div className="mt-1 truncate text-[14px] text-mute">{c.description}</div>}
                </div>
                <div className="flex items-center gap-4 text-[12.5px] text-faint">
                  {c.lastPracticedAt && <span className="hidden md:inline">practised {new Date(c.lastPracticedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span>}
                  <StatusBadge s={c.status} />
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
      <AddConcept open={adding} onClose={() => setAdding(false)} />
      {open && <ConceptDetail c={open} onClose={() => setOpen(null)} onPractice={() => nav(`/challenge?concept=${open.id}`)} />}
    </>
  );
}

function AddConcept({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { save, dialog } = useSaveKeyword();
  const [k, setK] = useState({ keyword: "", category: "", description: "", context: "" });
  const submit = async () => {
    if (!k.keyword.trim()) return;
    onClose(); // close first so a possible duplicate prompt is the only modal
    await save({ keyword: k.keyword, category: k.category, description: k.description, source: k.context ? { context: k.context, origin: "manual" } : undefined });
    setK({ keyword: "", category: "", description: "", context: "" });
  };
  return (
    <>
      {dialog}
      <Dialog open={open} onClose={onClose} title="Add a concept" actions={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" onClick={submit} disabled={!k.keyword.trim()}>Add concept</Button></>}>
        <div className="flex flex-col gap-4">
          <Field label="Keyword"><Input autoFocus value={k.keyword} placeholder="e.g. Gradient descent" onChange={(e) => setK({ ...k, keyword: e.target.value })} /></Field>
          <Field label="Category"><Input value={k.category} placeholder="General" onChange={(e) => setK({ ...k, category: e.target.value })} /></Field>
          <Field label="Description"><TextArea rows={2} value={k.description} onChange={(e) => setK({ ...k, description: e.target.value })} /></Field>
          <Field label="Where did you meet it? (optional)"><TextArea rows={2} value={k.context} onChange={(e) => setK({ ...k, context: e.target.value })} /></Field>
        </div>
      </Dialog>
    </>
  );
}

function ConceptDetail({ c, onClose, onPractice }: { c: ConceptRec; onClose: () => void; onPractice: () => void }) {
  const src = useLiveQuery(() => db.conceptSources.where("conceptId").equals(c.id).toArray(), [c.id]) ?? [];
  const evals = useLiveQuery(() => db.evaluations.where("conceptId").equals(c.id).reverse().sortBy("createdAt"), [c.id]) ?? [];
  const [confirmDel, setConfirmDel] = useState(false);
  const upd = (p: Partial<ConceptRec>) => db.concepts.update(c.id, { ...p, updatedAt: Date.now() });
  return (
    <div className="fixed inset-0 z-20 flex justify-end bg-[#1b1916]/20 backdrop-blur-[1px]" onClick={onClose}>
      <div className="scroll-thin flex h-full w-[560px] max-w-full flex-col overflow-y-auto bg-paper px-10 py-9 shadow-lift fade-in" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <Kicker>{c.category}{c.dataset === "sample" ? " · sample" : ""}</Kicker>
          <button onClick={onClose} className="-mt-1 grid h-8 w-8 place-items-center rounded-full text-mute hover:bg-wash hover:text-ink" aria-label="Close">✕</button>
        </div>
        <input defaultValue={c.keyword} onBlur={(e) => e.target.value.trim() && upd({ keyword: e.target.value.trim() })}
          className="mt-1 w-full bg-transparent font-display text-[32px] leading-tight outline-none" aria-label="Keyword" />
        <div className="mt-2 flex items-center gap-2"><StatusBadge s={c.status} /><span className="text-[12.5px] text-faint">added {fmtDate(c.createdAt)}</span></div>
        <div className="mt-7 flex flex-wrap gap-2">
          <Button variant="primary" onClick={onPractice} disabled={c.archived}>Practise now</Button>
          <Button onClick={() => upd({ archived: !c.archived })}>{c.archived ? "Restore" : "Archive"}</Button>
          {c.status !== "new" && <Button variant="ghost" onClick={() => setConceptStatus(c.id, "needs_review", "Marked for review by user")}>Mark for review</Button>}
          <Button variant="danger" onClick={() => setConfirmDel(true)}>Delete</Button>
        </div>
        <div className="mt-8 flex flex-col gap-4">
          <Field label="Category"><Input defaultValue={c.category} onBlur={(e) => upd({ category: e.target.value.trim() || "General" })} /></Field>
          <Field label="Description"><TextArea rows={3} defaultValue={c.description} onBlur={(e) => upd({ description: e.target.value })} /></Field>
        </div>
        <h3 className="mt-10 mb-3 font-display text-[19px]">Where you met it</h3>
        {!src.length && <p className="text-[14px] text-mute">No source recorded.</p>}
        <ul className="flex flex-col gap-4">
          {src.map((s) => (
            <li key={s.id}>
              <p className="border-l-2 border-gold/50 pl-3 text-[14.5px] leading-relaxed text-ink-2 italic">“{s.context}”</p>
              <p className="mt-1 pl-3 text-[12.5px] text-faint">
                {s.sessionId ? <Link to={`/library/session/${s.sessionId}`} className="hover:text-ink">{s.sessionTitle ?? "Session"}</Link> : "Added manually"}
                {s.timestamp != null && <> · {fmtClock(s.timestamp)}</>} · {s.origin === "ai" ? "AI suggestion" : s.origin === "local" ? "detected term" : "manual"}
              </p>
            </li>
          ))}
        </ul>
        <h3 className="mt-10 mb-3 font-display text-[19px]">Attempts</h3>
        {!evals.length ? <p className="text-[14px] text-mute">Not practised yet.</p> : (
          <ul className="flex flex-col gap-1">
            {evals.map((e) => (
              <li key={e.id}><Link to={`/progress?evaluation=${e.id}`} className="flex items-center justify-between rounded-2xl px-4 py-3 text-[14px] transition hover:bg-wash">
                <span className="text-ink-2">{fmtDate(e.createdAt)}{e.dataset === "sample" && <span className="ml-2 text-[11.5px] text-faint">sample</span>}</span>
                <span className="font-display text-[20px] tabular-nums">{e.overall ?? (e.report.partial ? `${e.report.partial.score}*` : "—")}</span>
              </Link></li>
            ))}
          </ul>
        )}
      </div>
      <Dialog open={confirmDel} onClose={() => setConfirmDel(false)} title={`Delete “${c.keyword}”?`}
        actions={<><Button variant="ghost" onClick={() => setConfirmDel(false)}>Cancel</Button><Button variant="danger" onClick={async () => { await deleteConcept(c.id); onClose(); }}>Delete permanently</Button></>}>
        This removes the concept and its saved contexts. Past assessments stay in Progress. Archive it instead if you only want to hide it.
      </Dialog>
    </div>
  );
}

function Sessions() {
  const sessions = useLiveQuery(() => db.sessions.orderBy("createdAt").reverse().toArray(), []);
  if (sessions === undefined) return null;
  if (!sessions.length) return <Empty title="No sessions yet" action={<Link to="/listen"><Button variant="primary">Start listening</Button></Link>}>Recorded sessions appear here with their reports.</Empty>;
  return (
    <ul className="overflow-hidden rounded-[28px] bg-paper shadow-soft">
      {sessions.map((s, i) => (
        <li key={s.id} className={i ? "border-t border-line-2" : ""}>
          <Link to={`/library/session/${s.id}`} className="flex items-center justify-between gap-4 px-7 py-5 transition hover:bg-canvas/60">
            <div className="min-w-0">
              <div className="truncate font-display text-[19px]">{s.title}</div>
              <div className="mt-0.5 text-[13px] text-mute">{fmtDate(s.createdAt)} · {fmtClock(s.durationS)} · {s.segmentCount} segments</div>
            </div>
            <div className="flex gap-2">
              {s.dataset === "sample" && <Badge tone="sample">sample</Badge>}
              {s.status === "recording" && <Badge tone="warn">Interrupted</Badge>}
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
