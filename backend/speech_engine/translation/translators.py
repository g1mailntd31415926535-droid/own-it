"""Local CTranslate2 INT8 translators for English <-> Vietnamese.

- opus-mt  : Helsinki-NLP/opus-mt-en-vi and opus-mt-vi-en (MarianMT, Apache-2.0). Tokenised with the models'
             own SentencePiece files, so no PyTorch/transformers is needed at runtime.
- vinai    : vinai/vinai-translate-en2vi-v2 / vi2en-v2 (mBART, AGPL-3.0). Optional; needs `transformers` for
             its tokenizer. Larger and slower; benchmarked for quality comparison.
Models are converted once by scripts/convert_translation_models.py into models/translation/<name>.
"""
from __future__ import annotations

import re
import threading
import time
from abc import ABC, abstractmethod
from pathlib import Path

from ..config import MODELS_DIR

TDIR = MODELS_DIR / "translation"


class Translator(ABC):
    name = "base"

    def __init__(self, src: str, tgt: str, intra_threads: int = 2):
        self.src, self.tgt = src, tgt
        self.intra_threads = intra_threads
        self.lock = threading.Lock()
        self.loaded = False

    @abstractmethod
    def _load(self) -> None: ...

    @abstractmethod
    def _translate(self, texts: list[str]) -> list[str]: ...

    def load(self) -> "Translator":
        if not self.loaded:
            self._load()
            self.loaded = True
        return self

    def translate(self, texts: list[str]) -> list[str]:
        self.load()
        with self.lock:
            return self._translate(texts)


class MarianCT2(Translator):
    name = "opus-mt"

    def _load(self) -> None:
        import ctranslate2
        import sentencepiece as spm

        d = TDIR / f"opus-mt-{self.src}-{self.tgt}"
        self.tr = ctranslate2.Translator(str(d), device="cpu", compute_type="int8",
                                         inter_threads=1, intra_threads=self.intra_threads)
        self.sp_src = spm.SentencePieceProcessor(model_file=str(d / "source.spm"))
        self.sp_tgt = spm.SentencePieceProcessor(model_file=str(d / "target.spm"))
        # Multi-target OPUS models need a >>lang<< token; en->vi card requires >>vie<<.
        self.prefix = [">>vie<<"] if self.tgt == "vi" else []

    def _translate(self, texts):
        batch = [self.prefix + self.sp_src.encode(t, out_type=str) + ["</s>"] for t in texts]
        res = self.tr.translate_batch(batch, beam_size=2, max_decoding_length=256, repetition_penalty=1.1)
        out = []
        for r in res:
            toks = [t for t in r.hypotheses[0] if t not in ("</s>", "<pad>")]
            out.append(self.sp_tgt.decode_pieces(toks).strip())
        return out


class VinAICT2(Translator):
    name = "vinai"
    _LANG = {"en": "en_XX", "vi": "vi_VN"}

    def _load(self) -> None:
        import ctranslate2
        from transformers import AutoTokenizer

        repo = f"vinai/vinai-translate-{self.src}2{self.tgt}-v2"
        d = TDIR / f"vinai-{self.src}2{self.tgt}-v2"
        self.tok = AutoTokenizer.from_pretrained(str(d / "tokenizer") if (d / "tokenizer").exists() else repo,
                                                 src_lang=self._LANG[self.src])
        self.tr = ctranslate2.Translator(str(d), device="cpu", compute_type="int8",
                                         inter_threads=1, intra_threads=self.intra_threads)

    def _translate(self, texts):
        batch = [self.tok.convert_ids_to_tokens(self.tok.encode(t)) for t in texts]
        tgt = self._LANG[self.tgt]
        res = self.tr.translate_batch(batch, target_prefix=[[tgt]] * len(batch), beam_size=2,
                                      max_decoding_length=256)
        return [self.tok.decode(self.tok.convert_tokens_to_ids(r.hypotheses[0][1:]), skip_special_tokens=True).strip()
                for r in res]


def available_backends() -> dict[str, bool]:
    return {
        "opus-mt": (TDIR / "opus-mt-en-vi" / "model.bin").exists() and (TDIR / "opus-mt-vi-en" / "model.bin").exists(),
        "vinai": (TDIR / "vinai-en2vi-v2" / "model.bin").exists() and (TDIR / "vinai-vi2en-v2" / "model.bin").exists(),
    }


_CACHE: dict[tuple, Translator] = {}
_CACHE_LOCK = threading.Lock()


def get_translator(backend: str, src: str, tgt: str, intra_threads: int = 2) -> Translator:
    key = (backend, src, tgt, intra_threads)
    with _CACHE_LOCK:
        if key not in _CACHE:
            cls = MarianCT2 if backend == "opus-mt" else VinAICT2
            _CACHE[key] = cls(src, tgt, intra_threads)
        return _CACHE[key]


# ---------------- terminology protection ----------------
DEFAULT_GLOSSARY = [
    "machine learning", "deep learning", "neural network", "large language model", "LLM", "transformer",
    "fine-tuning", "fine-tune", "embedding", "embeddings", "token", "tokens", "prompt", "GPU", "CPU", "API",
    "Python", "PyTorch", "TensorFlow", "dataset", "backpropagation", "gradient descent", "overfitting",
    "attention", "self-attention", "Whisper", "OpenVINO", "WebSocket", "FastAPI", "React", "RAG",
    "chatbot", "benchmark", "inference", "quantization", "INT8", "latency",
]


def protect_terms(text: str, glossary: list[str]) -> tuple[str, dict[str, str]]:
    """Replace glossary terms with numbered placeholders that Marian copies through unchanged."""
    mapping: dict[str, str] = {}
    out = text
    for term in sorted(glossary, key=len, reverse=True):
        pat = re.compile(rf"(?<![\w-]){re.escape(term)}(?![\w-])", re.IGNORECASE)
        def rep(m):
            ph = f"X{len(mapping)}X"
            mapping[ph] = m.group(0)
            return ph
        out = pat.sub(rep, out)
    return out, mapping


def restore_terms(text: str, mapping: dict[str, str]) -> str:
    for ph, term in mapping.items():
        text = re.sub(re.escape(ph), term, text, flags=re.IGNORECASE)
    return text
