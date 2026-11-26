"""Offline (whole-utterance) ASR benchmark for one engine/model config on FLEURS dev clips.

Measures: load time, warm-up, per-clip inference time, RTF, WER/CER (vi, en), language-ID accuracy.
Run through run_asr_matrix.py to also capture peak RAM in an isolated process.
"""
from __future__ import annotations

import argparse
import json
import time

from common import RESULTS, load_audio, load_manifest, normalize, wer_cer

from speech_engine.asr import get_engine
from speech_engine.config import ASRConfig


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--engine", default="faster-whisper")
    ap.add_argument("--model", default="base")
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--beam", type=int, default=1)
    ap.add_argument("--n", type=int, default=40)
    ap.add_argument("--out", default=None)
    a = ap.parse_args()

    cfg = ASRConfig(engine=a.engine, model=a.model, device=a.device, cpu_threads=a.threads, beam_size=a.beam)
    eng = get_engine(cfg).load()
    warm = eng.warmup()
    res = {"engine": a.engine, "model": a.model, "device": a.device, "threads": a.threads, "beam": a.beam,
           "load_s": round(eng.load_s, 2), "warmup_s": round(warm, 3), "langs": {}}
    for lang_dir in ("vi_vn", "en_us"):
        items = load_manifest(lang_dir, a.n)
        refs, hyps, inf, dur, lid_ok, lid_n = [], [], 0.0, 0.0, 0, 0
        for it in items:
            audio = load_audio(it)
            r = eng.transcribe(audio, it["lang"], None)
            refs.append(normalize(it["text"], it["lang"]))
            hyps.append(normalize(r.text, it["lang"]))
            inf += r.infer_s
            dur += r.audio_s
            if a.engine == "faster-whisper":  # language ID restricted to {en, vi} on first 3 s
                lang, _ = eng.detect_language(audio[: 16000 * 3], ("en", "vi"))
                lid_ok += lang == it["lang"]
                lid_n += 1
        w, c = wer_cer(refs, hyps)
        res["langs"][it["lang"]] = {"clips": len(items), "audio_s": round(dur, 1), "infer_s": round(inf, 2),
                                    "rtf": round(inf / dur, 4), "wer": round(w, 4), "cer": round(c, 4),
                                    "lid_acc_3s": round(lid_ok / lid_n, 3) if lid_n else None,
                                    "examples": [{"ref": refs[i], "hyp": hyps[i]} for i in range(2)]}
        print(lang_dir, res["langs"][it["lang"]]["rtf"], w, c, flush=True)
    out = a.out or RESULTS / f"asr_{a.engine}_{a.model}_{a.device}_t{a.threads}_b{a.beam}.json"
    with open(out, "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
