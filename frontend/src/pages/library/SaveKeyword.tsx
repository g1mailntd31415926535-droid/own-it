// Saving a keyword never merges silently: a possible duplicate (same normalised key) asks the user
// whether it is the same meaning (merge contexts) or a different meaning (keep separate).
import { useState } from "react";
import type { ConceptRec } from "../../db/db";
import { findPossibleDuplicates, saveKeyword, type NewKeyword } from "../../db/repo";
import { Button, Dialog } from "../../ui/ui";

export function useSaveKeyword() {
  const [pending, setPending] = useState<{ k: NewKeyword; dups: ConceptRec[]; resolve: (id: string | null) => void } | null>(null);

  const save = async (k: NewKeyword): Promise<string | null> => {
    const dups = await findPossibleDuplicates(k.keyword);
    if (!dups.length) return saveKeyword(k);
    return new Promise((resolve) => setPending({ k, dups, resolve }));
  };

  const finish = async (mergeInto: string | null | "separate") => {
    if (!pending) return;
    let id: string | null = null;
    if (mergeInto === "separate") id = await saveKeyword(pending.k);
    else if (mergeInto) id = await saveKeyword(pending.k, mergeInto);
    pending.resolve(id);
    setPending(null);
  };

  const dialog = (
    <Dialog
      open={!!pending}
      onClose={() => finish(null)}
      title={`“${pending?.k.keyword}” may already be in your library`}
      actions={
        <>
          <Button variant="ghost" onClick={() => finish(null)}>Cancel</Button>
          <Button onClick={() => finish("separate")}>Different meaning: keep separate</Button>
        </>
      }
    >
      <p className="mb-3">If it is the same concept, add this context to the existing entry. Its status and history are kept.</p>
      <div className="flex flex-col gap-2">
        {pending?.dups.map((d) => (
          <button key={d.id} onClick={() => finish(d.id)} className="rounded-lg px-3 py-2 text-left ring-1 ring-line hover:bg-wash">
            <div className="text-[14px] font-medium text-ink">Same meaning: merge into “{d.keyword}”</div>
            <div className="text-[12.5px] text-mute">{d.category}{d.description ? ` · ${d.description.slice(0, 90)}` : ""}</div>
          </button>
        ))}
      </div>
    </Dialog>
  );
  return { save, dialog };
}
