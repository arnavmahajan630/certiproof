"""EZKL circuit lifecycle for Zone 2 (the ScoreAggregator MLP) — compile once at
startup/setup time, then prove/verify per evaluation.

Numeric precision contract (see plan/hi-fancy-rain.md Part B): the proof's public
data is EXACTLY what EZKL's own witness/proof artifacts report — never
independently recomputed floats. Those values are what gets stored as
`proof_public_inputs_json` by the Gateway and compared at verify time.

Eval 1.5 (Poseidon commitment, see plan/Poseidon_PLAN.md): `criterion_scores` and
`rubric_weights` are no longer public EZKL inputs. `input_visibility="hashed"` was
confirmed live (poseidon_smoke_test.py) to be the correct value — NOT
"hashed/private" as the plan doc's own text suggested, which is not a valid
Visibility variant and panics the Rust extension. "hashed" (equivalently
"hashed/public") means: the value stays private witness data, and its Poseidon
commitment becomes the public artifact instead — exactly the desired semantics.

Also confirmed live: EZKL's Python binding only exposes ONE global
`input_visibility` string applied uniformly to every graph input — there is no
per-input override (tried a list, a CSV string; both rejected outright). Since
Zone 2's model has a single concatenated (1, 20) input tensor, "mixed visibility"
(criterion_scores private, rubric_weights public — the plan doc's literal design)
is not achievable with this EZKL version. This migration therefore hashes the
*entire* concatenated input as one commitment (rubric_weights included) — a
strict privacy superset of the doc's design, not a compromise: the doc's own
stated reason for keeping weights public was "hiding it buys nothing," not that
it must stay public. `rubric_binding` (see gateway verifyService.js) is
redesigned accordingly to recompute the full commitment rather than reading
weights back out of public proof data.

Commitment recomputation mechanics (also confirmed live): given the same input
values, `ezkl.gen_witness` reproduces EZKL's own field-element quantization in
`pretty_elements.inputs` (hex, 0x-prefixed, big-endian display). `ezkl.poseidon_hash`
expects each field element as hex WITHOUT the "0x" prefix and in little-endian
byte order — convert via `bytes.fromhex(hex[2:])[::-1].hex()`. The result matches
the proof's own public `instances` value exactly (verified byte-for-byte).
"""
import asyncio
import hashlib
import json
import logging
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
# Written only after a successful hashed-input setup. Distinguishes a finished
# Eval 1.5 circuit from a public-input one whose settings.json was overwritten
# by a partial rebuild (gen_settings/calibrate succeeded, compile/setup did not).
HASHED_MARKER_PATH = os.path.join(CIRCUIT_DIR, "input_visibility_hashed")

logger = logging.getLogger("certiproof.ml-worker.ezkl")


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


def _input_visibility():
    if not os.path.exists(SETTINGS_PATH):
        return ""
    with open(SETTINGS_PATH) as f:
        settings = json.load(f)
    return settings.get("run_args", {}).get("input_visibility", "")


def _uses_hashed_inputs() -> bool:
    vis = _input_visibility()
    if isinstance(vis, str):
        return vis.lower().startswith("hashed")
    if isinstance(vis, dict):
        return any(str(k).lower().startswith("hashed") for k in vis)
    return False


async def build_circuit(force: bool = False):
    """Full one-time setup: settings -> calibrate -> compile -> srs -> trusted setup.
    Also computes zone2_model_hash = sha256(onnx || settings || compiled || vk) —
    a later swap of the model, circuit settings (incl. `scale`), or verifying key
    all count as a certification-breaking change.

    An on-disk circuit built with public inputs is treated as stale: Eval 1.5
    requires `input_visibility=hashed` so the Poseidon commitment is actually a
    public instance. Reusing the old circuit makes /verify compare the stored
    commitment against instances[0][0] (the first quantized score) and every
    evaluation looks invalid.
    """
    if circuit_is_ready() and not force and _uses_hashed_inputs() and os.path.exists(HASHED_MARKER_PATH):
        return read_model_hash()

    if circuit_is_ready() and not _uses_hashed_inputs():
        logger.warning(
            "on-disk circuit has input_visibility=%r; rebuilding with hashed inputs",
            _input_visibility(),
        )

    run_args = ezkl.PyRunArgs()
    run_args.input_visibility = "hashed"  # Eval 1.5: private witness, Poseidon commitment public
    run_args.output_visibility = "public"
    run_args.param_visibility = "fixed"

    ok = ezkl.gen_settings(ONNX_PATH, SETTINGS_PATH, py_run_args=run_args)
    assert ok, "gen_settings failed"

    cal_data = _calibration_data()
    json.dump(cal_data, open(CAL_DATA_PATH, "w"))
    ezkl.calibrate_settings(CAL_DATA_PATH, ONNX_PATH, SETTINGS_PATH, target="resources")

    if not _uses_hashed_inputs():
        raise RuntimeError(
            f"circuit settings have input_visibility={_input_visibility()!r} after "
            "calibrate_settings; Eval 1.5 requires hashed so the Poseidon commitment "
            "is a public proof instance"
        )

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
    with open(HASHED_MARKER_PATH, "w") as f:
        f.write("hashed\n")

    return model_hash


