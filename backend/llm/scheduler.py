"""Single-worker, prioritised, rate-limited LLM request queue.

- Priorities: defense/evaluation (0) > chat (1) > research (2) > summary (3) > background analysis (4).
- Duplicate prevention: identical requests (same cache key) share one in-flight job and a 1 h result cache.
- Cancellation: a newer job with the same `cancel_key` cancels an older queued one (obsolete analysis).
- Rate limits: per-provider minimum spacing; HTTP 429 puts the provider in cooldown (server-provided retryDelay)
  and the job falls back to the other provider or retries with exponential backoff (max 4 attempts).
- Resource guard: low-priority jobs are not sent to the *local* model while a recording is live, so local LLM
  inference never competes with speech recognition for the CPU.
"""
from __future__ import annotations

import hashlib
import itertools
import json
import queue
import threading
import time
from collections import OrderedDict
from concurrent.futures import Future
from dataclasses import dataclass, field
from typing import Callable

from .providers import (COMPAT_PRESETS, GeminiProvider, LLMReply, OllamaProvider, OpenAICompatProvider, Provider,
                        ProviderError)

PRIORITY = {"defense": 0, "evaluation": 0, "chat": 1, "research": 2, "summary": 3, "analysis": 4, "keywords": 4}


class LLMUnavailable(Exception):
    pass


@dataclass(order=True)
class _Job:
    priority: int
    seq: int
    task: str = field(compare=False)
    call: Callable[[Provider], object] = field(compare=False)
    cache_key: str | None = field(compare=False, default=None)
    cancel_key: str | None = field(compare=False, default=None)
    future: Future = field(compare=False, default_factory=Future)
    cancelled: bool = field(compare=False, default=False)
    only: str | None = field(compare=False, default=None)   # restrict to one provider (A/B comparison)
    created: float = field(compare=False, default_factory=time.time)


