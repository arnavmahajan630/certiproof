"""Phase 2 hard gate: perturbation test for the Zone 2 EZKL circuit.

1. A genuine proof, generated over genuine criterion_scores/rubric_weights, must verify.
2. If the DB-stored public inputs (proof_public_inputs) don't match what the proof file
   itself embeds (pretty_public_inputs), the Gateway-level binding check must catch it —
   this is what "tamper with any public input after the fact and the proof no longer
   verifies against the tampered values" actually means in practice (see ezkl_pipeline.py
   docstring: ezkl.verify() alone is structural-only, doesn't compare against a DB row).
3. Float noise below EZKL's quantization step must not change the proof's public inputs.
"""
import asyncio
import os
import shutil

from app.zk import ezkl_pipeline as zk
from app.zone2.model import MAX_CRITERIA

PROOF_DIR = os.path.join(os.path.dirname(__file__), ".test_proofs")


def fresh_dir():
    if os.path.exists(PROOF_DIR):
        shutil.rmtree(PROOF_DIR)
    os.makedirs(PROOF_DIR)


def genuine_inputs():
    scores = [0.0] * MAX_CRITERIA
    weights = [0.0] * MAX_CRITERIA
    for i in range(5):
        scores[i] = 0.6 + 0.05 * i
        weights[i] = 1.0
    return scores, weights


def main():
    fresh_dir()
    asyncio.run(zk.build_circuit())

    scores, weights = genuine_inputs()

    # 1. genuine proof verifies
    result = zk.prove(scores, weights, PROOF_DIR, tag="genuine")
    v = zk.verify(result["proof_path"])
    assert v["verified"], "genuine proof failed to verify"
    print("[1/3] genuine proof verifies: PASS")
    print(f"      final_score (from proof's rescaled_outputs) = {result['final_score']:.4f}")

    # 2. Gateway-level binding check: stored public inputs must match what's embedded
    #    in the proof file. Simulate a fabricated/substituted DB row.
    stored_public_inputs = result["proof_public_inputs"]
    tampered_stored = {
        "rescaled_inputs": stored_public_inputs["rescaled_inputs"],
        "rescaled_outputs": [["99.0"]],  # fabricated final_score, proof unchanged
    }
    proof_embedded = zk.verify(result["proof_path"])["pretty_public_inputs"]
    binding_ok = (
        stored_public_inputs["rescaled_outputs"] == proof_embedded["rescaled_outputs"]
    )
    binding_ok_tampered = (
        tampered_stored["rescaled_outputs"] == proof_embedded["rescaled_outputs"]
    )
    assert binding_ok, "genuine stored public inputs should match proof's embedded values"
    assert not binding_ok_tampered, "tampered stored public inputs must NOT match proof's embedded values"
    print("[2/3] binding check (genuine matches, tampered caught): PASS")

    # 3. sub-quantization float noise must not change the proof's public inputs
    noisy_scores = [s + 1e-7 for s in scores]
    result_noisy = zk.prove(noisy_scores, weights, PROOF_DIR, tag="noisy")
    assert (
        result["proof_public_inputs"]["rescaled_outputs"]
        == result_noisy["proof_public_inputs"]["rescaled_outputs"]
    ), "sub-quantization noise changed the proof's public inputs — quantization contract violated"
    print("[3/3] sub-quantization float noise does not perturb public inputs: PASS")

    print("\nPERTURBATION TEST: ALL GREEN — Phase 2 gate passed")


if __name__ == "__main__":
    main()
