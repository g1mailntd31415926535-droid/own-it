"""Real-time streaming benchmark.

Builds a scenario from real FLEURS clips (plus clearly-labelled synthetic variants), feeds it into a
StreamingSession in 100 ms chunks AT REAL-TIME PACE (wall-clock sleeps, exactly like a microphone), and records
every event the UI would receive. Measures time-to-first-provisional, provisional/final word latency,
translation latency, RTF, WER/CER of the finalized transcript, duplicate n-grams, dropped audio, CPU and RAM.

Scenarios:
  vi, en          : 8 real clips, 1 s gaps
  mixed           : alternating en/vi real clips (inter-sentence code-switching), language=auto
  technical       : SYNTHETIC SAPI TTS English sentences full of AI terminology
  fast            : real clips sped up 1.3x by resampling (SYNTHETIC transform, raises pitch)
  noise           : real clips + babble noise made from other real FLEURS clips at ~5 dB SNR
  pauses          : real clips separated by 6 s silences
  continuous      : 20 clips, 0.2 s gaps (~3-4 min)
"""
from __future__ import annotations

import argparse
import json
import threading
import time

import numpy as np
import psutil

from common import RESULTS, load_audio, load_manifest, normalize, wer_cer

from speech_engine.config import ASRConfig, EngineConfig, StreamingConfig, TranslationConfig
from speech_engine.session import StreamingSession

SR = 16000


def silence(s: float) -> np.ndarray:
    return np.zeros(int(SR * s), dtype=np.float32)


def build(scenario: str, seed: int = 0):
    rng = np.random.default_rng(seed)
    vi, en = load_manifest("vi_vn"), load_manifest("en_us")
    gap = 1.0
    if scenario == "vi":
        items = vi[10:18]
    elif scenario == "en":
        items = en[10:18]
    elif scenario == "mixed":
        items = [x for pair in zip(en[20:24], vi[20:24]) for x in pair]
    elif scenario == "technical":
        items = load_manifest("tts_technical")
    elif scenario in ("fast", "noise"):
        items = vi[24:28] + en[24:28]
    elif scenario == "pauses":
        items, gap = vi[28:32] + en[28:32], 6.0
    elif scenario == "continuous":
        items, gap = [x for pair in zip(vi[0:10], en[0:10]) for x in pair], 0.2
    else:
        raise ValueError(scenario)
    parts, refs = [silence(0.5)], []
    for it in items:
        a = load_audio(it)
        if scenario == "fast":
            n = int(len(a) / 1.3)
            a = np.interp(np.linspace(0, len(a) - 1, n), np.arange(len(a)), a).astype(np.float32)
        if scenario == "noise":
            pool = vi[30:40] + en[30:40]
            babble = np.zeros_like(a)
            for j in rng.choice(len(pool), 3, replace=False):
                b = load_audio(pool[j])
                b = np.resize(b, len(a))
                babble += b
            p_s, p_n = np.mean(a ** 2) + 1e-9, np.mean(babble ** 2) + 1e-9
            a = (a + babble * np.sqrt(p_s / (p_n * 10 ** (5 / 10)))).astype(np.float32)  # 5 dB SNR
        parts += [a, silence(gap)]
        refs.append((normalize(it["text"], it["lang"]), it["lang"]))
    lang = "auto" if scenario in ("mixed", "continuous", "noise", "fast", "pauses") else items[0]["lang"]
    return np.concatenate(parts + [silence(1.5)]), refs, lang


