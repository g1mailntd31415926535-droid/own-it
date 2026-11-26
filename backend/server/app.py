"""FastAPI server: WebSocket streaming endpoint + REST helpers + static frontend.

WebSocket protocol  (ws://127.0.0.1:8765/ws/stream?session_id=<optional, to resume>)
  client -> server
    text  {"type":"start", "asr":{engine,model,device}, "language":"auto|en|vi",
           "translation":{"mode":"auto|en-vi|vi-en|off"}}
    text  {"type":"pause"} | {"type":"resume"} | {"type":"stop"} | {"type":"ping"}
    text  {"type":"set_language", "language":"auto|en|vi"}   (switch while recording, nothing is lost)
    bytes [uint32 LE sequence number][PCM16 LE mono 16 kHz samples ...]
  server -> client
    {"type":"status", "state":..., "message":...}      model loading / ready / resumed
    {"type":"ready", "session_id":..., "config":...}
    {"type":"partial", "committed":str, "provisional":str, "language":...}
    {"type":"segment", "segment":{id,text,start,end,language,final_latency_s}}
    {"type":"translation", "kind":"final|preview", "id":int, "text":str, "latency_s":...}
    {"type":"metrics", ...}   once per second (session + system CPU/RAM)
    {"type":"snapshot", ...}  full state after a reconnect
    {"type":"error", "message":...}
"""
from __future__ import annotations

import asyncio
import json
import struct
import sys
import threading
import time
from pathlib import Path

import psutil
from pydantic import BaseModel
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from speech_engine.asr import available_engines, get_engine, release_engines  # noqa: E402
from speech_engine.config import PROJECT_ROOT, ASRConfig, EngineConfig, TranslationConfig  # noqa: E402
from speech_engine.session import StreamingSession  # noqa: E402
from speech_engine.storage import TranscriptStore  # noqa: E402
from speech_engine.translation import available_backends  # noqa: E402

app = FastAPI(title="Local Speech Engine", version="0.1.0")
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
                   allow_methods=["*"], allow_headers=["*"])

@app.middleware("http")
async def local_only(request, call_next):
    """The engine and the LLM proxy are personal, local services: refuse any non-loopback client."""
    host = request.client.host if request.client else ""
    if host not in ("127.0.0.1", "::1", "localhost", "testclient"):
        return JSONResponse({"error": "local access only"}, status_code=403)
    return await call_next(request)


STORE = TranscriptStore()
PROC = psutil.Process()
psutil.cpu_percent(None)
PROC.cpu_percent(None)
RESUME_GRACE_S = 120


class Registry:
    """Keeps sessions alive for RESUME_GRACE_S after a disconnect so a client can reconnect and continue."""

    def __init__(self):
        self.sessions: dict[str, StreamingSession] = {}
        self.detached_at: dict[str, float] = {}
        self.lock = threading.Lock()

    def add(self, s: StreamingSession):
        with self.lock:
            self.sessions[s.id] = s
            self.detached_at.pop(s.id, None)

    def get(self, sid: str | None) -> StreamingSession | None:
        with self.lock:
            return self.sessions.get(sid or "")

    def detach(self, sid: str):
        with self.lock:
            self.detached_at[sid] = time.time()

    def attach(self, sid: str):
        with self.lock:
            self.detached_at.pop(sid, None)

    def reap(self):
        now = time.time()
        with self.lock:
            dead = [k for k, t in self.detached_at.items() if now - t > RESUME_GRACE_S]
            for k in dead:
                self.detached_at.pop(k, None)
                s = self.sessions.pop(k, None)
                if s and s.state != "stopped":
                    threading.Thread(target=s.stop, daemon=True).start()
            for k in [k for k, s in self.sessions.items() if s.state == "stopped" and k not in self.detached_at]:
                pass


REG = Registry()

from server.llm_routes import STATE as LLM_STATE, router as llm_router  # noqa: E402

app.include_router(llm_router)
# local LLM inference must not compete with live speech recognition for the CPU
LLM_STATE.is_recording = lambda: any(s.state == "recording" for s in list(REG.sessions.values()))


def system_metrics() -> dict:
    vm = psutil.virtual_memory()
    return {"cpu_pct": psutil.cpu_percent(None), "proc_cpu_pct": round(PROC.cpu_percent(None) / psutil.cpu_count(), 1),
            "proc_rss_mb": round(PROC.memory_info().rss / 2**20), "ram_used_pct": vm.percent,
            "ram_total_mb": round(vm.total / 2**20)}


