"""WhisperLiveKit comparison (run with .venv-wlk\\Scripts\\python). Uses WLK's in-process TestHarness, real-time
feeding of the same scenario WAVs as streaming_bench.py, CPU INT8 faster-whisper backend.

Latency here = wall time when a committed line first appears minus the line's end time in the audio
(audio is fed at real time starting at wall t=0).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import re
import sys
import time
import unicodedata
from pathlib import Path

import psutil

ROOT = Path(__file__).resolve().parents[1]
SC = ROOT / "data" / "scenarios"
RES = ROOT / "benchmarks" / "results"


def norm(t, lang=None):
    t = unicodedata.normalize("NFC", t).lower()
    t = re.sub(r"[^\w\s']", " ", t).replace("_", " ")
    d = {"1": "một", "2": "hai", "3": "ba"} if lang == "vi" else {}
    return " ".join(d.get(x, x) for x in t.split())


def tsec(s):
    if isinstance(s, (int, float)):
        return float(s)
    v = 0.0
    for p in str(s).split(":"):
        v = v * 60 + float(p)
    return v


async def run(scenario, model, policy, lang):
    import jiwer
    import soundfile as sf
    from whisperlivekit.test_harness import TestHarness

    meta = json.loads((SC / f"{scenario}.json").read_text(encoding="utf-8"))
    audio, _ = sf.read(SC / f"{scenario}.wav", dtype="int16")
    pcm = audio.tobytes()
    proc = psutil.Process()
    lang = lang or meta["lang"]
    kw = dict(model_size=model, lan=lang, backend="faster-whisper", backend_policy=policy, pcm_input=True)
    t_load = time.time()
    async with TestHarness(**kw) as h:
        load_s = time.time() - t_load
        events = []
        t0 = time.time()
        h.on_update(lambda st: events.append((time.time() - t0, st)))
        rss_peak = proc.memory_info().rss
        chunk = 3200  # 0.1 s of s16le
        for i in range(0, len(pcm), chunk):
            await h.feed_pcm(pcm[i:i + chunk], speed=0)
            d = t0 + (i + chunk) / 32000 - time.time()
            if d > 0:
                await asyncio.sleep(d)
            if i % (chunk * 10) == 0:
                rss_peak = max(rss_peak, proc.memory_info().rss)
        res = await h.finish()
        rss_peak = max(rss_peak, proc.memory_info().rss)
    final_text = getattr(res, "text", None) or h.state.text
    seen, line_lat, first_text = set(), [], None
    for wall, st in events:
        if first_text is None and st.text.strip():
            first_text = wall - 0.5
        for ln in st.lines:
            if not ln.get("text") or ln.get("speaker") == -2:
                continue
            key = ln.get("start")
            if key in seen:
                continue
            seen.add(key)
            line_lat.append(wall - tsec(ln.get("end", 0)))
    ref = " ".join(r for r, _ in meta["refs"])
    hyp = norm(final_text, lang if lang != "auto" else None)
    w, c = jiwer.wer(ref, hyp), jiwer.cer(ref, hyp)
    s = sorted(line_lat)
    pct = lambda q: round(s[min(len(s) - 1, int(q * len(s)))], 3) if s else None
    out = {"engine": "WhisperLiveKit", "scenario": scenario, "model": model, "policy": policy, "language": lang,
           "load_s": round(load_s, 1), "time_to_first_text_s": round(first_text, 2) if first_text else None,
           "committed_line_latency_p50": pct(0.5), "committed_line_latency_p90": pct(0.9),
           "wer": round(w, 4), "cer": round(c, 4), "peak_rss_mb": round(rss_peak / 2**20),
           "updates": len(events), "sample": final_text[:300]}
    print(json.dumps(out, ensure_ascii=False), flush=True)
    (RES / f"wlk_{scenario}_{model}_{policy}.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenarios", default="vi,en")
    ap.add_argument("--model", default="small")
    ap.add_argument("--policy", default="localagreement")
    ap.add_argument("--language", default=None)
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    for sc in a.scenarios.split(","):
        asyncio.run(run(sc, a.model, a.policy, a.language))
