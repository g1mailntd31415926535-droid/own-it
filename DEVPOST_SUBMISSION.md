# Own It

## Tagline

**Don't just collect knowledge. Own it.**
Own It doesn't just answer your questions. It asks you questions, too.

## Inspiration

We have never had more ways to *collect* knowledge: lecture recordings, transcripts, AI summaries, saved highlights, chat assistants that answer anything instantly. Yet the familiar feeling remains. You "learned" something last week, and you can't explain it today.

Collecting feels like learning, but understanding only shows when you have to explain an idea in your own words and defend it under questioning. That is what a good teacher, a thesis committee or a tough interviewer does. Most AI learning tools go the other way and make answers effortless.

We wanted to flip the role of the AI: from an assistant that answers your questions to an examiner that asks you questions. **Know what you know. Discover what you don't.**

## What it does

Own It is a local-first learning app built around one cycle:

**Listen → Understand → Collect → Research → Explain → Defend → Evaluate → Improve**

**Module A: Knowledge acquisition**
- Live microphone transcription in English and Vietnamese, running entirely on your own computer.
- English ↔ Vietnamese translation, with original, translated and bilingual views.
- AI Analysis of the main arguments and concepts, plus a conversational AI Chat. The chat keeps *what the speaker said* (with clickable timestamps) separate from *what the AI adds*.
- Suggested specialized keywords that you choose to save. Session reports with export.

**Module B: Knowledge mastery**
- A personal **Knowledge Library** of saved concepts.
- A gold **vertical keyword reel** that picks what to practise next (Smart, Random or Direct). Smart weights concepts that need review.
- **Timed independent research**, then a **closed-book oral presentation** into the microphone.
- **Knowledge Defense**: two adaptive follow-up questions, spoken aloud by a local neural voice with the same text on screen.
  - The second question responds to how you answered the first: it drills into an error or a gap, or moves to new ground when you were right.
- An **evidence-based evaluation**:
  - rubric scores backed by verbatim quotes of your own words;
  - misconceptions with corrections;
  - the examiner's confidence;
  - a proposed mastery status.
- **Knowledge Debt** (what you've collected but not yet mastered) and **Progress History**.

## How we built it

- **Frontend:**
  - React, TypeScript and Vite, with Tailwind CSS.
  - All user data lives in the browser's IndexedDB through Dexie, with backup and restore.
  - Audio is captured with an AudioWorklet and streamed over a WebSocket.
- **Speech engine:** a Python / FastAPI backend with a **two-pass recognizer** designed for an ordinary laptop without an NVIDIA GPU.
  - faster-whisper *base* (INT8, CPU) produces fast provisional text.
  - Each sentence is then re-decoded by Whisper *small* (INT8) on the **Intel Iris Xe GPU via OpenVINO**.
  - We benchmarked 12+ engine configurations on real FLEURS speech before choosing this design.
- **Translation:** OPUS-MT en↔vi, converted to CTranslate2 INT8.
- **LLM layer:**
  - The provider abstraction uses the **Gemini API free tier** (`gemini-3.1-flash-lite`), with Ollama (`qwen2.5:3b`) as an offline fallback.
  - A priority scheduler handles rate limits, cooldowns, caching, de-duplication and cancellation.
  - Every output is schema-validated.
  - Evidence quotes are checked against the learner's real transcript, and unverifiable quotes are dropped.
- **Examiner:**
  - It builds private notes during your presentation: claims, misconceptions, gaps and objectives.
  - It carries an explicit **defense state** between questions: tested objectives, demonstrated knowledge, misconceptions and untested objectives.
  - It blocks repeated questions with a lexical guard plus a semantic LLM check.
- **Voice:** Kokoro-82M (INT8 ONNX) for a natural local examiner voice, with browser speech synthesis as fallback. The microphone is gated while the examiner speaks.

## Challenges we ran into

- **Real-time speech on a laptop.** A single accurate model on CPU couldn't keep up with live speech, and the fast model was too inaccurate for Vietnamese. The two-pass CPU + integrated-GPU design was our answer. We measured English WER of about 0.04 and Vietnamese of about 0.24 on benchmark clips. Real microphone audio is still noticeably harder.
- **Making the second question actually listen.** Early versions often re-asked the first question in other words. Word-overlap checks alone weren't enough. We added explicit state tracking, answer-first adaptation rules and a semantic repetition check.
- **Small local models aren't good examiners.** On our five test scenarios, the 3B local model judged none of the first answers correctly, and an evaluation took 1–4 minutes on CPU. Gemini Flash-Lite judged all five correctly, with a median of about 3 s for question 2 and about 4 s for evaluation. So local evaluations never change mastery automatically.
- **Free-tier reality.** The newest Gemini Flash models were frequently overloaded ("high demand", stalls of 10–30 s+). We measured the alternatives and chose Flash-Lite. We added hedged requests: if one model stalls, the same request goes to a backup model in parallel.
- **A Unicode bug in the final hours.** Vietnamese chat replies appeared as "ChÃ o báº¡n". The HTTP library assumed ISO-8859-1 for server-sent events without a charset. We fixed it at the source and added regression tests that split every multi-byte character across network chunks, covering Vietnamese, Japanese, Chinese and English.

## Accomplishments that we're proud of

- A complete learning loop, from a live lecture to a defended, evidence-based assessment, running on an ordinary Windows laptop.
- An AI examiner that **asks** instead of **answers**, adapts its second question to your first answer, and cites your own words as evidence.
- An honest system:
  - no fabricated results; when the AI is unavailable, the app says so;
  - low-confidence or local-model assessments never mark a concept as mastered;
  - every benchmark number in our docs comes from a measured run.
- Privacy by design: audio never leaves the machine and is never stored, and all learning data stays in the browser.
- Everything is free: open models, local inference and a free-tier API with billing disabled.

## What we learned

- Retrieval and explanation are where learning happens. The hardest product decision was making the AI *ask* more and *answer* less.
- Adaptive questioning needs **state**, not just a better prompt: what was tested, what was demonstrated, what went wrong.
- Measure before choosing. Our intuitions about models were often wrong:
  - the "newest" Gemini model was the least usable on the free tier that day;
  - a CPU + integrated-GPU split beat any single-model setup.
- Grounding rules (quotes must match the learner's words) are a cheap and effective defence against fabricated feedback.

## What's next for Own It

- More robust Vietnamese and code-switched speech recognition.
- Evaluation grounded in reference material the learner attaches, rather than model knowledge alone.
- Opt-in spaced-review reminders driven by the Smart selection weights.
- Faster, hedged chat streaming and better offline examiner models as they become feasible on laptops.
- Automated end-to-end tests with simulated microphone input, and one-click desktop packaging.

## Built with

React · TypeScript · Vite · Tailwind CSS · Dexie.js · IndexedDB · Python · FastAPI · WebSocket · faster-whisper · CTranslate2 · OpenVINO · Whisper · Silero VAD · OPUS-MT · Kokoro-82M · kokoro-onnx · Google Gemini API · Ollama · Qwen2.5 · pytest · Vitest

## AI-assisted development disclosure

Own It was built with substantial help from AI coding assistants (Anthropic's Claude Code).
- The AI wrote and refactored much of the code, ran benchmarks and tests, and drafted documentation, including this submission.
- The author defined the product vision and requirements, made the design and trade-off decisions, reviewed the work, and did the hands-on product testing and approval.
- All performance figures come from real measured runs in this repository (`benchmarks/`), not from AI estimates.
- At runtime the app uses AI models for transcription, translation, analysis, questioning and evaluation, as described above.
