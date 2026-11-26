"""Translation benchmark: OPUS-MT vs VinAI v2 (CTranslate2 INT8) on FLEURS parallel sentences.

FLEURS sentences are n-way parallel (same FLoRes sentence id across languages), so vi_vn and en_us clips with the
same id give real reference translations. Measures BLEU/chrF (sacrebleu), latency per sentence, RAM, and
terminology preservation on technical sentences (with and without placeholder protection).
"""
from __future__ import annotations

import argparse
import json
import time

import psutil

from common import RESULTS

from speech_engine.translation.translators import DEFAULT_GLOSSARY, get_translator, protect_terms, restore_terms

TECH_EN = [
    "We fine-tune a large language model on a small dataset to reduce overfitting.",
    "The transformer architecture relies on self-attention instead of recurrence.",
    "Quantization to INT8 reduces memory and speeds up inference on the CPU.",
    "The tokenizer splits the prompt into tokens before computing the embeddings.",
    "Gradient descent updates the parameters in the direction that lowers the loss.",
    "Our chatbot uses RAG with a vector database and a Python API.",
]
TECH_VI = [
    "Hôm nay chúng ta sẽ học về machine learning và neural network.",
    "Mô hình transformer dùng self-attention để xử lý chuỗi token.",
    "Chúng ta cần fine-tune large language model trên GPU.",
    "Overfitting xảy ra khi mô hình học thuộc dataset huấn luyện.",
    "Ứng dụng gọi API qua WebSocket để nhận kết quả inference.",
    "Gradient descent giúp giảm hàm loss sau mỗi epoch.",
]


def bench(backend: str, src: str, tgt: str, sents: list[str], refs: list[str] | None, threads: int) -> dict:
    import sacrebleu
    proc = psutil.Process()
    rss0 = proc.memory_info().rss
    tr = get_translator(backend, src, tgt, threads)
    t = time.perf_counter()
    tr.load()
    load_s = time.perf_counter() - t
    tr.translate(["warm up"])
    lat, hyps = [], []
    for s in sents:
        t = time.perf_counter()
        hyps.append(tr.translate([s])[0])
        lat.append(time.perf_counter() - t)
    out = {"backend": backend, "direction": f"{src}-{tgt}", "n": len(sents), "load_s": round(load_s, 2),
           "latency_mean_s": round(sum(lat) / len(lat), 3), "latency_p90_s": round(sorted(lat)[int(0.9 * len(lat))], 3),
           "rss_delta_mb": round((proc.memory_info().rss - rss0) / 2**20)}
    if refs:
        out["bleu"] = round(sacrebleu.corpus_bleu(hyps, [refs]).score, 2)
        out["chrf"] = round(sacrebleu.corpus_chrf(hyps, [refs]).score, 2)
    out["examples"] = [{"src": sents[i], "hyp": hyps[i], "ref": refs[i] if refs else None} for i in range(2)]
    return out


def term_preservation(backend: str, src: str, tgt: str, sents: list[str], threads: int) -> dict:
    tr = get_translator(backend, src, tgt, threads)
    res = {}
    for mode in ("plain", "protected"):
        kept = total = 0
        ex = []
        for s in sents:
            terms = [g for g in DEFAULT_GLOSSARY if g.lower() in s.lower()]
            # count only maximal terms (skip sub-terms like "token" inside "tokens")
            terms = [g for g in terms if not any(g != h and g.lower() in h.lower() for h in terms)]
            if mode == "plain":
                out = tr.translate([s])[0]
            else:
                m, mp = protect_terms(s, DEFAULT_GLOSSARY)
                out = restore_terms(tr.translate([m])[0], mp)
            total += len(terms)
            kept += sum(1 for g in terms if g.lower() in out.lower())
            ex.append(out)
        res[mode] = {"terms": total, "kept": kept, "rate": round(kept / total, 3) if total else None, "outputs": ex}
    return res


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--backends", default="opus-mt,vinai")
    ap.add_argument("--threads", type=int, default=2)
    a = ap.parse_args()
    par = json.loads((RESULTS.parent.parent / "data" / "fleurs" / "parallel.json").read_text(encoding="utf-8"))
    en_s, vi_s = [p["en"] for p in par], [p["vi"] for p in par]
    results = {"parallel_pairs": len(par), "threads": a.threads, "runs": [], "terms": {}}
    for b in a.backends.split(","):
        results["runs"].append(bench(b, "en", "vi", en_s, vi_s, a.threads))
        results["runs"].append(bench(b, "vi", "en", vi_s, en_s, a.threads))
        results["terms"][f"{b}:en-vi"] = term_preservation(b, "en", "vi", TECH_EN, a.threads)
        results["terms"][f"{b}:vi-en"] = term_preservation(b, "vi", "en", TECH_VI, a.threads)
        for r in results["runs"][-2:]:
            print(b, r["direction"], r.get("bleu"), r.get("chrf"), r["latency_mean_s"], flush=True)
    (RESULTS / "translation.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
