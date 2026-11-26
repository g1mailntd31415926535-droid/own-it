"""LLM layer tests with fake providers (no network): scheduling, rate limits, fallback, cancellation, caching,
schema validation/repair, anti-fabrication post-processing, endpoints, local keywords."""
import json
import threading
import time

import pytest

from llm import local_keywords, tasks
from llm.providers import LLMReply, Provider, ProviderError
from llm.scheduler import LLMUnavailable, Scheduler
from llm.schemas import Criterion, EvaluationResult


class Fake(Provider):
    def __init__(self, name, replies=None, fail=None, ok=True, delay=0.0):
        self.name, self.replies, self.fail, self.ok, self.delay = name, list(replies or []), list(fail or []), ok, delay
        self.calls = 0

    def available(self):
        return self.ok, "fake"

    def generate(self, system, prompt, json_mode, temperature=0.3, max_tokens=2048):
        self.calls += 1
        time.sleep(self.delay)
        if self.fail:
            raise self.fail.pop(0)
        return LLMReply(self.replies.pop(0) if self.replies else "{}", self.name, "fake-1", 0.01)


class FakeStream(Fake):
    def __init__(self, name, chunks=None, fail=None, ok=True):
        super().__init__(name, ok=ok)
        self.chunks, self.sfail, self.seen = chunks or [], fail, None

    def stream(self, system, messages, temperature=0.6, max_tokens=2048):
        self.seen = (system, messages)
        if self.sfail:
            raise self.sfail
        yield from self.chunks


def test_chat_stream_multi_turn_with_fallback_and_transcript_context():
    g = FakeStream("gemini", fail=ProviderError("Gemini rate limit reached", retry_after=20))
    o = FakeStream("ollama", chunks=["Hi", "! How can ", "I help?"])
    s = sched(g, o)
    msgs = [{"role": "user", "text": "Hello"}, {"role": "assistant", "text": "Hi!"}, {"role": "user", "text": "What did the speaker say about ML?"}]
    out = list(tasks.chat_stream(s, msgs, [{"id": 3, "text": "ML learns from data", "start": 75}]))
    assert out[0] == ("meta", {"provider": "ollama", "model": ""})
    assert "".join(t for k, t in out if k == "delta") == "Hi! How can I help?"
    system, sent = o.seen
    assert "conversation" in system and "Analys" not in system[:60]
    assert "[01:15]" in sent[-1]["text"] and sent[-1]["text"].endswith("What did the speaker say about ML?")
    assert [m["text"] for m in sent[:2]] == ["Hello", "Hi!"]   # history preserved in order
    assert s.cooldown_until["gemini"] > time.time()


def test_chat_hello_does_not_send_transcript():
    o = FakeStream("ollama", chunks=["Hi!"])
    list(tasks.chat_stream(sched(o), [{"role": "user", "text": "Hello"}], [{"id": 0, "text": "ML learns", "start": 3}]))
    assert o.seen[1] == [{"role": "user", "text": "Hello"}]


def test_question_similarity_guard():
    prev = [{"question": "Does high training accuracy always indicate overfitting?", "objective": "high training accuracy vs overfitting"}]
    assert tasks.too_similar("Is a model with high training accuracy always overfitting?", "training accuracy and overfitting", prev)
    assert not tasks.too_similar("If you doubled the regularization strength, what would happen to validation error?", "effect of strong regularization", prev)


def test_defense_retries_once_when_question_repeats():
    same = json.dumps({"question": "Does high training accuracy always mean overfitting?", "objective": "training accuracy vs overfitting", "level": 2})
    new = json.dumps({"question": "When could adding regularization make validation accuracy worse?", "objective": "over-regularization", "level": 3, "previous_answer": "correct"})
    o = Fake("ollama", replies=[same, new])
    q, meta = tasks.defense_question(sched(o), "Overfitting", "high training accuracy is always overfitting",
                                     [{"question": "Is high training accuracy always overfitting?", "objective": "training accuracy vs overfitting", "answer": "No, compare validation."}], 1, 2)
    assert "regularization" in q.question and meta["similar_retry"] and o.calls == 2


