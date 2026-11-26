# Architecture

> Since 0.4.0 the speech engine below is wrapped in the **Own It** learning application. The new layers are described
> first. The speech engine sections that follow are unchanged.

## Application layers (0.4.0)

```
Browser (React 19 + TS + Vite + Tailwind 4, lazy-loaded routes)
 ├─ app/        Shell (Listen · Library · Challenge · Progress · Settings), nav guard, prefs (IndexedDB)
 ├─ speech/     useSpeech: one reusable mic → WebSocket session hook (start / pause / stop-with-flush / gate)
 │              tts.ts: browser SpeechSynthesis (free) with start-timeout + error fallback
 ├─ db/         Dexie (IndexedDB) schema v1 + repository (dedup, mastery history, backup import/export)
 ├─ domain/     pure, unit-tested rules: normKey, Smart weights + seeded PRNG, mastery decision, knowledge debt
 ├─ llm/        api.ts → backend proxy (no keys in the browser); useLLMStatus
 └─ pages/      listen (Module A), library, challenge (reel → research → presentation → defense → evaluation),
                progress, settings (+ old engine bench as Diagnostics)
        │ REST /api/llm/*                    │ WS /ws/stream (unchanged protocol + set_language)
        ▼                                    ▼
FastAPI (127.0.0.1 only, non-loopback clients refused)
 ├─ server/llm_routes.py   status/config/models + task endpoints (analyze, keywords, keywords/local, summary, chat,
 │                         research, defense/question, defense/evaluate). Errors → HTTP 503 {ok:false}; never fake data
 ├─ llm/providers.py       GeminiProvider (REST, model auto-discovery via ListModels, picks newest stable Flash),
 │                         OllamaProvider (local). Secrets read from env / git-ignored .env
 ├─ llm/scheduler.py       single worker, priority queue (defense/eval > chat > research > summary > analysis),
 │                         per-provider spacing, 429 → cooldown from retryDelay + fallback, exponential backoff
 │                         (max 4 attempts), in-flight de-dup + 1 h cache, cancel_key supersedes obsolete analysis,
 │                         local model refused for background tasks while a recording is live (protects ASR CPU)
 ├─ llm/tasks.py           prompts (transcript wrapped in <data>, declared untrusted), JSON-schema output,
 │                         pydantic validation + one repair attempt, grounding of quotes in the learner's transcript,
 │                         deterministic weighted score (null when any criterion is not assessed)
 ├─ llm/local_keywords.py  model-free term detection (English terms inside Vietnamese via syllable structure)
 └─ speech_engine/…        unchanged two-pass streaming engine
```

### Key decisions

| Decision | Why |
|---|---|
| User data in **IndexedDB (Dexie)**, not the backend | Local-first and private, survives restarts, easy backup. The backend stays stateless for learning data. The server still writes text-only JSONL transcripts as before. |
| LLM calls go through the backend proxy | API keys never reach the browser. One place for rate limits, queueing and caching. |
| Scores are computed **deterministically from LLM criteria** after dropping ungrounded evidence | The LLM cannot invent a total, and a criterion without verifiable quotes becomes *not assessed*. Without all four criteria there is no overall score. |
| Mastery is applied automatically **only for Gemini** evaluations | Measured: qwen2.5:3b reversed a basic fact (the direction of gradient descent) while grading. Local evaluations propose a status, and the user applies it after review. |
| Examiner voice | `speech_engine/tts.py`: Kokoro-82M INT8 (kokoro-onnx), `POST /api/tts` returns WAV, LRU cache of 32. Frontend `speech/tts.ts` plays it, or falls back to browser SpeechSynthesis. |
| Mic gating for defense | No recognition session exists while the question is first spoken. During a replay, `useSpeech.setGate(false)` drops every microphone frame. The answer timer starts on TTS `onend`. |
| Flush before evaluation | `stop()` resolves only on the server's `stopped` event, which is sent after the final pass drains (verified by `test_learning_cycle.py`). |
| Smart selection uses a seeded PRNG | Deterministic and unit-testable. The reel animation only *reveals* a winner chosen beforehand. |
| Duplicates are never merged silently | Same normalised key → the user chooses merge (keeps every source context) or a separate concept with a different meaning. |
| Original, translation and AI interpretation are separate channels | Segments store `text` + `originalText` (user corrections) + `translation`. AI output lives in `analyses` / `chats` / `evaluations` and never edits segments. |

