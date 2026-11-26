"""Local neural English TTS for the examiner voice: Kokoro-82M (Apache-2.0) via kokoro-onnx, INT8 model (~88 MB).

Measured on the i7-1185G7: model load 0.7 s, ~2-3 s to synthesise a 5-6 s question with af_heart (RTF ~0.4) using
~3.5 cores. Runs only while the examiner speaks (no recognition session is capturing then). Optional: if the model
files or the package are missing, the frontend falls back to the browser's SpeechSynthesis.
"""
from __future__ import annotations

import io
import threading
from collections import OrderedDict

from .config import MODELS_DIR

TTS_DIR = MODELS_DIR / "tts"
MODEL = TTS_DIR / "kokoro-v1.0.int8.onnx"
VOICES = TTS_DIR / "voices-v1.0.bin"

# Calm, professional English voices worth offering (subset of Kokoro's list; names shown in Settings).
VOICE_LABELS = {
    "af_heart": "Heart — warm, calm (US, female)",
    "af_bella": "Bella — bright (US, female)",
    "af_nicole": "Nicole — soft (US, female)",
    "am_michael": "Michael — steady (US, male)",
    "am_fenrir": "Fenrir — deep (US, male)",
    "bf_emma": "Emma — clear (UK, female)",
    "bm_george": "George — formal (UK, male)",
}


class KokoroTTS:
    def __init__(self):
        self._k = None
        self._lock = threading.Lock()
        self._cache: OrderedDict[tuple, bytes] = OrderedDict()

    @staticmethod
    def available() -> tuple[bool, str]:
        try:
            import kokoro_onnx  # noqa: F401
        except Exception:
            return False, "kokoro-onnx is not installed"
        if not (MODEL.exists() and VOICES.exists()):
            return False, "Kokoro model files are missing (scripts/download_models.py --groups tts)"
        return True, "Kokoro-82M (int8)"

    def _load(self):
        if self._k is None:
            from kokoro_onnx import Kokoro
            self._k = Kokoro(str(MODEL), str(VOICES))
        return self._k

    def synth_wav(self, text: str, voice: str = "af_heart", speed: float = 1.0) -> bytes:
        key = (text, voice, round(speed, 2))
        with self._lock:
            if key in self._cache:            # replay is instant
                self._cache.move_to_end(key)
                return self._cache[key]
            k = self._load()
            lang = "en-gb" if voice.startswith("b") else "en-us"
            audio, sr = k.create(text, voice=voice if voice in VOICE_LABELS else "af_heart", speed=speed, lang=lang)
            import soundfile as sf
            buf = io.BytesIO()
            sf.write(buf, audio, sr, format="WAV", subtype="PCM_16")
            data = buf.getvalue()
            self._cache[key] = data
            while len(self._cache) > 32:
                self._cache.popitem(last=False)
            return data


TTS = KokoroTTS()
