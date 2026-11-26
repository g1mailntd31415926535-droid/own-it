"""Integration tests with the real models (marked slow). Real FLEURS audio, real-time pacing where it matters."""
import asyncio
import json
import os
import socket
import struct
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import pytest

from common import load_audio, load_manifest, normalize, wer_cer

ROOT = Path(__file__).resolve().parents[1]
pytestmark = pytest.mark.slow


def test_vad_detects_speech_and_silence():
    from speech_engine.streaming.vad import StreamingVAD
    v = StreamingVAD()
    speech = load_audio(load_manifest("en_us", 1)[0])[:16000 * 3]
    p_sil = v(np.zeros(16000, dtype=np.float32))
    p_sp = np.concatenate([v(speech[i:i + 1600]) for i in range(0, len(speech), 1600)])
    assert p_sil.max() < 0.3
    assert (p_sp > 0.5).mean() > 0.3


def test_offline_asr_base_english_quality():
    from speech_engine.asr import get_engine
    from speech_engine.config import ASRConfig
    eng = get_engine(ASRConfig(model="base")).load()
    items = load_manifest("en_us", 5)
    refs, hyps = [], []
    for it in items:
        r = eng.transcribe(load_audio(it), "en", None)
        refs.append(normalize(it["text"]))
        hyps.append(normalize(r.text))
        assert r.words, "word timestamps required for streaming"
    w, _ = wer_cer(refs, hyps)
    assert w < 0.3


def test_opus_translation_both_directions():
    from speech_engine.translation import get_translator
    vi = get_translator("opus-mt", "en", "vi").translate(["The weather is nice today."])[0]
    en = get_translator("opus-mt", "vi", "en").translate(["Hôm nay trời đẹp."])[0]
    assert any(ch in vi for ch in "ờạăđ"), vi
    assert any(k in en.lower() for k in ("today", "weather", "day")), en


def _free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


@pytest.fixture(scope="module")
def server():
    port = _free_port()
    env = dict(os.environ, PYTHONIOENCODING="utf-8", SPEECH_TRANSCRIPTS_DIR=str(ROOT / "transcripts" / "_test"))
    p = subprocess.Popen([sys.executable, "-m", "uvicorn", "server.app:app", "--port", str(port), "--host", "127.0.0.1"],
                         cwd=ROOT / "backend", env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    import urllib.request
    for _ in range(120):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1)
            break
        except Exception:
            time.sleep(0.5)
    else:
        p.kill()
        pytest.fail("server did not start")
    yield port
    p.kill()


async def _stream(port, audio, start_msg, drop_at=None, rt=1.0):
    import websockets
    events = []
    uri = f"ws://127.0.0.1:{port}/ws/stream"
    ws = await websockets.connect(uri, max_size=None)
    await ws.send(json.dumps(start_msg))
    sid = None
    while sid is None:
        ev = json.loads(await ws.recv())
        events.append(ev)
        if ev["type"] == "ready":
            sid = ev["session_id"]
        assert ev["type"] != "error", ev

    async def reader(sock):
        try:
            async for m in sock:
                events.append(json.loads(m))
        except Exception:
            pass

    rtask = asyncio.create_task(reader(ws))
    chunk = 1600
    t0 = time.time()
    seq = 0
    pending = []
    dropped = False
    for k in range(0, len(audio), chunk):
        pcm = (np.clip(audio[k:k + chunk], -1, 1) * 32767).astype("<i2").tobytes()
        frame = struct.pack("<I", seq) + pcm
        seq += 1
        if drop_at is not None and not dropped and k >= drop_at * 16000:
            await ws.close()                     # simulated network interruption
            rtask.cancel()
            dropped = True
            reconnect_at = time.time() + 2.0     # stay offline for 2 s, buffer audio like the browser does
        if dropped and ws.state.name != "OPEN":
            pending.append(frame)
            if time.time() >= reconnect_at:
                ws = await websockets.connect(f"{uri}?session_id={sid}", max_size=None)
                rtask = asyncio.create_task(reader(ws))
                for f in pending:
                    await ws.send(f)
                pending = []
        else:
            await ws.send(frame)
        wait = t0 + (k + chunk) / 16000 / rt - time.time()
        if wait > 0:
            await asyncio.sleep(wait)
    await ws.send(json.dumps({"type": "stop"}))
    t_end = time.time() + 40
    while time.time() < t_end and not any(e["type"] == "stopped" for e in events):
        await asyncio.sleep(0.2)
    await ws.close()
    rtask.cancel()
    return sid, events


