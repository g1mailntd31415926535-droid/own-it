"""Fast unit tests (no models): LocalAgreement, transcript manager, translation routing, storage, term protection."""
import time

import numpy as np

from speech_engine.asr.base import Word
from speech_engine.streaming.local_agreement import HypothesisBuffer
from speech_engine.streaming.transcriber import StepUpdate
from speech_engine.streaming.transcript_manager import ArrivalClock, TranscriptManager
from speech_engine.storage import TranscriptStore
from speech_engine.translation.service import resolve_direction
from speech_engine.translation.translators import DEFAULT_GLOSSARY, protect_terms, restore_terms


def W(t, s, e):
    return Word(s, e, " " + t)


def test_local_agreement_commits_only_agreed_prefix():
    h = HypothesisBuffer()
    h.insert([W("hello", 0, .4), W("word", .5, .8)], 0)
    assert h.flush() == []                    # first hypothesis: nothing to agree with
    h.insert([W("hello", 0, .4), W("world", .5, .9), W("how", 1, 1.2)], 0)
    c = h.flush()
    assert [w.text.strip() for w in c] == ["hello"]
    assert [w.text.strip() for w in h.provisional()] == ["world", "how"]
    h.insert([W("hello", 0, .4), W("world", .5, .9), W("how", 1, 1.2), W("are", 1.3, 1.5)], 0)
    c = h.flush()
    assert [w.text.strip() for w in c] == ["world", "how"]


def test_local_agreement_removes_repeated_ngram_after_trim():
    h = HypothesisBuffer()
    for _ in range(2):
        h.insert([W("one", 0, .3), W("two", .4, .6), W("three", .7, .9)], 0)
        h.flush()
    assert len(h.committed_in_buffer) == 3
    # window trimmed at 0.6 -> new hypothesis repeats "two three" with shifted times
    h.insert([W("two", 0.0, 0.1), W("three", 0.15, 0.3), W("four", 0.4, 0.6)], 0.62)
    assert [w.text.strip() for w in h.new] == ["three", "four"] or [w.text.strip() for w in h.new] == ["four"]


def test_force_commit_bounds_latency():
    h = HypothesisBuffer()
    h.insert([W("a", 0, .5), W("b", 1, 1.5), W("c", 5, 5.5)], 0)
    h.flush()
    out = h.force_commit_until(2.0)
    assert [w.text.strip() for w in out] == ["a", "b"]
    assert [w.text.strip() for w in h.provisional()] == ["c"]
    assert h.last_committed_time == 1.5


def test_repetition_loop_removed_but_normal_text_kept():
    from speech_engine.asr.base import remove_repetition_loops
    loop = [W("Học", 0, .2)] + [W("tâm", .2 + i * .1, .3 + i * .1) for i in range(30)]
    out, removed = remove_repetition_loops(loop)
    assert [w.text.strip() for w in out] == ["Học", "tâm"] and removed == 29
    normal = [W(t, i, i + .5) for i, t in enumerate("rất rất tốt , cảm ơn".split())]
    assert remove_repetition_loops(normal)[1] == 0
    bigram = [W(t, i, i + .5) for i, t in enumerate(("thank you " * 6).split())]
    assert [w.text.strip() for w in remove_repetition_loops(bigram)[0]] == ["thank", "you"]


def test_silence_hallucinations_dropped_but_real_speech_kept():
    from speech_engine.streaming.transcriber import is_probable_hallucination as h
    assert h("Thank you.", 0.3) and h("Bye.", 0.0) and h("Cảm ơn các bạn đã theo dõi", 0.5) and h("Hãy subscribe cho kênh", 0.4)
    assert not h("Thank you.", 2.0)                  # clearly spoken
    assert not h("Thank you for the question about gradients.", 0.5)  # not a bare hallucination phrase
    assert not h("Gradient descent", 0.2)


def test_term_prompt_only_for_vietnamese():
    from speech_engine.config import StreamingConfig
    from speech_engine.streaming.transcriber import build_prompt
    cfg = StreamingConfig()
    assert build_prompt("xin chào", "vi", cfg) == "xin chào"          # opt-in, off by default
    cfg.term_hint = True
    assert build_prompt("xin chào", "vi", cfg).startswith("AI, machine learning")
    assert build_prompt("hello there", "en", cfg) == "hello there"
    assert build_prompt("", "en", cfg) is None


def test_language_switch_applies_on_next_step_and_keeps_text():
    from speech_engine.config import StreamingConfig
    from speech_engine.streaming.transcriber import StreamingTranscriber

    class Dummy:  # no model needed: step() with no audio never decodes
        pass

    t = StreamingTranscriber(Dummy(), StreamingConfig(), language="auto")
    t.committed_text = "đã chốt"
    t.hyp.buffer = [W("old", 0, .5)]
    t.request_language("vi")
    assert t.language_mode == "auto"          # not applied until the worker's next step
    t.step()
    assert t.language_mode == "vi" and t.utt_language == "vi"
    assert t.hyp.buffer == [] and t.committed_text == "đã chốt"
    t.request_language("xx")                  # invalid values are ignored
    t.step()
    assert t.language_mode == "vi"


