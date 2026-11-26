// User preferences: persisted in IndexedDB (prefs table), exposed through React context.
import { useLiveQuery } from "dexie-react-hooks";
import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";
import { db } from "../db/db";

export const DEFAULT_PREFS = {
  language: "auto",
  translationMode: "auto",
  translationBackend: "opus-mt",
  displayMode: "bilingual" as "original" | "translation" | "bilingual",
  termHint: false,
  micId: "",
  draftEngine: "faster-whisper:base:cpu",
  finalEngine: "openvino:small:GPU",
  autoAnalysis: true,
  analysisIntervalMin: 4,
  analysisMinNewWords: 120,
  researchMinutes: 30,
  presentationMinutes: 5,
  defenseQuestions: 2,
  answerSeconds: 120,
  ttsVoice: "",
  ttsEngine: "kokoro" as "kokoro" | "browser",
  kokoroVoice: "af_heart",
  llmNoticeAccepted: false,
  consentReminderShown: false,
};

export type Prefs = typeof DEFAULT_PREFS;

const Ctx = createContext<{ prefs: Prefs; loaded: boolean; set: <K extends keyof Prefs>(k: K, v: Prefs[K]) => Promise<void> } | null>(null);

export function PrefsProvider({ children }: { children: ReactNode }) {
  const rows = useLiveQuery(() => db.prefs.toArray(), []);
  const prefs = useMemo(() => {
    const p = { ...DEFAULT_PREFS } as Record<string, unknown>;
    for (const r of rows ?? []) if (r.key in p) p[r.key] = r.value;
    return p as Prefs;
  }, [rows]);
  const set = useCallback(async <K extends keyof Prefs>(k: K, v: Prefs[K]) => {
    await db.prefs.put({ key: k, value: v });
  }, []);
  return <Ctx.Provider value={{ prefs, loaded: rows !== undefined, set }}>{children}</Ctx.Provider>;
}

export function usePrefs() {
  const c = useContext(Ctx);
  if (!c) throw new Error("usePrefs outside PrefsProvider");
  return c;
}
