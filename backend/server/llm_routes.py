"""REST endpoints for the LLM layer. Keys are written to the local .env and never returned to the client."""
from __future__ import annotations

import sys
import threading
from pathlib import Path
from typing import Callable

import json

from fastapi import APIRouter
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from llm import local_keywords, tasks  # noqa: E402
from llm.providers import GeminiProvider, OllamaProvider, load_env, save_env  # noqa: E402
from llm.scheduler import LLMUnavailable, Scheduler, build_providers  # noqa: E402

router = APIRouter(prefix="/api/llm")


class _State:
    def __init__(self):
        self.lock = threading.Lock()
        self.is_recording: Callable[[], bool] = lambda: False
        self.env = load_env()
        self.sched = Scheduler(build_providers(self.env), is_recording=lambda: self.is_recording())

    def reload(self):
        with self.lock:
            self.env = load_env()
            self.sched.providers = build_providers(self.env)


STATE = _State()


def _ok(data, meta=None):
    return {"ok": True, "data": data.model_dump() if hasattr(data, "model_dump") else data, "meta": meta or {}}


def _fail(e: Exception, code=503):
    return JSONResponse({"ok": False, "error": str(e) or e.__class__.__name__}, status_code=code)


def _guard(fn):
    try:
        res = fn()
        return _ok(*res) if isinstance(res, tuple) else _ok(res)
    except (LLMUnavailable, TimeoutError) as e:
        return _fail(e)
    except Exception as e:  # provider errors bubble up as unavailable, never as fake output
        return _fail(e)


# ------------------------------------------------------------------ status & config
@router.get("/status")
def status():
    out = []
    for p in STATE.sched.providers:
        ok, info = p.available()
        out.append({"name": p.name, "available": ok, "detail": info,
                    "cooldown": max(0.0, round(STATE.sched.cooldown_until.get(p.name, 0) - __import__("time").time(), 1))})
    env = STATE.env
    return {"providers": out, "primary": STATE.sched.providers[0].name, "queue": STATE.sched.queue_size(),
            "stats": STATE.sched.stats, "last_error": STATE.sched.last_error,
            "gemini_key_set": bool(env.get("GEMINI_API_KEY")), "gemini_model": env.get("GEMINI_MODEL", ""),
            "ollama_url": env.get("OLLAMA_URL", "http://127.0.0.1:11434"), "ollama_model": env.get("OLLAMA_MODEL", ""),
            "cloud_key_set": bool(env.get("CLOUD_API_KEY")), "cloud_preset": env.get("CLOUD_PRESET", ""),
            "cloud_base_url": env.get("CLOUD_BASE_URL", ""), "cloud_model": env.get("CLOUD_MODEL", ""),
            "recording_guard": STATE.is_recording()}


class ConfigIn(BaseModel):
    gemini_api_key: str | None = None     # "" clears it
    gemini_model: str | None = None
    ollama_url: str | None = None
    ollama_model: str | None = None
    primary: str | None = None            # gemini | cloud | ollama
    cloud_preset: str | None = None       # groq | cerebras | openrouter | custom
    cloud_base_url: str | None = None
    cloud_api_key: str | None = None      # "" clears it
    cloud_model: str | None = None


@router.post("/config")
def config(c: ConfigIn):
    upd = {}
    if c.gemini_api_key is not None:
        upd["GEMINI_API_KEY"] = c.gemini_api_key.strip() or None
    if c.gemini_model is not None:
        upd["GEMINI_MODEL"] = c.gemini_model.strip() or None
    if c.ollama_url is not None:
        upd["OLLAMA_URL"] = c.ollama_url.strip() or None
    if c.ollama_model is not None:
        upd["OLLAMA_MODEL"] = c.ollama_model.strip() or None
    if c.primary in ("gemini", "ollama", "cloud"):
        upd["LLM_PRIMARY"] = c.primary
    if c.cloud_preset is not None:
        upd["CLOUD_PRESET"] = c.cloud_preset.strip() or None
    if c.cloud_base_url is not None:
        upd["CLOUD_BASE_URL"] = c.cloud_base_url.strip() or None
    if c.cloud_api_key is not None:
        upd["CLOUD_API_KEY"] = c.cloud_api_key.strip() or None
    if c.cloud_model is not None:
        upd["CLOUD_MODEL"] = c.cloud_model.strip() or None
    save_env(upd)
    STATE.reload()
    return status()


@router.get("/models")
def models():
    env = STATE.env
    res = {}
    try:
        g = GeminiProvider(env.get("GEMINI_API_KEY"), None)
        names = g.list_models()
        res["gemini"] = {"models": [n for n in names if "gemini" in n], "recommended": g.pick_flash(names)}
    except Exception as e:
        res["gemini"] = {"error": str(e)}
    try:
        res["ollama"] = {"models": OllamaProvider(env.get("OLLAMA_URL", "http://127.0.0.1:11434"), None).list_models()}
    except Exception as e:
        res["ollama"] = {"error": f"Ollama not reachable ({e.__class__.__name__})"}
    return res


# ------------------------------------------------------------------ tasks
class Seg(BaseModel):
    id: int
    text: str
    start: float = 0
    language: str | None = None


class AnalyzeIn(BaseModel):
    session_id: str
    segments: list[Seg]
    previous: dict | None = None


class KeywordsIn(BaseModel):
    session_id: str
    segments: list[Seg]
    exclude: list[str] = Field(default_factory=list)


