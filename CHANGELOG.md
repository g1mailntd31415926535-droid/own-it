# Changelog

## 0.7.1, 2026-11-26: release freeze

- **Fixed: Vietnamese and other non-ASCII chat text appeared as mojibake** ("ChÃ o báº¡n").
  - Root cause: `requests` assumes ISO-8859-1 for `text/event-stream` responses without a charset, so `iter_lines(decode_unicode=True)` decoded Gemini's UTF-8 SSE wrongly.
  - Fix: every provider stream (Gemini, OpenAI-compatible, Ollama) now sets `r.encoding = "utf-8"`. The chat NDJSON response declares `charset=utf-8`. The frontend `TextDecoder` is explicitly UTF-8 and stays in streaming mode across chunks.
  - Regression tests split every multi-byte character across network chunks:
    - Python: the three provider streams and the endpoint;
    - Vitest: `chatStream`;
    - texts: Vietnamese, Japanese, Chinese and English.
  - Verified live against Gemini in all four languages.
- **Fixed: `scripts/setup.ps1` did not download the Kokoro examiner voice** (it passed `--groups fw,ov`), so a fresh install fell back to the browser voice. It now passes `fw,ov,tts`.
- `requests` and `pydantic` are pinned explicitly in `requirements.txt`.
- Release docs:
  - a new public README;
  - `DEVPOST_SUBMISSION.md`;
  - `LICENSE` (MIT, scoped to the project's own code only);
  - `.gitignore` extended (`.claude/`, logs, build info).

## 0.7.0, 2026-11-26: Gemini as primary provider, stateful Knowledge Defense

**Gemini (real, authenticated, free tier; no billing).** The key lives only in the git-ignored `.env`.
- ListModels for this key: 2.5 Flash returns 404 ("no longer available to new users"). In live probes, 3.8 / 3.7 / 3.6 Flash
  answered 503 "high demand" or stalled past 90 s. `gemini-3.1-flash-lite` answered in ~1.5-3 s. Auto-select now prefers
  `gemini-3.1-flash-lite`, with `gemini-3.5-flash-lite` and `gemini-flash-lite-latest` as backups (`GeminiProvider.PREFERRED`).
  Probes: `benchmarks/gemini_probe.py`, `benchmarks/gemini_thinking_probe.py`.
- **Thinking:** Flash-Lite gets no `thinkingConfig`; it produces no thinking tokens by default, while `low` added ~110.
  Gemini 3+ non-lite gets `thinkingLevel: low`, plus a 1536-token allowance so thinking cannot truncate JSON.
  2.5 Flash gets `thinkingBudget: 0`. If a model rejects thinkingConfig, it is dropped once and the request is retried.
- **Free-tier latency spikes** (10-30 s stalls, frequent 503) are handled with:
  - an adaptive read timeout (6 s + max_tokens/80);
  - one retry on the same model;
  - a **hedged request**: after 4 s without an answer, or on a 503, the same request goes to the backup model in parallel, and the first success wins.
  - If everything fails, the scheduler still falls back to Ollama.
- Usage metrics (prompt/generated/thinking tokens, TTFT for streams) are recorded on every Gemini call.
- Scheduler spacing for Gemini is now 2 s, down from 4 s. A 429 still triggers cooldown and fallback.

**Knowledge Defense.**
- **Explicit defense state** (`tasks.defense_state`), carried question to question in the prompt:
  - objectives already tested;
  - knowledge already demonstrated;
  - misconceptions seen, from the plan and from answers;
  - objectives still untested.
- Each question call also returns `answer_shows`, `answer_error` and `builds_on` for the previous answer. The frontend stores them on that answer and sends them back with the next request.
- `builds_on` is grounded against the real answer (`meta.responds_to_answer`).
- Adaptation is answer-first:
  - a correct answer moves to the next untested objective;
  - an incorrect, incomplete or empty answer must build on its specific error.
- Exact plan targets are never re-assigned.
- **Semantic repetition check:** when the lexical guard is unsure (2+ shared content words) and the provider is a cloud model, a short LLM judge decides whether the new question tests the same knowledge. A repeat triggers the existing single bounded regeneration.
- With a cloud provider, the exam plan is built **before Q1** (`build_plan`), so Q1 and Q2 test distinct objectives. Ollama keeps the cheaper "plan after Q1" path.
- The question token budget went from 170 to 300 to fit the new fields. A truncated JSON reply was observed once.

**Measured: 5 Testing-mode scenarios, real providers** (`benchmarks/defense_compare.py`, `results/defense_compare_{gemini,ollama}.json`):

| | Gemini 3.1 Flash-Lite | Ollama qwen2.5:3b (CPU) |
|---|---|---|
| Chat TTFT, 3 prompts | 2.5 / 8.2 / 16.0 s (free-tier variance) | 2.4 (cold) / 0.35 / 0.32 s |
| Q1 (Gemini includes plan) | median 9.3 s (4.4-13.1) | median 15.3 s (14.2-19.1) |
| Q2 | median 2.9 s (2.4-12.2) | median 20.7 s (17.2-23.1) |
| Evaluation | median 4.0 s (3.7-6.7) | median 107 s (66-255)* |
| Verdict on answer 1 matches its known quality | 5/5 | 0/5 (none / no_answer / "correct" for a wrong answer) |
| Q2 repeats Q1 | 0/5 | 0/5 |
| Evaluation catches the planted misconceptions | yes, with correct corrections | partly; some corrections vague |

\* The Ollama run overlapped with the Gemini runs (shared CPU), which inflates its tail.

**UI.**
- Fixed: in narrow windows, the Research Mode countdown overlapped the concept title. The timer now wraps below it.
- Verified in the browser:
  - demo library (16 concepts) and the reel;
  - Research;
  - Testing-mode defense on Gemini end to end: Q1 10.7 s, Q2 5.4 s, evaluation < 10 s, with grounded quotes.

## 0.6.0 (in progress), 2026-11-26: second acceptance test

Done (session 1):
- **Speech regression investigation.** Accuracy on identical audio is unchanged: two-pass en WER 0.041 and vi WER 0.229 on battery, the same as the accepted runs. Live sessions used the accepted configuration (base draft, small on GPU, fixed en, term hint off, 0 draft fallbacks). The latency increase correlates with battery power (provisional 3.1 s vs about 2.0 s on AC). Concurrent Ollama generation did not change ASR latency (3.24 vs 3.13 s).
- **Silence-hallucination guard.** Utterances whose final text is a known Whisper hallucination ("Thank you.", "Bye.", "Cảm ơn các bạn đã theo dõi"…) and that carry less than 1.2 s of VAD speech are dropped, draft included.
- **Demo library.** A visible "Load demo library" button on Library, Challenge and Progress, plus a DEMO chip in the sidebar. The sample set grew to 16 concepts, 3 sessions and 15 assessments. Settings shows the current origin (IndexedDB is per origin). Root cause of "no sample data": it had been loaded in the built-in browser pane, not in the user's Chrome origin.
- **Keywords.** The local heuristic no longer proposes ordinary lone English words such as "end" and "far". The LLM prompt asks for advanced concepts and allows zero. Single words need significance ≥ 4.

Done (session 2): P1 LLM latency and P2 intelligent defense
- **Instrumentation.** Every LLM call reports queue time and provider timing: model load, prompt tokens/seconds, generated tokens, tok/s, and time to first token for streams. `benchmarks/llm_latency.py` reproduces the measurements (`results/llm_latency_{before,after,after2}.json`).
- **Ollama.** A fixed `num_ctx` (6144) avoids model reloads when the context size changes. `keep_alive` is 30 min. The model is warmed at server start and when the Presentation briefing opens (`POST /api/llm/warm`).
- **Chat.** A lean system prompt. Transcript context is sent only when the question is about the recording, and then only the relevant segments plus the last few. History is capped at 12 messages. Measured on qwen2.5:3b, warm: "Hello" with an active session went from 10.1 s to 0.6 s (TTFT 0.09 s); a cold start went from 10.7 s to 5.5 s.
- **Free cloud provider.** An OpenAI-compatible provider supports Groq, Cerebras and OpenRouter free tiers (key only, no billing), with streaming, JSON mode and 429 Retry-After handling. Order: Gemini → Cloud → Ollama, configurable in Settings. Evaluations from Gemini or Cloud are treated as reliable; Ollama 3B evaluations are not. Untested live (no key available).
- **Defense.**
  - An exam plan (claims, misconceptions, gaps, objectives) is built in the background during the presentation from finalized segments. It is never shown.
  - Every question stores an `objective` and the examiner's verdict on the previous answer.
  - The next objective is assigned deterministically from the plan (misconceptions first) to avoid repetition.
  - A similarity guard (content-word overlap, sequence ratio, objective overlap) triggers one bounded regeneration.
  - Examiner prompts share a common prefix, and output shapes are compact examples instead of the full JSON schema.
  - Measured with Ollama: Q1 12.0 → 10.2 s. Q2 now tests a different misconception (regularization) instead of re-asking Q1.
  - The 2–5 s question target is not reachable on a CPU-only 3B model; it needs Gemini or the cloud provider.
- **Evaluation.**
  - Explicit definitions of incorrect, incomplete, not_discussed and unverifiable ("never label a false statement as not_discussed").
  - A `confidence` field.
  - Compact output (≤ 2 items per list).
  - Ollama 3B still needs 70–97 s and tends to ignore the length limit.

- **Examiner voice (P3, done).**
  - Local neural voice: Kokoro-82M INT8 (Apache-2.0) via kokoro-onnx, served by `POST /api/tts` (WAV) and `GET /api/tts/voices`.
  - Measured: load 0.7 s and ~190 MB RAM; a 5-6 s question takes 2.0-2.8 s (RTF ~0.4, up to 1.3 when thermally throttled). Replays are cached.
  - Settings > Examiner voice: engine select, 7 curated voices with Preview, browser voices sorted Natural/Online first.
  - Browser SpeechSynthesis is the automatic fallback. Piper was rejected (GPL-3.0).
- **Research / Presentation (P4, done).**
  - Research now shows only the topic, a large countdown with pause/resume, optional notes and one "Ready to present" button.
  - Source context and suggested objectives are collapsed.
  - Presentation keeps the required briefing text and moves automatically to Defense on Stop or when time runs out.

- **Testing mode (P5, done).**
  - Five scenarios: Gradient Descent (subtle misconception), RAG (advanced application), Overfitting (clear misconceptions), Quantum Computing (incomplete, diagnostic), Critical Thinking (real-world reasoning).
  - Each scenario has a realistic presentation, the expected examiner behaviour, and Correct / Incomplete / Incorrect test answers.
  - "Adapt to this question" asks the LLM (`POST /api/llm/defense/sample-answer`) to rewrite the predefined answer for the question actually asked.
  - Inserted answers are stored with `answerSource` and labelled in the report ("Predefined" or "AI-generated test input").
  - Optional Kokoro playback of the presentation; provider choice includes Cloud. Records stay `dataset="test"`.
- **Defense fixes found in the live test.**
  - Testing mode had no exam plan, so Q2 had no assigned objective. The plan is now built in the background after Q1.
  - Without a plan, Q2 is told to cover a new aspect.
  - Similarity guard: 4+ shared content words at ratio 0.4 or more count as a repeat (the observed paraphrase scored 0.45). The guard is relaxed while drilling into an incorrect or incomplete answer.
- **Evaluation (P6).**
  - The report shows examiner confidence.
  - Low confidence never changes mastery automatically.
  - Each question shows the objective it tests.
- **Keywords.** The offline extractor accepts specialised single words (Backpropagation, Cryptography, Epistemology, Recursion, Entropy) using morphology, length and repetition. "end", "far", "important" and "information" are still rejected.
- **Microphone check** (Settings > Speech): a 12 s live test with the real engine.
  - Reports noise floor, speech level, SNR, clipping, word match against a reference sentence, text produced during silence, and hallucinations filtered, with practical advice.
  - New slow test: 10 s of room noise plus a click produces no segments.

Remaining: none of the Prompt 05 list. Known limits: Ollama 3B ignores previous_answer and sample quality instructions; evaluation takes 70-100 s on CPU.

## 0.5.0, 2026-11-25: Product polish after the first real test

- **Visual redesign** across every screen.
  - Own It identity: warm paper canvas, warm ink, bronze accent. Playfair Display for display type, Inter for the UI.
  - Pill buttons, larger inputs, a new sidebar with a mark and active indicator.
  - Page transitions, skeleton loading states, editorial empty states.
- **Keyword reel** rebuilt from the reference video.
  - Warm-black stage, Playfair gold type with weight/colour/scale interpolated by distance, framing lines with diamond caps, and a rectangular ▶ ROLL button that fills gold while rolling.
  - C¹-continuous motion: 0.34 s ease-in, then a quintic ease-out over 4.2 s, then a settle glow.
  - Fixed: a re-render after stopping snapped the strip back to the start. Verified 4/4 rolls stop on the pre-selected keyword (0 px offset).
- **Research Mode simplified.** Removed the research coach, suggested questions, coach input, "+5 min" and references. It is now a two-pane workspace: topic, source, timer, objectives and finish on one side, a large autosaved notes sheet on the other.
- **Presentation Mode** follows the provided mock: topic, a large countdown, a waveform of the real microphone level, recording status, and a "Finish presentation" pill.
- **Defense** uses the same stage.
  - A clear "Preparing your first question…" state.
  - If the microphone fails: retry it, or type the answer.
- **AI Chat** is now a real conversational assistant.
  - Multi-turn, streamed (NDJSON) from Gemini or Ollama, with a dedicated conversational system prompt.
  - Markdown, tables and code blocks. Stop, Retry and Copy.
  - Uses the transcript only when relevant, cites `[mm:ss]` as clickable timestamps, and keeps the speaker's claims separate from general knowledge.
- **Keyword quality.**
  - The prompt now asks for study-worthy concepts with a significance score from 1 to 5.
  - Post-filters drop generic single words (for example "end" from "the end of the video"), low-significance items and concepts that are not grounded in the transcript.
  - The local heuristic also skips generic words.
- **Testing mode** (Settings → Testing mode).
  - A sample presentation about overfitting with deliberate misconceptions goes straight into a real Knowledge Defense: real LLM questions, real English TTS, a microphone or "Insert sample answer", and a real assessment.
  - You can force the provider (Gemini or Ollama) to compare them.
  - Test attempts are tagged `dataset: "test"` and never touch mastery or progress.
- **Sample data** (Settings → Sample data).
  - Loads 10 concepts, 2 bilingual sessions and 8 hand-written historical attempts covering every status, misconceptions and score changes.
  - Everything is tagged `dataset: "sample"` and labelled "not an AI assessment".
  - Progress has a "My progress / Sample data" switch.
  - "Remove sample data" deletes only tagged records (tested).
- **IndexedDB schema v2:** a `dataset` index on sessions, concepts, challenges, evaluations and mastery history. Existing data is untouched.
- **Latency.** Measured on AC power, English, two-pass:
  - Translation previews after every decode cost about 0.26 s of provisional p50 (2.69 vs 2.43 s with previews off). Previews are now spaced by ≥ 1 s.
  - The memoised AI panel no longer re-renders on every live transcript update.
  - No larger avoidable delay was found; the remaining latency is model compute.

## 0.4.0, 2026-11-25: Own It learning application

- New application shell (Listen, Library, Challenge, Progress, Settings), a light design system, lazy-loaded routes, and a navigation guard for live recordings and unfinished challenges.
- **Module A**:
  - A 60/40 resizable workspace with live transcript and translation (Original / Translation / Bilingual views), search, user corrections (the original is kept), auto-scroll with resume, and export.
  - An AI workspace with Analysis, Keywords and Chat. Batched incremental analysis runs every 4 minutes or on demand. Local keyword detection needs no model.
  - A session report with an AI summary (or "generate later") and TXT/Markdown export.
- **Module B**:
  - A persistent Knowledge Library with possible-duplicate merging, contexts and attempt history.
  - A vertical gold keyword reel with Smart / Random / Direct selection and a deterministic weighted algorithm.
  - Research Mode: timer, objectives, autosaved notes, references, and a research coach.
  - Closed-book Presentation Mode.
  - Knowledge Defense: N adaptive spoken questions, TTS with replay and a text-only fallback, microphone gating.
  - An evidence-based evaluation report with correction and reassessment.
  - Mastery rules, Knowledge Debt, and a Progress history.
- **LLM layer**:
  - Gemini (free tier, model auto-discovery) with Ollama as fallback.
  - A priority scheduler with rate-limit cooldown, backoff, caching, de-duplication and cancellation.
  - Schema-validated outputs and grounding of evidence quotes.
- Backend: refuses non-loopback clients. SPA routes are served. `.env.example` added.
- Tests: 12 LLM-layer tests and 1 real end-to-end learning-cycle test (ASR + Ollama). Frontend: 16 tests (domain rules, Dexie repository with fake IndexedDB).

## 0.3.0, 2026-11-25: Language modes

- Three modes: English / Vietnamese / Auto (EN/VI). In a fixed mode, both the draft and the final pass use that language and no language ID runs at all. Auto mode restricts language ID to {en, vi}.
- The language can be switched during recording (`{"type":"set_language"}`). Queued audio and finalized text are kept. The change applies from the next decode and the next sentence.
- The last selected language is remembered in the browser (`localStorage`).
- Optional "tech-term hint" for Vietnamese: English AI terms are placed in the Whisper prompt. It is **off by default**, because on ordinary Vietnamese it measured WER 0.191 → 0.205 (15 clips). Its benefit on technical speech is not measured.
- Measured, on battery, two-pass: fixed vs auto. vi provisional p50 4.1 vs 6.9 s, final 9.1 vs 10.5 s, WER 0.28 vs 0.40. en provisional 3.4 vs 5.5 s, final 5.2 vs 8.6 s, same WER 0.047. One language-ID call costs 1.48 s, against 1.83 s for one draft decode (base, battery).

## 0.2.0, 2026-11-25: Two-pass engine

- **Two-pass recognition.** The live draft uses faster-whisper base on CPU. Each sentence is re-decoded once by Whisper small on the Iris Xe GPU (OpenVINO) and replaces the draft. Live WER: vi 0.53 → 0.24, en 0.12 → 0.04 (measured).
- Utterances are split at committed sentence ends (≥4 s) or every 12 s, so finals do not wait for pauses.
- Language ID: needs ≥1 s, is re-checked at 3 s, is re-detected per sentence, and the final pass re-detects on the whole sentence. This fixed Whisper translating Vietnamese into English when the guess was wrong.
- Repetition-loop filter on all engines, and a `max_new_tokens` cap.
- Window trim at every commit, and force-commit of stable words after 8 s.
- OpenVINO compiled-model cache.
- The UI adds a final-pass selector, a translation backend selector (OPUS-MT / VinAI), grey pending-draft text, and a final-queue metric.
- New benchmarks: `window_latency.py`, two-pass streaming, `translation_bench.py` (BLEU/chrF + term preservation), `make_parallel.py`.
- Evaluated and rejected: PhoWhisper-base (hallucination, CER 0.47+), and `chunk_length` reduction (no speedup).

## 0.1.0, 2026-11-25: Initial engine

- faster-whisper / OpenVINO / whisper.cpp ASR backends. Streaming VAD with pre-roll. LocalAgreement-2. Transcript manager.
- OPUS-MT translation via CTranslate2 INT8, with terminology protection.
- FastAPI WebSocket server with reconnect/resume. React + Vite + Tailwind test bench.
- Offline benchmark matrix (12 configurations, real FLEURS speech).
