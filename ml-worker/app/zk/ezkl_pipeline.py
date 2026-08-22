"""EZKL circuit lifecycle for Zone 2 (the ScoreAggregator MLP) — compile once at
startup/setup time, then prove/verify per evaluation.

Numeric precision contract (see plan/hi-fancy-rain.md Part B): the proof's public
inputs are EXACTLY what EZKL's own witness/proof artifacts report as
`pretty_public_inputs` (rescaled_inputs / rescaled_outputs) — never independently
recomputed floats. Those rescaled values are what gets stored as
`proof_public_inputs_json` by the Gateway and compared at verify time.
"""
import asyncio
import hashlib
import json
import os

import ezkl

HERE = os.path.dirname(os.path.dirname(__file__))  # ml-worker/app
MODELS_DIR = os.path.join(HERE, "models")
CIRCUIT_DIR = os.path.join(MODELS_DIR, "zone2_circuit")
os.makedirs(CIRCUIT_DIR, exist_ok=True)

ONNX_PATH = os.path.join(MODELS_DIR, "zone2.onnx")
SETTINGS_PATH = os.path.join(CIRCUIT_DIR, "settings.json")
COMPILED_PATH = os.path.join(CIRCUIT_DIR, "network.compiled")
SRS_PATH = os.path.join(CIRCUIT_DIR, "kzg.srs")
VK_PATH = os.path.join(CIRCUIT_DIR, "vk.key")
PK_PATH = os.path.join(CIRCUIT_DIR, "pk.key")
CAL_DATA_PATH = os.path.join(CIRCUIT_DIR, "cal_data.json")
MODEL_HASH_PATH = os.path.join(CIRCUIT_DIR, "zone2_model_hash.txt")


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _calibration_data():
    """Representative inputs spanning the real value range for calibration."""
    import numpy as np

    from app.zone2.model import MAX_CRITERIA
    from app.zone2.synthetic_data import generate_batch, masked_edge_cases

    x_rand, _ = generate_batch(64, seed=7)
    x_edge = masked_edge_cases()
    x_all = np.concatenate([x_rand.numpy(), x_edge.numpy()], axis=0).astype(np.float32)
    return {"input_data": x_all.tolist()}


def circuit_is_ready() -> bool:
    return all(
        os.path.exists(p)
        for p in [SETTINGS_PATH, COMPILED_PATH, SRS_PATH, VK_PATH, PK_PATH, MODEL_HASH_PATH]
    )


async def build_circuit(force: bool = False):
    """Full one-time setup: settings -> calibrate -> compile -> srs -> trusted setup.
    Also computes zone2_model_hash = sha256(onnx || settings || compiled || vk) —
    a later swap of the model, circuit settings (incl. `scale`), or verifying key
    all count as a certification-breaking change.
    """
    if circuit_is_ready() and not force:
        return read_model_hash()

    run_args = ezkl.PyRunArgs()
    run_args.input_visibility = "public"
    run_args.output_visibility = "public"
    run_args.param_visibility = "fixed"

    ok = ezkl.gen_settings(ONNX_PATH, SETTINGS_PATH, py_run_args=run_args)
    assert ok, "gen_settings failed"

    cal_data = _calibration_data()
    json.dump(cal_data, open(CAL_DATA_PATH, "w"))
    ezkl.calibrate_settings(CAL_DATA_PATH, ONNX_PATH, SETTINGS_PATH, target="resources")

    ok = ezkl.compile_circuit(ONNX_PATH, COMPILED_PATH, SETTINGS_PATH)
    assert ok, "compile_circuit failed"

    await ezkl.get_srs(settings_path=SETTINGS_PATH, srs_path=SRS_PATH)

    ok = ezkl.setup(COMPILED_PATH, VK_PATH, PK_PATH, srs_path=SRS_PATH)
    assert ok, "setup failed"

    model_hash = hashlib.sha256(
        (
            _sha256_file(ONNX_PATH)
            + _sha256_file(SETTINGS_PATH)
            + _sha256_file(COMPILED_PATH)
            + _sha256_file(VK_PATH)
        ).encode()
    ).hexdigest()
    with open(MODEL_HASH_PATH, "w") as f:
        f.write(model_hash)

    return model_hash


def read_model_hash() -> str:
    with open(MODEL_HASH_PATH) as f:
        return f.read().strip()


def _to_flat_input(criterion_scores: list[float], rubric_weights: list[float]) -> list[float]:
    from app.zone2.model import MAX_CRITERIA

    assert len(criterion_scores) == MAX_CRITERIA
    assert len(rubric_weights) == MAX_CRITERIA
    return [float(v) for v in criterion_scores] + [float(v) for v in rubric_weights]


def prove(criterion_scores: list[float], rubric_weights: list[float], proof_dir: str, tag: str):
    """Generate witness + proof for one evaluation. Returns dict with:
    - proof_path, witness_path
    - proof_public_inputs: {rescaled_inputs, rescaled_outputs} — EZKL's own
      dequantized view, exactly as embedded in the proof file (the numeric contract).
    - final_score: float, taken from rescaled_outputs (not recomputed independently).
    """
    os.makedirs(proof_dir, exist_ok=True)
    flat = _to_flat_input(criterion_scores, rubric_weights)

    input_path = os.path.join(proof_dir, f"{tag}_input.json")
    json.dump({"input_data": [flat]}, open(input_path, "w"))

    witness_path = os.path.join(proof_dir, f"{tag}_witness.json")
    ezkl.gen_witness(input_path, COMPILED_PATH, witness_path)

    proof_path = os.path.join(proof_dir, f"{tag}_proof.json")
    proof = ezkl.prove(witness_path, COMPILED_PATH, PK_PATH, proof_path, srs_path=SRS_PATH)
    assert proof is not None, "prove failed"

    with open(proof_path) as f:
        proof_json = json.load(f)

    pretty = proof_json["pretty_public_inputs"]
    rescaled_outputs = pretty["rescaled_outputs"][0]
    final_score = float(rescaled_outputs[0])

    return {
        "proof_path": proof_path,
        "witness_path": witness_path,
        "proof_public_inputs": {
            "rescaled_inputs": pretty["rescaled_inputs"],
            "rescaled_outputs": pretty["rescaled_outputs"],
        },
        "final_score": final_score,
    }


def verify(proof_path: str) -> dict:
    """Structural verification only (proof internally consistent, valid against vk).
    Does NOT by itself confirm the proof's public inputs match any particular DB row —
    that comparison is the Gateway's job (Part B item 2 / doc 00 Section 8, check 1),
    using the proof file's own `pretty_public_inputs` against the stored
    `proof_public_inputs_json`.
    """
    try:
        ok = ezkl.verify(proof_path, SETTINGS_PATH, VK_PATH, srs_path=SRS_PATH)
    except Exception as e:
        return {"verified": False, "error": str(e)}

    with open(proof_path) as f:
        proof_json = json.load(f)
    return {
        "verified": bool(ok),
        "pretty_public_inputs": proof_json.get("pretty_public_inputs"),
    }


if __name__ == "__main__":
    h = asyncio.run(build_circuit())
    print("zone2_model_hash:", h)
