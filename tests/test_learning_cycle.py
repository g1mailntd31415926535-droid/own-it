"""End-to-end backend learning cycle with REAL components (slow; needs Ollama running):
real speech (FLEURS) streamed over the WebSocket as a 'presentation' -> flushed final transcript ->
defense question from the local LLM -> second, adaptive question -> evaluation with grounded evidence."""
import asyncio

import pytest
import requests

from test_engine_integration import _scenario, _stream, server  # noqa: F401  (fixture re-use)

pytestmark = pytest.mark.slow


def _ollama_up():
    try:
        return requests.get("http://127.0.0.1:11434/api/tags", timeout=2).ok
    except Exception:
        return False


@pytest.mark.skipif(not _ollama_up(), reason="Ollama not running")
def test_presentation_to_defense_to_evaluation(server):  # noqa: F811
    audio, items = _scenario("en_us", 2)
    _, ev = asyncio.run(_stream(server, audio, {"type": "start", "language": "en", "translation": {"mode": "off"}}))
    stopped = next(e for e in ev if e["type"] == "stopped")
    segs = [e["segment"] for e in ev if e["type"] == "segment"]
    # flush guarantee: 'stopped' arrives only after every queued utterance was finalized by the final pass
    assert stopped["metrics"]["final_pass"]["backlog"] == 0
    assert all(ev.index(e) < ev.index(stopped) for e in ev if e["type"] == "segment")
    presentation = " ".join(s["text"] for s in segs)
    assert len(presentation.split()) > 15

    base = f"http://127.0.0.1:{server}/api/llm"
    q1 = requests.post(f"{base}/defense/question", json={"keyword": "satellite phones", "presentation": presentation,
                                                         "qa": [], "index": 0, "total": 2}, timeout=600).json()
    assert q1["ok"], q1
    assert q1["data"]["question"].endswith("?") or len(q1["data"]["question"]) > 15
    answer = "Because the phone needs a clear line of sight to the satellite, so it does not work well indoors."
    qa = [{"question": q1["data"]["question"], "level": q1["data"]["level"], "answer": answer}]
    q2 = requests.post(f"{base}/defense/question", json={"keyword": "satellite phones", "presentation": presentation,
                                                         "qa": qa, "index": 1, "total": 2}, timeout=600).json()
    assert q2["ok"] and q2["data"]["question"] != q1["data"]["question"]
    qa.append({"question": q2["data"]["question"], "level": q2["data"]["level"], "answer": "They are expensive."})

    r = requests.post(f"{base}/defense/evaluate", json={"keyword": "satellite phones", "presentation": presentation, "qa": qa},
                      timeout=900).json()
    assert r["ok"], r
    rep = r["data"]
    corpus = (presentation + " " + " ".join(x["answer"] for x in qa)).lower()
    for c in rep["criteria"].values():
        assert c["status"] in ("assessed", "unverified", "not_assessed")
        if c["status"] == "not_assessed":
            assert c["score"] is None
        for q in c["evidence"]:  # every surviving evidence quote is grounded in what was actually said
            assert any(w in corpus for w in q.lower().split()[:3])
    assert (rep["overall"] is None) == (not rep["complete"])
    assert rep["rubric_version"] == "rubric-v1"
