"""Terminal live transcription (no browser): python -m speech_engine.cli --mic  |  --file clip.wav

Shows provisional text in grey on the current line and prints finalized segments (+ translations).
"""
from __future__ import annotations

import argparse
import sys
import time

from .audio import FileSource, MicrophoneSource
from .config import ASRConfig, EngineConfig, TranslationConfig
from .session import StreamingSession
from .storage import TranscriptStore

GREY, RESET, CYAN = "\x1b[90m", "\x1b[0m", "\x1b[36m"


def main() -> None:
    ap = argparse.ArgumentParser()
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--mic", action="store_true")
    src.add_argument("--file")
    ap.add_argument("--list-devices", action="store_true")
    ap.add_argument("--device", default=None)
    ap.add_argument("--engine", default="faster-whisper")
    ap.add_argument("--model", default="small")
    ap.add_argument("--language", default="auto")
    ap.add_argument("--translation", default="auto")
    ap.add_argument("--seconds", type=float, default=0, help="stop after N seconds (mic)")
    a = ap.parse_args()
    if a.list_devices:
        for d in MicrophoneSource.list_devices():
            print(d)
        return
    sys.stdout.reconfigure(encoding="utf-8")
    cfg = EngineConfig(asr=ASRConfig(engine=a.engine, model=a.model, device="cpu" if a.engine == "faster-whisper" else "CPU"),
                       translation=TranslationConfig(mode=a.translation, enabled=a.translation != "off"),
                       language=a.language)

    def emit(ev):
        if ev["type"] == "partial":
            sys.stdout.write(f"\r\x1b[K{ev['committed']} {GREY}{ev['provisional']}{RESET}")
        elif ev["type"] == "segment":
            s = ev["segment"]
            sys.stdout.write(f"\r\x1b[K[{s['start']:7.2f}] ({s['language']}) {s['text']}   {GREY}final+{s['final_latency_s']:.2f}s{RESET}\n")
        elif ev["type"] == "translation" and ev["kind"] == "final":
            sys.stdout.write(f"\r\x1b[K          {CYAN}-> {ev['text']}{RESET}   {GREY}{ev['latency_s']:.2f}s{RESET}\n")
        elif ev["type"] == "error":
            sys.stdout.write(f"\nERROR {ev['message']}\n")
        sys.stdout.flush()

    sess = StreamingSession(cfg, emit, store=TranscriptStore())
    print(f"session {sess.id} · {a.engine}/{a.model} · speak now (Ctrl+C to stop)")
    t0 = time.time()
    try:
        if a.mic:
            dev = int(a.device) if a.device and a.device.isdigit() else a.device
            mic = MicrophoneSource(sess.feed, device=dev).start()
            while not a.seconds or time.time() - t0 < a.seconds:
                time.sleep(0.2)
            mic.stop()
        else:
            fs = FileSource(a.file, sess.feed).start()
            fs.done.wait()
    except KeyboardInterrupt:
        pass
    sess.stop()
    print("\nmetrics:", sess.metrics())


if __name__ == "__main__":
    main()