def test_local_agreement_is_case_and_punctuation_insensitive():
    h = HypothesisBuffer()
    h.insert([W("Hello", 0, .4)], 0)
    h.flush()
    h.insert([W("hello,", 0, .4), W("there", .5, .7)], 0)
    assert [w.text.strip() for w in h.flush()] == ["hello,"]


def test_transcript_manager_segments_order_and_latency():
    clock = ArrivalClock()
    t0 = time.time()
    for i in range(50):
        clock.add(0.1, t0 + i * 0.1)
    m = TranscriptManager(clock)
    up = StepUpdate(committed=[W("Hello", 0.1, 0.4), W("world.", 0.5, 0.9)], provisional=[W("Next", 1.0, 1.2)], language="en")
    closed = m.apply(up, now=t0 + 2.0)
    assert len(closed) == 1 and closed[0].text == "Hello world."
    assert 0.9 <= closed[0].final_latency_s <= 1.3
    assert m.open_text() == ("", "Next")
    up2 = StepUpdate(committed=[W("Next", 1.0, 1.2), W("one", 1.3, 1.5)], provisional=[], utterance_closed=True, language="en")
    closed = m.apply(up2, now=t0 + 3.0)
    assert [s.id for s in m.segments] == [0, 1]
    assert m.segments[1].text == "Next one"


def test_two_pass_manager_replaces_draft_in_order():
    m = TranscriptManager(ArrivalClock(), two_pass=True)
    now = time.time()
    assert m.apply(StepUpdate(committed=[W("drafty", 0, .4)], provisional=[W("txt", .5, .8)], language="vi"), now) == []
    m.apply(StepUpdate(committed=[W("txt", .5, .8)], utterance_closed=True, language="vi"), now)
    assert m.pending_text() == "drafty txt" and m.segments == []
    m.apply(StepUpdate(committed=[W("second", 2, 2.4)], utterance_closed=True, language="en"), now)
    segs = m.finalize_utterance(0, [W("Đúng", 0, .4), W("rồi.", .5, .8)], "vi", now)
    assert [s.text for s in segs] == ["Đúng rồi."] and segs[0].source == "final"
    assert m.pending_text() == "second"
    segs = m.finalize_utterance(1, [W("second", 2, 2.4)], "en", now, source="draft")
    assert segs[0].source == "draft" and [s.id for s in m.segments] == [0, 1]
    assert m.pending_text() == ""


def test_transcript_manager_drops_echoed_sentence():
    m = TranscriptManager(ArrivalClock())
    m.apply(StepUpdate(committed=[W("Same", 0, .3), W("thing.", .4, .7)]), now=time.time())
    m.apply(StepUpdate(committed=[W("Same", 1, 1.3), W("thing.", 1.4, 1.7)]), now=time.time())
    assert len(m.segments) == 1 and m.duplicates_dropped == 1


def test_translation_direction_routing():
    assert resolve_direction("auto", "en") == ("en", "vi")
    assert resolve_direction("auto", "vi") == ("vi", "en")
    assert resolve_direction("auto", None) is None
    assert resolve_direction("en-vi", "vi") is None
    assert resolve_direction("vi-en", "vi") == ("vi", "en")
    assert resolve_direction("off", "en") is None


def test_term_protection_roundtrip():
    s = "We fine-tune the large language model on the GPU."
    masked, mp = protect_terms(s, DEFAULT_GLOSSARY)
    assert "large language model" not in masked and "GPU" not in masked
    assert restore_terms(masked, mp) == s


def test_store_never_writes_audio(tmp_path):
    st = TranscriptStore(tmp_path)
    st.append("abc", {"kind": "segment", "id": 0, "text": "Xin chào", "start": 0, "end": 1, "language": "vi"})
    st.append("abc", {"kind": "translation", "id": 0, "text": "Hello", "src": "vi", "tgt": "en"})
    txt = st.export_txt("abc")
    assert "Xin chào" in txt and "Hello" in txt
    assert {p.suffix for p in tmp_path.iterdir()} == {".jsonl"}


def test_resampler_48k_to_16k_preserves_tone_and_length():
    from speech_engine.audio import Resampler
    r = Resampler(48000)
    t = np.arange(48000 * 2) / 48000
    x = np.sin(2 * np.pi * 440 * t).astype(np.float32)
    out = np.concatenate([r(x[i:i + 4800]) for i in range(0, len(x), 4800)])
    assert abs(len(out) - 32000) < 20
    spec = np.abs(np.fft.rfft(out[:16000]))
    assert abs(int(np.argmax(spec)) - 440) <= 2


def test_audio_hub_fanout():
    from speech_engine.audio import AudioHub
    hub, a, b = AudioHub(), [], []
    hub.subscribe(a.append)
    unsub = hub.subscribe(b.append)
    hub.publish(np.zeros(10))
    unsub()
    hub.publish(np.zeros(10))
    assert len(a) == 2 and len(b) == 1


def test_arrival_clock_bounded():
    c = ArrivalClock(keep_s=10)
    for i in range(10000):
        c.add(0.1, float(i))
    assert len(c.t) <= 102
