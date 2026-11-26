# Benchmark report

Machine: Intel Core i7-1185G7 (4C/8T, AVX-512 VNNI), Intel Iris Xe (driver 32.0.101.7088), 16 GB RAM, Windows 11 Pro, Python 3.12.10.
Date: 2026-11-25. Raw JSON for every number is in `benchmarks/results/`. Scripts are listed in README.md.

**Legend.** **Measured** means produced by a script in this repo on this machine. **Estimate** means reasoned, not measured. **Untested** means not run.
**Power state matters.** On battery, the same decode is measured to be **2.0–2.4× slower** (smoke test: vi RTF 0.052 → 0.094, en 0.097 → 0.237). Every streaming row below states its power state. Background apps (browser, IDE) were running during all runs, as in real use.

## 1. Data

| Set | Content | Real / synthetic |
|---|---|---|
| FLEURS dev `vi_vn` | 40 clips, 462 s, read speech with reference transcripts | Real (CC-BY-4.0) |
| FLEURS dev `en_us` | 40 clips, 354 s | Real |
| FLEURS parallel | 149 en↔vi sentence pairs (shared FLoRes ids) | Real |
| Streaming scenarios | built from FLEURS clips: `vi`, `en`, `mixed` (alternating en/vi sentences), `continuous` (20 clips, 0.2 s gaps, ~3.6 min) | Real audio, constructed sequence |
| `technical` | 8 English AI-terminology sentences, Windows SAPI TTS | **Synthetic** (scripted, not run in the final round) |
| `fast`, `noise` | 1.3× resample / babble noise at 5 dB SNR from other FLEURS clips | Synthetic transforms (scripted, **not run** in the final round) |

Text normalisation: lower-case, punctuation removed. For Vietnamese, lone digits 0–10 are mapped to words, because Whisper writes "Một" as "1".

## 2. Offline accuracy and speed (whole clips, measured)

Greedy decoding (beam 1), INT8, 4 threads. 40 + 40 clips, except whisper.cpp base/small (12 + 12, to save time).
Power: mixed. Most runs were on battery and the first faster-whisper rows overlapped a pip install, so **compare WER across rows, but treat RTF only as relative.**

| Engine | Model | Device | WER vi | CER vi | WER en | CER en | RTF vi | RTF en | Peak RAM MB |
|---|---|---|---|---|---|---|---|---|---|
| faster-whisper | tiny | CPU | 0.596 | 0.311 | 0.134 | 0.056 | 0.107 | 0.117 | 231 |
| faster-whisper | base | CPU | 0.427 | 0.212 | 0.089 | 0.037 | 0.171 | 0.222 | 302 |
| faster-whisper | small | CPU | **0.210** | 0.100 | 0.061 | 0.026 | 0.576 | 14.0 ¹ | 568 |
| OpenVINO GenAI | tiny | CPU | 0.626 | 0.340 | 0.126 | 0.054 | 0.114 | 0.087 | 520 |
| OpenVINO GenAI | tiny | Iris Xe | 0.787 | 0.460 | 0.130 | 0.055 | 0.132 | 0.114 | 744 |
| OpenVINO GenAI | base | CPU | 0.431 | 0.208 | 0.087 | 0.036 | 0.190 | 0.156 | 633 |
| OpenVINO GenAI | base | Iris Xe | 0.429 | 0.210 | 0.084 | 0.036 | 0.198 | 0.152 | 789 |
| OpenVINO GenAI | small | CPU | 0.212 | 0.099 | **0.052** | 0.022 | 0.378 | 0.302 | 1158 |
| OpenVINO GenAI | small | Iris Xe | **0.207** | 0.097 | 0.053 | **0.021** | 0.408 | 0.205 | 1279 |
| whisper.cpp (pywhispercpp, CPU) | tiny | CPU | 0.602 | 0.318 | 0.132 | 0.056 | 0.108 | 0.104 | 237 |
| whisper.cpp | base | CPU | 0.412 | 0.196 | 0.088 | 0.040 | 0.221 | 0.252 | 345 |
| whisper.cpp | small | CPU | 0.222 | 0.093 | 0.078 | 0.019 | 0.828 | 0.923 | 811 |
| PhoWhisper-base (VinAI, CT2 INT8) | base | CPU | 0.634 ² | 0.593 | – | – | – | – | – |

