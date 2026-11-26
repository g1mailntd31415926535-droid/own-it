import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { AppDB } from "./db";
import { deleteConcept, exportAll, findPossibleDuplicates, importAll, saveKeyword, setConceptStatus } from "./repo";

let n = 0;
const fresh = () => new AppDB(`test-${n++}`);
let d: AppDB;
afterEach(async () => d && (await d.delete()));

describe("sample data", () => {
  it("loads a labelled dataset and removes only sample records, never real data", async () => {
    d = fresh();
    const { loadSampleData, removeSampleData } = await import("../domain/sampleData");
    const real = await saveKeyword({ keyword: "My real concept", source: { context: "mine", origin: "manual" } }, undefined, d);
    await d.sessions.add({ id: "real-s", title: "Real", createdAt: 1, durationS: 1, language: "en", translationMode: "off", status: "ended", segmentCount: 0 });
    const r = await loadSampleData(d);
    expect(r.concepts).toBeGreaterThanOrEqual(15);
    expect(r.sessions).toBeGreaterThanOrEqual(3);
    expect(r.evaluations).toBeGreaterThanOrEqual(10);
    const sample = await d.concepts.where("dataset").equals("sample").toArray();
    expect(sample.map((c) => c.status).sort()).toContain("mastered");
    expect(new Set(sample.map((c) => c.status))).toEqual(new Set(["new", "in_progress", "needs_review", "mastered"]));
    const evals = await d.evaluations.where("dataset").equals("sample").toArray();
    expect(evals.every((e) => e.provider === "sample" && e.model.includes("not an AI assessment"))).toBe(true);
    expect(evals.filter((e) => e.conceptId === "sample-c-rag").map((e) => e.overall)).toEqual([61, 86]); // weighted 35/30/20/15
    await loadSampleData(d); // idempotent: reload replaces, never duplicates
    expect(await d.concepts.where("dataset").equals("sample").count()).toBe(r.concepts);
    await removeSampleData(d);
    expect(await d.concepts.count()).toBe(1);
    expect((await d.concepts.get(real))?.keyword).toBe("My real concept");
    expect(await d.sessions.get("real-s")).toBeTruthy();
    expect(await d.evaluations.count()).toBe(0);
    expect(await d.segments.count()).toBe(0);
    expect(await d.conceptSources.count()).toBe(1);
  });
});

describe("repository", () => {
  it("keeps sources when merging a duplicate and never merges silently", async () => {
    d = fresh();
    const id = await saveKeyword({ keyword: "Self-Attention", description: "d", source: { context: "ctx 1", sessionId: "s1", origin: "ai" } }, undefined, d);
    const dups = await findPossibleDuplicates("self attention", d);
    expect(dups.map((x) => x.id)).toEqual([id]);
    await saveKeyword({ keyword: "self attention", source: { context: "ctx 2", sessionId: "s2", origin: "ai" } }, id, d);
    expect(await d.concepts.count()).toBe(1);
    expect((await d.conceptSources.where("conceptId").equals(id).toArray()).map((s) => s.context)).toEqual(["ctx 1", "ctx 2"]);
    // a different meaning stays separate when the user does not merge
    await saveKeyword({ keyword: "attention" }, undefined, d);
    expect(await d.concepts.count()).toBe(2);
  });

  it("records mastery history only on actual changes", async () => {
    d = fresh();
    const id = await saveKeyword({ keyword: "Gradient descent" }, undefined, d);
    await setConceptStatus(id, "needs_review", "eval", 1, d);
    await setConceptStatus(id, "needs_review", "eval", 2, d);
    await setConceptStatus(id, "mastered", "eval", 3, d);
    const h = await d.masteryHistory.where("conceptId").equals(id).toArray();
    expect(h.map((x) => `${x.from}>${x.to}`)).toEqual(["new>needs_review", "needs_review>mastered"]);
    expect((await d.concepts.get(id))?.masteredAt).toBeTruthy();
  });

  it("exports and restores a backup losslessly; deletes cascade", async () => {
    d = fresh();
    const id = await saveKeyword({ keyword: "Tokenizer", source: { context: "c", origin: "manual" } }, undefined, d);
    await d.prefs.put({ key: "language", value: "vi" });
    const backup = JSON.parse(JSON.stringify(await exportAll(d)));
    const d2 = fresh();
    await importAll(backup, "replace", d2);
    expect((await d2.concepts.get(id))?.keyword).toBe("Tokenizer");
    expect((await d2.prefs.get("language"))?.value).toBe("vi");
    await deleteConcept(id, d2);
    expect(await d2.conceptSources.count()).toBe(0);
    await d2.delete();
    await expect(importAll({ format: "other", tables: {} }, "merge", d)).rejects.toThrow();
  });
});
