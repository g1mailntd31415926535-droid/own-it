# Own It

**Don't just collect knowledge. Own it.**

> Own It doesn't just answer your questions. It asks you questions, too.
> Know what you know. Discover what you don't.

Own It is a local-first learning app. It listens to lectures, talks and conversations (English and Vietnamese) and helps you keep the concepts worth keeping. Then it makes you *prove* you understand them: you research a concept, explain it closed-book out loud, and defend it against an AI examiner that asks adaptive spoken follow-up questions.

---

## The problem

We consume more information than ever: lectures, podcasts, meetings, videos. Most tools help us **collect** it, with transcripts, summaries, highlights and AI answers. Collecting is not understanding, though. A saved summary feels like knowledge until someone asks *"why?"* or *"what happens if…?"*, and the gap shows.

Chat assistants make this worse in one way: they answer every question, so we rarely have to produce an explanation ourselves. Explaining something from memory, and being questioned on it, is one of the most effective ways to find out what you actually understand.

## Product vision

Own It turns passive acquisition into active mastery through one learning cycle:

**Listen → Understand → Collect → Research → Explain → Defend → Evaluate → Improve**

The AI acts less like an oracle that answers and more like an examiner that asks. It probes your reasoning, follows up on what you said, and shows you, with quotes of your own words as evidence, what you know and what you don't.

## Core features

### Module A: Knowledge acquisition (Listen)
- **Live microphone transcription** for English and Vietnamese (Auto mode detects which), fully on your computer.
- **English ↔ Vietnamese translation** with Original / Translation / Bilingual views.
- **AI Analysis**: main arguments, important concepts and open questions, refreshed every few minutes or on demand.
- **Specialized keyword extraction**: study-worthy concepts are *suggested* and never saved automatically.
- **Conversational AI Chat**: multi-turn and streamed. It separates *what the speaker said* (with clickable `[mm:ss]` citations) from *added AI knowledge*.
- **Session reports** with summary and TXT/Markdown export.

### Module B: Knowledge mastery (Library, Challenge, Progress)
- **Knowledge Library** of saved concepts with categories, original contexts, status and attempt history.
- **Vertical keyword reel** that picks the next concept: **Smart** (weighted toward what needs review), **Random**, or **Direct**.
- **Timed independent research** with autosaved notes. Use any source you like.
- **Closed-book oral presentation**: explain the concept from memory into the microphone.
- **Knowledge Defense**: two adaptive AI questions by default, spoken aloud (Kokoro neural voice, with the browser voice as fallback) with the identical text on screen. The microphone stays muted while the examiner speaks.
- **Evidence-based evaluation**:
  - a rubric covering accuracy, understanding, application and critical thinking;
  - verbatim quotes of your own words as evidence;
  - misconceptions with corrections;
  - examiner confidence.
- **Knowledge Debt** (active concepts not yet mastered) and **Progress History** with score trends and recurring misconceptions.

## The learning workflow

1. **Listen.** Record a lecture or talk. Watch the live transcript and translation, and chat with the AI about it.
2. **Collect.** Save suggested keywords to your Library (duplicates can be merged).
3. **Pick.** Roll the reel in Challenge.
4. **Research.** Study the concept independently on a timer (30 min default).
5. **Explain.** Give a closed-book spoken explanation (5 min default).
6. **Defend.** Answer two spoken follow-up questions that adapt to your explanation and to your previous answer.
7. **Evaluate.** Read the assessment and the proposed status (New / In Progress / Needs Review / Mastered).
8. **Improve.** Knowledge Debt and Progress show what to revisit. Smart selection brings it back.

## How the examiner adapts

- While you present, the examiner builds private notes from your finalized transcript: your claims, possible misconceptions, gaps and test objectives.
- Every question carries an explicit **defense state**:
  - what was already tested;
  - what you have demonstrated;
  - which misconceptions appeared;
  - what is still untested.
