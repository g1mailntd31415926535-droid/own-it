"""Online (streaming) transcriber: VAD-gated sliding window + LocalAgreement-2.

Audio arrives in arbitrary chunks via `insert_audio`. `step()` is called repeatedly from a worker thread;
each call decodes the current utterance window once (if enough new speech arrived) and returns an update with
newly committed words and the current provisional tail. Silence longer than `silence_finalize_s` closes the
utterance: its provisional tail is committed and the window is reset. Timestamps are absolute stream seconds.
"""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field

import numpy as np

from ..asr.base import ASREngine, Word
from ..config import SAMPLE_RATE, StreamingConfig
from .local_agreement import HypothesisBuffer
from .vad import FRAME, StreamingVAD


@dataclass
class StepUpdate:
    committed: list[Word] = field(default_factory=list)
    provisional: list[Word] = field(default_factory=list)
    utterance_closed: bool = False
    language: str | None = None
    infer_s: float = 0.0
    window_s: float = 0.0
    decoded: bool = False
    # set when utterance_closed (or split): the audio of the finished piece, for an optional accurate final pass
    utterance_audio: np.ndarray | None = None
    utterance_speech_s: float = 0.0   # VAD-detected speech inside that piece (hallucination guard)
    utterance_start: float = 0.0
    # two-pass only: an utterance was split at this absolute time (sentence boundary) without a pause
    split_at: float | None = None


def build_prompt(recent_text: str, language: str | None, cfg: StreamingConfig) -> str | None:
    """Decoder prompt = (Vietnamese only) a short list of English technical terms, then the most recent text.
    Whisper copies spellings it sees in the prompt, which helps keep English terms inside Vietnamese speech."""
    recent = recent_text[-cfg.prompt_chars:].strip()
    terms = cfg.term_prompt if (language == "vi" and cfg.term_hint and cfg.term_prompt) else ""
    p = (terms + " " + recent).strip()
    return p or None


# Phrases Whisper is known to produce on silence/noise (subtitle-style hallucinations).
_HALLU = [
    r"thank you\.?", r"thanks\.?", r"thank you (very much|so much|for watching)\.?", r"thanks for watching\.?", r"bye\.?",
    r"you\.?", r"okay\.?", r"so\.?", r"please subscribe.*", r"subtitles? by.*", r"see you( next time)?\.?",
    r"cảm ơn( các bạn)?( đã theo dõi)?\.?", r"hãy (đăng ký|subscribe).*", r"hẹn gặp lại.*", r"(xin )?chào\.?",
]
_HALLU_RE = __import__("re").compile(r"^\s*(" + "|".join(_HALLU) + r")\s*$", __import__("re").IGNORECASE)


def is_probable_hallucination(text: str, speech_s: float) -> bool:
    """A known silence-hallucination phrase backed by very little VAD-detected speech is dropped.
    Genuine short replies ("Thank you.") with clear speech (>= 1.2 s) are kept."""
    t = (text or "").strip()
    return bool(t) and speech_s < 1.2 and bool(_HALLU_RE.match(t))