@app.on_event("startup")
async def _startup():
    async def reaper():
        while True:
            await asyncio.sleep(10)
            REG.reap()
    asyncio.create_task(reaper())
    # pre-load + warm up the default model in the background so the first Start is fast
    def warm():
        try:
            d = default_config()
            eng = get_engine(d.asr).load()
            eng.warmup()
            if d.final_asr:
                fin = get_engine(d.final_asr).load()   # GPU compile is cached in models/openvino/.cache
                fin.warmup()
            get_engine(ASRConfig(engine="faster-whisper", model="tiny", cpu_threads=2)).load()  # language-ID helper
            for prov in LLM_STATE.sched.providers:   # keep the local LLM warm for interactive chat/defense
                if hasattr(prov, "warm") and prov.available()[0]:
                    prov.warm()
            from speech_engine.translation import get_translator
            if available_backends().get("opus-mt"):
                for s, t in (("en", "vi"), ("vi", "en")):
                    get_translator("opus-mt", s, t).translate(["warm up"])
        except Exception as e:  # pragma: no cover
            print("warm-up failed:", e)
    threading.Thread(target=warm, daemon=True).start()


@app.get("/api/health")
def health():
    return {"ok": True, "time": time.time()}


@app.get("/api/options")
def options():
    import openvino as ov
    try:
        devices = ov.Core().available_devices
    except Exception:
        devices = ["CPU"]
    d = default_config()
    return {"asr": available_engines(), "openvino_devices": devices, "translation": available_backends(),
            "defaults": d.to_dict(), "languages": ["auto", "en", "vi"],
            "translation_modes": ["auto", "en-vi", "vi-en", "off"]}


class TTSIn(BaseModel):
    text: str
    voice: str = "af_heart"
    speed: float = 1.0


@app.get("/api/tts/voices")
def tts_voices():
    from speech_engine.tts import TTS, VOICE_LABELS
    ok, detail = TTS.available()
    return {"available": ok, "detail": detail, "voices": [{"id": k, "label": v} for k, v in VOICE_LABELS.items()]}


@app.post("/api/tts")
def tts(b: TTSIn):
    """Synthesise the examiner's question locally (free, offline). The spoken text is exactly b.text."""
    from fastapi.responses import Response
    from speech_engine.tts import TTS
    ok, detail = TTS.available()
    if not ok:
        return JSONResponse({"error": detail}, status_code=503)
    text = b.text.strip()[:600]
    if not text:
        return JSONResponse({"error": "empty text"}, status_code=400)
    try:
        return Response(TTS.synth_wav(text, b.voice, max(0.7, min(1.3, b.speed))), media_type="audio/wav")
    except Exception as e:  # report; the browser falls back to SpeechSynthesis
        return JSONResponse({"error": f"TTS failed: {e}"}, status_code=500)


@app.get("/api/system")
def system():
    return system_metrics()


@app.get("/api/sessions")
def sessions():
    return {"stored": STORE.list_sessions()[-50:], "live": [s.metrics() for s in REG.sessions.values()]}


@app.get("/api/sessions/{sid}/export.txt")
def export(sid: str):
    txt = STORE.export_txt(sid)
    return PlainTextResponse(txt, headers={"Content-Disposition": f'attachment; filename="transcript-{sid}.txt"'})


def default_config() -> EngineConfig:
    """Measured best on the i7-1185G7 (see BENCHMARK_REPORT.md): two-pass, draft = faster-whisper base INT8 on CPU,
    final = Whisper small INT8 on the Iris Xe GPU via OpenVINO (falls back to CPU when no GPU is present)."""
    cfg = EngineConfig()
    cfg.asr = ASRConfig(engine="faster-whisper", model="base", device="cpu")
    try:
        import openvino as ov
        gpu = "GPU" in ov.Core().available_devices
    except Exception:
        gpu = False
    cfg.final_asr = ASRConfig(engine="openvino", model="small", device="GPU" if gpu else "CPU")
    return cfg


def _asr_from(a: dict, fallback: ASRConfig) -> ASRConfig:
    eng = a.get("engine", fallback.engine)
    return ASRConfig(engine=eng, model=a.get("model", fallback.model),
                     device=a.get("device", "cpu" if eng == "faster-whisper" else "CPU"),
                     cpu_threads=int(a.get("cpu_threads", fallback.cpu_threads)))


def _config_from(msg: dict) -> EngineConfig:
    cfg = default_config()
    cfg.asr = _asr_from(msg.get("asr") or {}, cfg.asr)
    if "final_asr" in msg:
        cfg.final_asr = _asr_from(msg["final_asr"], cfg.final_asr) if msg["final_asr"] else None
    t = msg.get("translation") or {}
    mode = t.get("mode", "auto")
    cfg.translation = TranslationConfig(mode=mode, enabled=mode != "off" and available_backends().get(
        t.get("backend", "opus-mt"), False), backend=t.get("backend", "opus-mt"))
    cfg.streaming.term_hint = bool(msg.get("term_hint", False))
    lang = msg.get("language", "auto")
    cfg.language = lang if lang in ("auto", "en", "vi") else "auto"
    return cfg


