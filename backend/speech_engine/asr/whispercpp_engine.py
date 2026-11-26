from __future__ import annotations

import os
import time

from ..config import MODELS_DIR
from .base import ASREngine, ASRResult, Word


class WhisperCppEngine(ASREngine):
    """whisper.cpp through the pywhispercpp CPU wheel. Benchmark-only (segment timestamps, no OpenVINO in wheel)."""

    name = "whisper.cpp"
    supports_word_timestamps = False

    def _load(self) -> None:
        from pywhispercpp.model import Model

        self.model = Model(str(MODELS_DIR / "ggml" / f"ggml-{self.cfg.model}.bin"),
                           redirect_whispercpp_logs_to=os.devnull,
                           n_threads=self.cfg.cpu_threads, print_progress=False, print_realtime=False)

    def _transcribe(self, audio, language, prompt):
        t = time.perf_counter()
        segs = self.model.transcribe(audio, language=language or "auto", initial_prompt=prompt or "")
        words = []
        for s in segs:
            toks = s.text.split()
            if not toks:
                continue
            st, en = s.t0 / 100.0, s.t1 / 100.0
            step = max(en - st, 0.01) / len(toks)
            words += [Word(st + i * step, st + (i + 1) * step, " " + w) for i, w in enumerate(toks)]
        return ASRResult(words, " ".join(s.text.strip() for s in segs), language, 1.0,
                         time.perf_counter() - t, len(audio) / 16000)
