// Pure domain rules (unit-tested): keyword normalisation, Smart selection, mastery, knowledge debt.
import type { ConceptRec, ConceptStatus, EvaluationReport } from "../db/db";

/** Normalised identity of a keyword: case/diacritic/punctuation-insensitive. Same normKey = *possible* duplicate;
 * the user decides whether it is the same meaning (merge sources) or a different meaning (keep separate). */
export function normKey(keyword: string): string {
  return keyword
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, " ")
    .trim()
    .replace(/s\b(?=$)/, ""); // naive plural fold: "embeddings" ~ "embedding"
}

// ------------------------------------------------------------------------------- Smart selection
export const SMART_WEIGHTS = {
  new: 4,
  in_progress: 4, // documented choice: treated like New (still unassessed or mid-way)
  needs_review: 5,
  mastered_overdue: 3,
  mastered_recent: 1,
} as const;

export const REVIEW_AFTER_DAYS = 14;
const DAY = 86_400_000;

export function smartWeight(c: Pick<ConceptRec, "status" | "masteredAt" | "lastPracticedAt">, now: number): number {
  if (c.status === "mastered") {
    const since = c.lastPracticedAt ?? c.masteredAt ?? 0;
    return now - since >= REVIEW_AFTER_DAYS * DAY ? SMART_WEIGHTS.mastered_overdue : SMART_WEIGHTS.mastered_recent;
  }
  return SMART_WEIGHTS[c.status];
}

/** Eligible = not archived (+ optional filter). */
export function eligible(concepts: ConceptRec[], filter?: (c: ConceptRec) => boolean): ConceptRec[] {
  return concepts.filter((c) => !c.archived && (!filter || filter(c)));
}

/** Deterministic PRNG (mulberry32) so selections are reproducible in tests. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pickWeighted<T>(items: T[], weight: (t: T) => number, rand: () => number): T | null {
  const ws = items.map((i) => Math.max(0, weight(i)));
  const total = ws.reduce((a, b) => a + b, 0);
  if (!items.length || total <= 0) return null;
  let r = rand() * total;
  for (let i = 0; i < items.length; i++) {
    r -= ws[i];
    if (r < 0) return items[i];
  }
  return items[items.length - 1];
}

export function selectConcept(pool: ConceptRec[], mode: "smart" | "random", rand: () => number, now = Date.now()) {
  return mode === "smart" ? pickWeighted(pool, (c) => smartWeight(c, now), rand) : pickWeighted(pool, () => 1, rand);
}

// ------------------------------------------------------------------------------- mastery
export const MASTERY_RULES = { overall: 80, accuracy: 80, application: 70 } as const;

export interface MasteryDecision {
  status: ConceptStatus;
  reasons: string[];
  complete: boolean;
}

/** Application-defined heuristic (not a validated psychometric measure). */
export function decideMastery(r: EvaluationReport): MasteryDecision {
  const reasons: string[] = [];
  if (!r.complete || r.overall == null) {
    return { status: "in_progress", complete: false, reasons: ["Assessment incomplete: not every criterion could be assessed."] };
  }
  const acc = r.criteria.accuracy.score ?? 0;
  const app = r.criteria.application.score ?? 0;
  const serious = r.issues.filter((i) => i.serious && (i.type === "incorrect" || i.type === "incomplete"));
  if (r.overall < MASTERY_RULES.overall) reasons.push(`Overall ${r.overall} < ${MASTERY_RULES.overall}`);
  if (acc < MASTERY_RULES.accuracy) reasons.push(`Knowledge accuracy ${acc} < ${MASTERY_RULES.accuracy}`);
  if (app < MASTERY_RULES.application) reasons.push(`Application ${app} < ${MASTERY_RULES.application}`);
  if (serious.length) reasons.push(`${serious.length} serious misconception(s) unresolved`);
  const evidence = Object.values(r.criteria).every((c) => c.evidence.length > 0);
  if (!evidence) reasons.push("Insufficient quoted evidence for at least one criterion");
  return reasons.length ? { status: "needs_review", complete: true, reasons } : { status: "mastered", complete: true, reasons: ["All mastery criteria met"] };
}

// ------------------------------------------------------------------------------- knowledge debt
export function knowledgeDebt(concepts: Pick<ConceptRec, "archived" | "status">[]) {
  const active = concepts.filter((c) => !c.archived);
  const mastered = active.filter((c) => c.status === "mastered").length;
  return {
    active: active.length,
    mastered,
    debt: active.length - mastered,
    masteryRate: active.length ? mastered / active.length : 0,
  };
}

export const STATUS_LABEL: Record<ConceptStatus, string> = {
  new: "New",
  in_progress: "In Progress",
  needs_review: "Needs Review",
  mastered: "Mastered",
};