- Question 2 first judges your previous answer: *correct*, *incomplete*, *incorrect* or *no answer*.
  - A correct answer moves to a new objective.
  - An incomplete or wrong answer gets a diagnostic follow-up on the specific error, quoting your words.
- Repeats are blocked by a lexical guard plus, when it is unsure, a short LLM check of whether two questions test the same knowledge.
- **Mastery safety:** a concept is never set to Mastered automatically when the evaluation is incomplete or the examiner reports low confidence. Evaluations from the small offline model never change status automatically either.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser (React + TypeScript + Vite)"]
    UI[Listen · Library · Challenge · Progress]
    DB[(IndexedDB via Dexie<br/>all user data)]
    MIC[Microphone<br/>AudioWorklet 16 kHz]
    UI <--> DB
  end
  subgraph Backend["Local backend (Python · FastAPI) — 127.0.0.1 only"]
    WS[WebSocket speech session]
    ASR1[Draft ASR<br/>faster-whisper base INT8 · CPU]
    ASR2[Final ASR<br/>Whisper small INT8 · OpenVINO · Intel iGPU]
    MT[OPUS-MT INT8<br/>EN ↔ VI translation]
    TTS[Kokoro-82M<br/>examiner voice]
    LLM[LLM scheduler<br/>priorities · rate limits · fallback · schema validation]
  end
  MIC -- PCM frames --> WS --> ASR1 --> ASR2 --> MT
  WS -- partial / final segments --> UI
  UI -- REST / NDJSON stream --> LLM
  UI -- question text --> TTS
  LLM --> G[Gemini API · free tier<br/>gemini-3.1-flash-lite]
  LLM --> O[Ollama · local<br/>qwen2.5:3b fallback]
```

- Audio is processed in memory and **never stored**. Only text goes to IndexedDB.
- API keys stay in the backend's local `.env` and are never sent to the browser.
- The backend refuses non-loopback clients.

More detail: [ARCHITECTURE.md](ARCHITECTURE.md).

## Technology stack

| Layer | Technology |
|---|---|
| Frontend | React 19, TypeScript, Vite, Tailwind CSS, Dexie (IndexedDB), react-markdown |
| Backend | Python 3.12, FastAPI, WebSocket, Uvicorn |
| Speech recognition | faster-whisper (CTranslate2) base INT8 for live drafts; Whisper small INT8 on OpenVINO GenAI (Intel Iris Xe) for final text; Silero VAD |
| Translation | Helsinki-NLP OPUS-MT en↔vi, CTranslate2 INT8 |
| LLM | Google Gemini API (free tier, `gemini-3.1-flash-lite`, Flash-Lite backups); Ollama `qwen2.5:3b` offline fallback; optional OpenAI-compatible free tier (Groq / Cerebras / OpenRouter) |
| Text-to-speech | Kokoro-82M INT8 (kokoro-onnx), browser SpeechSynthesis fallback |
| Tests | pytest, Vitest, fake-indexeddb |

Developed and measured on Windows 11: Intel Core i7-1185G7, Intel Iris Xe Graphics, 16 GB RAM, no NVIDIA GPU.

## Installation (Windows)

**Requirements:**
- Windows 10/11;
- Python 3.12 and Node.js 20+;
- Chrome or Edge;
- about 3 GB of free disk space;
- an Intel GPU is recommended for the final ASR pass (it falls back to CPU, slower).

```powershell
git clone <your-fork-url> own-it
cd own-it

# One-time setup: Python venv, dependencies, models, frontend build, .env from .env.example
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1

# Run: backend + built UI on one port
powershell -ExecutionPolicy Bypass -File scripts\launch.ps1
```

Open **http://127.0.0.1:8765**.

For development with hot reload:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\launch.ps1 -Dev
```

Then open **http://127.0.0.1:5173**.

### Models

