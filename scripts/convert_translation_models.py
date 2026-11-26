"""One-time conversion of Hugging Face translation models to CTranslate2 INT8 (needs torch+transformers only here).

opus-mt (Apache-2.0) is always converted. VinAI v2 (AGPL-3.0, ~420M params each) only with --vinai.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

from huggingface_hub import snapshot_download

ROOT = Path(__file__).resolve().parents[1]
T = ROOT / "models" / "translation"


def convert(repo: str, out: Path, extra_files: list[str]) -> None:
    if (out / "model.bin").exists():
        print("exists", out.name)
        return
    import ctranslate2

    src = snapshot_download(repo, allow_patterns=["*.json", "*.spm", "*.model", "*.txt", "*.bin", "*.safetensors"])
    conv = ctranslate2.converters.TransformersConverter(src)
    conv.convert(str(out), quantization="int8", force=True)
    for f in extra_files:
        if (Path(src) / f).exists():
            shutil.copy(Path(src) / f, out / f)
    print("converted", repo, "->", out)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--vinai", action="store_true")
    a = ap.parse_args()
    T.mkdir(parents=True, exist_ok=True)
    for s, t in (("en", "vi"), ("vi", "en")):
        convert(f"Helsinki-NLP/opus-mt-{s}-{t}", T / f"opus-mt-{s}-{t}", ["source.spm", "target.spm", "vocab.json"])
    if a.vinai:
        from transformers import AutoTokenizer
        for s, t in (("en", "vi"), ("vi", "en")):
            repo = f"vinai/vinai-translate-{s}2{t}-v2"
            out = T / f"vinai-{s}2{t}-v2"
            convert(repo, out, [])
            AutoTokenizer.from_pretrained(repo).save_pretrained(out / "tokenizer")
