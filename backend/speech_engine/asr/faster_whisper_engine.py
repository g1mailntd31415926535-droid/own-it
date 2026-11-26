from __future__ import annotations

import time

import numpy as np

from ..config import MODELS_DIR
from .base import ASREngine, ASRResult, Word


class FasterWhisperEngine(ASREngine):
    """faster-whisper (CTranslate2) on CPU, INT8 by default."""

    name = "faster-whisper"

    def _load(self) -> None:
        from faster_whisper import WhisperModel

        local = MODELS_DIR / "faster-whisper" / self.cfg.model
        self.model = WhisperModel(
            str(local) if local.exists() else self.cfg.model,
            device="cpu",
            compute_type=self.cfg.compute_type,
            cpu_threads=self.cfg.cpu_threads,
            num_workers=1,
        )

    def detect_language(self, audio, allowed=None):
        self.load()
        with self.lock:
            lang, prob, all_probs = self.model.detect_language(np.ascontiguousarray(audio, dtype=np.float32))
        if allowed:
            cand = [(l, p) for l, p in all_probs if l in allowed]
            if cand:
                tot = sum(p for _, p in cand) or 1.0
                l, p = max(cand, key=lambda x: x[1])
                return l, p / tot
        return lang, prob

    def _transcribe(self, audio, language, prompt):
        t = time.perf_counter()
        segments, info = self.model.transcribe(
            audio,
            language=language,
            beam_size=self.cfg.beam_size,
            best_of=1,
            word_timestamps=True,
            initial_prompt=prompt or None,
            condition_on_previous_text=False,
            vad_filter=False,
            temperature=0.0,
            # bound runaway repetition loops (~2.5 words/s speech ≈ 4-5 tokens/s; allow generous headroom)
            max_new_tokens=min(440, int(len(audio) / 16000 * 10) + 16),
        )
        words: list[Word] = []
        texts = []
        for s in segments:
            if s.no_speech_prob > 0.8 and s.avg_logprob < -1.0:
                continue  # very likely a hallucination on non-speech
            texts.append(s.text)
            for w in s.words or []:
                words.append(Word(float(w.start), float(w.end), w.word, float(w.probability)))
        return ASRResult(words, "".join(texts).strip(), info.language, float(info.language_probability),
                         time.perf_counter() - t, len(audio) / 16000)
