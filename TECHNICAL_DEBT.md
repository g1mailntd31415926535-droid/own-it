# Technical debt and known limitations

## Learning application (0.4.0)

| # | Item | Impact | Plan |
|---|---|---|---|
| A1 | The microphone flows (Listen, Presentation, Defense) are verified by backend tests with real audio over the WebSocket, but **not yet in a browser with a real microphone** | The UI timing and gating need a human test | Manual checklist. Later: Playwright with fake audio capture. |
| A2 | Gemini is untested: no API key was available during development. The Gemini provider (ListModels discovery, 429 `retryDelay`) follows the public REST API, and the rate-limit logic is covered by fake-provider tests | First real call may surface API differences | Add the key; Settings shows status and errors. |
| A3 | The local fallback (qwen2.5:3b) is a weak examiner: measured, it reversed a basic fact, and an evaluation took ~98 s | Local evaluations must not be trusted blindly | Evaluations are labelled and never change status automatically. Prefer Gemini. A larger local model needs more RAM. |
| A4 | Evidence grounding is lexical/fuzzy (difflib ≥ 0.85) | Paraphrased but valid evidence can be dropped, making a criterion "not assessed" | Acceptable bias toward under-claiming. Could add semantic matching. |
| A5 | "Misconception resolved" in Progress is a word-overlap heuristic | It can be wrong | Labelled as heuristic in the UI. |
| A6 | Interrupted defense and presentation restart from the beginning of that phase after a reload | Lost partial answers | Rare; research and evaluation do resume. |
| A7 | Several `any` types at the API boundary (status/models JSON) | Weaker typing | Generate types from the pydantic schemas. |
| A8 | The transcript list is not virtualised | Very long sessions (2 h+) may render slowly | Virtualise (see ROADMAP). |
| A9 | Browser TTS voices depend on the OS. If no English voice exists, the question stays text-only (detected by a start timeout) | Less natural defense | Settings lets you pick or test a voice. |
| A10 | The SPA catch-all is served by FastAPI only for the built app; dev mode uses Vite on 5173 | Two URLs during development | Documented. |
| A11 | Gemini free tier: Google may use the submitted text to improve its products | Privacy | The user is asked before the first send. Ollama offers a private option. |

## 0.5.0 additions

| # | Item | Impact | Plan |
|---|---|---|---|
| B1 | qwen2.5:3b examiner quality is weak (measured in Testing mode): question 2 nearly repeated question 1 instead of responding to the answer | Adaptive defense needs a stronger model | Use Gemini. Testing mode lets you compare providers side by side. |
| B2 | The reel motion curve is duplicated in `reelMotion.test.ts` | Drift risk | Extract it to a shared module. |
| B3 | In dev mode, hot-reloading the Defense screen regenerates the current question | Dev only | None needed for production builds. |
| B4 | Chat streaming has no token-level rate accounting for Gemini | Heavy chat use can hit the free-tier RPM limit | 429s are already handled (cooldown + fallback). |

## 0.6.0 additions

- **Small local model limits.** qwen2.5:3b leaves `previous_answer` at "none" and only partly follows "write an incorrect answer". Its exam plans can contain wrong "claims". Gemini or the cloud provider is needed for reliable adaptation and evaluation.
- **Latency on CPU.** Evaluation takes 70-100 s on Ollama. Q2 can take ~20 s in Testing mode because the background plan runs first.
- **Q1 in Testing mode has no plan.** Plan generation starts after Q1 to keep Q1 fast, so Q1 and Q2 can overlap topically.
- **Kokoro licensing.** espeak-ng (GPL-3.0) is pulled in for phonemisation. It is fine for self-hosted use, but redistribution needs care.
- **Mic check thresholds.** -32 dBFS speech, -45 dBFS noise and 15 dB SNR are heuristics, not calibrated per device.

## Speech engine (unchanged from 0.3)
1. Latency above target: vi provisional p50 about 3.8 s, sentence end → final about 7.6 s (on AC power).
2. Intra-sentence code-switching is not detected per word.
3. The OpenVINO engine has no language-ID API. Language ID uses the faster-whisper draft or tiny model.
4. Two concurrent sessions share one model. The defense starts sessions one at a time, so this is not an issue there.
5. The 60-minute soak, noise and fast-speech scenarios have not been run.
6. torch and transformers stay in `.venv` for conversion and the VinAI tokenizer (~1 GB).

## 0.7.0 status

- **A2 resolved:** Gemini was tested with a real key. See CHANGELOG 0.7.0 for the measured models and latencies.
- **B1 / A3 mitigated:** Gemini is primary. Ollama 3B stays as the offline fallback, and its evaluations stay "not reliable" (no automatic status change).
- **New C1. Free-tier variance.** Gemini Flash-Lite median latency is low, but 10-30 s stalls and 503 "high demand" are frequent. Hedged requests bound them for JSON tasks. Chat streaming is not hedged, so chat TTFT varied from 2.5 to 16 s. Next step: hedge or race the first chunk, or fall back to a warm Ollama for chat after ~5 s without a first token.
- **New C2. Flash-Lite drilling.** On the Overfitting scenario, with an incorrect first answer, Q2 still moved to the plan's second misconception (regularization). That is related but not a direct drill. Answer-first instructions improved other scenarios. A stronger model (non-lite Flash) would help once it is not overloaded.
- **New C3.** Predefined Testing-mode answers are generic, so a "correct" sample answer may not answer the question actually asked. The evaluator then (rightly) flags it. Use "Adapt to this question" for realistic tests.
- **New C4.** Gemini free tier: Google may use submitted text to improve its products (unchanged, disclosed in the app).