def read_model_hash() -> str:
    with open(MODEL_HASH_PATH) as f:
        return f.read().strip()


def _to_flat_input(criterion_scores: list[float], rubric_weights: list[float]) -> list[float]:
    from app.zone2.model import MAX_CRITERIA

    assert len(criterion_scores) == MAX_CRITERIA
    assert len(rubric_weights) == MAX_CRITERIA
    return [float(v) for v in criterion_scores] + [float(v) for v in rubric_weights]


def _hex_to_poseidon_le(hex_str: str) -> str:
    """0x-prefixed big-endian display hex (as seen in pretty_elements) -> the
    little-endian, no-0x-prefix hex ezkl.poseidon_hash actually expects.
    Confirmed live: this round-trips to byte-identical output vs. the proof's
    own public `instances` value (poseidon_smoke_test.py)."""
    raw = hex_str[2:] if hex_str.startswith("0x") else hex_str
    return bytes.fromhex(raw)[::-1].hex()


def _commitment_from_witness(witness_path: str) -> str:
    with open(witness_path) as f:
        w = json.load(f)
    pretty = w["pretty_elements"]
    field_elements = [_hex_to_poseidon_le(h) for h in pretty["inputs"][0]]
    commitment = ezkl.poseidon_hash(field_elements)
    return commitment[0]


def prove(criterion_scores: list[float], rubric_weights: list[float], proof_dir: str, tag: str):
    """Generate witness + proof for one evaluation. Returns dict with:
    - proof_path, witness_path
    - poseidon_commitment: EZKL's own commitment of the (now-private) flattened
      (criterion_scores, rubric_weights) input, exactly as embedded in the proof's
      public data (Eval 1.5 — see module docstring).
    - proof_public_inputs: {rescaled_outputs} — EZKL's own dequantized view of the
      public output(s). No `rescaled_inputs` anymore: the input is private now.
    - final_score: float, taken from rescaled_outputs (not recomputed independently).
    """
    os.makedirs(proof_dir, exist_ok=True)
    flat = _to_flat_input(criterion_scores, rubric_weights)

    input_path = os.path.join(proof_dir, f"{tag}_input.json")
    json.dump({"input_data": [flat]}, open(input_path, "w"))

    witness_path = os.path.join(proof_dir, f"{tag}_witness.json")
    ezkl.gen_witness(input_path, COMPILED_PATH, witness_path)
    poseidon_commitment = _commitment_from_witness(witness_path)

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
        "poseidon_commitment": poseidon_commitment,
        "proof_public_inputs": {
            "rescaled_outputs": pretty["rescaled_outputs"],
        },
        "final_score": final_score,
    }


def recompute_poseidon_commitment(criterion_scores: list[float], rubric_weights: list[float], tag: str) -> str:
    """Independently recompute the commitment for arbitrary (criterion_scores,
    rubric_weights) via a fresh witness — the Gateway calls this at verify time
    with the DB-stored values and compares against the stored `poseidon_commitment`
    (doc Section 3.4, check 2). Uses a throwaway tmp dir, not the real proof dir."""
    import tempfile

    flat = _to_flat_input(criterion_scores, rubric_weights)
    with tempfile.TemporaryDirectory() as tmp:
        input_path = os.path.join(tmp, f"{tag}_input.json")
        json.dump({"input_data": [flat]}, open(input_path, "w"))
        witness_path = os.path.join(tmp, f"{tag}_witness.json")
        ezkl.gen_witness(input_path, COMPILED_PATH, witness_path)
        return _commitment_from_witness(witness_path)


def verify(proof_path: str) -> dict:
    """Structural verification only (proof internally consistent, valid against vk).
    Does NOT by itself confirm the proof's public data matches any particular DB row —
    that comparison is the Gateway's job (doc 00 Section 8, check 1), using this
    response's `pretty_public_inputs`/`embedded_poseidon_commitment` against the
    stored `proof_public_inputs_json`/`poseidon_commitment`.
    """
    try:
        ok = ezkl.verify(proof_path, SETTINGS_PATH, VK_PATH, srs_path=SRS_PATH)
    except Exception as e:
        return {"verified": False, "error": str(e)}

    with open(proof_path) as f:
        proof_json = json.load(f)

    # With hashed inputs the public instances are the Poseidon commitment plus
    # the public output(s). A pre-Eval-1.5 public-input circuit instead publishes
    # all 20 quantized inputs + the output (21 instances) — instances[0][0] is
    # then the first score, not a commitment, and string-comparing it against
    # ezkl.poseidon_hash is guaranteed to fail.
    instances = proof_json.get("instances") or [[]]
    inst0 = instances[0] if instances else []
    if len(inst0) > 4:
        embedded_commitment = None
    else:
        embedded_commitment = inst0[0] if inst0 else None

    return {
        "verified": bool(ok),
        "pretty_public_inputs": proof_json.get("pretty_public_inputs"),
        "embedded_poseidon_commitment": embedded_commitment,
    }


if __name__ == "__main__":
    h = asyncio.run(build_circuit())
    print("zone2_model_hash:", h)
