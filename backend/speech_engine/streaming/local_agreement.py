"""LocalAgreement-2 hypothesis stabilisation (after Macháček et al., "Turning Whisper into Real-Time
Transcription System", 2023 / whisper_streaming, MIT).

A word becomes *committed* (final) once two consecutive decodes of the growing audio window agree on it
(longest common prefix). Everything after the agreed prefix is *provisional* and may still change.
"""
from __future__ import annotations

import re
import unicodedata

from ..asr.base import Word


def _key(w: str) -> str:
    return re.sub(r"[^\w]", "", unicodedata.normalize("NFC", w).lower())


class HypothesisBuffer:
    def __init__(self) -> None:
        self.committed_in_buffer: list[Word] = []
        self.buffer: list[Word] = []          # previous hypothesis tail (unconfirmed)
        self.new: list[Word] = []
        self.last_committed_time = 0.0
        self.last_committed_word: str | None = None

    def insert(self, new: list[Word], offset: float) -> None:
        """Insert a fresh hypothesis (times relative to the window start `offset`)."""
        shifted = [Word(w.start + offset, w.end + offset, w.text, w.prob) for w in new]
        self.new = [w for w in shifted if w.start > self.last_committed_time - 0.1]
        if self.new and abs(self.new[0].start - self.last_committed_time) < 1.0 and self.committed_in_buffer:
            # drop an n-gram at the head of `new` that repeats the tail of what is already committed
            cn, nn = len(self.committed_in_buffer), len(self.new)
            for i in range(1, min(cn, nn, 5) + 1):
                tail = " ".join(_key(w.text) for w in self.committed_in_buffer[-i:])
                head = " ".join(_key(w.text) for w in self.new[:i])
                if tail == head:
                    del self.new[:i]
                    break

    def flush(self) -> list[Word]:
        """Commit the longest common prefix of the previous and the new hypothesis."""
        commit: list[Word] = []
        while self.new and self.buffer:
            if _key(self.new[0].text) != _key(self.buffer[0].text):
                break
            w = self.new.pop(0)
            self.buffer.pop(0)
            commit.append(w)
            self.last_committed_word = w.text
            self.last_committed_time = w.end
        self.buffer = self.new
        self.new = []
        self.committed_in_buffer.extend(commit)
        return commit

    def pop_committed(self, t: float) -> None:
        while self.committed_in_buffer and self.committed_in_buffer[0].end <= t:
            self.committed_in_buffer.pop(0)

    def provisional(self) -> list[Word]:
        return list(self.buffer)

    def force_commit_until(self, t: float) -> list[Word]:
        """Commit provisional words that end before `t` without waiting for agreement (latency bound)."""
        out: list[Word] = []
        while self.buffer and self.buffer[0].end <= t:
            w = self.buffer.pop(0)
            out.append(w)
            self.last_committed_time = w.end
            self.last_committed_word = w.text
        self.committed_in_buffer.extend(out)
        return out

    def take_all(self) -> list[Word]:
        """Force-commit the provisional tail (used at utterance end)."""
        out = self.buffer
        if out:
            self.last_committed_time = out[-1].end
            self.last_committed_word = out[-1].text
        self.committed_in_buffer.extend(out)
        self.buffer = []
        return out
