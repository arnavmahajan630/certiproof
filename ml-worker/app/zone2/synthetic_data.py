"""Synthetic training data for Zone 2: (criterion_scores, rubric_weights) -> final_score.

Ground truth = weighted average of active criteria, scaled to 0-100, plus a small
injected nonlinearity (a consistency bonus/penalty) so the MLP has something
genuinely nonlinear to learn rather than a pure linear regression.
"""
import numpy as np
import torch

from app.zone2.model import MAX_CRITERIA


def generate_batch(n_samples: int, seed: int = 0):
    rng = np.random.default_rng(seed)
    scores = np.zeros((n_samples, MAX_CRITERIA), dtype=np.float32)
    weights = np.zeros((n_samples, MAX_CRITERIA), dtype=np.float32)
    targets = np.zeros((n_samples,), dtype=np.float32)

    for i in range(n_samples):
        num_active = rng.integers(1, MAX_CRITERIA + 1)
        active_idx = rng.choice(MAX_CRITERIA, size=num_active, replace=False)

        s = rng.uniform(0.0, 1.0, size=num_active).astype(np.float32)
        w = rng.uniform(0.1, 1.0, size=num_active).astype(np.float32)

        scores[i, active_idx] = s
        weights[i, active_idx] = w

        weighted_avg = float(np.sum(s * w) / np.sum(w))

        # injected nonlinearity: reward high consistency across active criteria,
        # penalize high variance (a rubric where scores disagree wildly)
        consistency_bonus = 0.05 * (1.0 - float(np.std(s)))
        nonlinear = np.tanh(3 * (weighted_avg - 0.5)) * 0.5 + 0.5  # smooth S-curve

        final = 0.7 * weighted_avg + 0.3 * nonlinear + consistency_bonus
        final = float(np.clip(final, 0.0, 1.0)) * 100.0
        targets[i] = final

    x = np.concatenate([scores, weights], axis=1)
    return torch.from_numpy(x), torch.from_numpy(targets).unsqueeze(1)


def masked_edge_cases():
    """Edge cases for parity testing: all-masked, single-active-criterion."""
    cases = []

    # all-masked (padding only)
    cases.append(np.zeros((2 * MAX_CRITERIA,), dtype=np.float32))

    # single active criterion at each position
    for idx in range(MAX_CRITERIA):
        s = np.zeros(MAX_CRITERIA, dtype=np.float32)
        w = np.zeros(MAX_CRITERIA, dtype=np.float32)
        s[idx] = 0.75
        w[idx] = 1.0
        cases.append(np.concatenate([s, w]))

    return torch.from_numpy(np.stack(cases))
