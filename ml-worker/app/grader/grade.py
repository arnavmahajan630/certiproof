"""End-to-end local grading: normalize → embed → five-criterion decisions."""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from pathlib import Path

import numpy as np
import torch

from app.grader.ml.criterion_scorer import (
    DEFAULT_HEAD,
    N_CRITERIA,
    CriterionScorer,
    HeadParams,
    pack_inputs,
    to_torch,
)
from app.grader.ml.embedder import Embedder, l2_normalize
from app.grader.paths import DEFAULT_HEAD_PATH, QUESTIONS_PATH
from app.grader.text.chunker import chunk_text
from app.grader.text.normalizer import NormalizationResult, normalize_answer


@dataclass
class CriterionDecision:
    index: int
    expectation: str
    earned: bool
    support_similarity: float
    contradiction_similarity: float
    reference_similarity: float
    misconception_anchor: str | None = None


@dataclass
class GradeResult:
    score: int
    decisions: list[CriterionDecision]
    raw_text: str
    normalized_text: str
    edits: list[dict] = field(default_factory=list)
    missing: list[str] = field(default_factory=list)
    packed_inputs: dict[str, list] | None = None

    def to_public_dict(self) -> dict:
        payload = asdict(self)
        payload.pop("packed_inputs", None)
        return payload


def load_questions(path: Path | None = None) -> list[dict]:
    with open(path or QUESTIONS_PATH, encoding="utf-8") as handle:
        data = json.load(handle)
    return data["questions"]


def load_head(path: Path | None = None) -> HeadParams:
    candidate = path or DEFAULT_HEAD_PATH
    if candidate.exists():
        with open(candidate, encoding="utf-8") as handle:
            return HeadParams.from_dict(json.load(handle))
    return HeadParams.from_dict(DEFAULT_HEAD)


def _rubric_vocab(criteria: list[str], reference: str, anchors: list[str]) -> list[str]:
    blob = " ".join([reference, *criteria, *anchors])
    return [tok for tok in blob.replace("/", " ").split() if tok.isalpha()]


class Grader:
    def __init__(self, embedder: Embedder | None = None, head: HeadParams | None = None) -> None:
        self.embedder = embedder or Embedder()
        self.head = head or load_head()
        self.scorer = CriterionScorer(
            weight=self.head.weight.tolist(), bias=self.head.bias
        )
        self.scorer.eval()

    def grade(
        self,
        answer: str,
        criteria: list[str],
        reference: str = "",
        misconception_anchors: list[str | None] | None = None,
        extra_protected: list[str] | None = None,
    ) -> GradeResult:
        if len(criteria) != N_CRITERIA:
            raise ValueError(f"Exactly {N_CRITERIA} rubric expectations are required.")

        anchors = list(misconception_anchors or [None] * N_CRITERIA)
        if len(anchors) != N_CRITERIA:
            raise ValueError(f"Provide {N_CRITERIA} misconception anchors (use empty for none).")

        anchor_texts = [a or "" for a in anchors]
        vocab_words = _rubric_vocab(criteria, reference, anchor_texts)
        norm: NormalizationResult = normalize_answer(
            answer, extra_vocab=vocab_words, extra_protected=extra_protected
        )

        raw_chunks = chunk_text(norm.raw_text)
        norm_chunks = chunk_text(norm.normalized_text)
        n_chunks = min(max(len(raw_chunks), len(norm_chunks), 1), 4)
        while len(raw_chunks) < n_chunks:
            raw_chunks.append(raw_chunks[-1] if raw_chunks else "")
        while len(norm_chunks) < n_chunks:
            norm_chunks.append(norm_chunks[-1] if norm_chunks else "")
        raw_chunks = raw_chunks[:n_chunks]
        norm_chunks = norm_chunks[:n_chunks]

        chunk_emb = self.embedder.dual_view(raw_chunks, norm_chunks)
        ref_text = reference.strip() or " ".join(criteria)
        ref_emb = l2_normalize(
            self.embedder.dual_view([ref_text], [ref_text])
        )[0]
        crit_emb = self.embedder.encode(criteria)

        contra_texts = [a if a.strip() else " " for a in anchor_texts]
        contra_emb = self.embedder.encode(contra_texts)
        contra_mask = np.array(
            [1.0 if (a and a.strip()) else 0.0 for a in anchor_texts], dtype=np.float32
        )

        packed = pack_inputs(chunk_emb, ref_emb, crit_emb, contra_emb, contra_mask)
        with torch.no_grad():
            earned_t, score_t, features_t = self.scorer(**to_torch(packed))
        earned = earned_t.squeeze(0).cpu().numpy()
        score = int(round(float(score_t.squeeze().cpu().item())))
        features = features_t.squeeze(0).cpu().numpy()

        decisions: list[CriterionDecision] = []
        for i in range(N_CRITERIA):
            decisions.append(
                CriterionDecision(
                    index=i + 1,
                    expectation=criteria[i],
                    earned=bool(earned[i] > 0.5),
                    support_similarity=float(features[i, 0]),
                    contradiction_similarity=float(features[i, 1]),
                    reference_similarity=float(features[i, 2]),
                    misconception_anchor=anchors[i] or None,
                )
            )
        missing = [d.expectation for d in decisions if not d.earned]
        return GradeResult(
            score=score,
            decisions=decisions,
            raw_text=norm.raw_text,
            normalized_text=norm.normalized_text,
            edits=[
                {"original": e.original, "replacement": e.replacement, "reason": e.reason}
                for e in norm.edits
            ],
            missing=missing,
            packed_inputs={k: v.tolist() for k, v in packed.items()},
        )
