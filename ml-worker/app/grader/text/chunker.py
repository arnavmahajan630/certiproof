"""Split a short answer into at most four embedding chunks."""

from __future__ import annotations

import re

_SENTENCE_RE = re.compile(r"(?<=[.!?])\s+|\n+")
MAX_CHUNKS = 4
TARGET_WORDS = 40


def _split_words(text: str, max_parts: int) -> list[str]:
    words = text.split()
    if not words:
        return []
    if len(words) <= TARGET_WORDS or max_parts <= 1:
        return [" ".join(words)]
    size = max(1, (len(words) + max_parts - 1) // max_parts)
    return [" ".join(words[i : i + size]) for i in range(0, len(words), size)][:max_parts]


def chunk_text(text: str, max_chunks: int = MAX_CHUNKS) -> list[str]:
    cleaned = (text or "").strip()
    if not cleaned:
        return [""]

    sentences = [s.strip() for s in _SENTENCE_RE.split(cleaned) if s.strip()]
    if not sentences:
        return [cleaned]

    if len(sentences) <= max_chunks:
        packed: list[str] = []
        for idx, sent in enumerate(sentences):
            leftover = len(sentences) - idx - 1
            if len(sent.split()) > TARGET_WORDS * 2 and len(packed) < max_chunks:
                remaining = max_chunks - len(packed) - leftover
                packed.extend(_split_words(sent, max(1, remaining)))
            else:
                packed.append(sent)
        return packed[:max_chunks]

    # More sentences than slots: pack consecutive sentences.
    group = max(1, (len(sentences) + max_chunks - 1) // max_chunks)
    packed = []
    for i in range(0, len(sentences), group):
        packed.append(" ".join(sentences[i : i + group]))
        if len(packed) == max_chunks:
            break
    if packed and i + group < len(sentences):
        packed[-1] = packed[-1] + " " + " ".join(sentences[i + group :])
    return packed[:max_chunks]