@app.websocket("/ws/stream")
async def ws_stream(ws: WebSocket):
    await ws.accept()
    loop = asyncio.get_running_loop()
    out: asyncio.Queue = asyncio.Queue(maxsize=2000)
    session: StreamingSession | None = None

    def emit(ev: dict):
        def put():
            if out.full():  # never block the ASR worker on a slow client; drop oldest partial
                try:
                    out.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            out.put_nowait(ev)
        loop.call_soon_threadsafe(put)

    async def sender():
        while True:
            ev = await out.get()
            await ws.send_text(json.dumps(ev, ensure_ascii=False))

    async def metrics_loop():
        while True:
            await asyncio.sleep(1.0)
            m = {"type": "metrics", "system": system_metrics()}
            if session is not None:
                m["session"] = session.metrics()
            await out.put(m)

    send_task = asyncio.create_task(sender())
    met_task = asyncio.create_task(metrics_loop())

    # resume an existing session?
    sid = ws.query_params.get("session_id")
    existing = REG.get(sid)
    if existing is not None and existing.state != "stopped":
        session = existing
        session.emit = emit
        REG.attach(session.id)
        await out.put(session.snapshot())
        await out.put({"type": "status", "state": "resumed", "message": "Session resumed after reconnect"})

    try:
        while True:
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                break
            if msg.get("bytes") is not None:
                data = msg["bytes"]
                if session is None or len(data) < 6:
                    continue
                seq = struct.unpack_from("<I", data, 0)[0]
                session.feed_pcm16(data[4:], seq)
                continue
            try:
                cmd = json.loads(msg.get("text") or "{}")
            except json.JSONDecodeError:
                await out.put({"type": "error", "message": "invalid JSON"})
                continue
            typ = cmd.get("type")
            if typ == "start":
                if session is not None and session.state not in ("stopped",):
                    await out.put({"type": "error", "message": "session already running"})
                    continue
                cfg = _config_from(cmd)
                fin_txt = f" + final {cfg.final_asr.model} ({cfg.final_asr.device})" if cfg.final_asr else ""
                await out.put({"type": "status", "state": "loading",
                               "message": f"Loading {cfg.asr.engine} {cfg.asr.model} ({cfg.asr.device}){fin_txt}..."})
                try:
                    def mk():
                        engines = [get_engine(cfg.asr)] + ([get_engine(cfg.final_asr)] if cfg.final_asr else [])
                        for eng in engines:
                            if not eng.loaded:
                                eng.load()
                                eng.warmup()
                        # keep RAM bounded: only the active models + the tiny language-ID helper stay cached
                        keep = engines + [get_engine(ASRConfig(engine="faster-whisper", model="tiny", cpu_threads=2))]
                        live = [get_engine(c) for s in REG.sessions.values() if s.state != "stopped"
                                for c in (s.cfg.asr, s.cfg.final_asr) if c is not None]
                        release_engines(keep + live)
                        return StreamingSession(cfg, emit, store=STORE)
                    session = await loop.run_in_executor(None, mk)
                except Exception as e:
                    await out.put({"type": "error", "message": f"Failed to start: {e}"})
                    session = None
                    continue
                REG.add(session)
                await out.put({"type": "ready", "session_id": session.id, "config": cfg.to_dict()})
            elif typ == "pause" and session:
                session.pause()
                await out.put({"type": "status", "state": "paused", "message": "Paused"})
            elif typ == "set_language" and session:
                try:
                    session.set_language(cmd.get("language", "auto"))
                    await out.put({"type": "status", "state": session.state,
                                   "message": f"Language: {session.cfg.language}"})
                except ValueError:
                    await out.put({"type": "error", "message": "language must be auto, en or vi"})
            elif typ == "resume" and session:
                session.resume()
                await out.put({"type": "status", "state": "recording", "message": "Resumed"})
            elif typ == "stop" and session:
                s = session
                await loop.run_in_executor(None, s.stop)
            elif typ == "ping":
                await out.put({"type": "pong", "t": cmd.get("t")})
    except WebSocketDisconnect:
        pass
    except RuntimeError:
        pass
    finally:
        met_task.cancel()
        send_task.cancel()
        if session is not None and session.state != "stopped":
            REG.detach(session.id)   # keep alive for reconnect; reaped after the grace period


# ---------------- static frontend ----------------
DIST = PROJECT_ROOT / "frontend" / "dist"
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/")
    def index():
        return FileResponse(DIST / "index.html")

    @app.get("/pcm-worklet.js")
    def worklet():
        return FileResponse(DIST / "pcm-worklet.js", media_type="text/javascript")

    @app.get("/{path:path}")
    def spa(path: str):
        # client-side routes (/listen, /library/session/…) are served the SPA shell
        if path.startswith(("api/", "ws/")):
            return JSONResponse({"error": "not found"}, status_code=404)
        f = DIST / path
        if path and f.is_file() and DIST in f.resolve().parents:
            return FileResponse(f)
        return FileResponse(DIST / "index.html")
else:
    @app.get("/")
    def index_missing():
        return JSONResponse({"message": "Frontend not built. Run scripts\\setup.ps1 or `npm run build` in frontend/."})


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8765, log_level="info")
