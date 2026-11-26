// Visible Demo-library control: loads/removes the tagged sample dataset in THIS browser origin.
import { useLiveQuery } from "dexie-react-hooks";
import { useState } from "react";
import { db } from "../db/db";
import { loadSampleData, removeSampleData } from "../domain/sampleData";
import { Button, Spinner } from "../ui/ui";

export function useSampleCount() {
  return useLiveQuery(() => db.concepts.where("dataset").equals("sample").count(), []) ?? 0;
}

export function DemoLibraryButton({ size = "md", variant = "secondary" }: { size?: "sm" | "md"; variant?: "secondary" | "primary" | "gold" }) {
  const count = useSampleCount();
  const [busy, setBusy] = useState(false);
  if (count > 0) {
    return (
      <span className="inline-flex items-center gap-2">
        <span className="rounded-full bg-gold px-2.5 py-1 text-[11px] font-semibold tracking-[0.12em] text-white">DEMO</span>
        <span className="text-[12.5px] text-mute">{count} sample concepts</span>
        <button className="text-[12.5px] text-faint underline-offset-2 hover:text-rec hover:underline" disabled={busy}
          onClick={async () => { setBusy(true); await removeSampleData(); setBusy(false); }}>
          {busy ? "Removing…" : "Remove sample data"}
        </button>
      </span>
    );
  }
  return (
    <Button size={size} variant={variant} disabled={busy} onClick={async () => { setBusy(true); await loadSampleData(); setBusy(false); }}>
      {busy ? <Spinner /> : null}Load demo library
    </Button>
  );
}