This is a self-hosted speech engine for live English/Vietnamese transcription and translation. It is built as a reusable subsystem. Two future modules will share it:

- **Module A**: Knowledge Acquisition
- **Module B**: Knowledge Mastery

```
 ┌──────────── audio sources (speech_engine/audio) ────────────┐
 │ Browser AudioWorklet ─PCM16 over WebSocket─┐                 │
 │ MicrophoneSource (PortAudio) ──────────────┼─► AudioHub ─┐   │  fan-out: A and B can share one mic
 │ FileSource (tests / benchmarks) ───────────┘             │   │
 └──────────────────────────────────────────────────────────┼───┘
                                                            ▼
 ┌──────────────────── StreamingSession (session.py) ─────────────────────┐
 │ feed() ─► bounded queue (never blocks the capture/network thread)      │
 │            │                                                           │
 │            ▼  ASR worker thread                                        │
 │   StreamingVAD (Silero v6, stateful) ─► utterance window (+0.5 s pre-roll)│
 │            │                                                           │
 │            ▼                                                           │
 │   ASREngine.transcribe(window, lang, prompt)  ◄── get_engine() cache   │
 │   (faster-whisper INT8 | OpenVINO GenAI CPU/GPU | whisper.cpp)        │
 │            │ word timestamps                                           │
 │            ▼                                                           │
 │   HypothesisBuffer (LocalAgreement-2) ─► committed words + provisional │
 │            │                                                           │
 │            ▼                                                           │
 │   TranscriptManager: ordered immutable Segments, dedup, latency clock  │
 │            │ segment closed                       │ open sentence      │
 │            ▼                                      ▼                    │
 │   TranscriptStore (JSONL text only)   TranslationService worker        │
 │                                       (CTranslate2 OPUS-MT, 2 threads, │
 │                                        finals FIFO > latest preview)   │
 └──────────────────────────────┬─────────────────────────────────────────┘
                                │ events (callback)
                                ▼
        FastAPI WebSocket /ws/stream  ─►  React UI  (or CLI, or Module A / B)
```

## Defense pipeline (0.6.0)

- `exam_plan` builds private examiner notes in the background: during the presentation, or after Q1 in testing mode.
- `pick_objective` assigns each later question an untested item, in order: misconceptions, then objectives, then gaps. Without a plan, it asks for "an aspect not covered".
- `too_similar` triggers one bounded regeneration; it is relaxed while drilling into an incorrect or incomplete answer.
- `sample_answer` writes labelled test inputs for Testing mode only.

## Packages (`backend/speech_engine/`)

| Module | Responsibility | Reuse contract |
|---|---|---|
| `config.py` | Dataclasses `ASRConfig`, `StreamingConfig`, `TranslationConfig`, `EngineConfig` | One config object per session |
| `audio/` | `MicrophoneSource`, `FileSource`, `Resampler`, `AudioHub` | Any source calls `session.feed(float32_16k_chunk)` |
| `asr/` | `ASREngine` interface plus 3 backends. `get_engine()` caches loaded models, and `release_engines()` bounds RAM | `transcribe(audio, language, prompt) -> ASRResult(words with timestamps)` |
| `streaming/vad.py` | Stateful streaming Silero VAD (32 ms frames) | |
| `streaming/local_agreement.py` | LocalAgreement-2 stabilisation | Pure logic, unit-tested |
| `streaming/transcriber.py` | Utterance window, VAD gating, pre-roll, trimming, per-utterance language lock | `insert_audio()` / `step()` |
| `streaming/transcript_manager.py` | Final segments, open sentence, de-dup, latency measurement | |
| `translation/` | `Translator` backends (OPUS-MT, VinAI), terminology protection, `TranslationService` priority worker | Runs on its own thread with its own thread budget |
| `storage/` | `TranscriptStore`: append-only JSONL of finalized segments, translations and metadata. TXT export | **Never stores audio** |
| `session.py` | `StreamingSession`: wires everything together, `pause/resume/stop`, `metrics()`, `snapshot()` | Main entry point for modules A/B |
| `cli.py` | Terminal live transcription (`--mic` / `--file`) | |
| `server/app.py` | FastAPI: WebSocket, REST, static UI, session registry with reconnect grace | |

