"""Model-free keyword candidates (works with no LLM at all). Heuristics, clearly labelled as such in the UI:

- English: frequent 1-3 word phrases without stopwords; acronyms, CamelCase, hyphenated and digit-bearing terms.
- Vietnamese text: embedded English technical words, detected because Vietnamese syllables can only end in a vowel or
  c/ch/m/n/ng/nh/p/t and never contain f/j/w/z; plus acronyms.
"""
from __future__ import annotations

import re
from collections import Counter

EN_STOP = set("""a an the and or but if then else of to in on at by for with from as is are was were be been being
this that these those it its it's i you he she we they me him her us them my your our their what which who whom
when where why how not no yes do does did done have has had having can could will would shall should may might must
so very just also about into over under than too more most some any each other such only own same both all few
every many much lets let's uses use used encode encodes learn learns means makes takes gives shows helps works
runs needs called call calls build builds compute computes
there here up down out off again further once one two three like really thing things okay ok well going get got
actually basically kind sort lot lots way make makes made let say said know think see go yeah right now new use used
using we're you're i'm don't can't isn't that's there's they're""".split())
VI_STOP = set("""và là của có cho các những một được trong với này đó khi thì mà như để từ không đã sẽ đang rất cũng
về ra vào lại nên nếu vì do bởi tại theo người chúng ta tôi bạn họ nó anh chị em ở trên dưới hay hoặc nhưng còn
thế nào gì đây đấy vậy rồi nữa lắm quá hơn nhất mỗi mọi cái việc điều""".split())
_VI_FINAL_OK = re.compile(r"(?:[aeiouy]|c|ch|m|n|ng|nh|p|t)$")
_TOKEN = re.compile(r"[A-Za-zÀ-ỹ0-9][A-Za-zÀ-ỹ0-9\-\+\.]*[A-Za-zÀ-ỹ0-9\+]|[A-Za-z]")


def _is_ascii_word(w: str) -> bool:
    return bool(re.fullmatch(r"[A-Za-z][A-Za-z0-9\-\+\.]*", w))


# A single Vietnamese syllable written without diacritics: onset? + vowel cluster + final?
_VI_SYLLABLE = re.compile(r"(?:ngh|ng|nh|ch|gh|gi|kh|ph|qu|th|tr|[bcdghklmnprstvx])?"
                          r"(?:[aeiouy]{1,3})(?:ng|nh|ch|[cmnpt])?")


def _looks_english(w: str) -> bool:
    """ASCII word that cannot be one Vietnamese syllable (e.g. machine, learning, token, data)."""
    lw = w.lower()
    if len(lw) < 3 or not _is_ascii_word(w):
        return False
    return not _VI_SYLLABLE.fullmatch(lw)


def _special(w: str) -> bool:
    return bool(re.fullmatch(r"[A-Z]{2,6}s?", w) or re.search(r"[a-z][A-Z]", w) or "-" in w.strip("-")
                or (re.search(r"\d", w) and re.search(r"[A-Za-z]", w)))


# Single-word concepts (Entropy, Backpropagation, Cryptography, Epistemology, Recursion) are valid; "end" or "far" are
# not. Without a frequency lexicon the offline fallback uses morphology + length + repetition as contextual signals.
_TECH_SUFFIX = re.compile(r"(ology|ography|ometry|onomy|tropy|ithm|ization|isation|ism|ics|osis|ase|tion|sion|ency|ance)$")
_COMMON_LONG = {
    "information", "important", "different", "something", "everything", "everyone", "question", "questions",
    "situation", "position", "condition", "attention", "education", "relation", "solution", "decision", "mission",
    "discussion", "television", "version", "session", "occasion", "generation", "population", "conversation",
    "probably", "actually", "basically", "especially", "difference", "experience", "importance", "performance",
    "instance", "distance", "balance", "chance", "agency", "emergency", "frequency", "politics", "physics",
    "mathematics", "statistics", "economics", "tourism", "release", "database", "purchase", "increase", "decrease",
    "explanation", "presentation", "application", "applications", "organization", "organisation", "description",
    "direction", "section", "function", "intention", "operation", "production", "selection", "collection",
    "connection", "protection", "definition", "tradition", "competition", "expression", "impression",
}


