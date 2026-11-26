"""Persists ONLY finalized text (segments, translations, metadata). Raw audio is never written to disk."""
from __future__ import annotations

import json
import re
import threading
import time
from pathlib import Path

from ..config import TRANSCRIPTS_DIR


def _safe_id(session_id: str) -> str:
    return re.sub(r"[^A-Za-z0-9_-]", "", session_id)[:64] or "session"


class TranscriptStore:
    def __init__(self, root: Path = TRANSCRIPTS_DIR):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def path(self, session_id: str) -> Path:
        return self.root / f"{_safe_id(session_id)}.jsonl"

    def append(self, session_id: str, record: dict) -> None:
        record = {"ts": time.time(), **record}
        with self._lock, open(self.path(session_id), "a", encoding="utf-8") as f:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")

    def load(self, session_id: str) -> list[dict]:
        p = self.path(session_id)
        if not p.exists():
            return []
        return [json.loads(l) for l in p.read_text(encoding="utf-8").splitlines() if l.strip()]

    def export_txt(self, session_id: str, include_translation: bool = True) -> str:
        """Plain-text export: one finalized segment per line with [mm:ss] timestamps."""
        segs: dict[int, dict] = {}
        trans: dict[int, str] = {}
        meta = {}
        for r in self.load(session_id):
            if r.get("kind") == "segment":
                segs[r["id"]] = r
            elif r.get("kind") == "translation":
                trans[r["id"]] = r["text"]
            elif r.get("kind") == "meta":
                meta.update(r)
        lines = [f"# Transcript {session_id}"]
        if meta.get("config"):
            a = meta["config"].get("asr", {})
            lines.append(f"# ASR: {a.get('engine')} {a.get('model')}  language: {meta['config'].get('language')}")
        lines.append("")
        for i in sorted(segs):
            s = segs[i]
            m, sec = divmod(int(s["start"]), 60)
            lines.append(f"[{m:02d}:{sec:02d}] ({s.get('language') or '?'}) {s['text']}")
            if include_translation and i in trans:
                lines.append(f"        -> {trans[i]}")
        return "\n".join(lines) + "\n"

    def list_sessions(self) -> list[str]:
        return sorted(p.stem for p in self.root.glob("*.jsonl"))