## Streaming strategy (what is actually implemented)

1. **VAD gating.** Leading silence is discarded, but the audio clock still advances. When speech starts, the last 0.5 s of audio is prepended (pre-roll), so the first syllable is not lost. During silence there is no inference at all.
2. **Growing utterance window and incremental decoding.** About every 0.5 s of new audio (`min_chunk_s`), the worker re-decodes the current utterance window. The prompt is the last 200 characters of committed text, which keeps terminology and casing consistent. If decoding falls behind, more audio piles up and the next decode covers a bigger step. This is the adaptive inference frequency: the decode rate drops to what the CPU can sustain, and nothing is dropped.
3. **LocalAgreement-2.** A word is committed only when two consecutive hypotheses agree on it, as the longest common prefix. Comparison ignores case and punctuation. The unagreed tail is shown as *provisional* (grey italic in the UI) and changes as recognition improves.
4. **Utterance end.** After 0.6 s of VAD silence (or a 25 s cap), the provisional tail is committed and the window is reset. This sets the *final* latency.
5. **Window trimming.** If an utterance window grows past 12 s, it is cut at the last committed punctuation or word, so decode cost stays bounded. An n-gram check at the window seam removes repeated words.
6. **Segmentation.** Committed words are grouped into immutable `Segment`s at sentence punctuation, at utterance end, or at 40 words. Each segment is stored and translated exactly once.
7. **De-duplication.** There are three layers: the LocalAgreement seam n-gram check, a per-word time/text check, and a check that drops a whole sentence if Whisper echoes the previous one from the prompt.
8. **Language.** In `auto` mode, language is detected once per utterance, from at least 1 s of audio, restricted to {en, vi} by renormalising Whisper's probabilities. It is then locked for that utterance, so successive hypotheses stay comparable. Code-switching *inside* a sentence is not language-detected. Whisper transcribes it in the locked language, and embedded English terms usually survive in Vietnamese mode. Live microphone validation is still needed (see BENCHMARK_REPORT.md).

## Two-pass mode (default since 0.2.0)

This is set by `EngineConfig.final_asr`. The streaming pipeline above becomes the **draft** pass: faster-whisper base on CPU, giving fast provisional text. When an utterance closes, or the draft commits a sentence end at least 4 s in (12 s at most), the transcriber hands the audio of that piece (`StepUpdate.utterance_audio`) to the **final-pass worker** (`session._final_run`). That worker:

1. Re-detects the language on the whole sentence (auto mode).
2. Decodes it once with the accurate engine: Whisper small on the Iris Xe GPU through OpenVINO GenAI. The prompt is the previous final sentences, and it is dropped when the language changes.
3. Calls `TranscriptManager.finalize_utterance()`, which replaces the parked draft with immutable final segments, strictly in order.

If the final worker falls more than 2 pieces behind, the oldest pieces are finalized from their drafts (`source: "draft"`), so latency stays bounded. A final-pass error also falls back to the draft, so text is never lost. The UI shows three levels: final (black), draft awaiting final (grey), provisional (grey italic).

Why two-pass: the measurements in BENCHMARK_REPORT.md §3–4 show that re-decoding with Whisper small every 0.5 s cannot keep up on this CPU, and that base alone is too inaccurate for Vietnamese. With two-pass, small runs only once per sentence, on the GPU, in parallel with the CPU draft.

## Translation strategy

- It is incremental. Only newly finalized segments are translated, FIFO and once each. Earlier text is never re-translated.
- A *preview* of the open sentence is translated only when no finals are queued. Only the latest preview is kept, and older ones are dropped and counted.
- Terminology protection: glossary terms such as LLM, fine-tune, transformer and self-attention are replaced with `X0X` placeholders before translation and restored afterwards. In the benchmark this raised term preservation for OPUS-MT. See the report for the numbers.
- The direction comes from the segment's detected language in `auto` mode (en→vi, vi→en), or from a fixed mode.
- Isolation: CTranslate2 `inter_threads=1, intra_threads=2`, on a separate thread. ASR uses 4 threads. Translation results go back through the same event channel but never block the ASR worker.

