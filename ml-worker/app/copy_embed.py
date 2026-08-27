"""Lazy MiniLM embedder for the Investigator copy-case side channel.

Not used by Zone 1 or EZKL. Loaded on first /embed call so ML-Worker startup
is unchanged (reranker + circuit only). Cache dir is the Docker hf_cache volume
(HF_HOME / SENTENCE_TRANSFORMERS_HOME) so restarts do not re-download.
"""
import os

from sentence_transformers import SentenceTransformer

MODEL_NAME = "sentence-transformers/all-MiniLM-L6-v2"
EMBEDDER_ID = "minilm-l6-v2"

_model: SentenceTransformer | None = None


def _cache_dir() -> str:
    explicit = os.environ.get("SENTENCE_TRANSFORMERS_HOME")
    if explicit:
        return explicit
    hf_home = os.environ.get("HF_HOME") or os.path.join(os.path.expanduser("~"), ".cache", "huggingface")
    return os.path.join(hf_home, "sentence_transformers")


def get_embedder() -> SentenceTransformer:
    global _model
    if _model is None:
        cache = _cache_dir()
        os.makedirs(cache, exist_ok=True)
        try:
            _model = SentenceTransformer(MODEL_NAME, cache_folder=cache, local_files_only=True)
        except Exception:
            _model = SentenceTransformer(MODEL_NAME, cache_folder=cache, local_files_only=False)
    return _model


def embed(text: str) -> list[float]:
    model = get_embedder()
    vec = model.encode(text or "", normalize_embeddings=True)
    return [float(x) for x in vec]
