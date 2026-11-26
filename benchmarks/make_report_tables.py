"""Print markdown tables from benchmarks/results/*.json (used to build BENCHMARK_REPORT.md)."""
from __future__ import annotations

import json
from pathlib import Path

R = Path(__file__).resolve().parent / "results"


def load(pattern):
    return [json.loads(p.read_text(encoding="utf-8")) for p in sorted(R.glob(pattern))]


def asr_table():
    rows = load("asr_*.json")
    order = {"faster-whisper": 0, "openvino": 1, "whisper.cpp": 2}
    msize = {"tiny": 0, "base": 1, "small": 2}
    rows.sort(key=lambda d: (order.get(d["engine"], 9), msize.get(d["model"], 9), d["device"]))
    print("| Engine | Model | Device | Load s | WER vi | CER vi | WER en | CER en | RTF vi | RTF en | Peak RAM MB | Avg CPU % |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|")
    for d in rows:
        vi, en = d["langs"].get("vi", {}), d["langs"].get("en", {})
        print(f"| {d['engine']} | {d['model']} | {d['device']} | {d['load_s']} | {vi.get('wer', 0):.3f} | {vi.get('cer', 0):.3f} | "
              f"{en.get('wer', 0):.3f} | {en.get('cer', 0):.3f} | {vi.get('rtf', 0):.3f} | {en.get('rtf', 0):.3f} | "
              f"{d.get('peak_rss_mb', '–')} | {d.get('avg_cpu_pct', '–')} |")
    lid = [d for d in rows if d["langs"].get("vi", {}).get("lid_acc_3s") is not None]
    if lid:
        print("\nLanguage ID ({en,vi}-restricted, first 3 s):")
        for d in lid:
            print(f"- faster-whisper {d['model']}: vi {d['langs']['vi']['lid_acc_3s']:.3f}, en {d['langs']['en']['lid_acc_3s']:.3f}")


def stream_table():
    rows = load("stream_*.json")
    print("\n| Scenario | ASR | Lang | Audio s | First text s | Prov p50/p90 s | Final p50/p90 s | Transl p50/p90 s | RTF | WER | CER | Dup | Dropped s | Peak RAM MB | CPU % |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for d in rows:
        L = d["latency"]
        a = d["asr"]
        print(f"| {d['scenario']} | {a['engine']}/{a['model']}/{a['device']} | {d['language_mode']} | {d['audio_s']} | {d['time_to_first_text_s']} | "
              f"{L['provisional_p50']}/{L['provisional_p90']} | {L['final_p50']}/{L['final_p90']} | "
              f"{d['translation_latency_p50']}/{d['translation_latency_p90']} | {d['rtf']} | {d['wer']:.3f} | {d['cer']:.3f} | "
              f"{d['duplicate_trigram_excess']} | {d['dropped_audio_s']} | {d['peak_rss_mb']} | {d['avg_cpu_pct']} |")


def translation_table():
    p = R / "translation.json"
    if not p.exists():
        return
    d = json.loads(p.read_text(encoding="utf-8"))
    print(f"\nTranslation ({d['parallel_pairs']} FLEURS parallel sentences, {d['threads']} threads)\n")
    print("| Backend | Direction | BLEU | chrF | Mean latency s | p90 s | Load s | RAM delta MB |")
    print("|---|---|---|---|---|---|---|---|")
    for r in d["runs"]:
        print(f"| {r['backend']} | {r['direction']} | {r.get('bleu')} | {r.get('chrf')} | {r['latency_mean_s']} | {r['latency_p90_s']} | {r['load_s']} | {r['rss_delta_mb']} |")
    print("\n| Backend:direction | Terms kept (plain) | Terms kept (protected) |")
    print("|---|---|---|")
    for k, v in d["terms"].items():
        print(f"| {k} | {v['plain']['kept']}/{v['plain']['terms']} | {v['protected']['kept']}/{v['protected']['terms']} |")


if __name__ == "__main__":
    asr_table()
    stream_table()
    translation_table()
