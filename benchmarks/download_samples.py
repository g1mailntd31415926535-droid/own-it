"""Download a small, repeatable subset of real speech from Google FLEURS (CC-BY-4.0).

Only the dev split tarballs are fetched (vi_vn ~215 MB, en_us ~171 MB); N clips per language
are extracted as 16 kHz mono WAV together with reference transcripts, then the tarballs are deleted.
Output: data/fleurs/{lang}/*.wav + data/fleurs/{lang}/manifest.jsonl
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import sys
import tarfile
from pathlib import Path

import numpy as np
import soundfile as sf
from huggingface_hub import hf_hub_download

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "data" / "fleurs"
csv.field_size_limit(sys.maxsize if sys.maxsize < 2**31 else 2**31 - 1)


def fetch(lang: str, n: int) -> None:
    out = OUT / lang
    out.mkdir(parents=True, exist_ok=True)
    tsv = hf_hub_download("google/fleurs", f"data/{lang}/dev.tsv", repo_type="dataset", cache_dir=str(ROOT / "data" / "_hf"))
    rows = {}
    with open(tsv, encoding="utf-8") as f:
        for r in csv.reader(f, delimiter="\t", quoting=csv.QUOTE_NONE):
            # id, file_name, raw_transcription, transcription, phonemes, num_samples, gender
            rows[r[1]] = {"id": r[0], "raw": r[2], "norm": r[3]}
    tar_path = hf_hub_download("google/fleurs", f"data/{lang}/audio/dev.tar.gz", repo_type="dataset", cache_dir=str(ROOT / "data" / "_hf"))
    seen_ids, manifest = set(), []
    with tarfile.open(tar_path, "r:gz") as tf:
        for m in tf:
            if not m.isfile() or not m.name.endswith(".wav"):
                continue
            name = Path(m.name).name  # never trust archive paths
            meta = rows.get(name)
            if meta is None or meta["id"] in seen_ids:
                continue
            data = tf.extractfile(m).read()
            audio, sr = sf.read(io.BytesIO(data), dtype="float32")
            if audio.ndim > 1:
                audio = audio.mean(axis=1)
            if sr != 16000:
                raise RuntimeError(f"unexpected sr {sr}")
            dur = len(audio) / sr
            if dur < 4 or dur > 25:
                continue
            seen_ids.add(meta["id"])
            dst = out / name
            sf.write(dst, audio, sr, subtype="PCM_16")
            manifest.append({"file": f"{lang}/{name}", "lang": lang[:2], "duration": round(dur, 2), "text": meta["raw"], "text_norm": meta["norm"]})
            if len(manifest) >= n:
                break
    with open(out / "manifest.jsonl", "w", encoding="utf-8") as f:
        for item in manifest:
            f.write(json.dumps(item, ensure_ascii=False) + "\n")
    print(lang, len(manifest), "clips,", round(sum(x["duration"] for x in manifest), 1), "s")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=40)
    ap.add_argument("--keep-tar", action="store_true")
    a = ap.parse_args()
    for lang in ("vi_vn", "en_us"):
        fetch(lang, a.n)
    if not a.keep_tar:
        import shutil
        shutil.rmtree(ROOT / "data" / "_hf", ignore_errors=True)
