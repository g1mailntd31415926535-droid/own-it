"""StreamingSession: the reusable unit both future modules (Knowledge Acquisition / Knowledge Mastery) build on.

Audio in (any source: browser WebSocket, local microphone, file) -> VAD + streaming Whisper -> transcript manager
-> (optional) translation -> events out via a callback. Feeding audio never blocks on inference: audio goes into a
bounded queue and a dedicated worker thread performs recognition.
"""
from __future__ import annotations

import queue
import threading
import time
import uuid
from typing import Callable

import numpy as np

from .asr import Word, get_engine
from .config import SAMPLE_RATE, EngineConfig
from .storage import TranscriptStore
from .streaming import ArrivalClock, StreamingTranscriber, TranscriptManager
from .streaming.transcriber import build_prompt, is_probable_hallucination
from .translation import TranslationResult, TranslationService

Emit = Callable[[dict], None]


class StreamingSession:
    MAX_PENDING_S = 30.0   # bounded audio queue; beyond this the oldest audio is dropped and counted

    def __init__(self, cfg: EngineConfig, emit: Emit, session_id: str | None = None,
                 store: TranscriptStore | None = None):
        self.cfg = cfg
        self.id = session_id or uuid.uuid4().hex[:12]
        self.emit = emit
        self.store = store
        self.asr = get_engine(cfg.asr).load()
        self.final_asr = get_engine(cfg.final_asr).load() if cfg.final_asr else None
        self.transcriber = StreamingTranscriber(self.asr, cfg.streaming, cfg.language)
        self.transcriber.split_enabled = self.final_asr is not None
        self.clock = ArrivalClock()
        self.manager = TranscriptManager(self.clock, two_pass=self.final_asr is not None)
        self._mgr_lock = threading.Lock()      # manager is touched by the stream worker and the final-pass worker
        self._final_q: queue.Queue = queue.Queue()
        self.final_infer_s = 0.0
        self.final_audio_s = 0.0
        self.final_done = 0
        self.final_fallbacks = 0
        self.final_lid_s = 0.0
        self.hallucinations_dropped = 0
        self.final_lid_calls = 0
        self.translations: dict[int, dict] = {}
        self.translator = TranslationService(cfg.translation, self._on_translation)
        self.state = "idle"                    # idle | recording | paused | stopped
        self.started_at = time.time()
        self.audio_received_s = 0.0
        self.dropped_audio_s = 0.0
        self.dropped_frames = 0
        self._last_seq: int | None = None
        self.infer_total_s = 0.0
        self.decodes = 0
        self.errors: list[str] = []
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._last_preview_text = ""
        if store:
            store.append(self.id, {"kind": "meta", "config": cfg.to_dict(), "started_at": self.started_at})
        self.worker = threading.Thread(target=self._run, name=f"asr-{self.id}", daemon=True)
        self.worker.start()
        if self.final_asr is not None:
            self.final_worker = threading.Thread(target=self._final_run, name=f"final-{self.id}", daemon=True)
            self.final_worker.start()

    # ---------------- input ----------------
    def feed(self, audio: np.ndarray, seq: int | None = None, wall: float | None = None) -> None:
        if self.state == "stopped":
            return
        if seq is not None:
            if self._last_seq is not None and seq > self._last_seq + 1:
                self.dropped_frames += seq - self._last_seq - 1
            self._last_seq = seq if self._last_seq is None else max(seq, self._last_seq)
        if self.state in ("idle", "paused"):
            self.state = "recording"
        dur = len(audio) / SAMPLE_RATE
        self.audio_received_s += dur
        self.clock.add(dur, wall)
        if self.transcriber.pending_seconds() > self.MAX_PENDING_S:
            self.dropped_audio_s += dur      # recognizer hopelessly behind: drop newest rather than grow memory
            self.transcriber.skip(dur)       # keep the audio clock aligned with the arrival clock
            return
        self.transcriber.insert_audio(audio)
        self._wake.set()

    def feed_pcm16(self, data: bytes, seq: int | None = None) -> None:
        self.feed(np.frombuffer(data, dtype="<i2").astype(np.float32) / 32768.0, seq)

    def pause(self) -> None:
        self.state = "paused"
        self._flush_request = True
        self._wake.set()

    def resume(self) -> None:
        self.state = "recording"

    def stop(self, timeout: float = 30.0) -> None:
        """Finish recognising queued audio, finalize the open utterance, then stop the worker."""
        if self.state == "stopped":
            return
        self.state = "stopping"
        self._flush_request = True
        self._wake.set()
        deadline = time.time() + timeout
        while self.worker.is_alive() and time.time() < deadline and (self.transcriber.pending_seconds() > 0 or self._flush_request):
            time.sleep(0.05)
        self._stop.set()
        self._wake.set()
        self.worker.join(timeout=5)
        if self.final_asr is not None:
            self.final_worker.join(timeout=timeout)   # drains remaining utterances, then exits
        # let in-flight translations finish briefly
        t_end = time.time() + 10
        while self.translator.backlog() and time.time() < t_end:
            time.sleep(0.05)
        time.sleep(0.2)
        self.translator.stop()
        self.state = "stopped"
        if self.store:
            self.store.append(self.id, {"kind": "meta", "stopped_at": time.time(), "metrics": self.metrics()})
        self.emit({"type": "stopped", "session_id": self.id, "metrics": self.metrics()})

    _flush_request = False

    # ---------------- worker ----------------
    def _run(self) -> None:
        while not self._stop.is_set():
            if self.transcriber.pending_seconds() == 0 and not self._flush_request:
                self._wake.wait(0.1)
                self._wake.clear()
                if self.transcriber.pending_seconds() == 0 and not self._flush_request:
                    # VAD silence timeout must still fire if the client stops sending (e.g. paused mid-word)
                    continue
            force = False
            if self._flush_request and self.transcriber.pending_seconds() == 0:
                force = True
            try:
                up = self.transcriber.step(force_final=force)
            except Exception as e:  # never kill the session on a single bad decode
                self.errors.append(repr(e))
                self.emit({"type": "error", "message": f"ASR error: {e}"})
                time.sleep(0.2)
                continue
            if force:
                self._flush_request = False
            if up.decoded:
                self.decodes += 1
                self.infer_total_s += up.infer_s
            if not (up.committed or up.decoded or up.utterance_closed):
                continue
            now = time.time()
            with self._mgr_lock:
                closed = self.manager.apply(up, now)
                uid = None
                if self.final_asr is not None and (up.utterance_closed or up.split_at is not None):
                    uid = self.manager.last_closed_utt
                draft_words = list(self.manager.pending.get(uid, [])) if uid is not None else []
            self._publish(closed)
            if uid is not None:
                self._final_q.put((uid, up.utterance_audio, up.utterance_start, up.language, draft_words, up.utterance_speech_s))
                # final pass falling behind? finalize the oldest utterances from their drafts (keeps latency bounded)
                while self._final_q.qsize() > self.MAX_FINAL_BACKLOG:
                    try:
                        old = self._final_q.get_nowait()
                    except queue.Empty:
                        break
                    self.final_fallbacks += 1
                    self._finalize(old[0], [] if is_probable_hallucination("".join(w.text for w in old[4]), old[5]) else old[4], old[3], "draft")
            self._emit_partial(up)

    MAX_FINAL_BACKLOG = 2

    def _emit_partial(self, up=None) -> None:
        with self._mgr_lock:
            committed, provisional = self.manager.open_text()
            pending = self.manager.pending_text()
            lang = self.manager.language
            next_id = self.manager._next_id
        self.emit({"type": "partial", "committed": committed, "provisional": provisional, "pending": pending,
                   "language": lang, "infer_s": round(up.infer_s, 3) if up else 0.0,
                   "window_s": round(up.window_s, 2) if up else 0.0})
        preview = (pending + " " + committed + " " + provisional).strip()
        now = time.time()
        if (preview and preview != self._last_preview_text and self.translator.backlog() == 0
                and now - self._last_preview_at >= self.cfg.translation.preview_min_interval_s):
            self._last_preview_text = preview
            self._last_preview_at = now
            self.translator.submit_preview(next_id, preview, lang)

    _last_preview_at = 0.0

    def _publish(self, closed) -> None:
        for seg in closed:
            d = seg.to_dict()
            self.emit({"type": "segment", "segment": d})
            if self.store:
                self.store.append(self.id, {"kind": "segment", **d})
            self.translator.submit_final(seg.id, seg.text, seg.language)

    def _finalize(self, uid, words, language, source) -> None:
        with self._mgr_lock:
            closed = self.manager.finalize_utterance(uid, words, language, time.time(), source)
        self._publish(closed)

    def set_language(self, language: str) -> None:
        """Switch EN / VI / auto during recording. Audio already queued and finalized text are kept; the change
        applies from the next decode (draft) and the next sentence (final pass)."""
        if language not in ("auto", "en", "vi"):
            raise ValueError(language)
        self.cfg.language = language
        self.transcriber.request_language(language)
        self._wake.set()
        if self.store:
            self.store.append(self.id, {"kind": "meta", "language_changed": language})

    def _final_run(self) -> None:
        """Two-pass worker: one accurate decode per closed utterance, strictly in order."""
        while not (self._stop.is_set() and self._final_q.empty()):
            try:
                uid, audio, start, lang, draft, speech_s = self._final_q.get(timeout=0.2)
            except queue.Empty:
                continue
            try:
                if self.cfg.language in ("en", "vi"):
                    lang = self.cfg.language       # fixed mode: no detection at all
                elif len(audio) >= 16000:
                    # auto: re-detect on the whole sentence ({en, vi} only), more audio than the draft had
                    t0 = time.perf_counter()
                    lang, _ = self.asr.detect_language(audio[: 16000 * 8], self.cfg.streaming.allowed_languages)
                    self.final_lid_s += time.perf_counter() - t0
                    self.final_lid_calls += 1
                with self._mgr_lock:
                    prev_lang = self.manager.segments[-1].language if self.manager.segments else lang
                    recent = " ".join(s.text for s in self.manager.segments[-4:]) if prev_lang == lang else ""
                # a prompt in the other language biases Whisper toward translating, so only same-language context
                prompt = build_prompt(recent, lang, self.cfg.streaming)
                res = self.final_asr.transcribe(audio, lang, prompt)
                words = [Word(w.start + start, w.end + start, w.text, w.prob) for w in res.words]
                self.final_infer_s += res.infer_s
                self.final_audio_s += res.audio_s
                self.final_done += 1
                text = "".join(w.text for w in words)
                if is_probable_hallucination(text, speech_s) or (not words and is_probable_hallucination("".join(w.text for w in draft), speech_s)):
                    # e.g. "Thank you." on near-silence: drop the piece entirely (draft included)
                    self.hallucinations_dropped += 1
                    words, draft = [], []
                if not words and draft:
                    words, source = draft, "draft"
                    self.final_fallbacks += 1
                else:
                    source = "final"
            except Exception as e:  # fall back to the draft rather than losing text
                self.errors.append(repr(e))
                self.emit({"type": "error", "message": f"Final-pass error: {e}"})
                words, source = draft, "draft"
                self.final_fallbacks += 1
            self._finalize(uid, words, lang, source)
            self._emit_partial()

    def _on_translation(self, r: TranslationResult) -> None:
        d = {"type": "translation", "kind": r.kind, "id": r.id, "text": r.text, "src": r.src, "tgt": r.tgt,
             "latency_s": r.latency_s, "compute_s": r.compute_s}
        if r.kind == "final":
            self.translations[r.id] = d
            if self.store:
                self.store.append(self.id, {"kind": "translation", "id": r.id, "text": r.text, "src": r.src,
                                            "tgt": r.tgt})
        self.emit(d)

    # ---------------- introspection ----------------
    def metrics(self) -> dict:
        consumed = self.transcriber.stream_time
        return {
            "session_id": self.id, "state": self.state,
            "elapsed_s": round(time.time() - self.started_at, 1),
            "audio_s": round(self.audio_received_s, 2),
            "lag_s": round(max(0.0, self.audio_received_s - consumed), 2),
            "rtf": round(self.infer_total_s / consumed, 3) if consumed else None,
            "decodes": self.decodes,
            "latency": self.manager.lat.summary(),
            "translation": self.translator.stats(),
            "segments": len(self.manager.segments),
            "dropped_audio_s": round(self.dropped_audio_s, 2),
            "dropped_frames": self.dropped_frames,
            "duplicates_dropped": self.manager.duplicates_dropped,
            "hallucinations_dropped": self.hallucinations_dropped,
            "errors": len(self.errors),
            "asr": f"{self.cfg.asr.engine}/{self.cfg.asr.model}/{self.cfg.asr.device}",
            "final_asr": (f"{self.cfg.final_asr.engine}/{self.cfg.final_asr.model}/{self.cfg.final_asr.device}"
                          if self.cfg.final_asr else None),
            "language": self.cfg.language,
            "lid": {"draft_calls": self.transcriber.lid_calls, "draft_s": round(self.transcriber.lid_s, 2),
                    "final_calls": self.final_lid_calls, "final_s": round(self.final_lid_s, 2)},
            "final_pass": {"done": self.final_done, "fallbacks": self.final_fallbacks,
                           "backlog": self._final_q.qsize(),
                           "rtf": round(self.final_infer_s / self.final_audio_s, 3) if self.final_audio_s else None},
        }

    def snapshot(self) -> dict:
        with self._mgr_lock:
            committed, provisional = self.manager.open_text()
            pending = self.manager.pending_text()
            segs = [s.to_dict() for s in self.manager.segments]
        return {"type": "snapshot", "session_id": self.id, "state": self.state, "segments": segs,
                "translations": list(self.translations.values()), "pending": pending,
                "committed": committed, "provisional": provisional, "language": self.manager.language}
