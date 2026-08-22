"""Fast, non-proving Zone 2 forward pass — used only for a quick preview
(`/zone2/evaluate`). The proof-bound final_score always comes from `/ezkl/prove`
instead (numeric precision contract, plan Part B)."""
import os

import torch

from app.zone2.model import ScoreAggregator

HERE = os.path.dirname(os.path.dirname(__file__))
WEIGHTS_PATH = os.path.join(HERE, "models", "zone2_weights.pt")

_model: ScoreAggregator | None = None


def get_model() -> ScoreAggregator:
    global _model
    if _model is None:
        m = ScoreAggregator()
        m.load_state_dict(torch.load(WEIGHTS_PATH, map_location="cpu"))
        m.eval()
        _model = m
    return _model


def evaluate(criterion_scores: list[float], rubric_weights: list[float]) -> float:
    model = get_model()
    x = torch.tensor([criterion_scores + rubric_weights], dtype=torch.float32)
    with torch.no_grad():
        out = model(x)
    return float(out.item())