class Scheduler:
    def __init__(self, providers: list[Provider], min_interval: dict[str, float] | None = None,
                 is_recording: Callable[[], bool] = lambda: False, max_attempts: int = 4):
        self.providers = providers
        self.min_interval = min_interval or {"gemini": 2.0, "ollama": 0.0}  # flash-lite free tier tolerates this; 429 -> cooldown
        self.is_recording = is_recording
        self.max_attempts = max_attempts
        self._q: queue.PriorityQueue = queue.PriorityQueue()
        self._seq = itertools.count()
        self._inflight: dict[str, _Job] = {}
        self._by_cancel: dict[str, _Job] = {}
        self._cache: OrderedDict[str, tuple[float, object]] = OrderedDict()
        self._lock = threading.Lock()
        self._last_call: dict[str, float] = {}
        self.cooldown_until: dict[str, float] = {}
        self.stats = {"requests": 0, "rate_limited": 0, "fallbacks": 0, "failures": 0, "cache_hits": 0,
                      "cancelled": 0, "deferred": 0}
        self.last_error: str | None = None
        threading.Thread(target=self._run, daemon=True, name="llm-scheduler").start()

    # ------------------------------------------------------------------ public
    @staticmethod
    def key(*parts) -> str:
        return hashlib.sha256(json.dumps(parts, sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()

    def submit(self, task: str, call: Callable[[Provider], object], cache_key: str | None = None,
               cancel_key: str | None = None, only: str | None = None) -> Future:
        if only and cache_key:
            cache_key = f"{cache_key}:{only}"
        with self._lock:
            if cache_key:
                hit = self._cache.get(cache_key)
                if hit and time.time() - hit[0] < 3600:
                    self.stats["cache_hits"] += 1
                    f: Future = Future()
                    f.set_result(hit[1])
                    return f
                if cache_key in self._inflight:
                    return self._inflight[cache_key].future
            if cancel_key and cancel_key in self._by_cancel:
                old = self._by_cancel[cancel_key]
                if not old.future.running() and not old.future.done():
                    old.cancelled = True
                    old.future.set_exception(LLMUnavailable("Superseded by a newer request"))
                    self.stats["cancelled"] += 1
            job = _Job(PRIORITY.get(task, 4), next(self._seq), task, call, cache_key, cancel_key, only=only)
            if cache_key:
                self._inflight[cache_key] = job
            if cancel_key:
                self._by_cancel[cancel_key] = job
        self._q.put(job)
        return job.future

    def run(self, task: str, call, cache_key=None, cancel_key=None, timeout: float = 300, only: str | None = None):
        return self.submit(task, call, cache_key, cancel_key, only).result(timeout=timeout)

    def stream(self, task: str, open_stream: Callable[[Provider], object], only: str | None = None):
        """Streaming path (chat). Runs in the caller's thread, honours cooldowns, spacing and the recording guard,
        and falls back to the next provider if one fails *before* the first chunk.
        Yields ("meta", {...}) once, then ("delta", text)…"""
        errors = []
        for p in self._usable(PRIORITY.get(task, 4), only, errors):
            if self.cooldown_until.get(p.name, 0) > time.time():
                errors.append(f"{p.name}: cooling down after a rate limit")
                continue
            gap = self.min_interval.get(p.name, 0) - (time.time() - self._last_call.get(p.name, 0))
            if gap > 0:
                time.sleep(gap)
            self._last_call[p.name] = time.time()
            self.stats["requests"] += 1
            it = open_stream(p)
            try:
                first = next(it)
            except StopIteration:
                errors.append(f"{p.name}: empty reply")
                continue
            except ProviderError as e:
                errors.append(f"{p.name}: {e}")
                self._penalise(p, e, 0)
                continue
            if p is not self.providers[0]:
                self.stats["fallbacks"] += 1
            yield "meta", {"provider": p.name, "model": p.model}
            yield "delta", first
            for chunk in it:
                yield "delta", chunk
            return
        self.stats["failures"] += 1
        self.last_error = "; ".join(errors[-3:]) or "No LLM provider is available"
        raise LLMUnavailable(self.last_error)

    def _usable(self, priority: int, only: str | None, errors: list) -> list[Provider]:
        usable = []
        for p in self.providers:
            if only and p.name != only:
                continue
            ok, why = p.available()
            if not ok:
                if only:
                    errors.append(f"{p.name}: {why}")
                continue
            if p.name == "ollama" and priority >= 3 and self.is_recording():
                self.stats["deferred"] += 1
                errors.append("local model deferred while recording")
                continue
            usable.append(p)
        return usable

    def _penalise(self, p: Provider, e: ProviderError, attempt: int):
        if e.retry_after is not None:
            self.stats["rate_limited"] += "rate limit" in str(e)
            self.cooldown_until[p.name] = time.time() + min(e.retry_after, 120)
        elif e.permanent:
            self.cooldown_until[p.name] = time.time() + 60
        else:
            self.cooldown_until[p.name] = time.time() + min(2 ** (attempt + 1), 30)

    def queue_size(self) -> int:
        return self._q.qsize()

    # ------------------------------------------------------------------ worker
    def _run(self):
        while True:
            job: _Job = self._q.get()
            if job.cancelled or job.future.done():
                self._forget(job)
                continue
            job.future.set_running_or_notify_cancel()
            try:
                queue_s = time.time() - job.created
                res = self._execute(job)
                if isinstance(res, tuple) and len(res) == 2 and isinstance(res[1], dict):
                    res[1]["queue_s"] = round(queue_s, 2)   # time spent waiting behind other LLM jobs
                with self._lock:
                    if job.cache_key:
                        self._cache[job.cache_key] = (time.time(), res)
                        while len(self._cache) > 200:
                            self._cache.popitem(last=False)
                job.future.set_result(res)
            except Exception as e:
                self.stats["failures"] += 1
                self.last_error = str(e)
                job.future.set_exception(e)
            finally:
                self._forget(job)

    def _forget(self, job):
        with self._lock:
            if job.cache_key and self._inflight.get(job.cache_key) is job:
                del self._inflight[job.cache_key]
            if job.cancel_key and self._by_cancel.get(job.cancel_key) is job:
                del self._by_cancel[job.cancel_key]

    def _execute(self, job: _Job):
        errors = []
        for attempt in range(self.max_attempts):
            usable = self._usable(job.priority, job.only, errors)
            if not usable:
                raise LLMUnavailable("; ".join(dict.fromkeys(errors)) or "No LLM provider is available")
            now = time.time()
            ready = [p for p in usable if self.cooldown_until.get(p.name, 0) <= now]
            if not ready:
                wait = min(self.cooldown_until[p.name] for p in usable) - now
                time.sleep(min(max(wait, 0.5), 60))
                continue
            p = ready[0]
            if p is not usable[0]:
                self.stats["fallbacks"] += 1
            gap = self.min_interval.get(p.name, 0) - (time.time() - self._last_call.get(p.name, 0))
            if gap > 0:
                time.sleep(gap)
            try:
                self._last_call[p.name] = time.time()
                self.stats["requests"] += 1
                return job.call(p)
            except ProviderError as e:
                errors.append(f"{p.name}: {e}")
                self._penalise(p, e, attempt)  # cooldown from retryDelay, or exponential backoff
        raise LLMUnavailable("; ".join(errors[-3:]))


def build_providers(env: dict) -> list[Provider]:
    """Order = preference. Cloud free tiers (fast, capable) first unless the user chose the local model."""
    gem = GeminiProvider(env.get("GEMINI_API_KEY"), env.get("GEMINI_MODEL"))
    preset = COMPAT_PRESETS.get(env.get("CLOUD_PRESET", ""), (None, None))
    cloud = OpenAICompatProvider(env.get("CLOUD_BASE_URL") or preset[0], env.get("CLOUD_API_KEY"),
                                 env.get("CLOUD_MODEL") or preset[1])
    oll = OllamaProvider(env.get("OLLAMA_URL", "http://127.0.0.1:11434"), env.get("OLLAMA_MODEL"))
    primary = env.get("LLM_PRIMARY", "gemini")
    if primary == "ollama":
        return [oll, gem, cloud]
    if primary == "cloud":
        return [cloud, gem, oll]
    return [gem, cloud, oll]


__all__ = ["Scheduler", "LLMUnavailable", "build_providers", "LLMReply"]
