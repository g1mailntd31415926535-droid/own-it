"""Probe which Gemini Flash models this key can call on the free tier, and how fast they answer.
Reads the key from .env (never printed). Usage: .venv\\Scripts\\python benchmarks\\gemini_probe.py [model ...]"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
from llm.providers import GeminiProvider, ProviderError, load_env  # noqa: E402

env = load_env()
g = GeminiProvider(env.get("GEMINI_API_KEY"), None)
names = g.list_models()
flash = [n for n in names if "flash" in n and not any(b in n for b in ("image", "tts", "live", "audio", "embedding"))]
print("generateContent models with 'flash':", ", ".join(flash))
print("auto pick:", g.pick_flash(names))
models = sys.argv[1:] or [g.pick_flash(names)]
SYS = "You are a strict examiner. Reply with JSON only."
PROMPT = ('A learner said: "Overfitting happens when the model is too simple, so you fix it by adding more layers." '
          'Return {"verdict":"correct|incorrect","why":"<20 words","question":"one follow-up question <30 words"}')
out = []
for m in models:
    p = GeminiProvider(env.get("GEMINI_API_KEY"), m)
    for i in range(2):
        try:
            r = p.generate(SYS, PROMPT, json_mode=True, temperature=0.3, max_tokens=200)
            print(f"{m} run{i + 1}: {r.latency_s:.2f}s metrics={r.metrics} text={r.text[:160]!r}")
            out.append({"model": m, "run": i + 1, "latency_s": round(r.latency_s, 2), "metrics": r.metrics, "text": r.text})
        except ProviderError as e:
            print(f"{m} run{i + 1}: ERROR {e} retry_after={e.retry_after}")
            out.append({"model": m, "run": i + 1, "error": str(e)})
        time.sleep(4)
os.makedirs(os.path.join(os.path.dirname(__file__), "results"), exist_ok=True)
with open(os.path.join(os.path.dirname(__file__), "results", "gemini_probe.json"), "w", encoding="utf-8") as f:
    json.dump(out, f, indent=1, ensure_ascii=False)
