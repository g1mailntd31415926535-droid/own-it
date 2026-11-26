"""Gemini vs Ollama on the five Knowledge Defense test scenarios (real providers, no fakes).

Per provider: chat time-to-first-token (3 prompts), then for each scenario: Q1 latency, Q2 latency after a predefined
answer of known quality, evaluation latency, and the raw questions/verdicts/scores for manual quality review.
Scenarios come from frontend/src/domain/testScenarios.ts, dumped to results/defense_scenarios.json.
Usage: .venv\\Scripts\\python benchmarks\\defense_compare.py gemini [ollama]
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.stdout.reconfigure(encoding="utf-8")

from llm import tasks  # noqa: E402
from llm.providers import load_env  # noqa: E402
from llm.scheduler import Scheduler, build_providers  # noqa: E402

SC = json.loads((ROOT / "benchmarks" / "results" / "defense_scenarios.json").read_text(encoding="utf-8"))
# quality of the learner's first answer per scenario: exercises every adaptation branch
A1_QUALITY = {"gradient-descent": "incomplete", "rag": "correct", "overfitting": "incorrect", "quantum": "incomplete",
              "critical-thinking": "correct"}
CHAT = ["Hello! What can you help me with?", "Explain the bias-variance trade-off in two sentences.",
        "What is the difference between precision and recall?"]


def chat_ttft(sched, only):
    out = []
    for q in CHAT:
        t0, ttft, n = time.perf_counter(), None, 0
        for kind, payload in tasks.chat_stream(sched, [{"role": "user", "text": q}], [], only=only):
            if kind == "delta":
                n += len(payload)
                if ttft is None:
                    ttft = time.perf_counter() - t0
        out.append({"q": q, "ttft_s": round(ttft or -1, 2), "total_s": round(time.perf_counter() - t0, 2), "chars": n})
        print(f"  chat ttft={out[-1]['ttft_s']}s total={out[-1]['total_s']}s")
    return out


def run(provider: str):
    sched = Scheduler(build_providers(load_env()))
    res = {"provider": provider, "chat": chat_ttft(sched, provider), "scenarios": []}
    fast = provider != "ollama"
    for sc in SC:
        r = {"id": sc["id"], "a1_quality": A1_QUALITY[sc["id"]]}
        pres = sc["presentation"]
        try:
            t0 = time.perf_counter()
            q1, m1 = tasks.defense_question(sched, sc["topic"], pres, [], 0, 2, only=provider, build_plan=fast)
            r["q1_s"] = round(time.perf_counter() - t0, 2)
            plan = m1.get("plan")
            if not plan:  # the app builds it in the background while the learner answers Q1 (not timed here)
                plan = tasks.exam_plan(sched, sc["topic"], pres, only=provider)[0].model_dump()
            a1 = sc["answers"][r["a1_quality"]][0]
            qa = [{"question": q1.question, "objective": q1.objective, "target": m1.get("assigned_objective"), "answer": a1}]
            t0 = time.perf_counter()
            q2, m2 = tasks.defense_question(sched, sc["topic"], pres, qa, 1, 2, only=provider, plan=plan)
            r["q2_s"] = round(time.perf_counter() - t0, 2)
            qa[0].update(verdict=q2.previous_answer, demonstrated=q2.answer_shows, misconception=q2.answer_error)
            qa.append({"question": q2.question, "objective": q2.objective, "answer": sc["answers"]["correct"][1]})
            t0 = time.perf_counter()
            ev, me = tasks.evaluate(sched, sc["topic"], pres, qa, only=provider)
            r["eval_s"] = round(time.perf_counter() - t0, 2)
            r.update(model=me.get("model"), q1=q1.question, q1_objective=q1.objective, a1=a1, q2=q2.question,
                     q2_objective=q2.objective, verdict_on_a1=q2.previous_answer, a1_error=q2.answer_error,
                     q2_builds_on=q2.builds_on, responds_to_answer=m2.get("responds_to_answer"),
                     similar_retry=m2.get("similar_retry"), semantic_check=m2.get("semantic_check"),
                     q2_repeats_q1=tasks.too_similar(q2.question, q2.objective, qa[:1]), plan_before_q1=bool(m1.get("plan")),
                     overall=ev.get("overall"), partial=ev.get("partial"), confidence=ev.get("confidence"),
                     criteria={k: v.get("score") for k, v in (ev.get("criteria") or {}).items()},
                     issues=[{"type": i.get("type"), "quote": i.get("quote"), "correction": i.get("correction")}
                             for i in ev.get("issues", [])])
        except Exception as e:
            r["error"] = f"{e.__class__.__name__}: {e}"
        print(f"  {sc['id']}: q1={r.get('q1_s')}s q2={r.get('q2_s')}s eval={r.get('eval_s')}s "
              f"verdict={r.get('verdict_on_a1')} responds={r.get('responds_to_answer')} err={r.get('error', '')[:120]}")
        res["scenarios"].append(r)
    res["stats"] = sched.stats
    return res


if __name__ == "__main__":
    for prov in sys.argv[1:] or ["gemini"]:
        print(f"== {prov}")
        out = run(prov)
        (ROOT / "benchmarks" / "results" / f"defense_compare_{prov}.json").write_text(
            json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")
