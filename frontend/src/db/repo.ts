// Data access helpers. All writes go through here so invariants (history, timestamps, de-dup) stay in one place.
import { normKey } from "../domain/concepts";
import { type AppDB, type ConceptRec, type ConceptSourceRec, type ConceptStatus, db as defaultDb, uid } from "./db";

export interface NewKeyword {
  keyword: string;
  category?: string;
  description?: string;
  source?: Omit<ConceptSourceRec, "id" | "conceptId" | "addedAt">;
}

/** Concepts whose normalised key matches: candidates the user may merge into (never merged automatically). */
export async function findPossibleDuplicates(keyword: string, d: AppDB = defaultDb): Promise<ConceptRec[]> {
  return d.concepts.where("normKey").equals(normKey(keyword)).toArray();
}

/** Create a concept, or (mergeInto set) attach the new source context to an existing concept. */
export async function saveKeyword(k: NewKeyword, mergeInto?: string, d: AppDB = defaultDb): Promise<string> {
  const now = Date.now();
  return d.transaction("rw", d.concepts, d.conceptSources, async () => {
    let id = mergeInto;
    if (id) {
      const ex = await d.concepts.get(id);
      if (!ex) throw new Error("concept to merge into no longer exists");
      const patch: Partial<ConceptRec> = { updatedAt: now };
      if (!ex.description && k.description) patch.description = k.description;
      if (ex.archived) patch.archived = false;
      await d.concepts.update(id, patch);
    } else {
      id = uid();
      await d.concepts.add({
        id, keyword: k.keyword.trim(), normKey: normKey(k.keyword), category: k.category?.trim() || "General",
        description: k.description?.trim() || "", status: "new", archived: false, createdAt: now, updatedAt: now,
      });
    }
    if (k.source && (k.source.context || k.source.sessionId)) {
      await d.conceptSources.add({ ...k.source, conceptId: id, addedAt: now });
    }
    return id;
  });
}

export async function setConceptStatus(conceptId: string, to: ConceptStatus, reason: string, evaluationId?: number,
                                       d: AppDB = defaultDb) {
  return d.transaction("rw", d.concepts, d.masteryHistory, async () => {
    const c = await d.concepts.get(conceptId);
    if (!c) return;
    const now = Date.now();
    await d.concepts.update(conceptId, {
      status: to, updatedAt: now, lastPracticedAt: evaluationId ? now : c.lastPracticedAt,
      masteredAt: to === "mastered" ? now : c.masteredAt,
    });
    if (c.status !== to) await d.masteryHistory.add({ conceptId, at: now, from: c.status, to, evaluationId, reason });
  });
}

export async function deleteConcept(id: string, d: AppDB = defaultDb) {
  await d.transaction("rw", [d.concepts, d.conceptSources, d.masteryHistory], async () => {
    await d.conceptSources.where("conceptId").equals(id).delete();
    await d.masteryHistory.where("conceptId").equals(id).delete();
    await d.concepts.delete(id);
  });
}

// ------------------------------------------------------------------------------- prefs
export async function getPref<T>(key: string, fallback: T, d: AppDB = defaultDb): Promise<T> {
  const p = await d.prefs.get(key);
  return (p?.value as T) ?? fallback;
}

export async function setPref(key: string, value: unknown, d: AppDB = defaultDb) {
  await d.prefs.put({ key, value });
}

// ------------------------------------------------------------------------------- backup
export const EXPORT_FORMAT = "knowledge-app-backup";

export async function exportAll(d: AppDB = defaultDb) {
  const out: Record<string, unknown[]> = {};
  for (const t of d.tables) out[t.name] = await t.toArray();
  return { format: EXPORT_FORMAT, schemaVersion: d.verno, exportedAt: new Date().toISOString(), tables: out };
}

/** Restores a backup. mode "replace" clears existing data first; "merge" upserts by primary key. */
export async function importAll(backup: { format: string; tables: Record<string, unknown[]> }, mode: "replace" | "merge",
                                d: AppDB = defaultDb) {
  if (backup?.format !== EXPORT_FORMAT) throw new Error("Not a backup file from this app");
  const known = new Set(d.tables.map((t) => t.name));
  await d.transaction("rw", d.tables, async () => {
    for (const t of d.tables) {
      if (mode === "replace") await t.clear();
      const rows = backup.tables[t.name];
      if (known.has(t.name) && Array.isArray(rows) && rows.length) await t.bulkPut(rows as never[]);
    }
  });
}

export async function deleteAllData(d: AppDB = defaultDb) {
  await d.transaction("rw", d.tables, async () => {
    for (const t of d.tables) await t.clear();
  });
}
