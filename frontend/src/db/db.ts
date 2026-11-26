// Local-first persistent store (IndexedDB via Dexie). Text and metadata only: no audio is ever stored.
// Schema changes MUST add a new db.version(n) block with an upgrade() when data needs transforming.
import Dexie, { type EntityTable } from "dexie";

export type ConceptStatus = "new" | "in_progress" | "needs_review" | "mastered";

export interface Pref {
  key: string;
  value: unknown;
}

/** "sample" = demo dataset (removable), "test" = Knowledge Defense testing mode. Absent = the user's real data. */
export type Dataset = "sample" | "test";

export interface SessionRec {
  id: string; // server session id or local uuid
  dataset?: Dataset;
  title: string;
  createdAt: number;
  endedAt?: number;
  durationS: number;
  language: string; // auto | en | vi
  translationMode: string;
  status: "recording" | "ended";
  segmentCount: number;
}

export interface SegmentRec {
  key?: number; // auto
  sessionId: string;
  segId: number;
  start: number;
  end: number;
  language: string | null;
  text: string; // current text (may be user-corrected)
  originalText?: string; // set when the user corrected the recognised text
  source?: string; // final | draft | stream
  translation?: string;
  translationLang?: string;
  createdAt: number;
}

export interface AnalysisRec {
  id?: number;
  sessionId: string;
  kind: "analysis" | "summary" | "keywords";
  createdAt: number;
  provider: string;
  model: string;
  coveredSegId: number; // analysis includes segments up to this id
  data: unknown;
}

export interface ConceptRec {
  id: string;
  dataset?: Dataset;
  keyword: string;
  normKey: string;
  category: string;
  description: string;
  status: ConceptStatus;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  lastPracticedAt?: number;
  masteredAt?: number;
}

export interface ConceptSourceRec {
  id?: number;
  conceptId: string;
  sessionId?: string;
  sessionTitle?: string;
  segId?: number;
  timestamp?: number; // seconds into the session
  context: string;
  addedAt: number;
  origin: "ai" | "local" | "manual";
}

export type ChallengePhase = "research" | "presentation" | "defense" | "evaluating" | "done" | "abandoned";

export interface ChallengeRec {
  id: string;
  dataset?: Dataset;
  testProvider?: string; // testing mode: force gemini | cloud | ollama
  examPlan?: unknown; // examiner notes built during the presentation (internal, never shown in closed-book)
  scenario?: string; // testing mode scenario id
  conceptId: string;
  keyword: string;
  mode: "smart" | "random" | "direct";
  phase: ChallengePhase;
  createdAt: number;
  language: string;
  researchPlannedS: number;
  researchUsedS: number;
  presentationPlannedS: number;
  presentationUsedS?: number;
  questionCount: number;
  answerSeconds: number;
  notes: string;
  objectives: Record<string, boolean>;
  presentationTranscript?: string;
  presentationCorrected?: string;
  finishedAt?: number;
}

export interface ReferenceRec {
  id?: number;
  challengeId: string;
  conceptId: string;
  title: string;
  url: string;
  note: string;
  addedAt: number;
}

export interface DefenseRec {
  id?: number;
  challengeId: string;
  index: number;
  question: string;
  level: number;
  focus: string;
  objective?: string; // what the question tests (used to avoid repeating an objective)
  previousAnswer?: string; // examiner's verdict on the previous answer
  target?: string; // exact exam-plan objective assigned to this question
  verdict?: string; // examiner's verdict on THIS answer (written when the next question is generated)
  demonstrated?: string; // what this answer demonstrated (defense state)
  misconception?: string; // wrong or missing idea in this answer (defense state)
  buildsOn?: string; // words of the previous answer this question responds to
  referencedClaim: string;
  answer?: string;
  answerCorrected?: string;
  answerSource?: string; // speech | typed | sample:<quality> | sample-ai:<quality> (test inputs are labelled)
  askedAt: number;
  answeredAt?: number;
  provider?: string;
  model?: string;
}

