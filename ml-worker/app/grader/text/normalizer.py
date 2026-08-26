"""Conservative character-aware typo normalization for short science answers.

Rules (MVP):
- Only rewrite tokens of length >= 5.
- Never rewrite 3–4 letter words, numbers, units, formulae, or protected terms.
- Allowed edits: one insertion, one deletion, adjacent-key substitution, or
  adjacent transposition.
- Apply a rewrite only when exactly one vocabulary word matches.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from app.grader.text.vocab import is_protected_token, merge_vocab

TOKEN_RE = re.compile(r"[A-Za-z]+|\d+(?:\.\d+)?|[^\sA-Za-z0-9]+|\s+")

# QWERTY neighbors for lowercase letters.
_ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"]
ADJACENT: dict[str, set[str]] = {chr(c): set() for c in range(ord("a"), ord("z") + 1)}
for row in _ROWS:
    for i, ch in enumerate(row):
        if i > 0:
            ADJACENT[ch].add(row[i - 1])
        if i + 1 < len(row):
            ADJACENT[ch].add(row[i + 1])
for r, row in enumerate(_ROWS):
    for i, ch in enumerate(row):
        for dr in (-1, 1):
            nr = r + dr
            if 0 <= nr < len(_ROWS):
                nrow = _ROWS[nr]
                for j in (i - 1, i, i + 1):
                    if 0 <= j < len(nrow):
                        ADJACENT[ch].add(nrow[j])


@dataclass
class Edit:
    original: str
    replacement: str
    reason: str


@dataclass
class NormalizationResult:
    raw_text: str
    normalized_text: str
    edits: list[Edit] = field(default_factory=list)


def _preserve_case(source: str, replacement: str) -> str:
    if source.isupper():
        return replacement.upper()
    if source[:1].isupper():
        return replacement[:1].upper() + replacement[1:]
    return replacement


def _one_edit_matches(token: str, vocab: set[str]) -> list[str]:
    """Return vocabulary words reachable by exactly one allowed edit."""
    t = token.lower()
    hits: set[str] = set()
    n = len(t)

    # Deletion
    for i in range(n):
        cand = t[:i] + t[i + 1 :]
        if cand in vocab:
            hits.add(cand)

    # Insertion of a-z
    for i in range(n + 1):
        for ch in "abcdefghijklmnopqrstuvwxyz":
            cand = t[:i] + ch + t[i:]
            if cand in vocab:
                hits.add(cand)

    # Adjacent-key substitution
    for i, ch in enumerate(t):
        for nb in ADJACENT.get(ch, ()):
            cand = t[:i] + nb + t[i + 1 :]
            if cand in vocab:
                hits.add(cand)

    # Adjacent transposition
    chars = list(t)
    for i in range(n - 1):
        chars[i], chars[i + 1] = chars[i + 1], chars[i]
        cand = "".join(chars)
        if cand in vocab:
            hits.add(cand)
        chars[i], chars[i + 1] = chars[i + 1], chars[i]

    return sorted(hits)


def normalize_answer(
    text: str,
    extra_vocab: list[str] | None = None,
    extra_protected: list[str] | None = None,
) -> NormalizationResult:
    vocab = merge_vocab(extra_vocab)
    protected = {p.lower() for p in (extra_protected or [])}
    edits: list[Edit] = []
    parts: list[str] = []

    for token in TOKEN_RE.findall(text):
        if not token.isalpha():
            parts.append(token)
            continue
        if len(token) < 5:
            parts.append(token)
            continue
        if is_protected_token(token, protected):
            parts.append(token)
            continue
        lower = token.lower()
        if lower in vocab:
            parts.append(token)
            continue
        matches = _one_edit_matches(lower, vocab)
        # Do not "correct" a misspelling into the same token; skip if already vocab.
        matches = [m for m in matches if m != lower]
        if len(matches) == 1:
            replacement = _preserve_case(token, matches[0])
            edits.append(
                Edit(original=token, replacement=replacement, reason="unique_one_edit")
            )
            parts.append(replacement)
        else:
            parts.append(token)

    normalized = "".join(parts)
    normalized = re.sub(r"[ \t]+", " ", normalized)
    normalized = re.sub(r" *\n *", "\n", normalized).strip()
    return NormalizationResult(raw_text=text, normalized_text=normalized, edits=edits)
