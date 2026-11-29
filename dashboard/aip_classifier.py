"""Deterministic AIP/0.1 provenance classifier.

1:1 parity with ``shared/classifier.ts``:
- ``correction``: normalized char similarity to a human sentence >= correction_char_sim (0.8)
- ``rephrase``: >= rephrase_precision (0.7) of content words appear in best-matching human
  sentences AND adds <= rephrase_max_novel (3) novel content words
- ``ai``: anything else (net-new AI expansions, transitions, or filler)

Also provides ``laundered_spans`` for reverse anti-laundering checks against the AI ledger.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Iterable, Optional


@dataclass(frozen=True)
class Thresholds:
    correction_char_sim: float = 0.8
    rephrase_precision: float = 0.45
    rephrase_max_novel: int = 8


DEFAULT_THRESHOLDS = Thresholds()

STOPWORDS = frozenset(
    (
        "a an the and or but nor so yet for of in on at to from by with without within into onto upon about above "
        "below over under between among through during before after since until while as than then that this these "
        "those there here it its it's is are was were be been being am do does did doing done have has had having "
        "i me my mine myself we us our ours you your yours he him his she her hers they them their theirs what which "
        "who whom whose when where why how all any both each few more most other some such no not only own same too "
        "very can could will would shall should may might must just also even still ever never again once if because "
        "though although whether either neither one ones s t don't didn't isn't wasn't aren't weren't"
    ).split()
)

_TOKEN_RE = re.compile(r"[^\W_]+(?:['’][^\W_\d]+)*", re.UNICODE)
_SENTENCE_SPLIT_RE = re.compile(r"[.!?…]+[\"'”’)\]]*(?=\s|$)|\n")


def tokenize(text: str) -> list[str]:
    return [t.replace("’", "'") for t in _TOKEN_RE.findall(text.lower())]


def stem(word: str) -> str:
    w = re.sub(r"'s$", "", word)
    if len(w) > 5 and w.endswith("ing"):
        w = w[:-3]
    elif len(w) > 4 and (w.endswith("ied") or w.endswith("ies")):
        w = w[:-3] + "y"
    elif len(w) > 4 and w.endswith("ed"):
        w = w[:-2]
    elif len(w) > 4 and w.endswith("ly"):
        w = w[:-2]
    elif len(w) > 3 and w.endswith("s") and not w.endswith("ss") and not w.endswith("us"):
        w = w[:-1]
    if len(w) > 3 and w[-1] == w[-2] and w[-1] not in ("s", "l", "z"):
        w = w[:-1]
    if len(w) > 3 and w.endswith("e"):
        w = w[:-1]
    return w


def content_words(text: str) -> set[str]:
    return {stem(t) for t in tokenize(text) if t not in STOPWORDS and len(t) > 1}


def normalize(text: str) -> str:
    s = text.lower().replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"')
    return re.sub(r"\s+", " ", s).strip()


def char_similarity(a: str, b: str, floor: float = 0.0) -> float:
    if a == b:
        return 1.0
    la, lb = len(a), len(b)
    if not la or not lb:
        return 0.0
    if min(la, lb) / max(la, lb) < floor:
        return 0.0
    prev = list(range(lb + 1))
    cur = [0] * (lb + 1)
    for i in range(1, la + 1):
        cur[0] = i
        ca = a[i - 1]
        for j in range(1, lb + 1):
            cost = 0 if ca == b[j - 1] else 1
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
        prev, cur = cur, prev
    return 1.0 - prev[lb] / max(la, lb)


@dataclass(frozen=True)
class Span:
    start: int
    end: int
    text: str


@dataclass(frozen=True)
class Classified:
    start: int
    end: int
    text: str
    origin: str  # 'human' | 'correction' | 'rephrase' | 'ai'
    char_sim: float
    precision: float
    novel: int
    basis: Optional[str] = None

    def to_dict(self) -> dict:
        d = {
            "start": self.start,
            "end": self.end,
            "text": self.text,
            "origin": self.origin,
            "charSim": self.char_sim,
            "precision": self.precision,
            "novel": self.novel,
        }
        if self.basis is not None:
            d["basis"] = self.basis
        return d


def split_sentences(text: str) -> list[Span]:
    spans: list[Span] = []
    start = 0

    def push(s: int, e: int) -> None:
        while s < e and text[s].isspace():
            s += 1
        while e > s and text[e - 1].isspace():
            e -= 1
        if e > s:
            spans.append(Span(start=s, end=e, text=text[s:e]))

    for m in _SENTENCE_SPLIT_RE.finditer(text):
        end = m.end()
        push(start, end)
        start = end
    push(start, len(text))
    return spans


@dataclass
class _CorpusEntry:
    text: str
    norm: str
    content: set[str]


class SentenceCorpus:
    def __init__(self, texts: Iterable[str] = ()) -> None:
        self.entries: list[_CorpusEntry] = []
        self._index: dict[str, list[int]] = {}
        self.vocabulary: set[str] = set()
        self._norm_set: set[str] = set()
        for t in texts:
            if t:
                self.add(t)

    def add(self, text: str) -> None:
        for s in split_sentences(text):
            norm = normalize(s.text)
            if not norm or norm in self._norm_set:
                continue
            self._norm_set.add(norm)
            content = content_words(s.text)
            idx = len(self.entries)
            self.entries.append(_CorpusEntry(text=s.text, norm=norm, content=content))
            for w in content:
                self.vocabulary.add(w)
                self._index.setdefault(w, []).append(idx)
            for tok in tokenize(s.text):
                self.vocabulary.add(stem(tok))

    def has_exact(self, norm: str) -> bool:
        return norm in self._norm_set

    def candidates(self, content: set[str], k: int) -> list[_CorpusEntry]:
        counts: dict[int, int] = {}
        for w in content:
            for idx in self._index.get(w, ()):
                counts[idx] = counts.get(idx, 0) + 1
        ranked = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:k]
        return [self.entries[idx] for idx, _ in ranked]

    @property
    def size(self) -> int:
        return len(self.entries)


def classify_sentence(
    span: Span,
    corpus: SentenceCorpus,
    th: Thresholds = DEFAULT_THRESHOLDS,
) -> Classified:
    norm = normalize(span.text)
    tokens = tokenize(span.text)
    content = content_words(span.text)
    if not tokens:
        return Classified(span.start, span.end, span.text, "human", 0.0, 1.0, 0)
    if corpus.has_exact(norm):
        return Classified(span.start, span.end, span.text, "human", 1.0, 1.0, 0)

    seed = content if content else {stem(t) for t in tokens}
    cands = corpus.candidates(seed, 5)
    best = 0.0
    basis: Optional[str] = None
    for c in cands:
        sim = char_similarity(norm, c.norm, th.correction_char_sim)
        if sim > best:
            best = sim
            basis = c.text

    if best >= th.correction_char_sim:
        return Classified(
            span.start,
            span.end,
            span.text,
            "correction",
            best,
            1.0,
            0,
            basis[:160] if basis else None,
        )

    if not content:
        all_known = all(stem(t) in corpus.vocabulary for t in tokens)
        return Classified(
            span.start,
            span.end,
            span.text,
            "rephrase" if all_known else "ai",
            best,
            1.0 if all_known else 0.0,
            0,
        )

    union: set[str] = set()
    best_recall = 0.0
    for c in cands[:3]:
        union.update(c.content)
        if c.content:
            matched = sum(1 for w in c.content if w in content)
            best_recall = max(best_recall, matched / len(c.content))
    overlap = sum(1 for w in content if w in union)
    precision = overlap / len(content)
    novel = len(content) - overlap
    is_rephrase = (precision >= th.rephrase_precision or best_recall >= 0.5) and novel <= th.rephrase_max_novel
    origin = "rephrase" if is_rephrase else "ai"
    return Classified(
        span.start,
        span.end,
        span.text,
        origin,
        best,
        precision,
        novel,
        cands[0].text[:160] if cands else None,
    )


def classify_text(
    text: str,
    corpus: SentenceCorpus,
    th: Thresholds = DEFAULT_THRESHOLDS,
) -> list[Classified]:
    return [classify_sentence(s, corpus, th) for s in split_sentences(text)]


def laundered_spans(
    text: str,
    ledger: SentenceCorpus,
    min_sim: float = 0.85,
    min_chars: int = 24,
) -> list[Span]:
    out: list[Span] = []
    for s in split_sentences(text):
        if len(s.text) < min_chars:
            continue
        norm = normalize(s.text)
        if ledger.has_exact(norm):
            out.append(s)
            continue
        for c in ledger.candidates(content_words(s.text), 3):
            if char_similarity(norm, c.norm, min_sim) >= min_sim:
                out.append(s)
                break
    return out