Models are **not** in the repository. `scripts\setup.ps1` downloads them into `models\` (about 1.7 GB):

| Model | Source | Script |
|---|---|---|
| faster-whisper tiny/base/small | Hugging Face `Systran/faster-whisper-*` | `scripts\download_models.py --groups fw` |
| Whisper tiny/base/small INT8 (OpenVINO) | Hugging Face `OpenVINO/whisper-*-int8-ov` | `--groups ov` |
| Kokoro-82M INT8 + voices | kokoro-onnx GitHub release `model-files-v1.0` | `--groups tts` |
| OPUS-MT en↔vi | Hugging Face `Helsinki-NLP/opus-mt-*`, converted to CTranslate2 INT8 (needs a one-time CPU PyTorch install) | `scripts\convert_translation_models.py` |

Optional offline LLM: install [Ollama](https://ollama.com), then run `ollama pull qwen2.5:3b`.

## Gemini API configuration (free)

1. Create a free key at <https://aistudio.google.com/apikey>. **Do not enable billing.**
2. In the app, go to **Settings → AI providers**, paste the key, and press Save. Or put `GEMINI_API_KEY=...` in `.env`.
   - `.env` is git-ignored. The key never reaches the browser.
3. Leave the model on **Auto**.
   - The app uses `gemini-3.1-flash-lite`, which was the most reliable free-tier model in our tests on 2026-11-26.
   - If Google reports it overloaded, or it stalls, the request also goes to another Flash-Lite model in parallel.
   - If Gemini is unavailable, the app falls back to Ollama.

Without any AI provider, recording, transcription, translation, the library, the reel, research and closed-book recording still work. AI features show "AI unavailable" and can be retried. **Nothing is faked.**

## Local demonstration (about 5 minutes)

1. **Library → Load demo library.** This loads 16 sample concepts, 3 sessions and 15 historical assessments. They are all labelled *sample*, kept out of your real progress, and removable in one click.
2. **Challenge → ROLL.** The reel picks a concept. Press **Start research** to see the timer and notes.
3. **Settings → Testing mode.** Choose *Overfitting in Machine Learning*, which has planted misconceptions, then press **Skip to Knowledge Defense**.
4. Listen to the spoken question. Answer by microphone, or press **Insert test answer → Incorrect**. Question 2 adapts to that answer. Then insert **Correct**.
5. Read the evaluation: rubric scores with quoted evidence, misconceptions and corrections, proposed status, and examiner confidence. Test attempts never change your real mastery.
6. **Listen → Start.** Speak English or Vietnamese and watch the transcript and translation. Ask the Chat a question, then **Stop** for the session report.
7. **Progress** shows Knowledge Debt and score history.

## Benchmark results (measured, with limitations)

All numbers were measured on the hardware above. Scripts and raw results are in `benchmarks/`.

### LLM: five Knowledge Defense test scenarios (2026-11-26)
Scenarios: Gradient Descent, RAG, Overfitting, Quantum Computing, Critical Thinking.

| | Gemini `gemini-3.1-flash-lite` (free tier) | Ollama `qwen2.5:3b` (local CPU) |
|---|---|---|
| Defense question 1 (Gemini time includes building the exam plan) | median 9.3 s (4.4–13.1) | median 15.3 s |
| Defense question 2 | median 2.9 s (2.4–12.2) | median 20.7 s |
| Evaluation | median 4.0 s (3.7–6.7) | median 107 s (66–255)* |
| Verdict on the first answer matches its known quality | 5/5 | 0/5 |
| Question 2 repeats question 1 | 0/5 | 0/5 |
| Chat time to first token (3 prompts) | 2.5 / 8.2 / 16.0 s | 2.4 s cold, 0.3 s warm |

\*The Ollama run overlapped with Gemini runs on the same CPU, which inflates its tail.

**Limitations:**
- Five scenarios is a small sample.
- Gemini free-tier latency varies a lot: we saw frequent 503 "high demand" responses and 10–30 s stalls on newer Flash models.
- In one scenario, with an incorrect first answer, Flash-Lite moved to a related misconception instead of drilling the error directly.

Raw data: `benchmarks/results/defense_compare_*.json`.

### Speech recognition (FLEURS dev clips plus live streaming tests)

| Configuration | English WER | Vietnamese WER | Provisional text p50 |
|---|---|---|---|
| Two-pass: base draft (CPU) + small final (Iris Xe GPU) | ~0.04 | ~0.23–0.24 | en ~2.0 s, vi ~3.8 s |

**Limitations:**
- These are read-speech benchmark clips. **Real microphone quality is noticeably weaker**, and below commercial services, especially for Vietnamese, accents, noise and code-switching.
- Latency is higher on battery power.
- Vietnamese provisional text is slower than the 1–2 s target.

Full details: [BENCHMARK_REPORT.md](BENCHMARK_REPORT.md).

## Privacy

- **Audio never leaves your computer and is never stored.** Recognition and translation run locally.
- All learning data (transcripts, concepts, attempts) lives in your browser's IndexedDB. It is per browser and per origin. Settings offers backup export/import and delete-all.
- When Gemini is used, **text** (finalized transcript excerpts, your explanation and answers, chat messages) is sent to Google, and the app asks before the first send. **On the free tier, Google may use submitted content to improve its products.** Use Ollama for confidential material.
- API keys are stored only in the local `.env`, which is git-ignored.

## Known limitations

- **Speech recognition** is good enough for study notes, but it is not production-grade transcription. Expect errors in technical terms, Vietnamese, noisy rooms and mixed-language sentences.
- **The assessment is AI-generated feedback, not a validated measure of mastery.** Scores come from a language model with grounding rules (evidence must be your verbatim words) and can still be wrong. Treat them as a study aid.
- **The Gemini free tier** has variable latency and quotas, and Google may use the data. Chat streaming is not hedged against stalls.
- **The offline fallback** (qwen2.5:3b) is slow on CPU and a weak examiner, so its evaluations never change status automatically.
- **No public web demo.** The app depends on local speech models and an Intel GPU path. Free static hosting cannot run the backend, and free CPU containers cannot keep up with live speech. Demo it locally, or by video.
- Developed and tested on Windows with Chrome and Edge only.

More: [TECHNICAL_DEBT.md](TECHNICAL_DEBT.md).

## Roadmap

- Hedge chat streaming, or fall back to a warm local model when the first token is slow.
- Grounded evaluation against reference material that the learner attaches.
- Opt-in spaced-review reminders driven by Smart selection weights.
- Playwright end-to-end tests with fake microphone input.
- Better Vietnamese and code-switched ASR.
- One-click desktop packaging and a model download progress UI.

See [ROADMAP.md](ROADMAP.md).

## Tests

```powershell
.\.venv\Scripts\python -m pytest -m "not slow"     # fast: LLM layer, streaming logic, Unicode regression (fake providers)
.\.venv\Scripts\python -m pytest -m slow           # real models, WebSocket, end-to-end learning cycle (needs models + Ollama)
cd frontend; npm.cmd test; npm.cmd run typecheck   # domain rules, Dexie repository, chat stream decoding
```

## Acknowledgments and licenses

Own It builds on excellent open work:
- **Speech and translation:** OpenAI Whisper, faster-whisper / CTranslate2 (SYSTRAN), OpenVINO, Silero VAD, Helsinki-NLP OPUS-MT.
- **Voice:** Kokoro-82M by hexgrad and kokoro-onnx.
- **LLMs:** Google Gemini API, Ollama, Qwen2.5.
- **Data:** the FLEURS dataset for benchmarks.

Each third-party component keeps its own license. Some have notable terms:
- Qwen2.5-3B uses the Qwen Research License.
- espeak-ng, used by kokoro-onnx for phonemisation, is GPL-3.0.
- The optional VinAI translator is AGPL-3.0 and is not enabled by default.

See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md). Models are downloaded by the setup script and are **not** redistributed in this repository.

The Own It source code in this repository is released under the [MIT License](LICENSE). That license covers only the project's own code, not third-party models, datasets or services.

Own It was developed with substantial AI-assisted coding (Claude Code). Product direction, decisions and testing were done by the author.
