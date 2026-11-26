"""Latency distribution of gemini-3.1-flash-lite for a question-sized JSON call, by thinking level.
Usage: .venv\\Scripts\\python benchmarks\\gemini_thinking_probe.py"""
import json
import os
import statistics
import sys
import time

import requests

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
from llm.providers import GEMINI_BASE, load_env  # noqa: E402

KEY = load_env()["GEMINI_API_KEY"]
MODEL = "gemini-3.1-flash-lite"
PROMPT = ('A learner said: "Overfitting happens when the model is too simple, so you fix it by adding more layers." '
          'Return JSON {"verdict":"correct|incorrect","question":"one follow-up question <30 words"}')
out = {}
for level in ("minimal", "low", None):
    lat, errs, think = [], [], []
    for _ in range(5):
        gc = {"temperature": 0.3, "maxOutputTokens": 1800, "responseMimeType": "application/json"}
        if level:
            gc["thinkingConfig"] = {"thinkingLevel": level}
        t = time.perf_counter()
        try:
            r = requests.post(f"{GEMINI_BASE}/models/{MODEL}:generateContent", headers={"x-goog-api-key": KEY}, timeout=60,
                              json={"contents": [{"role": "user", "parts": [{"text": PROMPT}]}], "generationConfig": gc})
            if r.status_code != 200:
                errs.append(f"{r.status_code}: {r.text[:120]}")
            else:
                lat.append(round(time.perf_counter() - t, 2))
                think.append((r.json().get("usageMetadata") or {}).get("thoughtsTokenCount"))
        except requests.RequestException as e:
            errs.append(e.__class__.__name__)
        time.sleep(2)
    out[str(level)] = {"latencies": lat, "median": statistics.median(lat) if lat else None, "thinking_tokens": think, "errors": errs}
    print(level, out[str(level)])
with open(os.path.join(os.path.dirname(__file__), "results", "gemini_thinking_probe.json"), "w") as f:
    json.dump(out, f, indent=1)
