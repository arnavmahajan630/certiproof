"""Tier 1b: evidence-based sigmoid temperature calibration for Zone 1.

Dumps raw (pre-sigmoid) bge-reranker-base logits for every (paper, scenario) fixture
under the NEW reference-answer-aware pairing (Tier 1a), then shows what a few
candidate temperatures would produce -- so the chosen value is picked by looking at
real separation between excellent/partial and off_topic/minimal, not guessed.

Run from ml-worker/ with its venv active:
    cd ml-worker && source .venv/bin/activate && python3 ../scripts/calibrate_zone1_temperature.py
"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "ml-worker"))

import torch
from sentence_transformers import CrossEncoder

FIXTURES_DIR = os.path.join(os.path.dirname(__file__), "fixtures")
MODEL_NAME = "BAAI/bge-reranker-base"

CANDIDATE_TEMPERATURES = [0.5, 0.75, 1.0, 1.5, 2.0]


def sigmoid(logit: float, temperature: float) -> float:
    return float(1.0 / (1.0 + torch.exp(torch.tensor(-logit / temperature))))


def main():
    papers = json.load(open(os.path.join(FIXTURES_DIR, "papers.json")))["papers"]
    answers = json.load(open(os.path.join(FIXTURES_DIR, "answers.json")))["answers"]

    print("Loading BAAI/bge-reranker-base ...")
    model = CrossEncoder(MODEL_NAME, device="cpu")

    # per-fixture: weighted-average raw logit across active criteria (mirrors Zone2's
    # weighted-average-ish target, close enough for a calibration comparison at Zone1's
    # level, before Zone2 ever sees it).
    fixture_avg_logits = []

    for paper in papers:
        pid = paper["paper_id"]
        criteria = paper["criteria"]
        for scenario, answer_text in answers[pid].items():
            pairs = [(answer_text, c.get("reference_answer") or c["criterion_text"]) for c in criteria]
            logits = model.predict(pairs)
            weights = [c["weight"] for c in criteria]
            weighted_avg_logit = sum(l * w for l, w in zip(logits, weights)) / sum(weights)
            fixture_avg_logits.append((pid, scenario, weighted_avg_logit))
            print(f"{pid:28s} {scenario:18s} raw_logits={[round(float(l), 2) for l in logits]}  weighted_avg_logit={weighted_avg_logit:.3f}")

    print("\n=== Candidate temperatures: weighted-avg normalized score per fixture ===")
    header = "paper/scenario".ljust(48) + "".join(f"T={t:<6}" for t in CANDIDATE_TEMPERATURES)
    print(header)
    for pid, scenario, logit in fixture_avg_logits:
        row = f"{pid}/{scenario}".ljust(48)
        row += "".join(f"{sigmoid(logit, t):<8.3f}" for t in CANDIDATE_TEMPERATURES)
        print(row)

    print("\n=== Separation check per temperature: does excellent > partial > off_topic/minimal hold? ===")
    by_paper = {}
    for pid, scenario, logit in fixture_avg_logits:
        by_paper.setdefault(pid, {})[scenario] = logit

    for t in CANDIDATE_TEMPERATURES:
        violations = 0
        for pid, scenarios in by_paper.items():
            excellent = sigmoid(scenarios["excellent"], t)
            partial = sigmoid(scenarios["partial"], t)
            off_topic = sigmoid(scenarios["off_topic"], t)
            minimal = sigmoid(scenarios["minimal"], t)
            if not (excellent > partial > off_topic and excellent > partial > minimal):
                violations += 1
        print(f"T={t}: {len(by_paper) - violations}/{len(by_paper)} papers correctly ordered")


if __name__ == "__main__":
    main()
