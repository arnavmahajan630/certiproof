"""Proof-friendly five-criterion rubric coverage head.

The graph only uses dot products, masked max, a shared linear layer, a
threshold, and a sum. Embeddings are assumed L2-normalized, so cosine
similarity is a dot product. This module is the only piece intended for EZKL.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import torch
import torch.nn as nn

N_CHUNKS = 4
N_CRITERIA = 5
EMBED_DIM = 384

# support, contradiction, reference, contradiction_mask
DEFAULT_HEAD = {
    "weight": [1.0, -0.6, 0.1, 0.0],
    "bias": -0.48,
}


@dataclass
class HeadParams:
    weight: np.ndarray
    bias: float

    @classmethod
    def from_dict(cls, data: dict | None) -> "HeadParams":
        payload = data or DEFAULT_HEAD
        weight = np.asarray(payload["weight"], dtype=np.float32)
        return cls(weight=weight, bias=float(payload["bias"]))


class CriterionScorer(nn.Module):
    """Static-shape ONNX graph: five earned bits plus their integer sum."""

    def __init__(self, weight: list[float] | None = None, bias: float | None = None) -> None:
        super().__init__()
        w = weight if weight is not None else DEFAULT_HEAD["weight"]
        b = bias if bias is not None else DEFAULT_HEAD["bias"]
        self.weight = nn.Parameter(torch.tensor(w, dtype=torch.float32), requires_grad=False)
        self.bias = nn.Parameter(torch.tensor([b], dtype=torch.float32), requires_grad=False)

    def forward(
        self,
        answer_chunks: torch.Tensor,  # (1, 4, 384)
        reference: torch.Tensor,  # (1, 384)
        criteria: torch.Tensor,  # (1, 5, 384)
        contradictions: torch.Tensor,  # (1, 5, 384)
        contradiction_mask: torch.Tensor,  # (1, 5)
        chunk_mask: torch.Tensor,  # (1, 4)
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        masked_fill = -1.0
        chunk_t = chunk_mask.unsqueeze(1)  # (1, 1, 4)

        support = torch.matmul(criteria, answer_chunks.transpose(-1, -2))  # (1, 5, 4)
        support = support * chunk_t + (1.0 - chunk_t) * masked_fill
        max_support = torch.amax(support, dim=-1)  # (1, 5)

        contra = torch.matmul(contradictions, answer_chunks.transpose(-1, -2))
        contra = contra * chunk_t + (1.0 - chunk_t) * masked_fill
        max_contra = torch.amax(contra, dim=-1) * contradiction_mask

        ref_sims = torch.matmul(answer_chunks, reference.unsqueeze(-1)).squeeze(-1)
        ref_sims = ref_sims * chunk_mask + (1.0 - chunk_mask) * masked_fill
        max_ref = torch.amax(ref_sims, dim=-1, keepdim=True).repeat(1, N_CRITERIA)

        features = torch.stack(
            [max_support, max_contra, max_ref, contradiction_mask], dim=-1
        )  # (1, 5, 4)
        logits = (features * self.weight).sum(dim=-1) + self.bias
        earned = (logits > 0.0).to(dtype=logits.dtype)
        score = earned.sum(dim=-1, keepdim=True)
        return earned, score, features


def pack_inputs(
    chunk_embeddings: np.ndarray,
    reference: np.ndarray,
    criterion_embeddings: np.ndarray,
    contradiction_embeddings: np.ndarray,
    contradiction_mask: np.ndarray,
) -> dict[str, np.ndarray]:
    """Pad to static shapes expected by the ONNX / EZKL graph."""
    chunks = np.zeros((N_CHUNKS, EMBED_DIM), dtype=np.float32)
    chunk_mask = np.zeros((N_CHUNKS,), dtype=np.float32)
    n = min(len(chunk_embeddings), N_CHUNKS)
    if n:
        chunks[:n] = chunk_embeddings[:n]
        chunk_mask[:n] = 1.0
    else:
        chunks[0] = 0.0
        chunk_mask[0] = 1.0

    criteria = np.zeros((N_CRITERIA, EMBED_DIM), dtype=np.float32)
    contradictions = np.zeros((N_CRITERIA, EMBED_DIM), dtype=np.float32)
    cmask = np.zeros((N_CRITERIA,), dtype=np.float32)
    k = min(len(criterion_embeddings), N_CRITERIA)
    criteria[:k] = criterion_embeddings[:k]
    if len(contradiction_embeddings):
        contradictions[: min(k, len(contradiction_embeddings))] = contradiction_embeddings[:k]
    if len(contradiction_mask):
        cmask[: min(k, len(contradiction_mask))] = contradiction_mask[:k]

    ref = np.asarray(reference, dtype=np.float32).reshape(EMBED_DIM)
    return {
        "answer_chunks": chunks[None, ...],
        "reference": ref[None, ...],
        "criteria": criteria[None, ...],
        "contradictions": contradictions[None, ...],
        "contradiction_mask": cmask[None, ...],
        "chunk_mask": chunk_mask[None, ...],
    }


def to_torch(packed: dict[str, np.ndarray]) -> dict[str, torch.Tensor]:
    return {key: torch.from_numpy(value) for key, value in packed.items()}
