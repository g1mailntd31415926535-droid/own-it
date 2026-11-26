"""Turns streaming updates into an ordered, de-duplicated transcript of finalized segments + one open segment.

- Finalized segments are append-only and immutable (ids increase monotonically, order is preserved).
- The open segment = committed words not yet closed by sentence punctuation / utterance end, followed by the
  provisional tail which may still change.
- Latency bookkeeping maps audio time -> wall-clock arrival time, so every word's display latency is measured as
  (wall time first shown) - (wall time its audio arrived at the server).
"""
from __future__ import annotations

import bisect
import re
import time
from collections import deque
from dataclasses import asdict, dataclass, field

from ..asr.base import Word
from .local_agreement import _key
from .transcriber import StepUpdate

SENT_END = re.compile(r"[.?!ã€‚ï¼Ÿï¼]$")


@dataclass
class Segment:
    id: int
    text: str
    start: float
    end: float
    language: str | None
    finalized_at: float          # wall time
    final_latency_s: float       # finalized_at - arrival(end of last word)
    source: str = "stream"       # stream (single-pass) | final (two-pass accurate) | draft (two-pass fallback)

    def to_dict(self) -> dict:
        return asdict(self)


class ArrivalClock:
    """Records (audio_seconds_received, wall_time) pairs; bounded memory."""

    def __init__(self, keep_s: float = 300.0):
        self.t: deque[float] = deque()
        self.w: deque[float] = deque()
        self.keep_s = keep_s
        self.received_s = 0.0

    def add(self, seconds: float, wall: float | None = None) -> None:
        self.received_s += seconds
        self.t.append(self.received_s)
        self.w.append(wall if wall is not None else time.time())
        while self.t and self.t[0] < self.received_s - self.keep_s:
            self.t.popleft()
            self.w.popleft()

    def wall_at(self, audio_t: float) -> float | None:
        if not self.t:
            return None
        i = bisect.bisect_left(self.t, audio_t)
        if i >= len(self.t):
            return self.w[-1]
        return self.w[i]


@dataclass
class LatencyStats:
    provisional: deque = field(default_factory=lambda: deque(maxlen=500))
    final: deque = field(default_factory=lambda: deque(maxlen=500))
    first_provisional_s: float | None = None    # latency of the very first word displayed in the session

    @staticmethod
    def _pct(d, q):
        if not d:
            return None
        s = sorted(d)
        return round(s[min(len(s) - 1, int(q * len(s)))], 3)

    def summary(self) -> dict:
        return {
            "provisional_p50": self._pct(self.provisional, 0.5), "provisional_p90": self._pct(self.provisional, 0.9),
            "final_p50": self._pct(self.final, 0.5), "final_p90": self._pct(self.final, 0.9),
            "first_provisional_s": self.first_provisional_s,
        }


