// Thin client for the backend LLM proxy. Keys never reach the browser. Failures are returned, never faked.
export interface LLMResult<T> {
  ok: boolean;
  data?: T;
  meta?: { provider?: string; model?: string; latency_s?: number; assigned_objective?: string | null; plan?: { claims: string[]; misconceptions: string[]; gaps: string[]; objectives: string[] }; responds_to_answer?: boolean | null; [k: string]: unknown };
  error?: string;
}

export interface SegIn {
  id: number;
  text: string;
  start?: number;
  language?: string | null;
}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<LLMResult<T>> {
  try {
    const r = await fetch(`/api/llm/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
    const j = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
    return j as LLMResult<T>;
  } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (e?.name === "AbortError") return { ok: false, error: "cancelled" };
    return { ok: false, error: "Backend not reachable" };
  }
}

export interface Point { text: string; segment_ids: number[] }
export interface Analysis { main_arguments: Point[]; important_concepts: Point[]; worth_researching: string[]; open_questions: string[] }
export interface KeywordSuggestion { keyword: string; explanation: string; category: string; context_quote: string; segment_id: number | null; source?: string }
export interface Summary { title: string; overview: string; main_arguments: string[]; important_concepts: string[]; research_topics: string[] }
export interface ChatAnswer { from_transcript: string; additional_knowledge: string; cited_segment_ids: number[] }
export interface ResearchReply { guidance: string; suggested_questions: string[]; search_queries: string[] }
export interface DefenseQ { question: string; level: number; focus: string; referenced_claim: string; rationale: string; objective: string; previous_answer: string; answer_shows?: string; answer_error?: string; builds_on?: string }
export interface DefenseQAIn { question: string; level?: number; answer?: string; objective?: string; target?: string; verdict?: string; demonstrated?: string; misconception?: string }
export const providerLabel = (n?: string | null) => (n === "gemini" ? "Gemini" : n === "cloud" ? "Cloud (free tier)" : n === "ollama" ? "Ollama" : n ?? "AI");

export const llm = {
  status: async () => {
    try {
      return await (await fetch("/api/llm/status")).json();
    } catch {
      return null;
    }
  },
  models: async () => (await fetch("/api/llm/models")).json(),
  config: async (c: Record<string, string | undefined>) =>
    (await fetch("/api/llm/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(c) })).json(),
  analyze: (session_id: string, segments: SegIn[], previous: Analysis | null, signal?: AbortSignal) =>
    post<Analysis>("analyze", { session_id, segments, previous }, signal),
  keywords: (session_id: string, segments: SegIn[], exclude: string[]) =>
    post<{ keywords: KeywordSuggestion[] }>("keywords", { session_id, segments, exclude }),
  localKeywords: (session_id: string, segments: SegIn[], exclude: string[]) =>
    post<{ keywords: KeywordSuggestion[] }>("keywords/local", { session_id, segments, exclude }),
  summary: (title: string, segments: SegIn[]) => post<Summary>("summary", { title, segments }),
  chat: (question: string, segments: SegIn[], history: { role: string; text: string }[]) =>
    post<ChatAnswer>("chat", { question, segments, history }),
  research: (b: { keyword: string; context: string; notes: string; question: string; history: { role: string; text: string }[] }) =>
    post<ResearchReply>("research", b),
  defenseQuestion: (b: { keyword: string; presentation: string; qa: DefenseQAIn[]; index: number; total: number; provider?: string; plan?: unknown; build_plan?: boolean }) =>
    post<DefenseQ>("defense/question", b),
  plan: (b: { keyword: string; presentation: string; provider?: string; key?: string }) => post<{ claims: string[]; misconceptions: string[]; gaps: string[]; objectives: string[] }>("defense/plan", b),
  sampleAnswer: (b: { keyword: string; question: string; quality: SampleQuality; presentation?: string; provider?: string; hint?: string }) =>
    post<{ answer: string }>("defense/sample-answer", b),
  warm: () => fetch("/api/llm/warm", { method: "POST" }).catch(() => undefined),
  evaluate: (b: { keyword: string; presentation: string; qa: { question: string; level?: number; answer?: string }[]; provider?: string }) =>
    post<any>("defense/evaluate", b), // eslint-disable-line @typescript-eslint/no-explicit-any
};

export type ChatEvent = { type: "meta"; provider: string; model: string } | { type: "delta"; text: string } | { type: "done" } | { type: "error"; message: string };

/** Streams a multi-turn chat reply (NDJSON). Abort the signal to stop generating. */
export async function chatStream(messages: { role: "user" | "assistant"; text: string }[], segments: SegIn[],
                                 onEvent: (e: ChatEvent) => void, signal?: AbortSignal, provider?: string): Promise<void> {
  let r: Response;
  try {
    r = await fetch("/api/llm/chat/stream", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages, segments, provider }), signal });
  } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    onEvent(e?.name === "AbortError" ? { type: "done" } : { type: "error", message: "Backend not reachable" });
    return;
  }
  if (!r.ok || !r.body) {
    onEvent({ type: "error", message: `HTTP ${r.status}` });
    return;
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder("utf-8");
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) onEvent(JSON.parse(line));
      }
    }
  } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (e?.name === "AbortError") onEvent({ type: "done" });
    else onEvent({ type: "error", message: "Connection interrupted" });
  }
}

/** Small local models are not reliable examiners (measured: qwen2.5:3b reversed a basic fact). */
/** Small local models are not reliable examiners; large hosted models (Gemini, 70B cloud models) are trusted more. */
export function isReliableEvaluator(provider?: string) {
  return provider === "gemini" || provider === "cloud";
}
export type SampleQuality = "correct" | "incomplete" | "incorrect";