class StreamingTranscriber:
    def __init__(self, asr: ASREngine, cfg: StreamingConfig, language: str = "auto"):
        self.asr = asr
        self.cfg = cfg
        self.language_mode = language
        self.vad = StreamingVAD(cfg.vad_threshold)
        self._lock = threading.Lock()
        self._incoming: list[np.ndarray] = []
        self.reset_stream()

    # ---------------- audio input (called from the network/capture thread, never blocks on ASR) -------------
    def insert_audio(self, chunk: np.ndarray) -> None:
        with self._lock:
            self._incoming.append(chunk.astype(np.float32, copy=False))

    def skip(self, seconds: float) -> None:
        """Account for audio that was dropped before reaching the recognizer."""
        with self._lock:
            self._skip_s += seconds

    def _apply_skip(self) -> None:
        with self._lock:
            s, self._skip_s = self._skip_s, 0.0
        self.window_offset += s
        self.stream_samples += int(s * SAMPLE_RATE)

    def reset_stream(self) -> None:
        self._skip_s = 0.0
        self.preroll = np.zeros(0, dtype=np.float32)
        self.stream_samples = 0               # total samples consumed
        self.window = np.zeros(0, dtype=np.float32)
        self.window_offset = 0.0              # absolute time of window[0]
        self.hyp = HypothesisBuffer()
        self.in_speech = False
        self.silence_s = 0.0
        self.speech_since_decode = 0.0
        self.new_since_decode = 0.0
        self.utt_language: str | None = None
        self._lid_prob = 0.0
        self._lid_rechecked = False
        self.committed_text = ""              # session-level text used as decode prompt
        self.dropped_silence_s = 0.0
        self._utt_chunks: list[np.ndarray] = []
        self._utt_start = 0.0
        self._utt_committed: list[Word] = []
        self._utt_speech_s = 0.0

    # ---------------- processing (worker thread) ----------------
    def _drain(self) -> np.ndarray:
        with self._lock:
            if not self._incoming:
                return np.zeros(0, dtype=np.float32)
            a = np.concatenate(self._incoming)
            self._incoming = []
        return a

    def pending_seconds(self) -> float:
        with self._lock:
            return sum(len(x) for x in self._incoming) / SAMPLE_RATE

    def _prompt(self) -> str | None:
        return build_prompt(self.committed_text, self.utt_language or self.language_mode, self.cfg)

    # ---------------- runtime language switching ----------------
    _lang_request: str | None = None
    lid_s = 0.0          # total time spent in language identification (measured)
    lid_calls = 0

    def request_language(self, language: str) -> None:
        """Thread-safe: applied by the worker at the start of the next step(); audio and committed text are kept."""
        if language in ("auto", "en", "vi"):
            self._lang_request = language

    def _apply_language_request(self) -> None:
        lang, self._lang_request = self._lang_request, None
        if lang is None or lang == self.language_mode:
            return
        self.language_mode = lang
        self.utt_language = None if lang == "auto" else lang
        self._lid_prob = 0.0
        self._lid_rechecked = False
        self.hyp.buffer = []      # provisional words were decoded with the old language; re-decode them

    def step(self, force_final: bool = False) -> StepUpdate:
        if self._lang_request is not None:
            self._apply_language_request()
        up = StepUpdate()
        audio = self._drain()
        if len(audio):
            probs = self.vad(audio)
            speech_frames = int((probs >= self.cfg.vad_threshold).sum())
            dur = len(audio) / SAMPLE_RATE
            speech_s = speech_frames * FRAME / SAMPLE_RATE
            if speech_frames:
                self.in_speech = True
                # silence counter = trailing non-speech frames
                last_speech = int(np.nonzero(probs >= self.cfg.vad_threshold)[0][-1])
                self.silence_s = (len(probs) - 1 - last_speech) * FRAME / SAMPLE_RATE
            else:
                self.silence_s += dur
            if len(self.window):
                self.window = np.concatenate([self.window, audio])
                self._utt_chunks.append(audio)
            elif self.in_speech:
                # speech onset: prepend pre-roll so the first phonemes (before VAD fired) are not lost
                pre = self.preroll
                self.window = np.concatenate([pre, audio])
                self.window_offset -= len(pre) / SAMPLE_RATE
                self.dropped_silence_s -= len(pre) / SAMPLE_RATE
                self.preroll = np.zeros(0, dtype=np.float32)
                self._utt_chunks = [self.window]
                self._utt_start = self.window_offset
            else:
                self.window_offset += dur          # leading silence: drop, keep the clock right
                self.dropped_silence_s += dur
                keep = int(self.cfg.preroll_s * SAMPLE_RATE)
                self.preroll = np.concatenate([self.preroll, audio])[-keep:]
            self.stream_samples += len(audio)
            if self.in_speech or len(self.window):
                self._utt_speech_s += speech_s
            self.speech_since_decode += speech_s
            self.new_since_decode += dur

        if not len(self.window):
            self._apply_skip()
            return up

        utt_len = sum(len(c) for c in self._utt_chunks) / SAMPLE_RATE
        end_of_utt = force_final or (self.in_speech and self.silence_s >= self.cfg.silence_finalize_s) \
            or utt_len >= self.cfg.max_utterance_s
        enough_new = self.new_since_decode >= self.cfg.min_chunk_s and self.speech_since_decode > 0.05

        self._closing = end_of_utt
        if enough_new or (end_of_utt and self.new_since_decode > 0) or (end_of_utt and self.hyp.buffer):
            self._decode(up)

        if end_of_utt:
            tail = self.hyp.take_all()
            up.committed.extend(tail)
            self._append_committed(tail)
            up.provisional = []
            up.utterance_closed = True
            up.utterance_audio = np.concatenate(self._utt_chunks) if self._utt_chunks else self.window
            up.utterance_start = self._utt_start
            up.utterance_speech_s = self._utt_speech_s
            self._utt_speech_s = 0.0
            up.language = self.utt_language
            self._utt_chunks = []
            # reset window for the next utterance, keep absolute clock
            self.window_offset += len(self.window) / SAMPLE_RATE
            self.window = np.zeros(0, dtype=np.float32)
            self._apply_skip()
            self.hyp = HypothesisBuffer()
            self.hyp.last_committed_time = self.window_offset
            self.in_speech = False
            self.utt_language = None
            self._lid_prob = 0.0
            self._lid_rechecked = False
            self.speech_since_decode = 0.0
            self.new_since_decode = 0.0
        else:
            forced = self._trim()
            up.committed.extend(forced)
            up.provisional = self.hyp.provisional()
            up.language = self.utt_language
            if self.split_enabled:
                self._utt_committed.extend(up.committed)
                self._maybe_split(up)
        if up.utterance_closed:
            self._utt_committed = []
        return up

    split_enabled = False   # set by the session in two-pass mode
    _closing = False

    def _maybe_split(self, up: StepUpdate) -> None:
        """Cut the current utterance at a committed sentence end (>= final_split_min_s), or at the last committed
        word once it exceeds final_split_max_s, so the final pass does not wait for a pause in continuous speech."""
        if not self._utt_committed:
            return
        cut = None
        for i in range(len(self._utt_committed) - 1, -1, -1):
            w = self._utt_committed[i]
            if w.end - self._utt_start < self.cfg.final_split_min_s:
                break
            if w.text.rstrip().endswith((".", "?", "!", "。")):
                cut = i
                break
        utt_len = sum(len(c) for c in self._utt_chunks) / SAMPLE_RATE
        if cut is None and utt_len > self.cfg.final_split_max_s:
            cut = len(self._utt_committed) - 1
        if cut is None:
            return
        t = self._utt_committed[cut].end
        n = int((t - self._utt_start) * SAMPLE_RATE)
        if n <= SAMPLE_RATE // 2:
            return
        utt = np.concatenate(self._utt_chunks)
        up.split_at = t
        up.utterance_audio = utt[:n]
        up.utterance_start = self._utt_start
        # attribute speech time proportionally to the split point
        frac = n / max(1, len(utt))
        up.utterance_speech_s = self._utt_speech_s * frac
        self._utt_speech_s -= up.utterance_speech_s
        self._utt_chunks = [utt[n:]]
        self._utt_start = t
        self._utt_committed = self._utt_committed[cut + 1:]
        # a new sentence may be in the other language (code-switching between sentences): re-detect
        if self.language_mode == "auto":
            self.utt_language = None
            self._lid_prob = 0.0
            self._lid_rechecked = False
            # drop already-committed audio from the window so the next decode only sees the new sentence
            if t > self.window_offset:
                k = int((t - self.window_offset) * SAMPLE_RATE)
                self.window = self.window[k:]
                self.window_offset = t
                self.hyp.pop_committed(t)

    def _decode(self, up: StepUpdate) -> None:
        lang = None if self.language_mode == "auto" else self.language_mode
        if lang is None:
            win_s = len(self.window) / SAMPLE_RATE
            if self.utt_language is None and win_s < 1.0 and not self._closing:
                return  # too little audio for reliable language ID (a wrong guess makes Whisper *translate*)
            redetect = self.utt_language is not None and not self._lid_rechecked and win_s >= 3.0
            if self.utt_language is None or redetect:
                # Restricted to {en, vi}; locked per utterance so successive hypotheses stay comparable.
                # The early guess (>= 1 s) is re-checked once with >= 3 s of audio.
                prev = self.utt_language
                t0 = time.perf_counter()
                self.utt_language, self._lid_prob = self.asr.detect_language(
                    self.window[-SAMPLE_RATE * 5:], self.cfg.allowed_languages)
                self.lid_s += time.perf_counter() - t0
                self.lid_calls += 1
                self._lid_rechecked = redetect or win_s >= 3.0
                if prev is not None and prev != self.utt_language:
                    self.hyp.buffer = []   # provisional words were decoded in the wrong language
            lang = self.utt_language
        res = self.asr.transcribe(self.window, lang, self._prompt())
        if lang is None and res.language in self.cfg.allowed_languages:
            self.utt_language = self.utt_language or res.language
        self.utt_language = self.utt_language or lang
        self.hyp.insert(res.words, self.window_offset)
        committed = self.hyp.flush()
        up.committed.extend(committed)
        self._append_committed(committed)
        up.infer_s += res.infer_s
        up.window_s = len(self.window) / SAMPLE_RATE
        up.decoded = True
        self.speech_since_decode = 0.0
        self.new_since_decode = 0.0

    def _append_committed(self, words: list[Word]) -> None:
        if words:
            self.committed_text += "".join(w.text for w in words)
            if len(self.committed_text) > 4 * self.cfg.prompt_chars:
                self.committed_text = self.committed_text[-2 * self.cfg.prompt_chars:]

    def _trim(self) -> list[Word]:
        """Keep the decode window short, because re-decoding committed audio is pure waste
        (Vietnamese costs ~3-4 Whisper tokens per syllable, so the decoder dominates).

        1. Once the window exceeds `trim_s`, cut at the end of the last committed word (preferring punctuation);
           the committed text keeps flowing to the decoder through the prompt.
        2. If the window exceeds `max_buffer_s` with nothing agreed, force-commit provisional words that end more
           than `force_commit_lag_s` before the window end (seen in the latest hypothesis), so latency is bounded.
        Returns words force-committed by rule 2.
        """
        forced: list[Word] = []
        win_end = self.window_offset + len(self.window) / SAMPLE_RATE
        if len(self.window) / SAMPLE_RATE > self.cfg.max_buffer_s:
            forced = self.hyp.force_commit_until(win_end - self.cfg.force_commit_lag_s)
            self._append_committed(forced)
        if len(self.window) / SAMPLE_RATE <= self.cfg.trim_s:
            return forced
        cut_t = None
        committed = self.hyp.committed_in_buffer
        for w in reversed(committed[-6:]):
            if w.text.rstrip().endswith((".", "?", "!", ",")) and w.end > self.window_offset + 1.0:
                cut_t = w.end
                break
        if cut_t is None and committed:
            cut_t = committed[-1].end
        if cut_t is None or cut_t <= self.window_offset + 0.5:
            return forced
        cut = int((cut_t - self.window_offset) * SAMPLE_RATE)
        self.window = self.window[cut:]
        self.window_offset = cut_t
        self.hyp.pop_committed(cut_t)
        return forced

    @property
    def stream_time(self) -> float:
        return self.stream_samples / SAMPLE_RATE
