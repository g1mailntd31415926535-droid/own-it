"""Targeted measurement: single-decode latency for streaming-sized windows (2/4/6/10 s) per engine/device.
This is the quantity that bounds live latency (one decode every step), unlike whole-file offline RTF."""
from __future__ import annotations

import json
import statistics
import sys
import time

from common import RESULTS, load_audio, load_manifest

from speech_engine.asr import get_engine
from speech_engine.config import ASRConfig

CONFIGS = [a.split(":") for a in (sys.argv[1] if len(sys.argv) > 1 else
           "faster-whisper:small:cpu,openvino:small:CPU,openvino:small:GPU,faster-whisper:base:cpu").split(",")]
clips = load_manifest("vi_vn")[:3] + load_manifest("en_us")[:3]
out = []
for eng, model, dev in CONFIGS:
    e = get_engine(ASRConfig(engine=eng, model=model, device=dev)).load()
    e.warmup()
    for win in (2, 4, 6, 10):
        ts = []
        for it in clips:
            a = load_audio(it)[: 16000 * win]
            t = time.perf_counter()
            e.transcribe(a, it["lang"], None)
            ts.append(time.perf_counter() - t)
        r = {"engine": eng, "model": model, "device": dev, "window_s": win,
             "decode_mean_s": round(statistics.mean(ts), 3), "decode_max_s": round(max(ts), 3)}
        out.append(r)
        print(json.dumps(r), flush=True)
(RESULTS / "window_latency.json").write_text(json.dumps(out, indent=2), encoding="utf-8")