class TranscriptManager:
    """Single-pass mode: committed streaming words become final segments directly.
    Two-pass mode: streaming words are a *draft*; when an utterance closes its draft is parked in `pending` until
    `finalize_utterance()` supplies the accurate final-pass words (or the draft itself as a fallback)."""

    def __init__(self, clock: ArrivalClock, max_segment_words: int = 40, two_pass: bool = False):
        self.clock = clock
        self.two_pass = two_pass
        self.segments: list[Segment] = []
        self.open_words: list[Word] = []
        self.provisional: list[Word] = []
        self.pending: dict[int, list[Word]] = {}     # utterance id -> draft words awaiting the final pass
        self._next_utt = 0
        self.language: str | None = None
        self.max_segment_words = max_segment_words
        self.lat = LatencyStats()
        self._seen: set[tuple[int, str]] = set()
        self.duplicates_dropped = 0
        self._next_id = 0
        self._final_open: list[Word] = []

    def _latency(self, w: Word, now: float) -> float | None:
        arr = self.clock.wall_at(w.end)
        return None if arr is None else max(0.0, now - arr)

    def apply(self, up: StepUpdate, now: float | None = None) -> list[Segment]:
        """Apply an update; returns newly finalized segments."""
        now = now or time.time()
        if up.language:
            self.language = up.language
        # first-appearance (provisional) latency for any word we have not displayed before
        for w in list(up.committed) + list(up.provisional):
            k = (int(round(w.start * 5)), _key(w.text))
            if k in self._seen:
                continue
            self._seen.add(k)
            lat = self._latency(w, now)
            if lat is not None:
                self.lat.provisional.append(lat)
                if self.lat.first_provisional_s is None:
                    self.lat.first_provisional_s = round(lat, 3)
        if len(self._seen) > 5000:
            self._seen = set(list(self._seen)[-1000:])

        self.provisional = list(up.provisional)
        if self.two_pass:
            self.open_words.extend(w for w in up.committed if _key(w.text) or self.open_words)
            if up.split_at is not None:
                uid = self._next_utt
                self._next_utt += 1
                self.pending[uid] = [w for w in self.open_words if w.end <= up.split_at + 1e-6]
                self.open_words = [w for w in self.open_words if w.end > up.split_at + 1e-6]
                self.last_closed_utt = uid
            if up.utterance_closed:
                uid = self._next_utt
                self._next_utt += 1
                self.pending[uid] = self.open_words
                self.open_words = []
                self.last_closed_utt = uid
            return []
        closed = self._ingest(up.committed, now, into="open_words")
        if up.utterance_closed and self.open_words:
            closed.extend(self._close(now, "open_words"))
        return closed

    last_closed_utt: int | None = None

    def finalize_utterance(self, uid: int, words: list[Word], language: str | None, now: float | None = None,
                           source: str = "final") -> list[Segment]:
        """Two-pass: replace the parked draft of utterance `uid` with final words; returns new segments."""
        now = now or time.time()
        self.pending.pop(uid, None)
        if language:
            self.language = language
        closed = self._ingest(words, now, into="_final_open", language=language, source=source)
        if self._final_open:
            closed.extend(self._close(now, "_final_open", language, source))
        return closed

    def _ingest(self, words: list[Word], now: float, into: str, language: str | None = None,
                source: str = "stream") -> list[Segment]:
        buf: list[Word] = getattr(self, into)
        closed: list[Segment] = []
        for w in words:
            if not _key(w.text):
                if buf:  # punctuation-only token: attach
                    buf.append(w)
                continue
            if buf and w.end <= buf[-1].end - 0.05 and _key(w.text) == _key(buf[-1].text):
                self.duplicates_dropped += 1
                continue
            lat = self._latency(w, now)
            if lat is not None:
                self.lat.final.append(lat)
            buf.append(w)
            if SENT_END.search(w.text.strip()) or len(buf) >= self.max_segment_words:
                closed.extend(self._close(now, into, language, source))
                buf = getattr(self, into)
        return closed

    def _close(self, now: float, into: str = "open_words", language: str | None = None,
               source: str = "stream") -> list[Segment]:
        """Close the buffer `into` as a segment. Returns [segment], or [] if it was an echo of the previous one."""
        words = getattr(self, into)
        setattr(self, into, [])
        text = "".join(w.text for w in words).strip()
        if not text:
            return []
        # guard against Whisper re-emitting the previous sentence (prompt echo)
        if self.segments and _norm(self.segments[-1].text) == _norm(text) and words[0].start - self.segments[-1].end < 3:
            self.duplicates_dropped += 1
            return []
        lat = self._latency(words[-1], now) or 0.0
        seg = Segment(self._next_id, text, round(words[0].start, 2), round(words[-1].end, 2),
                      language or self.language, now, round(lat, 3), source)
        self._next_id += 1
        self.segments.append(seg)
        return [seg]

    def open_text(self) -> tuple[str, str]:
        return "".join(w.text for w in self.open_words).strip(), "".join(w.text for w in self.provisional).strip()

    def pending_text(self) -> str:
        """Draft text of closed utterances still waiting for their final pass (two-pass mode)."""
        return " ".join("".join(w.text for w in self.pending[k]).strip() for k in sorted(self.pending)).strip()

    def final_text(self) -> str:
        return " ".join(s.text for s in self.segments)


def _norm(t: str) -> str:
    return " ".join(_key(x) for x in t.split())
