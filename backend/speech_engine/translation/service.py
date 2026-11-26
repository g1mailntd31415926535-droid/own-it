"""Asynchronous, non-blocking translation worker.

Priorities (recognition always wins):
  1. Finalized segments: FIFO, each translated exactly once (incremental: never re-translates old text).
  2. Preview of the open sentence: only the most recent request is kept; dropped whenever finals are queued
     or the backlog is large.
The worker uses a small, fixed CTranslate2 thread budget (default 2) so it cannot starve ASR.
"""
from __future__ import annotations

import queue
import threading
import time
from collections import deque
from dataclasses import dataclass
from typing import Callable

from ..config import TranslationConfig
from .translators import DEFAULT_GLOSSARY, get_translator, protect_terms, restore_terms


@dataclass
class TranslationResult:
    kind: str            # "final" | "preview"
    id: int
    source: str
    text: str
    src: str
    tgt: str
    latency_s: float     # submit -> result (queue wait + compute)
    compute_s: float


def resolve_direction(mode: str, lang: str | None) -> tuple[str, str] | None:
    lang = lang if lang in ("en", "vi") else None
    if mode == "off":
        return None
    if mode == "en-vi":
        return ("en", "vi") if lang != "vi" else None   # already Vietnamese: no translation needed
    if mode == "vi-en":
        return ("vi", "en") if lang != "en" else None
    if lang is None:
        return None
    return (lang, "vi" if lang == "en" else "en")


class TranslationService:
    def __init__(self, cfg: TranslationConfig, on_result: Callable[[TranslationResult], None],
                 glossary: list[str] | None = None, max_backlog_for_preview: int = 1):
        self.cfg = cfg
        self.on_result = on_result
        self.glossary = glossary if glossary is not None else DEFAULT_GLOSSARY
        self.finals: queue.Queue = queue.Queue()
        self._preview: tuple | None = None
        self._preview_lock = threading.Lock()
        self._wake = threading.Event()
        self._stop = threading.Event()
        self.max_backlog_for_preview = max_backlog_for_preview
        self.latencies: deque = deque(maxlen=500)
        self.previews_dropped = 0
        self.thread = threading.Thread(target=self._run, name="translation", daemon=True)
        self.thread.start()

    def warmup(self) -> None:
        if self.cfg.mode == "off" or not self.cfg.enabled:
            return
        for s, t in (("en", "vi"), ("vi", "en")):
            get_translator(self.cfg.backend, s, t, self.cfg.intra_threads).translate(["hello"])

    def submit_final(self, seg_id: int, text: str, lang: str | None) -> None:
        d = resolve_direction(self.cfg.mode, lang)
        if not self.cfg.enabled or d is None or not text.strip():
            return
        self.finals.put((seg_id, text, d, time.time()))
        with self._preview_lock:
            if self._preview is not None:
                self.previews_dropped += 1
            self._preview = None
        self._wake.set()

    def submit_preview(self, key: int, text: str, lang: str | None) -> None:
        d = resolve_direction(self.cfg.mode, lang)
        if not (self.cfg.enabled and self.cfg.preview) or d is None or len(text.split()) < 3:
            return
        with self._preview_lock:
            if self._preview is not None:
                self.previews_dropped += 1
            self._preview = (key, text, d, time.time())
        self._wake.set()

    def backlog(self) -> int:
        return self.finals.qsize()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()

    def _translate(self, text: str, d: tuple[str, str]) -> tuple[str, float]:
        tr = get_translator(self.cfg.backend, d[0], d[1], self.cfg.intra_threads)
        t = time.perf_counter()
        # protect technical terms in both directions (Vietnamese speech often embeds English terms)
        masked, mapping = protect_terms(text, self.glossary)
        out = tr.translate([masked])[0]
        out = restore_terms(out, mapping)
        return out, time.perf_counter() - t

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                seg_id, text, d, t0 = self.finals.get_nowait()
                kind = "final"
            except queue.Empty:
                with self._preview_lock:
                    job = self._preview
                    self._preview = None
                if job is None:
                    self._wake.wait(0.5)
                    self._wake.clear()
                    continue
                seg_id, text, d, t0 = job
                kind = "preview"
            try:
                out, comp = self._translate(text, d)
            except Exception as e:  # report but keep the worker alive
                out, comp = f"[translation error: {e}]", 0.0
            lat = time.time() - t0
            if kind == "final":
                self.latencies.append(lat)
            self.on_result(TranslationResult(kind, seg_id, text, out, d[0], d[1], round(lat, 3), round(comp, 3)))

    def stats(self) -> dict:
        s = sorted(self.latencies)
        p = lambda q: round(s[min(len(s) - 1, int(q * len(s)))], 3) if s else None
        return {"p50": p(0.5), "p90": p(0.9), "backlog": self.backlog(), "previews_dropped": self.previews_dropped}