def _scenario(lang_dir, n):
    items = load_manifest(lang_dir)[:n]
    parts = [np.zeros(8000, np.float32)]
    for it in items:
        parts += [load_audio(it), np.zeros(16000, np.float32)]
    return np.concatenate(parts + [np.zeros(24000, np.float32)]), items


def test_websocket_stream_english(server):
    audio, items = _scenario("en_us", 3)
    sid, ev = asyncio.run(_stream(server, audio, {"type": "start", "asr": {"engine": "faster-whisper", "model": "base"},
                                                  "language": "en", "translation": {"mode": "en-vi"}}))
    partials = [e for e in ev if e["type"] == "partial" and e["provisional"]]
    segs = [e["segment"] for e in ev if e["type"] == "segment"]
    trs = [e for e in ev if e["type"] == "translation" and e["kind"] == "final"]
    assert partials, "no provisional text was streamed"
    assert segs and [s["id"] for s in segs] == sorted(s["id"] for s in segs)
    assert trs, "no translations"
    hyp = normalize(" ".join(s["text"] for s in segs))
    ref = normalize(" ".join(i["text"] for i in items))
    w, _ = wer_cer([ref], [hyp])
    assert w < 0.35, (w, hyp)
    stopped = next(e for e in ev if e["type"] == "stopped")
    assert stopped["metrics"]["dropped_frames"] == 0
    # export contains finalized text, and no audio file was written
    import urllib.request
    txt = urllib.request.urlopen(f"http://127.0.0.1:{server}/api/sessions/{sid}/export.txt").read().decode("utf-8")
    assert segs[0]["text"][:10] in txt
    tdir = ROOT / "transcripts" / "_test"
    assert not [p for p in tdir.iterdir() if p.suffix not in (".jsonl",)]


def test_websocket_reconnect_resumes_session(server):
    audio, items = _scenario("en_us", 4)
    sid, ev = asyncio.run(_stream(server, audio, {"type": "start", "asr": {"engine": "faster-whisper", "model": "base"},
                                                  "language": "en", "translation": {"mode": "off"}}, drop_at=12.0))
    assert any(e["type"] == "snapshot" for e in ev), "server did not send a resume snapshot"
    segs = {e["segment"]["id"]: e["segment"]["text"] for e in ev if e["type"] == "segment"}
    for e in ev:
        if e["type"] == "snapshot":
            for s in e["segments"]:
                segs[s["id"]] = s["text"]
    hyp = normalize(" ".join(segs[k] for k in sorted(segs)))
    ref = normalize(" ".join(i["text"] for i in items))
    w, _ = wer_cer([ref], [hyp])
    stopped = next(e for e in ev if e["type"] == "stopped")
    assert stopped["metrics"]["dropped_frames"] == 0, "audio buffered during the outage was lost"
    assert w < 0.4, (w, hyp)


def test_silence_and_room_noise_produce_no_text(server):
    """Hallucination guard on the live path: 10 s of near-silence with faint room noise and a click must not
    produce "Thank you." / "Bye." style segments."""
    rng = np.random.default_rng(7)
    audio = (rng.standard_normal(16000 * 10) * 0.003).astype(np.float32)   # about -50 dBFS hiss
    audio[16000 * 4: 16000 * 4 + 400] += 0.2                               # a short click / desk knock
    sid, ev = asyncio.run(_stream(server, audio, {"type": "start", "asr": {"engine": "faster-whisper", "model": "base"},
                                                  "language": "en", "translation": {"mode": "off"}}, rt=4.0))
    segs = [e["segment"]["text"] for e in ev if e["type"] == "segment"]
    assert segs == [], segs
