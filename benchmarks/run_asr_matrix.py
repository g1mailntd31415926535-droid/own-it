"""Run asr_offline.py for every engine/model/device combination in a fresh process; record peak RSS and CPU%."""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

import psutil

HERE = Path(__file__).resolve().parent
RESULTS = HERE / "results"

MATRIX = [
    ("faster-whisper", m, "cpu") for m in ("tiny", "base", "small")
] + [
    ("openvino", m, d) for m in ("tiny", "base", "small") for d in ("CPU", "GPU")
] + [
    ("whisper.cpp", m, "cpu") for m in ("tiny", "base", "small")
]


def run(engine, model, device, n, threads, beam):
    out = RESULTS / f"asr_{engine}_{model}_{device}_t{threads}_b{beam}.json"
    cmd = [sys.executable, str(HERE / "asr_offline.py"), "--engine", engine, "--model", model, "--device", device,
           "--n", str(n), "--threads", str(threads), "--beam", str(beam), "--out", str(out)]
    t = time.time()
    p = subprocess.Popen(cmd, cwd=HERE)
    ps = psutil.Process(p.pid)
    peak, cpu_samples = 0, []
    tracked: dict[int, psutil.Process] = {}
    while p.poll() is None:
        # the venv python.exe on Windows is a launcher; the real interpreter is a child process
        try:
            procs = [ps] + ps.children(recursive=True)
        except psutil.Error:
            procs = []
        rss, cpu = 0, 0.0
        for q in procs:
            try:
                if q.pid not in tracked:
                    tracked[q.pid] = q
                    q.cpu_percent(None)
                rss += q.memory_info().rss
                cpu += tracked[q.pid].cpu_percent(None)
            except psutil.Error:
                pass
        peak = max(peak, rss)
        cpu_samples.append(cpu)
        time.sleep(0.25)
    if p.returncode != 0 or not out.exists():
        print("FAILED", engine, model, device, p.returncode)
        return
    d = json.loads(out.read_text(encoding="utf-8"))
    d["peak_rss_mb"] = round(peak / 2**20)
    d["avg_cpu_pct"] = round(sum(cpu_samples) / max(len(cpu_samples), 1), 1)  # 100% = one logical core
    d["wall_s"] = round(time.time() - t, 1)
    out.write_text(json.dumps(d, ensure_ascii=False, indent=2), encoding="utf-8")
    print("done", engine, model, device, d["peak_rss_mb"], "MB", flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=40)
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--beam", type=int, default=1)
    ap.add_argument("--only", default="", help="substring filter, e.g. 'openvino'")
    a = ap.parse_args()
    for e, m, d in MATRIX:
        if a.only and a.only not in f"{e}_{m}_{d}":
            continue
        run(e, m, d, a.n, a.threads, a.beam)
