import torch
import torch.nn as nn

MAX_CRITERIA = 10
INPUT_DIM = 2 * MAX_CRITERIA  # criterion_scores[10] ++ rubric_weights[10]


class ScoreAggregator(nn.Module):
    """Plain MLP, no attention. Flattened (criterion_scores, rubric_weights) -> scalar final_score.

    Every op here (Linear, ReLU) is EZKL's most battle-tested path — deliberately avoids
    attention/softmax, which has documented ONNX-export/fixed-point-quantization friction.
    """

    def __init__(self, hidden1: int = 64, hidden2: int = 32):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(INPUT_DIM, hidden1),
            nn.ReLU(),
            nn.Linear(hidden1, hidden2),
            nn.ReLU(),
            nn.Linear(hidden2, 1),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.net(x)
