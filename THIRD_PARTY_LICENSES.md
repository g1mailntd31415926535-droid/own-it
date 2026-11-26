# Third-party licenses

Every component is free and runs locally. No paid API, cloud service, or account is needed at runtime.
Licenses for models were read from the Hugging Face Hub metadata on 2026-11-25 (`HfApi().model_info(...).card_data.license`).
Package licenses are the ones their projects publish. Check the upstream repositories before you redistribute.

## Models (downloaded to `models/`, not committed)

| Component | Used for | License | Notes |
|---|---|---|---|
| OpenAI Whisper tiny/base/small (weights) | ASR | MIT (github.com/openai/whisper). The HF card `openai/whisper-small` says Apache-2.0. | Both licenses are permissive. |
| `Systran/faster-whisper-{tiny,base,small}` | ASR (CTranslate2 conversion) | MIT | **Default engine** |
| `OpenVINO/whisper-{tiny,base,small}-int8-ov` | ASR (OpenVINO GenAI) | Apache-2.0 | |
| `ggerganov/whisper.cpp` `ggml-{tiny,base,small}.bin` | ASR (benchmark only) | MIT | |
| Silero VAD v6 (`silero_vad_v6.onnx`, ships with faster-whisper) | Voice activity detection | MIT | |
| `Helsinki-NLP/opus-mt-en-vi`, `opus-mt-vi-en` | Translation (CTranslate2 INT8) | Apache-2.0 | **Default translator** |
| `vinai/vinai-translate-en2vi-v2`, `vi2en-v2` | Translation (benchmark only, optional) | **AGPL-3.0** | Copyleft. If you ship a network service that uses it, you must release your source under AGPL. It is not enabled by default. |

## Python packages

| Package | License |
|---|---|
| faster-whisper | MIT |
| CTranslate2 | MIT |
| onnxruntime | MIT |
| openvino, openvino-genai, openvino-tokenizers | Apache-2.0 |
| sentencepiece | Apache-2.0 |
| numpy | BSD-3-Clause |
| soundfile | BSD-3-Clause |
| sounddevice | MIT |
| huggingface_hub | Apache-2.0 |
| FastAPI | MIT |
| uvicorn | BSD-3-Clause |
| websockets | BSD-3-Clause |
| psutil | BSD-3-Clause |
| jiwer | Apache-2.0 |
| sacrebleu | Apache-2.0 |
| pytest | MIT |
| py-cpuinfo | MIT |
| pywhispercpp (benchmark only) | MIT |
| WhisperLiveKit (benchmark only, separate `.venv-wlk`) | Apache-2.0 |
| PyTorch (one-time model conversion only, not used at runtime) | BSD-3-Clause |
| transformers (conversion + optional VinAI tokenizer) | Apache-2.0 |

## AI services and local models used by the learning app (0.4.0)

| Component | License / terms | Notes |
|---|---|---|
| Google Gemini API (free tier) | Gemini API Additional Terms of Service | Optional. Requires the user's own free key, and billing must stay disabled. Free-tier inputs may be used by Google to improve products, and the app tells the user so. |
| Ollama | MIT | Optional local runtime |
| `qwen2.5:3b` (Qwen2.5-3B-Instruct) | **Qwen Research License** (not Apache-2.0, unlike most Qwen2.5 sizes) | Already installed on this machine. Fine for personal and research use. Check the license before commercial use, or switch to another model in Settings (e.g. an Apache-2.0 model). |
| requests | Apache-2.0 | Backend HTTP client |
| pydantic | MIT | Schema validation |
| Inter typeface (Google Fonts) | SIL Open Font License 1.1 | Falls back to Segoe UI offline |

## Examiner voice (text-to-speech)

| Component | License | Use / note |
|---|---|---|
| Kokoro-82M (hexgrad), INT8 ONNX export | Apache-2.0 | Local neural English voice for Knowledge Defense questions (`models/tts/`, ~115 MB with the voice pack). |
| kokoro-onnx 0.6.1 | MIT | ONNX Runtime wrapper for Kokoro. |
| espeak-ng (bundled via espeakng-loader / phonemizer-fork) | GPL-3.0 | Grapheme-to-phoneme step used by kokoro-onnx. Run as a separate local library; acceptable for a self-hosted personal app, but redistributing a bundled binary would carry GPL-3.0 obligations. |
| Piper TTS | GPL-3.0 (current piper1-gpl releases) | Considered, **not used**: GPL-3.0 licence; Kokoro (Apache-2.0) is the community-ranked more natural option and was measured fast enough here. |
| Browser SpeechSynthesis | Built into the browser/OS | Fallback when Kokoro is unavailable. |

## Frontend packages

| Package | License |
|---|---|
| React, react-dom | MIT |
| Vite, @vitejs/plugin-react | MIT |
| Tailwind CSS, @tailwindcss/vite | MIT |
| TypeScript | Apache-2.0 |
| Vitest | MIT |
| Dexie.js, dexie-react-hooks | Apache-2.0 |
| React Router | MIT |
| fake-indexeddb (tests only) | Apache-2.0 |

## Data (benchmarks only, in `data/`, not committed)

| Dataset | License | Use |
|---|---|---|
| Google FLEURS (`google/fleurs`), dev split, `vi_vn` and `en_us` | CC-BY-4.0 | 40 + 40 real speech clips with reference transcripts. 149 en↔vi parallel sentences (matched by FLoRes sentence id) for translation BLEU/chrF. |
| Windows SAPI voices (Microsoft David / Zira) | Built into Windows | **Synthetic** English technical-terminology clips. Every report labels them as synthetic. |

Attribution: FLEURS. Conneau et al., "FLEURS: Few-shot Learning Evaluation of Universal Representations of Speech", 2022.
