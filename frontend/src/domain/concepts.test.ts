import { describe, expect, it } from "vitest";
import type { ConceptRec, EvaluationReport } from "../db/db";
import { decideMastery, eligible, knowledgeDebt, normKey, rng, selectConcept, smartWeight } from "./concepts";

const now = Date.UTC(2026, 10, 25);
const DAY = 86_400_000;
const c = (id: string, status: ConceptRec["status"], extra: Partial<ConceptRec> = {}): ConceptRec => ({
  id, keyword: id, normKey: id, category: "", description: "", status, archived: false, createdAt: 0, updatedAt: 0, ...extra,
});

describe("normKey", () => {
  it("folds case, diacritics, punctuation and simple plurals", () => {
    expect(normKey("Self-Attention")).toBe(normKey("self attention"));
    expect(normKey("Embeddings")).toBe(normKey("embedding"));
    expect(normKey("Học máy")).toBe("hoc may");
    expect(normKey("C++")).toBe("c++");
  });
});

describe("smart selection", () => {
  it("uses the documented weights", () => {
    expect(smartWeight(c("a", "new"), now)).toBe(4);
    expect(smartWeight(c("a", "needs_review"), now)).toBe(5);
    expect(smartWeight(c("a", "mastered", { masteredAt: now - 30 * DAY }), now)).toBe(3);
    expect(smartWeight(c("a", "mastered", { masteredAt: now - 2 * DAY }), now)).toBe(1);
  });

  it("is deterministic for a seed and excludes archived concepts", () => {
    const pool = eligible([c("a", "new"), c("b", "needs_review"), c("x", "new", { archived: true })]);
    expect(pool.map((p) => p.id)).toEqual(["a", "b"]);
    const a = selectConcept(pool, "smart", rng(42), now)?.id;
    expect(selectConcept(pool, "smart", rng(42), now)?.id).toBe(a);
  });

  it("matches the weight ratio statistically", () => {
    const pool = [c("new", "new"), c("review", "needs_review"), c("recent", "mastered", { masteredAt: now })];
    const r = rng(7);
    const n: Record<string, number> = { new: 0, review: 0, recent: 0 };
    for (let i = 0; i < 20000; i++) n[selectConcept(pool, "smart", r, now)!.id]++;
    expect(n.review / n.recent).toBeGreaterThan(4);
    expect(n.review / n.recent).toBeLessThan(6);
    expect(n.new / n.recent).toBeGreaterThan(3.3);
  });

  it("returns null for an empty pool", () => {
    expect(selectConcept([], "random", rng(1), now)).toBeNull();
  });
});

const report = (o: Partial<Record<string, number | null>>, extra: Partial<EvaluationReport> = {}): EvaluationReport => {
  const crit = (s: number | null) => ({ score: s, status: s == null ? "not_assessed" : "assessed", evidence: s == null ? [] : ["quote"], comment: "" }) as const;
  const r = {
    criteria: { accuracy: crit(o.accuracy ?? 90), understanding: crit(o.understanding ?? 90), application: crit(o.application ?? 90), critical_thinking: crit(o.critical_thinking ?? 90) },
    overall: o.overall === undefined ? 90 : o.overall, partial: null, weights: {}, complete: o.overall !== null,
    rubric_version: "rubric-v1", highest_level_demonstrated: 3, demonstrated_understanding: [], issues: [], knowledge_gaps: [],
    corrected_explanations: [], next_topics: [], improvement_actions: [], speaking: { structure: "", clarity: "", fluency: "", note: "" },
    unmatched_evidence_removed: 0, ...extra,
  };
  return r as EvaluationReport;
};

describe("mastery rules", () => {
  it("masters only when every threshold holds", () => {
    expect(decideMastery(report({})).status).toBe("mastered");
    expect(decideMastery(report({ overall: 79 })).status).toBe("needs_review");
    expect(decideMastery(report({ accuracy: 79 })).status).toBe("needs_review");
    expect(decideMastery(report({ application: 69 })).status).toBe("needs_review");
  });
  it("blocks mastery on serious misconceptions", () => {
    const r = report({}, { issues: [{ type: "incorrect", quote: "x", explanation: "", correction: "", serious: true }] });
    expect(decideMastery(r).status).toBe("needs_review");
  });
  it("marks incomplete assessments as not decided", () => {
    const d = decideMastery(report({ overall: null, application: null }));
    expect(d.complete).toBe(false);
    expect(d.status).toBe("in_progress");
  });
});

describe("knowledge debt", () => {
  it("is active minus mastered, ignoring archived", () => {
    const d = knowledgeDebt([c("a", "new"), c("b", "mastered"), c("x", "new", { archived: true })]);
    expect(d).toEqual({ active: 2, mastered: 1, debt: 1, masteryRate: 0.5 });
  });
});
