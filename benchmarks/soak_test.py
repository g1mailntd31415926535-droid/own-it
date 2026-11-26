"""Long-running stability test: streams real FLEURS speech (looped, with natural gaps) through the real WebSocket
server at real-time pace for N minutes, sampling server RSS / CPU every 10 s and latency from metrics events.

Detects: unbounded memory growth (linear fit of RSS over time), rising latency/lag, dropped audio, errors.
Usage: python soak_test.py --minutes 60 --model small
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import struct
import subprocess
import sys
import time

import numpy as np
import psutil

from common import RESULTS, ROOT, load_audio, load_manifest


def build_loop():
    items = [x for p in zip(load_manifest("vi_vn"), load_manifest("en_us")) for x in p]
    parts = []
    for i, it in enumerate(items):
        parts += [load_audio(it), np.zeros(int(16000 * (0.8 if i % 5 else 4.0)), np.float32)]
    return np.concatenate(parts)


async def run(port: int, minutes: float, model: str, server_pid: int):
    import websockets
    audio = build_loop()
    ws = await websockets.connect(f"ws://127.0.0.1:{port}/ws/stream", max_size=None)
    await ws.send(json.dumps({"type": "start", "asr": {"engine": "faster-whisper", "model": model}, "language": "auto",
                              "translation": {"mode": "auto"}}))
    samples, last_metrics, segs, errors = [], {}, 0, []
    tree = psutil.Process(server_pid)

    async def reader():
        nonlocal last_metrics, segs
        async for m in ws:
            ev = json.loads(m)
            if ev["type"] == "metrics" and "session" in ev:
                last_metrics = ev
            elif ev["type"] == "segment":
                segs += 1
            elif ev["type"] == "error":
                errors.append(ev["message"])

    rt = asyncio.create_task(reader())
    t0 = time.time()
    seq, k, next_sample = 0, 0, t0
    total = int(minutes * 60 * 16000)
    sent = 0
    while sent < total:
        chunk = audio[k:k + 1600]
        if len(chunk) < 1600:
            k = 0
            continue
        k += 1600
        await ws.send(struct.pack("<I", seq) + (chunk * 32767).astype("<i2").tobytes())
        seq += 1
        sent += 1600
        if time.time() >= next_sample:
            procs = [tree] + tree.children(recursive=True)
            rss = sum(p.memory_info().rss for p in procs if p.is_running())
            s = last_metrics.get("session", {})
            samples.append({"t_min": round((time.time() - t0) / 60, 2), "rss_mb": round(rss / 2**20),
                            "cpu_pct": last_metrics.get("system", {}).get("cpu_pct"),
                            "lag_s": s.get("lag_s"), "rtf": s.get("rtf"),
                            "prov_p50": s.get("latency", {}).get("provisional_p50"),
                            "final_p50": s.get("latency", {}).get("final_p50"),
                            "tr_p50": s.get("translation", {}).get("p50"), "segments": segs,
                            "dropped_audio_s": s.get("dropped_audio_s")})
            print(json.dumps(samples[-1]), flush=True)
            next_sample += 10
        wait = t0 + sent / 16000 - time.time()
        if wait > 0:
            await asyncio.sleep(wait)
    await ws.send(json.dumps({"type": "stop"}))
    await asyncio.sleep(8)
    rt.cancel()
    await ws.close()
    rss = np.array([x["rss_mb"] for x in samples], dtype=float)
    tm = np.array([x["t_min"] for x in samples], dtype=float)
    half = len(rss) // 2
    slope = float(np.polyfit(tm[half:], rss[half:], 1)[0]) if len(rss) > 4 else None  # MB/min, 2nd half
    return {"minutes": minutes, "model": model, "segments": segs, "errors": errors[:10],
            "rss_start_mb": int(rss[1]) if len(rss) > 1 else None, "rss_peak_mb": int(rss.max()),
            "rss_end_mb": int(rss[-1]), "rss_slope_mb_per_min_2nd_half": round(slope, 3) if slope is not None else None,
            "final_metrics": last_metrics.get("session"), "samples": samples}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--minutes", type=float, default=60)
    ap.add_argument("--model", default="small")
    ap.add_argument("--port", type=int, default=8799)
    a = ap.parse_args()
    env = dict(os.environ, PYTHONIOENCODING="utf-8", SPEECH_TRANSCRIPTS_DIR=str(ROOT / "transcripts" / "_soak"))
    srv = subprocess.Popen([sys.executable, "-m", "uvicorn", "server.app:app", "--port", str(a.port)],
                           cwd=ROOT / "backend", env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    import urllib.request
    for _ in range(120):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{a.port}/api/health", timeout=1)
            break
        except Exception:
            time.sleep(0.5)
    time.sleep(8)  # let startup warm-up finish
    try:
        res = asyncio.run(run(a.port, a.minutes, a.model, srv.pid))
    finally:
        srv.kill()
    out = RESULTS / f"soak_{a.model}_{int(a.minutes)}min.json"
    out.write_text(json.dumps(res, ensure_ascii=False, indent=2), encoding="utf-8")
    print("RESULT", json.dumps({k: v for k, v in res.items() if k != "samples"}, ensure_ascii=False))
