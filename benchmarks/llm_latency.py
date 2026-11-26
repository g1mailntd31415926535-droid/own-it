"""LLM latency breakdown for the interactive paths (Chat, Defense question, Evaluation) on the configured provider.

Reports per call: queue_s, load_s (model load), prompt tokens/s, time to first token (chat), generation tok/s, total.
Usage: python llm_latency.py [--tag before|after]
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.stdout.reconfigure(encoding="utf-8")

from llm import tasks  # noqa: E402
from llm.providers import load_env  # noqa: E402
from llm.scheduler import Scheduler, build_providers  # noqa: E402

PRES = ("Overfitting happens when a machine learning model learns the training data too closely, including noise. "
        "This can make training accuracy very high while performance on unseen data becomes worse. We can reduce "
        "overfitting by using regularization, collecting more data, cross-validation, or simplifying the model. However, "
        "I think a model with high training accuracy is always overfitting, and regularization always improves the "
        "accuracy of every model.")
SEGS = [{"id": i, "text": t, "start": i * 9.0, "language": "en"} for i, t in enumerate(
    ["Today we discuss how neural networks learn.", "Training minimises a loss function with gradient descent.",
     "The learning rate controls the step size.", "Too large a learning rate makes training diverge.",
     "Regularization such as weight decay limits model complexity.", "Validation data tells us when we overfit."] * 7)]


def unload(sched):
    o = [p for p in sched.providers if p.name == "ollama"]
    if o:
        try:
            requests.post(f"{o[0].url}/api/generate", json={"model": o[0].resolved_model(), "keep_alive": 0}, timeout=30)
        except Exception:
            pass
    time.sleep(2)


def chat(sched, msgs, segs):
    t = time.time()
    first = None
    out = ""
    meta = None
    for kind, val in tasks.chat_stream(sched, msgs, segs):
        if kind == "meta":
            meta = val
        else:
            first = first or time.time() - t
            out += val
    prov = next(p for p in sched.providers if p.name == (meta or {}).get("provider"))
    return {"ttft_s": round(first or 0, 2), "total_s": round(time.time() - t, 2), "chars": len(out),
            "timing": getattr(prov, "last_stream_metrics", None), "provider": (meta or {}).get("provider")}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", default="run")
    a = ap.parse_args()
    s = Scheduler(build_providers(load_env()))
    res = {}
    unload(s)
    res["chat_hello_cold"] = chat(s, [{"role": "user", "text": "Hello"}], [])
    res["chat_hello_warm"] = chat(s, [{"role": "user", "text": "Hello"}], [])
    res["chat_hello_with_transcript"] = chat(s, [{"role": "user", "text": "Hello"}], SEGS)
    res["chat_about_recording"] = chat(s, [{"role": "user", "text": "What did the speaker say about the learning rate?"}], SEGS)
    t = time.time()
    plan, mp = tasks.exam_plan(s, "Overfitting", PRES)   # in the app this runs in the background while presenting
    res["plan_during_presentation"] = {"total_s": round(time.time() - t, 2), **mp, "plan": plan.model_dump()}
    t = time.time()
    q1, m1 = tasks.defense_question(s, "Overfitting", PRES, [], 0, 2, plan=plan.model_dump())
    res["defense_q1"] = {"total_s": round(time.time() - t, 2), **m1, "question": q1.question}
    qa = [{"question": q1.question, "level": q1.level, "objective": q1.objective, "answer": "Not always. You must compare with validation accuracy; if both are high the model may just fit well."}]
    t = time.time()
    q2, m2 = tasks.defense_question(s, "Overfitting", PRES, qa, 1, 2, plan=plan.model_dump())
    res["defense_q2"] = {"total_s": round(time.time() - t, 2), **m2, "question": q2.question}
    qa.append({"question": q2.question, "level": q2.level, "answer": "Too much regularization causes underfitting, so it does not always help."})
    t = time.time()
    ev, m3 = tasks.evaluate(s, "Overfitting", PRES, qa)
    res["evaluation"] = {"total_s": round(time.time() - t, 2), **m3, "overall": ev.get("overall")}
    out = ROOT / "benchmarks" / "results" / f"llm_latency_{a.tag}.json"
    out.write_text(json.dumps(res, ensure_ascii=False, indent=2), encoding="utf-8")
    for k, v in res.items():
        tm = v.get("timing") or {}
        print(f"{k:28s} total={v['total_s']:6}s ttft={v.get('ttft_s', '-')} load={tm.get('load_s')} prompt_tok={tm.get('prompt_tokens')} "
              f"prompt_s={tm.get('prompt_s')} gen_tok={tm.get('gen_tokens')} tok/s={tm.get('tok_per_s')} queue={v.get('queue_s', '-')}")
    print("Q1:", q1.question, "| objective:", q1.objective)
    print("Q2:", q2.question, "| objective:", q2.objective, "| prev answer judged:", q2.previous_answer, "| retried:", m2.get("similar_retry", False))


if __name__ == "__main__":
    main()
