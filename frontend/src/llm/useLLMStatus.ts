import { useEffect, useState } from "react";
import { llm } from "./api";

export interface LLMStatus {
  ok: boolean;
  label: string;
  primary: string | null;
  raw: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export function useLLMStatus(pollMs = 30000): LLMStatus {
  const [s, setS] = useState<LLMStatus>({ ok: false, label: "Checking AI…", primary: null, raw: null });
  useEffect(() => {
    let alive = true;
    const check = async () => {
      const r = await llm.status();
      if (!alive) return;
      if (!r || !Array.isArray(r.providers)) return setS({ ok: false, label: "Backend offline", primary: null, raw: null });
      const avail = (r.providers as { name: string; available: boolean; detail: string }[]).filter((p) => p.available);
      const first = avail[0];
      setS({
        ok: !!first,
        label: first ? `${first.name === "gemini" ? "Gemini" : first.name === "cloud" ? "Cloud" : "Ollama"} · ${first.detail}` : "AI unavailable",
        primary: first?.name ?? null,
        raw: r,
      });
    };
    void check();
    const id = setInterval(check, pollMs);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [pollMs]);
  return s;
}
