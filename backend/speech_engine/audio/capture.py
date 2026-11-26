"""Reusable audio sources. Every source pushes float32 mono 16 kHz chunks to a callback and never blocks on ASR.

- MicrophoneSource : local device via PortAudio (sounddevice). Opens at the device's native rate and resamples.
- FileSource       : WAV/FLAC file replayed at real-time pace (or faster), for tests and benchmarks.
- (Browser capture lives in the frontend AudioWorklet and arrives over the WebSocket as PCM16.)

Several consumers can share one source through AudioHub (e.g. Module A live notes + Module B oral exam).
"""
from __future__ import annotations

import queue
import threading
import time
from typing import Callable

import numpy as np

from ..config import SAMPLE_RATE

Callback = Callable[[np.ndarray], None]


class Resampler:
    """Streaming linear resampler with a small box anti-alias filter (adequate for speech -> Whisper)."""

    def __init__(self, src_rate: int, dst_rate: int = SAMPLE_RATE):
        self.ratio = dst_rate / src_rate
        self.src_rate, self.dst_rate = src_rate, dst_rate
        self.k = max(1, int(round(src_rate / dst_rate)))
        self.tail = np.zeros(0, dtype=np.float32)
        self.pos = 0.0

    def __call__(self, x: np.ndarray) -> np.ndarray:
        if self.src_rate == self.dst_rate:
            return x.astype(np.float32)
        x = np.concatenate([self.tail, x.astype(np.float32)])
        if self.k > 1:
            x = np.convolve(x, np.ones(self.k, dtype=np.float32) / self.k, mode="same")
        step = 1.0 / self.ratio
        idx = np.arange(self.pos, len(x) - 1, step)
        out = np.interp(idx, np.arange(len(x)), x).astype(np.float32)
        consumed = int(idx[-1]) if len(idx) else 0
        self.pos = (idx[-1] + step - consumed) if len(idx) else self.pos
        self.tail = x[consumed:]
        return out


class AudioHub:
    """Fan-out of one audio source to several consumers."""

    def __init__(self):
        self._subs: list[Callback] = []
        self._lock = threading.Lock()

    def subscribe(self, cb: Callback) -> Callable[[], None]:
        with self._lock:
            self._subs.append(cb)
        return lambda: self._unsub(cb)

    def _unsub(self, cb):
        with self._lock:
            if cb in self._subs:
                self._subs.remove(cb)

    def publish(self, chunk: np.ndarray) -> None:
        with self._lock:
            subs = list(self._subs)
        for cb in subs:
            cb(chunk)


class MicrophoneSource:
    def __init__(self, on_audio: Callback, device: int | str | None = None, block_s: float = 0.1):
        import sounddevice as sd

        self.sd = sd
        info = sd.query_devices(device, "input")
        self.device = device
        self.rate = int(info["default_samplerate"])
        self.block = int(self.rate * block_s)
        self.resampler = Resampler(self.rate)
        self.on_audio = on_audio
        self.q: queue.Queue = queue.Queue(maxsize=600)
        self.overflows = 0
        self._stop = threading.Event()
        self.stream = None
        self.thread = None

    @staticmethod
    def list_devices() -> list[dict]:
        import sounddevice as sd
        return [{"index": i, "name": d["name"], "rate": d["default_samplerate"], "hostapi": d["hostapi"]}
                for i, d in enumerate(sd.query_devices()) if d["max_input_channels"] > 0]

    def _cb(self, indata, frames, t, status):  # PortAudio thread: copy + enqueue only
        if status.input_overflow:
            self.overflows += 1
        try:
            self.q.put_nowait(indata[:, 0].copy())
        except queue.Full:
            self.overflows += 1

    def _pump(self):
        while not self._stop.is_set():
            try:
                x = self.q.get(timeout=0.2)
            except queue.Empty:
                continue
            self.on_audio(self.resampler(x))

    def start(self) -> "MicrophoneSource":
        self.stream = self.sd.InputStream(device=self.device, channels=1, samplerate=self.rate, blocksize=self.block,
                                          dtype="float32", callback=self._cb)
        self.stream.start()
        self.thread = threading.Thread(target=self._pump, daemon=True, name="mic-pump")
        self.thread.start()
        return self

    def stop(self) -> None:
        self._stop.set()
        if self.stream:
            self.stream.stop()
            self.stream.close()


class FileSource:
    def __init__(self, path: str, on_audio: Callback, speed: float = 1.0, block_s: float = 0.1):
        import soundfile as sf

        a, sr = sf.read(path, dtype="float32")
        if a.ndim > 1:
            a = a.mean(axis=1)
        self.audio = Resampler(sr)(a) if sr != SAMPLE_RATE else a
        self.on_audio, self.speed, self.block = on_audio, speed, int(SAMPLE_RATE * block_s)
        self.done = threading.Event()

    def run(self) -> None:
        t0 = time.time()
        for k in range(0, len(self.audio), self.block):
            self.on_audio(self.audio[k:k + self.block])
            if self.speed > 0:
                d = t0 + (k + self.block) / SAMPLE_RATE / self.speed - time.time()
                if d > 0:
                    time.sleep(d)
        self.done.set()

    def start(self) -> "FileSource":
        threading.Thread(target=self.run, daemon=True, name="file-source").start()
        return self