def test_chat_stream_all_down_raises():
    s = sched(FakeStream("gemini", ok=False), FakeStream("ollama", ok=False))
    with pytest.raises(LLMUnavailable):
        list(tasks.chat_stream(s, [{"role": "user", "text": "hi"}], []))


def test_only_provider_forces_choice():
    g = Fake("gemini", replies=[json.dumps({"guidance": "from gemini"})])
    o = Fake("ollama", replies=[json.dumps({"guidance": "from ollama"})])
    s = sched(g, o)
    res, meta = tasks.research(s, "k", "", "", "q", [])
    assert meta["provider"] == "gemini"
    o.replies = [json.dumps({"question": "Why does regularization help here?", "level": 2})]
    q, meta = tasks.defense_question(s, "k", "regularization helps", [], 0, 2, only="ollama")
    assert meta["provider"] == "ollama" and g.calls == 1


def test_keyword_filter_rejects_generic_words_in_context():
    t = "You'll see the end of the video. Gradient descent minimises the loss. We use RAG with a vector database."
    assert not tasks.keyword_is_meaningful("end", 3, t)
    assert not tasks.keyword_is_meaningful("video", 4, t)
    assert not tasks.keyword_is_meaningful("the loss", 1, t)          # low significance
    assert tasks.keyword_is_meaningful("Gradient descent", 5, t)
    assert tasks.keyword_is_meaningful("RAG", 4, t)
    assert tasks.keyword_is_meaningful("vector database", 4, t)
    assert not tasks.keyword_is_meaningful("quantum entanglement", 5, t)   # not in transcript -> not grounded


def sched(*ps, **kw):
    return Scheduler(list(ps), min_interval={"gemini": 0, "ollama": 0}, **kw)


def test_rate_limit_falls_back_to_second_provider():
    g = Fake("gemini", fail=[ProviderError("Gemini rate limit reached", retry_after=30)])
    o = Fake("ollama", replies=[json.dumps({"guidance": "look at the mechanism"})])
    s = sched(g, o)
    res, meta = tasks.research(s, "LLM", "", "", "start?", [])
    assert res.guidance == "look at the mechanism" and meta["provider"] == "ollama"
    assert s.stats["fallbacks"] == 1 and s.cooldown_until["gemini"] > time.time() + 20


def test_backoff_then_success_on_single_provider():
    g = Fake("gemini", fail=[ProviderError("Gemini server error 503", retry_after=0.2)],
             replies=[json.dumps({"guidance": "ok"})])
    s = sched(g)
    res, _ = tasks.research(s, "k", "", "", "q", [])
    assert res.guidance == "ok" and g.calls == 2


def test_all_unavailable_raises_and_never_fakes():
    s = sched(Fake("gemini", ok=False), Fake("ollama", ok=False))
    with pytest.raises(LLMUnavailable):
        tasks.research(s, "k", "", "", "q", [])


def test_local_model_deferred_while_recording_for_background_tasks():
    o = Fake("ollama", replies=[json.dumps({"main_arguments": []})])
    s = sched(o, is_recording=lambda: True)
    with pytest.raises(LLMUnavailable, match="deferred"):
        tasks.analyze(s, "s1", [{"id": 0, "text": "hello", "start": 0}], None)
    assert o.calls == 0
    # high-priority work (defense) still runs
    o.replies = [json.dumps({"question": "Why does the loss decrease?", "level": 2})]
    q, _ = tasks.defense_question(s, "gd", "the loss decreases", [], 0, 2)
    assert q.level == 2