¹ A single clip hit a repetition loop (temperature 0, no fallback) and decoded up to the token limit. This is why a `max_new_tokens` cap and a repetition-loop filter were added.
² Hallucinates trailing text (CER 0.47–0.59 with or without timestamps). It was rejected after two measured attempts.

Language ID (restricted to {en, vi}, first 3 s, faster-whisper): tiny vi 0.925 / en 1.0, base vi 0.95 / en 1.0, small vi 1.0 / en 1.0.

**Findings**
- Vietnamese needs **small**. Its WER is 0.21, against 0.43 for base and 0.60 for tiny. Tiny is not acceptable.
- On English, base is usable (0.09) and small is better (0.05–0.06).
- OpenVINO small on the **Iris Xe GPU** has the same accuracy as on CPU, and its average CPU load is about 1.6 cores against about 3.6. It frees the CPU for everything else.
- whisper.cpp built with OpenVINO was **not built**: no CMake or MSVC toolchain, and installing Visual Studio Build Tools (several GB, system-wide) was out of scope. The pywhispercpp CPU wheel shows no advantage over faster-whisper.

## 3. Single decode latency for streaming-sized windows (measured, on battery)

`benchmarks/window_latency.py`. Mean over 3 vi + 3 en clips:

| Engine/model/device | 2 s | 4 s | 6 s | 10 s |
|---|---|---|---|---|
| faster-whisper small CPU | 5.36 | 5.51 | 2.79 | 4.38 |
| OpenVINO small CPU | 2.55 | 3.13 | 3.68 | 3.72 |
| OpenVINO small **GPU** | **1.41** | **1.98** | **2.37** | 3.18 |
| faster-whisper base CPU | 2.75 | 1.86 | 1.93 | 2.08 |

The Whisper encoder always processes a padded 30 s window (`chunk_length` was measured to give no speedup with CTranslate2). Vietnamese costs about 3–4 byte-level tokens per syllable, so the decoder dominates. **Offline RTF therefore says little about live latency.** Re-decoding a growing window every 0.5 s is what costs.

## 4. Live streaming (real-time pace, measured)

Audio is fed in 100 ms chunks at wall-clock speed into `StreamingSession`, the same code the server uses.
- Provisional = time from a word's audio arriving to its first display.
- Final (word) = time from arrival to finalized text, averaged over every word. Early words in a long sentence wait for the whole sentence.
- Sentence end → final = time from the end of a sentence's last word to its finalized text (the standard "time to final").

| Config | Scenario | Power | WER | Provisional p50 / p90 s | Sentence end → final p50 / p90 s | Translation p50 s | Peak RAM MB | CPU % (of 800) |
|---|---|---|---|---|---|---|---|---|
| fw **base** single-pass | en | battery | 0.116 | 3.45 / 6.02 | (word 5.46) | 0.29 | 528 | 389 |
| fw base single-pass | vi | battery | 0.530 | 5.09 / 12.3 | (word 7.79) | 0.37 | 521 | 387 |
| fw **small** single-pass | en | battery | 0.157 | 10.8 / 17.8 | (word 21.9) | 0.43 | 752 | 380 |
| fw small single-pass | vi | battery | 0.253 | 11.0 / 21.8 | (word 16.4) | 0.19 | 757 | 381 |
| OV small GPU single-pass | en | battery | 0.076 | 2.56 / 3.93 | (word 4.94) | 0.35 | 1504 | 96 |
| OV small GPU single-pass | vi | battery | 0.443 | 5.51 / 9.02 | (word 9.43) | 0.36 | 1506 | 178 |
| **Two-pass: fw base draft + OV small GPU final** | **en** | AC | **0.041** | **2.00 / 3.75** | **4.75 / 6.37** | 0.16 | 1597 | 379 |
| Two-pass | **vi** | AC | **0.241** | 3.80 / 6.47 | 7.56 / 13.0 | 0.21 | 1699 | 399 |
| Two-pass | **mixed** (auto) | AC | **0.140** | 5.38 / 8.73 | 8.22 / 11.5 | 0.19 | 1632 | 414 |
| Two-pass | **continuous** (auto, 3.6 min) | AC | **0.247** | 5.57 / 8.66 | 7.99 / 12.3 | 0.23 | 1561 | 415 |

None of these runs had dropped audio (0.0 s) or dropped frames. Duplicate tri-gram excess was 0 for every two-pass run. Single-pass OV vi showed 48, which the two-pass mode eliminates.

**Improvements made from these measurements, each verified by re-measuring:**