def _single_word_concept(w: str, occurrences: int) -> bool:
    lw = w.lower()
    if len(lw) < 7 or lw in _COMMON_LONG or lw in EN_STOP or lw in _generic():
        return False
    if _TECH_SUFFIX.search(lw) and (len(lw) >= 9 or occurrences >= 2 or lw.endswith(("ology", "ography", "tropy", "ithm"))):
        return True
    return len(lw) >= 12 or (len(lw) >= 9 and occurrences >= 2)


def extract(segments: list[dict], limit: int = 12, exclude: list[str] | None = None) -> list[dict]:
    excl = {e.lower() for e in (exclude or [])}
    counts: Counter = Counter()
    occ: Counter = Counter()
    embedded: set[str] = set()        # English terms found inside Vietnamese speech (strong signal)
    first_seen: dict[str, tuple[int, str]] = {}
    for s in segments:
        text = s["text"]
        vi = s.get("language") == "vi"
        toks = _TOKEN.findall(text)
        cands: list[str] = []
        if vi:
            for sent in re.split(r"[.!?;:,]+", text):
                run: list[str] = []
                for t in _TOKEN.findall(sent) + [""]:
                    if t and (_looks_english(t) or _special(t)) and t.lower() not in EN_STOP:
                        run.append(t)
                    else:
                        if run:
                            cands.append(" ".join(run[:3]))
                            embedded.add(" ".join(run[:3]).lower())
                        run = []
        else:
            for sent in re.split(r"[.!?;:,]+", text):   # never build phrases across punctuation
                st = _TOKEN.findall(sent)
                low = [t.lower() for t in st]
                for n in (1, 2, 3):
                    for i in range(len(st) - n + 1):
                        gram = low[i:i + n]
                        if any(g in EN_STOP for g in gram):
                            continue
                        if n == 1 and not (_special(st[i]) or len(st[i]) >= 7):   # short lone words never qualify
                            continue
                        cands.append(" ".join(st[i:i + n]))
        for c in cands:
            k = c.lower()
            if k in excl or k in VI_STOP or all(w in _generic() for w in k.split()):
                continue
            w = 3 if _special(c) else 1
            counts[k] += w * (1 + 0.5 * (len(c.split()) - 1))
            occ[k] += 1
            first_seen.setdefault(k, (s["id"], c))
    # keep phrases that actually repeat, or carry a technical signal (acronym, hyphenated, CamelCase, English-in-VI)
    def concept_like(k: str) -> bool:
        words = k.split()
        if _special(first_seen[k][1]):
            return True                      # acronyms, hyphenated / CamelCase / digit-bearing technical tokens
        if len(words) < 2:                   # "end", "far" never; "Backpropagation", "Entropy" can be
            return _single_word_concept(words[0], occ[k])
        return not any(w in _generic() for w in words) and max(len(w) for w in words) >= 5
    raw = {k: v for k, v in counts.items() if concept_like(k) and (occ[k] >= 2 or _special(first_seen[k][1]) or k in embedded
                                                              or len(k.split()) == 1)}   # single words: already gated
    ranked = sorted(raw.items(), key=lambda kv: (-kv[1], len(kv[0])))
    out = []
    for k, score in ranked:
        kw = k.split()
        if any(k != o["keyword"].lower() and (k in o["keyword"].lower() or o["keyword"].lower() in k)
               and len(kw) > len(o["keyword"].split()) for o in out):
            continue   # longer variant of an already chosen, equally strong phrase
        sid, orig = first_seen[k]
        ctx = next(x["text"] for x in segments if x["id"] == sid)
        out.append({"keyword": orig, "segment_id": sid, "context_quote": ctx[:220], "score": round(score, 1),
                    "explanation": "", "category": "Detected term", "source": "local"})
        if len(out) >= limit:
            break
    # keep one form per concept: drop a phrase contained (word-wise) in another kept phrase
    kws = [o["keyword"].lower() for o in out]
    def inside(a: str, b: str) -> bool:
        return a != b and f" {a} " in f" {b} "
    return [o for o, k in zip(out, kws) if not any(inside(k, other) for other in kws)
            or any(inside(other, k) for other in kws) and False]


def _generic():
    from .tasks import GENERIC
    return GENERIC