def test_cache_and_duplicate_prevention():
    o = Fake("ollama", replies=[json.dumps({"keywords": []})], delay=0.2)
    s = sched(o)
    segs = [{"id": 0, "text": "transformers use attention", "start": 0}]
    out = []
    ts = [threading.Thread(target=lambda: out.append(tasks.keywords(s, "s", segs, [])[0])) for _ in range(3)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    tasks.keywords(s, "s", segs, [])
    assert o.calls == 1 and len(out) == 3 and s.stats["cache_hits"] >= 1


def test_obsolete_request_is_cancelled():
    gate = threading.Event()

    class Slow(Fake):
        def generate(self, *a, **k):
            gate.wait(2)
            return super().generate(*a, **k)

    o = Slow("ollama", replies=[json.dumps({})] * 5)
    s = sched(o)
    blocker = s.submit("chat", lambda p: p.generate("", "", True))            # occupies the worker
    time.sleep(0.05)
    old = s.submit("analysis", lambda p: "old", cancel_key="analysis:s1")
    new = s.submit("analysis", lambda p: "new", cancel_key="analysis:s1")
    gate.set()
    assert new.result(5) == "new"
    with pytest.raises(LLMUnavailable, match="Superseded"):
        old.result(5)
    blocker.result(5)


def test_malformed_output_is_repaired_once_then_reported():
    o = Fake("ollama", replies=["not json", json.dumps({"guidance": "fixed"})])
    s = sched(o)
    assert tasks.research(s, "k", "", "", "q", [])[0].guidance == "fixed"
    o2 = Fake("ollama", replies=["nope", "still nope"] * 4)
    with pytest.raises(LLMUnavailable, match="malformed"):
        tasks.research(sched(o2), "k", "", "", "q", [])


def _ev(**crit):
    base = {k: Criterion(score=80, evidence=["the gradient points uphill"]) for k in tasks.WEIGHTS}
    base.update(crit)
    return EvaluationResult(**base)


def test_postprocess_drops_fabricated_quotes_and_withholds_overall():
    pres = "Gradient descent moves against the gradient because the gradient points uphill."
    ev = _ev(application=Criterion(score=90, evidence=["it is used in every bank to detect fraud"]))
    out = tasks.postprocess_evaluation(ev, pres, [])
    assert out["criteria"]["application"]["status"] == "not_assessed"
    assert out["criteria"]["application"]["score"] is None
    assert out["overall"] is None and out["complete"] is False
    assert out["partial"]["weight_covered"] == 0.8 and out["unmatched_evidence_removed"] == 1


def test_postprocess_complete_weighted_score():
    pres = "the gradient points uphill so we step the other way"
    ev = _ev(accuracy=Criterion(score=100, evidence=["the gradient points uphill"]),
             critical_thinking=Criterion(score=0, evidence=["we step the other way"]))
    out = tasks.postprocess_evaluation(ev, pres, [])
    assert out["overall"] == round(0.35 * 100 + 0.30 * 80 + 0.20 * 80 + 0.15 * 0)
    assert out["rubric_version"] == "rubric-v1"


def test_grounding_tolerates_asr_noise_but_rejects_inventions():
    corpus = {0: "Backpropagation computes the gradient of the loss with respect to each weight."}
    assert tasks._ground("backpropagation computes the gradients of the loss", corpus)
    assert tasks._ground("the moon is made of cheese", corpus) is None


def test_local_keywords_finds_english_terms_in_vietnamese():
    segs = [{"id": 0, "text": "Hôm nay học machine learning và neural network trên GPU.", "language": "vi"},
            {"id": 1, "text": "Machine learning cần nhiều dữ liệu.", "language": "vi"}]
    kws = [k["keyword"].lower() for k in local_keywords.extract(segs)]
    assert "machine learning" in kws and "neural network" in kws and "gpu" in kws
    assert not any(k in kws for k in ("hôm nay", "học", "nhiều"))


def test_endpoints_never_return_the_key_and_report_unavailability(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    import llm.providers as prov
    monkeypatch.setattr(prov, "ENV_PATH", str(tmp_path / ".env"))
    from server import llm_routes
    from server.app import app
    llm_routes.STATE.sched.providers = [Fake("gemini", ok=False), Fake("ollama", ok=False)]
    c = TestClient(app)
    r = c.post("/api/llm/research", json={"keyword": "k", "question": "q"})
    assert r.status_code == 503 and r.json()["ok"] is False
    monkeypatch.setattr(llm_routes, "build_providers", lambda env: [Fake("gemini", ok=False), Fake("ollama", ok=False)])
    st = c.post("/api/llm/config", json={"gemini_api_key": "AIza-secret-123"}).json()
    assert "AIza-secret-123" not in json.dumps(st) and st["gemini_key_set"] is True
    assert "AIza-secret-123" in (tmp_path / ".env").read_text()


def test_openai_compatible_provider_streams_and_json(monkeypatch):
    import llm.providers as prov

    class R:
        def __init__(self, status, lines=None, js=None):
            self.status_code, self._lines, self._js, self.headers, self.text = status, lines or [], js, {}, ""
        def iter_lines(self, decode_unicode=True):
            yield from self._lines
        def json(self):
            return self._js
        def close(self):
            pass

    calls = []
    def fake_post(url, json=None, stream=False, timeout=None, headers=None):
        calls.append((url, json, headers))
        if stream:
            return R(200, ['data: {"choices":[{"delta":{"content":"Hel"}}]}', 'data: {"choices":[{"delta":{"content":"lo"}}]}', "data: [DONE]"])
        return R(200, js={"choices": [{"message": {"content": '{"guidance":"ok"}'}}], "usage": {"prompt_tokens": 9, "completion_tokens": 3}})
    monkeypatch.setattr(prov.requests, "post", fake_post)
    p = prov.OpenAICompatProvider(*prov.COMPAT_PRESETS["groq"][:1], "k-test", prov.COMPAT_PRESETS["groq"][1])
    assert p.available() == (True, "llama-3.3-70b-versatile")
    assert "".join(p.stream("sys", [{"role": "user", "text": "hi"}])) == "Hello"
    r = p.generate("sys", "q", json_mode=True)
    assert r.text == '{"guidance":"ok"}' and calls[-1][1]["response_format"] == {"type": "json_object"}
    assert calls[-1][2]["Authorization"] == "Bearer k-test" and calls[-1][0].endswith("/chat/completions")
    assert prov.OpenAICompatProvider(None, None, None).available()[0] is False


def test_tts_endpoint_returns_wav_or_503():
    from fastapi.testclient import TestClient
    from backend.server.app import app
    c = TestClient(app, base_url="http://127.0.0.1")
    v = c.get("/api/tts/voices").json()
    assert "af_heart" in [x["id"] for x in v["voices"]]
    assert c.post("/api/tts", json={"text": "   "}).status_code == 400
    r = c.post("/api/tts", json={"text": "Why?", "voice": "af_heart"})
    if v["available"]:
        assert r.status_code == 200 and r.content[:4] == b"RIFF"
    else:
        assert r.status_code == 503


def test_sample_answer_uses_question_and_quality():
    seen = {}

    class Spy(Fake):
        def generate(self, system, prompt, json_mode, temperature=0.3, max_tokens=2048):
            seen["prompt"] = prompt
            return super().generate(system, prompt, json_mode, temperature, max_tokens)

    g = Spy("gemini", replies=['{"answer": "No, too large a step overshoots."}'])
    a, meta = tasks.sample_answer(sched(g), "Gradient Descent", "Does a larger learning rate always converge faster?",
                                  "incorrect")
    assert a.answer.startswith("No") and meta["provider"] == "gemini"
    assert "larger learning rate" in seen["prompt"] and "misconception" in seen["prompt"]


def test_local_keywords_accept_specialised_single_words_but_not_generic():
    from backend.llm.local_keywords import extract
    segs = [
        {"id": 1, "text": "Backpropagation computes gradients layer by layer. The loss uses entropy as a measure.", "start": 0, "end": 5},
        {"id": 2, "text": "Cryptography protects messages. Epistemology asks how we know. Recursion calls itself, recursion needs a base case.", "start": 5, "end": 9},
        {"id": 3, "text": "Hôm nay đi đến end rồi về far nhé, important information about the situation today.", "start": 9, "end": 12},
    ]
    got = {k["keyword"].lower() for k in extract(segs)}
    assert {"backpropagation", "cryptography", "epistemology", "recursion", "entropy"} <= got
    assert not got & {"end", "far", "important", "information", "situation", "today", "gradients"}


def test_similarity_catches_observed_learning_rate_paraphrase_but_allows_drilldown():
    q1 = "How does the learning rate affect the convergence of the model and why might it not always be the largest possible value?"
    q2 = "How does the trade-off between a larger learning rate and faster convergence affect the stability of the model during training?"
    prev = [{"question": q1, "objective": "assess optimization"}]
    assert tasks.too_similar(q2, "test trade-offs", prev)
    assert not tasks.too_similar(q2, "test trade-offs", prev, strict=False)   # drilling into a wrong answer is allowed
    assert not tasks.too_similar("What happens to validation error if you double the regularization strength?", "x", prev)


def test_question_without_plan_still_gets_a_new_aspect_instruction():
    seen = {}

    class Spy(Fake):
        def generate(self, system, prompt, json_mode, temperature=0.3, max_tokens=2048):
            seen["p"] = prompt
            return super().generate(system, prompt, json_mode, temperature, max_tokens)

    g = Spy("gemini", replies=['{"previous_answer":"correct","objective":"apply to a new case","focus":"practical_application",'
                               '"level":3,"referenced_claim":"","question":"Where would momentum help most?"}'])
    q, meta = tasks.defense_question(sched(g), "Gradient Descent", "explanation", [{"question": "Q1?", "answer": "A1"}], 1, 2)
    assert "NOT covered by the earlier questions" in seen["p"] and meta["assigned_objective"]


def test_defense_state_tracks_tested_demonstrated_and_untested():
    plan = {"misconceptions": ["regularization always improves accuracy"], "objectives": ["apply to a small dataset"], "gaps": []}
    q1_target = "Probe this misconception: regularization always improves accuracy"
    qa = [{"question": "When can regularization hurt?", "objective": "over-regularization", "target": q1_target,
           "answer": "When it is too strong the model underfits.", "verdict": "correct",
           "demonstrated": "knows strong regularization causes underfitting", "misconception": ""}]
    st = tasks.defense_state(plan, qa)
    assert st["tested_objectives"] == ["over-regularization"]
    assert st["demonstrated"] == ["knows strong regularization causes underfitting"]
    assert q1_target not in st["untested"] and "Test: apply to a small dataset" in st["untested"]
    assert tasks.pick_objective(plan, qa) == "Test: apply to a small dataset"


def test_second_question_gets_state_and_grounds_builds_on():
    seen = {}

    class Spy(Fake):
        def generate(self, system, prompt, json_mode, temperature=0.3, max_tokens=2048):
            seen["p"] = prompt
            return super().generate(system, prompt, json_mode, temperature, max_tokens)

    g = Spy("ollama", replies=[json.dumps({"previous_answer": "incomplete", "answer_shows": "knows steps",
                                           "answer_error": "no mechanism", "builds_on": "training can become unstable",
                                           "objective": "why large steps diverge", "question": "Why exactly does a too-large step make the loss grow?"})])
    qa = [{"question": "What happens with a large learning rate?", "objective": "learning rate effect",
           "answer": "If the learning rate is too large, training can become unstable."}]
    q, meta = tasks.defense_question(sched(g), "Gradient Descent", "explanation", qa, 1, 2,
                                     plan={"misconceptions": [], "objectives": ["local minima"], "gaps": []})
    assert "Defense state so far" in seen["p"] and "Already tested" in seen["p"]
    assert q.builds_on == "training can become unstable" and meta["responds_to_answer"] is True
    assert q.answer_error == "no mechanism"


# ---------------------------------------------------------------- Unicode regression (0.7.1: "ChÃ o báº¡n" mojibake)
MULTI = ["Chào bạn! Tôi có thể giúp gì?", "こんにちは、元気ですか", "你好，我们开始吧", "Hello — ready? ✓"]


class _OneByteRaw:
    """Raw stream that returns ONE byte per read, so every multi-byte UTF-8 character is split across chunks."""
    def __init__(self, data: bytes):
        self.data, self.pos = data, 0

    def read(self, n=-1, **_):
        if self.pos >= len(self.data):
            return b""
        b = self.data[self.pos:self.pos + 1]
        self.pos += 1
        return b

    def close(self):
        pass


def _sse_response(lines: list[str], content_type="text/event-stream"):
    import requests
    r = requests.models.Response()
    r.status_code = 200
    r.headers["Content-Type"] = content_type   # no charset: requests would assume ISO-8859-1
    r.raw = _OneByteRaw("".join(lines).encode("utf-8"))
    return r


def test_gemini_stream_decodes_utf8_across_chunk_boundaries(monkeypatch):
    import llm.providers as prov
    import requests
    events = [f"data: {json.dumps({'candidates': [{'content': {'parts': [{'text': t}]}}]}, ensure_ascii=False)}\n\n" for t in MULTI]
    monkeypatch.setattr(prov.requests, "post", lambda *a, **k: _sse_response(events))
    monkeypatch.setattr(prov.requests, "get", lambda *a, **k: (_ for _ in ()).throw(requests.ConnectionError()))
    g = prov.GeminiProvider("k", "gemini-3.1-flash-lite")
    assert "".join(g.stream("s", [{"role": "user", "text": "hi"}])) == "".join(MULTI)


def test_openai_compatible_and_ollama_streams_decode_utf8(monkeypatch):
    import llm.providers as prov
    lines = [f"data: {json.dumps({'choices': [{'delta': {'content': t}}]}, ensure_ascii=False)}\n\n" for t in MULTI] + ["data: [DONE]\n\n"]
    monkeypatch.setattr(prov.requests, "post", lambda *a, **k: _sse_response(lines))
    c = prov.OpenAICompatProvider("http://x", "k", "m")
    assert "".join(c.stream("s", [{"role": "user", "text": "hi"}])) == "".join(MULTI)
    nd = [json.dumps({"message": {"content": t}, "done": False}, ensure_ascii=False) + "\n" for t in MULTI] + ['{"done": true}\n']
    monkeypatch.setattr(prov.requests, "post", lambda *a, **k: _sse_response(nd, "application/x-ndjson"))
    o = prov.OllamaProvider("http://x", "m")
    assert "".join(o.stream("s", [{"role": "user", "text": "hi"}])) == "".join(MULTI)


def test_chat_stream_endpoint_sends_utf8_exactly_once():
    from fastapi.testclient import TestClient
    from server import llm_routes
    from server.app import app
    llm_routes.STATE.sched.providers = [FakeStream("gemini", chunks=MULTI)]
    c = TestClient(app, base_url="http://127.0.0.1")
    r = c.post("/api/llm/chat/stream", json={"messages": [{"role": "user", "text": "Xin chào"}]})
    assert "charset=utf-8" in r.headers["content-type"]
    evs = [json.loads(l) for l in r.content.decode("utf-8").splitlines() if l.strip()]
    assert "".join(e["text"] for e in evs if e["type"] == "delta") == "".join(MULTI)
    assert "Ã" not in r.content.decode("utf-8")
