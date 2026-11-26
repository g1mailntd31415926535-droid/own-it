from __future__ import annotations

import threading
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass, field

import numpy as np

from ..config import MODELS_DIR, ASRConfig


@dataclass
class Word:
    start: float
    end: float
    text: str           # includes the leading space as produced by Whisper
    prob: float = 1.0


@dataclass
class ASRResult:
    words: list[Word]
    text: str
    language: str | None
    language_prob: float
    infer_s: float
    audio_s: float
    extra: dict = field(default_factory=dict)


class ASREngine(ABC):
    """Interface every recognizer implements. Calls are serialised with self.lock (one decode at a time)."""

    name = "base"
    supports_word_timestamps = True

    def __init__(self, cfg: ASRConfig):
        self.cfg = cfg
        self.lock = threading.Lock()
        self.loaded = False
        self.load_s = 0.0

    @abstractmethod
    def _load(self) -> None: ...

    @abstractmethod
    def _transcribe(self, audio: np.ndarray, language: str | None, prompt: str | None) -> ASRResult: ...

    def detect_language(self, audio: np.ndarray, allowed: tuple[str, ...] | None = None) -> tuple[str, float]:
        r = self.transcribe(audio, None, None)
        return r.language or "en", r.language_prob

    def load(self) -> "ASREngine":
        if not self.loaded:
            with self.lock:
                if not self.loaded:
                    t = time.perf_counter()
                    self._load()
                    self.load_s = time.perf_counter() - t
                    self.loaded = True
        return self

    def warmup(self) -> float:
        """Run one decode on low-level noise so the first real request is not penalised."""
        t = time.perf_counter()
        rng = np.random.default_rng(0)
        self.transcribe((rng.standard_normal(16000 * 2) * 0.01).astype(np.float32), "en", None)
        return time.perf_counter() - t

    def transcribe(self, audio: np.ndarray, language: str | None, prompt: str | None) -> ASRResult:
        self.load()
        with self.lock:
            res = self._transcribe(np.ascontiguousarray(audio, dtype=np.float32), language, prompt)
        res.words, removed = remove_repetition_loops(res.words)
        if removed:
            res.extra["repetition_removed"] = removed
            res.text = "".join(w.text for w in res.words).strip()
        return res


def remove_repetition_loops(words: list[Word], max_repeats: int = 3, max_n: int = 4) -> tuple[list[Word], int]:
    """Collapse Whisper hallucination loops: an n-gram (n<=max_n) repeated more than `max_repeats` times in a row
    is reduced to a single occurrence. Returns (cleaned words, number of removed words)."""
    import re as _re

    def k(w: Word) -> str:
        return _re.sub(r"[^\w]", "", w.text.lower())

    out = list(words)
    removed = 0
    for n in range(1, max_n + 1):
        i = 0
        while i + n <= len(out):
            gram = [k(w) for w in out[i:i + n]]
            if not all(gram):
                i += 1
                continue
            j = i + n
            reps = 1
            while j + n <= len(out) and [k(w) for w in out[j:j + n]] == gram:
                reps += 1
                j += n
            if reps > max_repeats:
                del out[i + n:j]
                removed += j - (i + n)
            i += 1
    return out, removed


_CACHE: dict[tuple, ASREngine] = {}
_CACHE_LOCK = threading.Lock()


def available_engines() -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for eng, sub in (("faster-whisper", "faster-whisper"), ("openvino", "openvino")):
        d = MODELS_DIR / sub
        out[eng] = sorted(p.name for p in d.iterdir() if p.is_dir() and not p.name.startswith(".")) if d.exists() else []
    return out


def get_engine(cfg: ASRConfig) -> ASREngine:
    key = (cfg.engine, cfg.model, cfg.device.lower(), cfg.compute_type, cfg.cpu_threads, cfg.beam_size)
    with _CACHE_LOCK:
        if key not in _CACHE:
            if cfg.engine == "faster-whisper":
                from .faster_whisper_engine import FasterWhisperEngine as E
            elif cfg.engine == "openvino":
                from .openvino_engine import OpenVINOWhisperEngine as E
            elif cfg.engine == "whisper.cpp":
                from .whispercpp_engine import WhisperCppEngine as E
            else:
                raise ValueError(f"unknown ASR engine {cfg.engine}")
            _CACHE[key] = E(cfg)
        return _CACHE[key]


def release_engines(keep: list[ASREngine] | None = None) -> None:
    """Drop cached models not in `keep` (bounds RAM when switching models from the UI)."""
    keep = keep or []
    with _CACHE_LOCK:
        for k in [k for k, v in _CACHE.items() if v not in keep]:
            del _CACHE[k]
