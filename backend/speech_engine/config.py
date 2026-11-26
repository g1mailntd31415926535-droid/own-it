from __future__ import annotations

import os
from dataclasses import asdict, dataclass, field
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
MODELS_DIR = Path(os.environ.get("SPEECH_MODELS_DIR", PROJECT_ROOT / "models"))
TRANSCRIPTS_DIR = Path(os.environ.get("SPEECH_TRANSCRIPTS_DIR", PROJECT_ROOT / "transcripts"))
SAMPLE_RATE = 16000


@dataclass
class ASRConfig:
    engine: str = "faster-whisper"      # faster-whisper | openvino | whisper.cpp
    model: str = "small"                # tiny | base | small
    device: str = "cpu"                 # cpu (faster-whisper) | CPU / GPU (openvino)
    compute_type: str = "int8"
    cpu_threads: int = 4
    beam_size: int = 1


@dataclass
class StreamingConfig:
    min_chunk_s: float = 0.5            # min new audio before another decode
    trim_s: float = 4.0                 # cut committed audio off the window once it is longer than this
    max_buffer_s: float = 8.0           # beyond this, force-commit stable old provisional words
    force_commit_lag_s: float = 2.0     # ...that end at least this long before the window end
    final_split_min_s: float = 4.0      # two-pass: split utterances at committed sentence ends after this long
    final_split_max_s: float = 12.0     # two-pass: always split (at a committed word) beyond this length
    vad_threshold: float = 0.5
    silence_finalize_s: float = 0.6     # silence that closes an utterance
    max_utterance_s: float = 25.0       # force-close very long utterances
    prompt_chars: int = 200
    preroll_s: float = 0.5              # audio kept before VAD onset and prepended to the utterance
    allowed_languages: tuple[str, ...] = ("en", "vi")
    # Vietnamese decodes only: English technical terms put in the prompt so Whisper keeps their English spelling.
    # Opt-in: on ordinary (non-technical) Vietnamese it measured WER 0.191 -> 0.205 (15 FLEURS clips).
    term_hint: bool = False
    term_prompt: str = ("AI, machine learning, deep learning, neural network, transformer, LLM, model, dataset, "
                        "fine-tune, prompt, token, embedding, API, GPU, CPU, Python, framework, backend, frontend.")


@dataclass
class TranslationConfig:
    enabled: bool = True
    mode: str = "auto"                  # auto | en-vi | vi-en | off
    backend: str = "opus-mt"            # opus-mt | vinai
    intra_threads: int = 2
    preview: bool = True                # translate the open (unfinished) sentence too
    # min seconds between preview translations. Measured (en, two-pass, AC): previews after every decode cost
    # ~0.26 s provisional p50 vs. no previews (2.69 vs 2.43 s) — small; 1 s spacing keeps previews live but cheaper.
    preview_min_interval_s: float = 1.0


@dataclass
class EngineConfig:
    """`asr` drives the live (draft) stream. If `final_asr` is set, every closed utterance is re-transcribed once
    by that (more accurate) engine and replaces the draft: two-pass mode."""
    asr: ASRConfig = field(default_factory=ASRConfig)
    final_asr: ASRConfig | None = None
    streaming: StreamingConfig = field(default_factory=StreamingConfig)
    translation: TranslationConfig = field(default_factory=TranslationConfig)
    language: str = "auto"              # auto | en | vi

    def to_dict(self) -> dict:
        return asdict(self)
