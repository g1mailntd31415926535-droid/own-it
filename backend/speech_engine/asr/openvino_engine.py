from __future__ import annotations

import time

from ..config import MODELS_DIR, ASRConfig
from .base import ASREngine, ASRResult, Word, get_engine


class OpenVINOWhisperEngine(ASREngine):
    """OpenVINO GenAI WhisperPipeline with pre-converted OpenVINO/whisper-*-int8-ov models. Device CPU or GPU (Iris Xe)."""

    name = "openvino"

    def _load(self) -> None:
        import openvino_genai as ov_genai

        path = MODELS_DIR / "openvino" / self.cfg.model
        dev = "GPU" if self.cfg.device.lower() == "gpu" else "CPU"
        # compiled-model cache: GPU compile took ~70 s on first load; cached loads are a few seconds
        kw = {"CACHE_DIR": str(MODELS_DIR / "openvino" / ".cache")}
        if dev == "CPU":
            kw["INFERENCE_NUM_THREADS"] = self.cfg.cpu_threads
        try:
            self.pipe = ov_genai.WhisperPipeline(str(path), dev, word_timestamps=True, **kw)
            self.word_ts = True
        except Exception:
            self.pipe = ov_genai.WhisperPipeline(str(path), dev, **kw)
            self.word_ts = False
        self.device = dev

    def _transcribe(self, audio, language, prompt):
        t = time.perf_counter()
        cfg = self.pipe.get_generation_config()
        cfg.task = "transcribe"
        cfg.language = f"<|{language}|>" if language else None
        cfg.return_timestamps = True
        cfg.num_beams = max(1, self.cfg.beam_size)
        if self.word_ts:
            cfg.word_timestamps = True
        cfg.initial_prompt = prompt or None
        cfg.max_new_tokens = min(440, int(len(audio) / 16000 * 10) + 16)
        res = self.pipe.generate(audio, cfg)
        text = res.texts[0] if res.texts else ""
        words: list[Word] = []
        if self.word_ts and getattr(res, "words", None):
            for w in res.words:
                words.append(Word(float(w.start_ts), float(w.end_ts), " " + w.word.strip()))
        elif res.chunks:
            # segment timestamps only: spread words uniformly inside each chunk (approximation)
            for c in res.chunks:
                toks = c.text.split()
                if not toks:
                    continue
                st = float(c.start_ts)
                en = float(c.end_ts) if c.end_ts > 0 else len(audio) / 16000
                step = max(en - st, 0.01) / len(toks)
                words += [Word(st + i * step, st + (i + 1) * step, " " + tok) for i, tok in enumerate(toks)]
        return ASRResult(words, text.strip(), language, 1.0, time.perf_counter() - t, len(audio) / 16000)

    def detect_language(self, audio, allowed=None):
        # The GenAI pipeline does not expose language probabilities; use the small faster-whisper tiny detector.
        det = get_engine(ASRConfig(engine="faster-whisper", model="tiny", cpu_threads=2))
        return det.detect_language(audio, allowed)
