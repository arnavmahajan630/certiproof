"""Zone 1 — semantic matching, off-circuit, reproducible not proven.

BAAI/bge-reranker-base, used exactly as downloaded, never fine-tuned.
(answer_text, reference_answer or criterion_text) -> relevance logit -> normalized
(frozen calibration) -> [0,1]. Prefers reference_answer when a criterion supplies
one (see Zone1Scorer.score()), falling back to the criterion phrase otherwise.
"""
import glob
import hashlib
import json
import os

import torch
from huggingface_hub import snapshot_download
from sentence_transformers import CrossEncoder

MODEL_NAME = "BAAI/bge-reranker-base"
MAX_CRITERIA = 10

# Bumped whenever the *pairing logic* in Zone1Scorer.score() changes (not just the
# normalization constant below) -- e.g. adding reference_answer-aware scoring. This
# is folded into zone1_model_hash (see model_hash()) so a change here correctly
# invalidates old certifications, the same way a normalization recalibration does.
SCORING_STRATEGY_VERSION = "2"

HERE = os.path.dirname(os.path.dirname(__file__))  # ml-worker/app
CONFIG_PATH = os.path.join(HERE, "zone1", "normalization_config.json")

# Calibrated once, frozen: bge-reranker-base cross-encoder logits are unbounded reals;
# a plain sigmoid maps them to (0,1) with this fixed temperature. Recalibrating this
# constant is a certification-breaking change (hashed into zone1_model_hash).
DEFAULT_NORMALIZATION = {"method": "sigmoid", "temperature": 1.0}


def _weight_file_hash(model_name: str) -> str:
    """sha256 of the actual downloaded weight file bytes, not just the model name
    string. Resolved via huggingface_hub's own cache lookup (not a hardcoded
    snapshot revision) so this doesn't go stale on a re-download/version bump.
    Without this, `zone1_model_hash` wouldn't catch someone swapping in a
    different checkpoint under the same name (Poseidon_PLAN.md Section 6)."""
    snapshot_dir = snapshot_download(model_name, local_files_only=True)
    candidates = sorted(glob.glob(os.path.join(snapshot_dir, "*.safetensors"))) or sorted(
        glob.glob(os.path.join(snapshot_dir, "pytorch_model*.bin"))
    )
    if not candidates:
        raise RuntimeError(f"no weight file (*.safetensors or pytorch_model*.bin) found in {snapshot_dir}")

    h = hashlib.sha256()
    for path in candidates:
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(65536), b""):
                h.update(chunk)
    return h.hexdigest()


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
        self.weight_file_hash = _weight_file_hash(MODEL_NAME)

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
        """criteria: [{"criterion_text": str, "weight": float, "reference_answer": str|None}, ...]
        up to MAX_CRITERIA.

        When a criterion carries a `reference_answer`, the pair scored is
        (answer_text, reference_answer) instead of (answer_text, criterion_text) --
        comparing against a concrete correct answer discriminates on the specific
        claim, not just shared topic vocabulary, which is what let topically-adjacent
        but wrong answers (e.g. a respiration answer for a photosynthesis question)
        score anomalously close to genuinely partial-credit answers. Criteria without
        a reference_answer fall back to the original criterion_text comparison
        unchanged, so rubrics certified before this existed keep scoring identically.
        """
        assert 1 <= len(criteria) <= MAX_CRITERIA, "criteria count must be 1..10"

        pairs = [
            (answer_text, c.get("reference_answer") or c["criterion_text"]) for c in criteria
        ]
        logits = self.model.predict(pairs)

        criterion_scores = [0.0] * MAX_CRITERIA
        rubric_weights = [0.0] * MAX_CRITERIA
        for i, (c, logit) in enumerate(zip(criteria, logits)):
            criterion_scores[i] = round(self._normalize(float(logit)), 6)
            rubric_weights[i] = round(float(c["weight"]), 6)

        return {"criterion_scores": criterion_scores, "rubric_weights": rubric_weights}

    def model_hash(self) -> str:
        """zone1_model_hash = hash(real weight-file bytes + frozen normalization config
        + scoring strategy version). The strategy version changes whenever score()'s
        pairing logic changes, not just the normalization constant -- otherwise a
        change like reference-answer-aware scoring would silently affect certified
        batches' results without the certification hash reflecting it. The weight
        hash (not just the model name string) means swapping in a different
        checkpoint under the same name is a certification-breaking change too."""
        payload = json.dumps(
            {
                "model_name": MODEL_NAME,
                "weight_file_hash": self.weight_file_hash,
                "normalization": self.normalization,
                "scoring_strategy_version": SCORING_STRATEGY_VERSION,
            },
            sort_keys=True,
        )
        return hashlib.sha256(payload.encode()).hexdigest()


_scorer: Zone1Scorer | None = None


def get_scorer() -> Zone1Scorer:
    global _scorer
    if _scorer is None:
        _scorer = Zone1Scorer()
    return _scorer
