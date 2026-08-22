"""Zone 1 — semantic matching, off-circuit, reproducible not proven.

BAAI/bge-reranker-base, used exactly as downloaded, never fine-tuned.
(answer_text, criterion_text) -> relevance logit -> normalized (frozen calibration) -> [0,1].
"""
import hashlib
import json
import os

import torch
from sentence_transformers import CrossEncoder

MODEL_NAME = "BAAI/bge-reranker-base"
MAX_CRITERIA = 10

HERE = os.path.dirname(os.path.dirname(__file__))  # ml-worker/app
CONFIG_PATH = os.path.join(HERE, "zone1", "normalization_config.json")

# Calibrated once, frozen: bge-reranker-base cross-encoder logits are unbounded reals;
# a plain sigmoid maps them to (0,1) with this fixed temperature. Recalibrating this
# constant is a certification-breaking change (hashed into zone1_model_hash).
DEFAULT_NORMALIZATION = {"method": "sigmoid", "temperature": 1.0}


def _device():
    if torch.cuda.is_available():
        return "cuda"
    if getattr(torch.backends, "mps", None) is not None and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


class Zone1Scorer:
    def __init__(self):
        self.device = _device()
        self.model = CrossEncoder(MODEL_NAME, device=self.device)
        self.normalization = self._load_normalization()

    def _load_normalization(self) -> dict:
        if os.path.exists(CONFIG_PATH):
            with open(CONFIG_PATH) as f:
                return json.load(f)
        os.makedirs(os.path.dirname(CONFIG_PATH), exist_ok=True)
        with open(CONFIG_PATH, "w") as f:
            json.dump(DEFAULT_NORMALIZATION, f, indent=2)
        return DEFAULT_NORMALIZATION

    def _normalize(self, logit: float) -> float:
        if self.normalization["method"] == "sigmoid":
            t = self.normalization.get("temperature", 1.0)
            return float(1.0 / (1.0 + torch.exp(torch.tensor(-logit / t))))
        raise ValueError(f"unknown normalization method: {self.normalization['method']}")

    def score(self, answer_text: str, criteria: list[dict]) -> dict:
        """criteria: [{"criterion_text": str, "weight": float}, ...] up to MAX_CRITERIA."""
        assert 1 <= len(criteria) <= MAX_CRITERIA, "criteria count must be 1..10"

        pairs = [(answer_text, c["criterion_text"]) for c in criteria]
        logits = self.model.predict(pairs)

        criterion_scores = [0.0] * MAX_CRITERIA
        rubric_weights = [0.0] * MAX_CRITERIA
        for i, (c, logit) in enumerate(zip(criteria, logits)):
            criterion_scores[i] = round(self._normalize(float(logit)), 6)
            rubric_weights[i] = round(float(c["weight"]), 6)

        return {"criterion_scores": criterion_scores, "rubric_weights": rubric_weights}

    def model_hash(self) -> str:
        """zone1_model_hash = hash(model identity + frozen normalization config)."""
        payload = json.dumps(
            {"model_name": MODEL_NAME, "normalization": self.normalization}, sort_keys=True
        )
        return hashlib.sha256(payload.encode()).hexdigest()


_scorer: Zone1Scorer | None = None


def get_scorer() -> Zone1Scorer:
    global _scorer
    if _scorer is None:
        _scorer = Zone1Scorer()
    return _scorer
