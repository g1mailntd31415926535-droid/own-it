# Roadmap

## Milestone 1: Speech Engine. Done (0.1–0.3)
Two-pass local ASR, EN/VI translation, language modes, reconnect. See BENCHMARK_REPORT.md.

## Milestone 2: Learning application. Implemented in 0.4.0, waiting on your manual tests
- [x] App shell, design system, IndexedDB persistence, backup and restore
- [x] Module A: live workspace, AI analysis/keywords/chat, session reports
- [x] Module B: library, keyword reel, research, closed-book presentation, spoken defense, evaluation, mastery, Knowledge Debt, progress
- [x] Gemini + Ollama provider abstraction with rate-limit handling
- [ ] **Manual end-to-end run with a real microphone and a Gemini key** (see the checklist in the final report)
- [ ] Tune the defense/evaluation prompts with real attempts (Gemini)

## Next (ordered by value)
0. ~~Gemini key + five-scenario comparison~~ done in 0.7.0. Next: hedge or race the first chat chunk (Gemini TTFT varies 2.5-16 s). Try non-lite Flash for evaluation when it is not overloaded.
0. Build the exam plan before Q1 when the presentation is long enough (trades ~8 s of Q1 latency for better question spread).
1. Gemini structured output via `responseSchema` (stricter than JSON mode plus validation).
2. Grounded evaluation with sources: let the learner attach reference text, and verify corrections against it instead of relying on model knowledge.
3. Spaced-review reminders from the Smart weights (no quotas, opt-in).
4. A virtualised transcript list for multi-hour sessions (today: memoised rows + `content-visibility`).
5. Playwright E2E tests with Chromium's fake audio capture (`--use-file-for-fake-audio-capture`), to automate the microphone flows.
6. Accessibility pass: focus order in dialogs, keyboard shortcuts for record/pause, screen-reader live regions for questions.
7. Desktop packaging (one-click launcher), and model download progress in the UI.
8. The remaining speech items: 60-minute soak test, technical/noise scenarios, WhisperLiveKit comparison.
