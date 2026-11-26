"""Shared helpers for benchmarks: data loading, text normalisation, WER/CER."""
from __future__ import annotations

import json
import re
import sys
import unicodedata
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
DATA = ROOT / "data" / "fleurs"
RESULTS = ROOT / "benchmarks" / "results"
RESULTS.mkdir(parents=True, exist_ok=True)


def load_manifest(lang_dir: str, n: int | None = None) -> list[dict]:
    p = DATA / lang_dir / "manifest.jsonl"
    if not p.exists():
        p = ROOT / "data" / lang_dir / "manifest.jsonl"
    items = [json.loads(l) for l in open(p, encoding="utf-8-sig")]
    return items[:n] if n else items


def load_audio(item: dict) -> np.ndarray:
    p = DATA / item["file"]
    if not p.exists():
        p = ROOT / "data" / item["file"]
    a, sr = sf.read(p, dtype="float32")
    assert sr == 16000
    if a.ndim > 1:
        a = a.mean(axis=1)
    return a


_VI_DIGITS = {"0": "không", "1": "một", "2": "hai", "3": "ba", "4": "bốn", "5": "năm", "6": "sáu", "7": "bảy",
              "8": "tám", "9": "chín", "10": "mười"}


def normalize(text: str, lang: str | None = None) -> str:
    t = unicodedata.normalize("NFC", text).lower()
    t = re.sub(r"[^\w\s']", " ", t)
    t = t.replace("_", " ")
    toks = t.split()
    if lang == "vi":  # Whisper often writes "Một" as "1"; map lone small numbers back to words for fair scoring
        toks = [_VI_DIGITS.get(x, x) for x in toks]
    return " ".join(toks)


def wer_cer(refs: list[str], hyps: list[str]) -> tuple[float, float]:
    import jiwer
    pairs = [(r, h) for r, h in zip(refs, hyps) if r.strip()]
    r = [p[0] for p in pairs]
    h = [p[1] if p[1].strip() else "<empty>" for p in pairs]
    return jiwer.wer(r, h), jiwer.cer(r, h)
