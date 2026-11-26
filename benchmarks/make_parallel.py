"""Build real en<->vi reference pairs from FLEURS dev.tsv (sentence ids are shared across languages; CC-BY-4.0).
Only the two small TSV files are downloaded. Output: data/fleurs/parallel.json
"""
from __future__ import annotations

import csv
import json
import sys

from huggingface_hub import hf_hub_download

from common import DATA, ROOT

csv.field_size_limit(2**31 - 1)


def rows(lang: str) -> dict[str, str]:
    p = hf_hub_download("google/fleurs", f"data/{lang}/dev.tsv", repo_type="dataset", cache_dir=str(ROOT / "data" / "_hf"))
    out = {}
    with open(p, encoding="utf-8") as f:
        for r in csv.reader(f, delimiter="\t", quoting=csv.QUOTE_NONE):
            out.setdefault(r[0], r[2])
    return out


if __name__ == "__main__":
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 200
    vi, en = rows("vi_vn"), rows("en_us")
    ids = sorted(set(vi) & set(en), key=int)[:n]
    pairs = [{"id": i, "en": en[i], "vi": vi[i]} for i in ids]
    (DATA / "parallel.json").write_text(json.dumps(pairs, ensure_ascii=False, indent=1), encoding="utf-8")
    print(len(pairs), "pairs")