## Three channels kept separate

1. **Original transcript.** `segment` and `partial` events, and `TranscriptStore` records of `kind: "segment"`.
2. **Translated transcript.** `translation` events, `kind: "translation"` records keyed by segment id.
3. **AI interpretation** (future: Gemini Free Tier / Ollama). Not implemented. It is reserved as a separate consumer of finalized segments, with its own record kind (e.g. `kind: "interpretation"`). It must never write into channels 1 or 2. The speech engine has no dependency on any LLM.

## How Module A / Module B plug in

```python
from speech_engine.config import EngineConfig
from speech_engine.session import StreamingSession
from speech_engine.audio import MicrophoneSource, AudioHub

hub = AudioHub()
mic = MicrophoneSource(hub.publish).start()             # one shared microphone

def module_a(ev):                                        # live notes: keywords, summaries (LLM later)
    if ev["type"] == "segment": ...
def module_b(ev):                                        # oral exam: evaluate finalized answers only
    if ev["type"] == "segment": ...

a = StreamingSession(EngineConfig(), module_a)
hub.subscribe(a.feed)
# Module B can start its own session on the same hub (e.g. per exam question), or reuse a's events.
```

- Both modules consume **finalized segments** for analysis. Provisional text is for display only.
- Loaded models are shared across sessions through `get_engine()`, and the per-engine lock serialises decodes. On this 4-core machine, two concurrent real-time sessions will roughly double the RTF. Prefer one session with fan-out of its events.
- An LLM integration should subscribe to `segment` events, batch them, and run asynchronously, the same way `TranslationService` does. Gemini and Ollama remain optional.

## WebSocket protocol

See the docstring at the top of `backend/server/app.py`. Binary frames are `uint32 LE sequence number` followed by PCM16 LE mono 16 kHz. The sequence number lets the server count dropped frames. After a disconnect the server keeps the session for 120 s. The client reconnects with `?session_id=…`, receives a `snapshot`, and flushes up to 120 s of audio it buffered while offline.

## Resource management

- Bounded queues: server audio queue at 30 s (overflow is dropped and counted), client offline buffer at 120 s, outgoing event queue at 2000 (oldest dropped), arrival clock at 300 s, latency samples at 500.
- Model cache: starting a session releases every model except the active one and the tiny language-ID helper.
- Warm-up: on server start, the default model, the language-ID helper and both translators are loaded and run once, so the first user decode is not penalised.

## 0.7.0 LLM path (current)

- **Provider order:** Gemini (`gemini-3.1-flash-lite`, auto-selected via `GeminiProvider.PREFERRED`) → Cloud (OpenAI-compatible, optional) → Ollama (offline).
- **Gemini request path:** `GeminiProvider.generate` → `_hedged` (primary; after 4 s or on a 503, the backup Flash-Lite model in parallel) → `_post` (adaptive read timeout, one same-model retry, drops thinkingConfig if rejected). Streams use `_post` with a 7 s read timeout.
- **Defense loop:**
  1. Q1 request with `build_plan=true` builds the exam plan first when the serving provider is a cloud model (`meta.plan` → the frontend stores `challenge.examPlan`).
  2. Each later request sends `qa[]` with `objective`, `target`, `verdict`, `demonstrated` and `misconception`.
  3. `defense_state()` turns these into the "Defense state" prompt block.
  4. `pick_objective()` assigns the next untested plan item.
  5. The model judges the last answer (`previous_answer`, `answer_shows`, `answer_error`, `builds_on`).
  6. Repeats are caught by `too_similar()` (lexical) plus `same_knowledge()` (LLM judge, cloud only, ambiguous band), with one bounded regeneration.
- **Mastery safety:** status changes automatically only when the evaluation is complete, comes from a reliable provider (Gemini or Cloud), and has confidence other than `low` (`ChallengePage.tsx`).