| Change | Effect (measured) |
|---|---|
| VAD pre-roll of 0.5 s | Removes lost first words. The en base single-pass first run lost the opening words ("Once you're out…"). |
| Window trim at commits plus force-commit of stable words | OV small vi final p90 went from 35 s to 11.6 s |
| Two-pass (draft + one accurate decode per sentence) | vi WER 0.44 → 0.24, en 0.076 → 0.041, provisional en 2.6 → 2.0 s |
| Sentence-level splitting of utterances for the final pass | Final text no longer waits for a pause in continuous speech |
| Language ID needs ≥1 s, is re-checked at 3 s, and is re-detected per sentence. The final pass re-detects on the whole sentence | continuous WER 0.47 → 0.25, mixed 0.33 → 0.14. Before the fix, a vi sentence decoded as en was *translated* by Whisper. |
| Repetition-loop filter plus token cap | Removed the "tâm tâm tâm…" hallucination seen in continuous speech |

### Targets vs measured (two-pass, on AC)

| Target | Measured | Status |
|---|---|---|
| Provisional 1–2 s | en 2.0 s p50. vi 3.8 s. auto/mixed 5.4 s | **Met for English only.** Not met for Vietnamese or auto mode. |
| Final 2–4 s | Sentence end → final: en 4.7 s, vi 7.6 s, mixed 8.2 s | **Not met.** This is the cost of Whisper-small accuracy on this hardware. |
| Translation 3–5 s | 0.16–0.23 s after a segment is final (OPUS-MT). 0.85–0.94 s per sentence with VinAI | **Met.** Total wall time from speech is final latency + translation. |
| 60 min continuous operation | **Untested.** The soak test was skipped by user instruction. The longest measured run was 3.6 min, and the integration tests passed. The script `benchmarks/soak_test.py` is ready. | Untested |
| No unbounded memory | Every buffer is bounded by design (see ARCHITECTURE.md). Peak RSS was about 1.6–1.7 GB in two-pass mode. | Design-verified, **not soak-verified** |
| No paid APIs | None are used | Met |

## 5. Translation (measured, 149 real FLEURS sentence pairs, CTranslate2 INT8, 2 threads)

| Backend | Direction | BLEU | chrF | Mean latency s | p90 s | RAM MB |
|---|---|---|---|---|---|---|
| OPUS-MT (Apache-2.0) | en→vi | 34.6 | 53.3 | 0.27 | 0.40 | ~100 |
| OPUS-MT | vi→en | 24.9 | 52.9 | 0.21 | 0.32 | ~90 |
| VinAI Translate v2 (AGPL-3.0) | en→vi | **41.7** | **58.7** | 0.94 | 1.42 | ~680 |
| VinAI Translate v2 | vi→en | **35.3** | **61.5** | 0.85 | 1.28 | ~490 |

Technical-term preservation (6 en + 6 vi sentences full of AI terminology; the glossary is in `translators.py`):

| | Plain | With placeholder protection |
|---|---|---|
| OPUS en→vi | 6/18 ("transformer" → "Máy biến thế", "self-attention" → "sự tự đề cao") | **18/18** |
| OPUS vi→en | 9/14 ("neural network" → "neural occupier") | **14/14** |
| VinAI en→vi | 5/18 | 15/18 |
| VinAI vi→en | 12/14 | 12/14 |

## 6. WhisperLiveKit

WhisperLiveKit 0.2.28 was installed in an isolated `.venv-wlk`, and `benchmarks/wlk_bench.py` runs it on byte-identical scenario audio. **The comparison was not run.** It was dropped when priorities changed to an MVP launch. This comparison is still **untested**.

## 7. Recommendation for this laptop

**Default: two-pass, with faster-whisper base INT8 (CPU, 4 threads) as the live draft and Whisper small INT8 on the Iris Xe GPU via OpenVINO GenAI as the accurate final pass. Translation uses OPUS-MT INT8 with term protection.**

- This is the only measured configuration that gives Whisper-small accuracy (vi 0.24 / en 0.04 WER live) **and** keeps up in real time. The final pass runs at about 0.24–0.31 RTF on the GPU, with no backlog and no fallbacks.
- Single-pass small on CPU cannot keep up (provisional 10+ s). Base alone is too inaccurate for Vietnamese (0.53 WER live).
- **Plug in the charger.** On battery, every latency is about 2× worse.
- Want higher-quality translation and fine with AGPL obligations? Choose VinAI in the UI. It costs about 0.7 s more per sentence and about 600 MB more RAM.