def run(scenario: str, cfg: EngineConfig, out_name: str | None = None, speed: float = 1.0) -> dict:
    audio, refs, lang = build(scenario)
    if cfg.language == "scenario":
        cfg.language = lang
    events: list[dict] = []
    t0 = [0.0]
    lock = threading.Lock()

    def emit(ev):
        with lock:
            ev["_t"] = time.time() - t0[0]
            events.append(ev)

    proc = psutil.Process()
    sess = StreamingSession(cfg, emit, session_id=f"bench-{scenario}")
    sess.translator.warmup()
    proc.cpu_percent(None)
    rss_peak, cpu_samples = proc.memory_info().rss, []
    chunk = int(SR * 0.1)
    t0[0] = time.time()
    for i, k in enumerate(range(0, len(audio), chunk)):
        sess.feed(audio[k:k + chunk], seq=i)
        target = t0[0] + (k + chunk) / SR / speed
        if i % 10 == 0:
            rss_peak = max(rss_peak, proc.memory_info().rss)
            cpu_samples.append(proc.cpu_percent(None))
        d = target - time.time()
        if d > 0:
            time.sleep(d)
    feed_end = time.time() - t0[0]
    sess.stop()
    rss_peak = max(rss_peak, proc.memory_info().rss)
    m = sess.metrics()

    segs = [e["segment"] for e in events if e["type"] == "segment"]
    hyp_all = " ".join(s["text"] for s in segs)
    # score per language using segment language tags for code-switched scenarios: overall WER on joined text
    ref_all = " ".join(r for r, _ in refs)
    hyp_norm = " ".join(normalize(s["text"], s.get("language")) for s in segs)
    w, c = wer_cer([ref_all], [hyp_norm])
    first_partial = next((e["_t"] for e in events if e["type"] == "partial" and (e["provisional"] or e["committed"])), None)
    first_speech_t = 0.5
    toks = hyp_norm.split()
    tri = [" ".join(toks[i:i + 3]) for i in range(len(toks) - 2)]
    ref_toks = ref_all.split()
    ref_tri = [" ".join(ref_toks[i:i + 3]) for i in range(len(ref_toks) - 2)]
    dup_excess = max(0, (len(tri) - len(set(tri))) - (len(ref_tri) - len(set(ref_tri))))
    tr_final = [e for e in events if e["type"] == "translation" and e["kind"] == "final"]
    tr_lat = sorted(e["latency_s"] for e in tr_final)
    pct = lambda s, q: round(s[min(len(s) - 1, int(q * len(s)))], 3) if s else None
    langs = [s.get("language") for s in segs]
    seg_lat = sorted(s["final_latency_s"] for s in segs)
    res = {
        "scenario": scenario, "asr": cfg.asr.__dict__, "language_mode": cfg.language,
        "final_asr": cfg.final_asr.__dict__ if cfg.final_asr else None, "final_pass": m.get("final_pass"),
        "segment_sources": {s: [x.get("source") for x in segs].count(s) for s in ("stream", "final", "draft")},
        "translation": cfg.translation.__dict__,
        "audio_s": round(len(audio) / SR, 1), "feed_wall_s": round(feed_end, 1),
        "time_to_first_text_s": round(first_partial - first_speech_t, 2) if first_partial else None,
        "latency": m["latency"], "rtf": m["rtf"], "decodes": m["decodes"],
        "segment_end_to_final_p50": pct(seg_lat, 0.5), "segment_end_to_final_p90": pct(seg_lat, 0.9),
        "wer": round(w, 4), "cer": round(c, 4),
        "segments": len(segs), "segment_languages": {l: langs.count(l) for l in set(langs)},
        "duplicate_trigram_excess": dup_excess, "duplicates_dropped_by_manager": m["duplicates_dropped"],
        "dropped_audio_s": m["dropped_audio_s"], "dropped_frames": m["dropped_frames"],
        "translation_latency_p50": pct(tr_lat, 0.5), "translation_latency_p90": pct(tr_lat, 0.9),
        "translations": len(tr_final), "previews_dropped": m["translation"]["previews_dropped"],
        "peak_rss_mb": round(rss_peak / 2**20), "avg_cpu_pct": round(float(np.mean(cpu_samples)), 1) if cpu_samples else None,
        "errors": m["errors"],
        "sample_hyp": hyp_all[:400],
        "sample_translations": [e["text"] for e in tr_final[:3]],
    }
    name = out_name or f"stream_{scenario}_{cfg.asr.engine}_{cfg.asr.model}_{cfg.asr.device}.json"
    (RESULTS / name).write_text(json.dumps(res, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: res[k] for k in ("scenario", "time_to_first_text_s", "latency", "segment_end_to_final_p50",
                                          "segment_end_to_final_p90", "rtf", "wer", "final_pass",
                                          "translation_latency_p50", "peak_rss_mb", "dropped_audio_s")}, ensure_ascii=False))
    return res


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenarios", default="vi,en,mixed")
    ap.add_argument("--engine", default="faster-whisper")
    ap.add_argument("--model", default="small")
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--language", default="scenario", help="auto | en | vi | scenario (per-scenario default)")
    ap.add_argument("--translation", default="auto", help="auto | en-vi | vi-en | off")
    ap.add_argument("--min-chunk", type=float, default=0.5)
    ap.add_argument("--final", default="", help="two-pass final engine as engine:model:device, e.g. openvino:small:GPU")
    ap.add_argument("--tag", default="")
    ap.add_argument("--preview", default="on", help="on | off | throttled (translation preview of the open sentence)")
    a = ap.parse_args()
    for sc in a.scenarios.split(","):
        fin = None
        if a.final:
            e, m, d = a.final.split(":")
            fin = ASRConfig(engine=e, model=m, device=d, cpu_threads=a.threads)
        cfg = EngineConfig(final_asr=fin,
                           asr=ASRConfig(engine=a.engine, model=a.model, device=a.device, cpu_threads=a.threads),
                           streaming=StreamingConfig(min_chunk_s=a.min_chunk),
                           translation=TranslationConfig(mode=a.translation, enabled=a.translation != "off",
                                                         preview=a.preview != "off",
                                                         preview_min_interval_s=2.0 if a.preview == "throttled" else 0.0),
                           language=a.language)
        name = None
        if a.final or a.tag:
            name = f"stream_{sc}_{a.engine}_{a.model}_{a.device}" + (f"+final_{a.final.replace(':', '_')}" if a.final else "") + (f"_{a.tag}" if a.tag else "") + ".json"
        run(sc, cfg, out_name=name)