export interface EvaluationRec {
  id?: number;
  dataset?: Dataset;
  challengeId: string;
  conceptId: string;
  keyword: string;
  createdAt: number;
  provider: string;
  model: string;
  rubricVersion: string;
  usedCorrections: boolean;
  overall: number | null;
  complete: boolean;
  report: EvaluationReport;
  proposedStatus: ConceptStatus;
  appliedStatus?: ConceptStatus; // set once the status change was applied to the concept
}

export interface MasteryHistoryRec {
  id?: number;
  dataset?: Dataset;
  conceptId: string;
  at: number;
  from: ConceptStatus;
  to: ConceptStatus;
  evaluationId?: number;
  reason: string;
}

export interface ChatRec {
  id?: number;
  scope: string; // "session:<id>" or "challenge:<id>"
  role: "user" | "ai";
  text: string;
  extra?: string; // AI's additional knowledge (kept separate from transcript facts)
  cited?: number[];
  at: number;
  provider?: string;
}

export interface Criterion {
  score: number | null;
  status: "assessed" | "unverified" | "not_assessed";
  evidence: string[];
  comment: string;
}

export interface EvaluationReport {
  criteria: Record<"accuracy" | "understanding" | "application" | "critical_thinking", Criterion>;
  overall: number | null;
  partial: { score: number; weight_covered: number } | null;
  weights: Record<string, number>;
  complete: boolean;
  rubric_version: string;
  confidence?: "high" | "medium" | "low"; // examiner's own certainty about the facts it judged
  highest_level_demonstrated: number | null;
  demonstrated_understanding: string[];
  issues: { type: "incorrect" | "incomplete" | "not_discussed" | "unverifiable"; quote: string; explanation: string; correction: string; serious: boolean }[];
  knowledge_gaps: string[];
  corrected_explanations: string[];
  next_topics: string[];
  improvement_actions: string[];
  speaking: { structure: string; clarity: string; fluency: string; note: string };
  unmatched_evidence_removed: number;
}

export class AppDB extends Dexie {
  prefs!: EntityTable<Pref, "key">;
  sessions!: EntityTable<SessionRec, "id">;
  segments!: EntityTable<SegmentRec, "key">;
  analyses!: EntityTable<AnalysisRec, "id">;
  concepts!: EntityTable<ConceptRec, "id">;
  conceptSources!: EntityTable<ConceptSourceRec, "id">;
  challenges!: EntityTable<ChallengeRec, "id">;
  references!: EntityTable<ReferenceRec, "id">;
  defense!: EntityTable<DefenseRec, "id">;
  evaluations!: EntityTable<EvaluationRec, "id">;
  masteryHistory!: EntityTable<MasteryHistoryRec, "id">;
  chats!: EntityTable<ChatRec, "id">;

  constructor(name = "knowledge-app") {
    super(name);
    // v1: initial schema. Indexes only; other fields are stored but not indexed.
    this.version(1).stores({
      prefs: "key",
      sessions: "id, createdAt, status",
      segments: "++key, sessionId, [sessionId+segId]",
      analyses: "++id, sessionId, [sessionId+kind], createdAt",
      concepts: "id, normKey, status, archived, category, createdAt, lastPracticedAt",
      conceptSources: "++id, conceptId, sessionId",
      challenges: "id, conceptId, phase, createdAt",
      references: "++id, challengeId, conceptId",
      defense: "++id, challengeId, [challengeId+index]",
      evaluations: "++id, challengeId, conceptId, createdAt",
      masteryHistory: "++id, conceptId, at",
      chats: "++id, scope, at",
    });
    // v2 (0.5.0): index the dataset tag so sample/test records can be listed and removed without touching real data.
    // Existing records have no tag and therefore remain real user data; no data transformation needed.
    this.version(2).stores({
      sessions: "id, createdAt, status, dataset",
      concepts: "id, normKey, status, archived, category, createdAt, lastPracticedAt, dataset",
      challenges: "id, conceptId, phase, createdAt, dataset",
      evaluations: "++id, challengeId, conceptId, createdAt, dataset",
      masteryHistory: "++id, conceptId, at, dataset",
    });
  }
}

export const db = new AppDB();
export const DB_VERSION = 2;

export const isReal = <T extends { dataset?: Dataset }>(x: T) => !x.dataset;

export function uid(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}
