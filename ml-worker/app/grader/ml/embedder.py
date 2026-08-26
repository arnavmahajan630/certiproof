"""Frozen MiniLM encoder. Kept outside the ZK circuit on purpose."""

from __future__ import annotations

import numpy as np

MODEL_NAME = "sentence-transformers/all-MiniLM-L6-v2"
EMBED_DIM = 384


def l2_normalize(vectors: np.ndarray, axis: int = -1, eps: float = 1e-12) -> np.ndarray:
    norm = np.linalg.norm(vectors, axis=axis, keepdims=True)
    return vectors / np.maximum(norm, eps)


class Embedder:
    def __init__(self, model_name: str = MODEL_NAME) -> None:
        import logging

        # New transformers versions log docstring gaps in unrelated VL processors
        # when MiniLM is imported. Harmless, but they look like app failures.
        logging.getLogger("transformers").setLevel(logging.CRITICAL)
        from sentence_transformers import SentenceTransformer

        self.model_name = model_name
        self.model = SentenceTransformer(model_name)
        self.dim = EMBED_DIM

    def encode(self, texts: list[str]) -> np.ndarray:
        if not texts:
            return np.zeros((0, self.dim), dtype=np.float32)
        cleaned = [t if (t and t.strip()) else " " for t in texts]
        vectors = self.model.encode(
            cleaned,
            normalize_embeddings=True,
            convert_to_numpy=True,
            show_progress_bar=False,
        )
        return np.asarray(vectors, dtype=np.float32)

    def dual_view(self, raw_texts: list[str], normalized_texts: list[str]) -> np.ndarray:
        """L2-normalized average of raw and conservatively normalized embeddings."""
        raw = self.encode(raw_texts)
        norm = self.encode(normalized_texts)
        return l2_normalize((raw + norm) / 2.0)