class SummaryIn(BaseModel):
    title: str
    segments: list[Seg]
    translations: list[str] = Field(default_factory=list)


class Msg(BaseModel):
    role: str
    text: str


class ChatIn(BaseModel):
    question: str
    segments: list[Seg]
    history: list[Msg] = Field(default_factory=list)


class ResearchIn(BaseModel):
    keyword: str
    context: str = ""
    notes: str = ""
    question: str
    history: list[Msg] = Field(default_factory=list)


class QA(BaseModel):
    question: str
    level: int | None = None
    answer: str | None = None
    objective: str | None = None
    target: str | None = None          # exact plan objective assigned to this question
    verdict: str | None = None         # examiner verdict on this answer (from the next question's call)
    demonstrated: str | None = None
    misconception: str | None = None


class DefenseIn(BaseModel):
    keyword: str
    presentation: str
    qa: list[QA] = Field(default_factory=list)
    index: int = 0
    total: int = 2
    provider: str | None = None    # force gemini | ollama (Testing Mode comparison)
    plan: dict | None = None       # examiner notes built during the presentation
    build_plan: bool = False       # no plan yet: build it before Q1 when the provider is a fast cloud model


class PlanIn(BaseModel):
    keyword: str
    presentation: str
    provider: str | None = None
    key: str | None = None         # challenge id: newer plan requests supersede older ones


class EvaluateIn(BaseModel):
    keyword: str
    presentation: str
    qa: list[QA]
    provider: str | None = None


class ChatStreamIn(BaseModel):
    messages: list[Msg]
    segments: list[Seg] = Field(default_factory=list)
    provider: str | None = None


def _segs(xs):
    return [s.model_dump() for s in xs]


@router.post("/analyze")
def analyze(b: AnalyzeIn):
    return _guard(lambda: tasks.analyze(STATE.sched, b.session_id, _segs(b.segments), b.previous))


@router.post("/keywords")
def keywords(b: KeywordsIn):
    return _guard(lambda: tasks.keywords(STATE.sched, b.session_id, _segs(b.segments), b.exclude))


@router.post("/keywords/local")
def keywords_local(b: KeywordsIn):
    return _ok({"keywords": local_keywords.extract(_segs(b.segments), exclude=b.exclude)}, {"provider": "local"})


@router.post("/summary")
def summary(b: SummaryIn):
    return _guard(lambda: tasks.summary(STATE.sched, b.title, _segs(b.segments), b.translations))


@router.post("/chat")
def chat(b: ChatIn):
    return _guard(lambda: tasks.chat(STATE.sched, b.question, _segs(b.segments), [m.model_dump() for m in b.history]))


@router.post("/research")
def research(b: ResearchIn):
    return _guard(lambda: tasks.research(STATE.sched, b.keyword, b.context, b.notes, b.question,
                                         [m.model_dump() for m in b.history]))


@router.post("/defense/question")
def defense_question(b: DefenseIn):
    return _guard(lambda: tasks.defense_question(STATE.sched, b.keyword, b.presentation,
                                                 [q.model_dump() for q in b.qa], b.index, b.total, only=b.provider,
                                                 plan=b.plan, build_plan=b.build_plan))


@router.post("/defense/plan")
def defense_plan(b: PlanIn):
    return _guard(lambda: tasks.exam_plan(STATE.sched, b.keyword, b.presentation, only=b.provider,
                                          cancel_key=f"plan:{b.key}" if b.key else None))


class SampleIn(BaseModel):
    keyword: str
    question: str
    quality: str = "correct"
    presentation: str = ""
    provider: str | None = None
    hint: str = ""


@router.post("/defense/sample-answer")
def defense_sample_answer(b: SampleIn):
    return _guard(lambda: tasks.sample_answer(STATE.sched, b.keyword, b.question, b.quality, b.presentation,
                                              only=b.provider, hint=b.hint))


@router.post("/warm")
def warm():
    """Load the local model into memory ahead of an interactive step (no generation)."""
    for p in STATE.sched.providers:
        if hasattr(p, "warm") and p.available()[0]:
            threading.Thread(target=p.warm, daemon=True).start()
    return {"ok": True}


@router.post("/defense/evaluate")
def defense_evaluate(b: EvaluateIn):
    return _guard(lambda: tasks.evaluate(STATE.sched, b.keyword, b.presentation, [q.model_dump() for q in b.qa],
                                         only=b.provider))


@router.post("/chat/stream")
def chat_stream(b: ChatStreamIn):
    """NDJSON stream: {"type":"meta"} then {"type":"delta","text"}… then {"type":"done"} or {"type":"error"}.
    Closing the request (Stop generating) closes the upstream provider stream."""
    def gen():
        try:
            for kind, payload in tasks.chat_stream(STATE.sched, [m.model_dump() for m in b.messages],
                                                   _segs(b.segments), only=b.provider):
                if kind == "meta":
                    yield json.dumps({"type": "meta", **payload}) + "\n"
                else:
                    yield json.dumps({"type": "delta", "text": payload}, ensure_ascii=False) + "\n"
            yield json.dumps({"type": "done"}) + "\n"
        except Exception as e:  # unavailable / mid-stream failure: report, never fabricate
            yield json.dumps({"type": "error", "message": str(e) or e.__class__.__name__}) + "\n"
    return StreamingResponse(gen(), media_type="application/x-ndjson; charset=utf-8", headers={"Cache-Control": "no-cache"})
