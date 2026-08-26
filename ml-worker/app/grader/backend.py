"""Grading backend: MiniLM + 5-bit scoring head, EZKL on the head only."""

from __future__ import annotations

import glob
import hashlib
import json
import logging
import os
import shutil
import threading
import uuid
from pathlib import Path

from huggingface_hub import snapshot_download

from app.grader.grade import Grader, load_questions
from app.grader.ml.embedder import MODEL_NAME
from app.grader.paths import ARTIFACTS_DIR
from app.grader.zk.pipeline import ZkPipeline, ZkUnavailable

logger = logging.getLogger("certiproof.ml-worker.grader")

HERE = Path(__file__).resolve().parent.parent  # ml-worker/app
PROOF_DIR = HERE / "models" / "proofs"
GRADE_DIR = HERE / "models" / "grades"
MODEL_HASH_PATH = ARTIFACTS_DIR / "circuit_model_hash.txt"

PROOF_DIR.mkdir(parents=True, exist_ok=True)
GRADE_DIR.mkdir(parents=True, exist_ok=True)

_grader: Grader | None = None
_pipeline: ZkPipeline | None = None
_embedder_hash: str | None = None
_prove_lock = threading.Lock()


def _sha256_file(path: str | Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _sha256_json(payload) -> str:
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(encoded).hexdigest()


def _weight_file_hash(model_name: str) -> str:
    snapshot_dir = snapshot_download(model_name, local_files_only=True)
    candidates = sorted(glob.glob(os.path.join(snapshot_dir, "*.safetensors"))) or sorted(
        glob.glob(os.path.join(snapshot_dir, "pytorch_model*.bin"))
    )
    if not candidates:
        raise RuntimeError(f"no weight file found in {snapshot_dir}")
    h = hashlib.sha256()
    for path in candidates:
        with open(path, "rb") as handle:
            for chunk in iter(lambda: handle.read(65536), b""):
                h.update(chunk)
    return h.hexdigest()


def get_grader() -> Grader:
    global _grader
    if _grader is None:
        _grader = Grader()
    return _grader


def get_pipeline() -> ZkPipeline:
    global _pipeline
    if _pipeline is None:
        _pipeline = ZkPipeline(artifacts_dir=ARTIFACTS_DIR)
    return _pipeline


def embedder_hash() -> str:
    global _embedder_hash
    if _embedder_hash is None:
        grader = get_grader()
        payload = json.dumps(
            {
                "model_name": MODEL_NAME,
                "weight_file_hash": _weight_file_hash(MODEL_NAME),
                "head": {"weight": grader.head.weight.tolist(), "bias": grader.head.bias},
            },
            sort_keys=True,
        )
        _embedder_hash = hashlib.sha256(payload.encode()).hexdigest()
    return _embedder_hash


def circuit_is_ready() -> bool:
    pipeline = get_pipeline()
    return all(
        Path(p).exists()
        for p in [
            pipeline.onnx_path,
            pipeline.settings_path,
            pipeline.compiled_path,
            pipeline.srs_path,
            pipeline.vk_path,
            pipeline.pk_path,
            MODEL_HASH_PATH,
        ]
    )


def read_circuit_hash() -> str:
    return MODEL_HASH_PATH.read_text(encoding="utf-8").strip()


def _write_circuit_hash(pipeline: ZkPipeline) -> str:
    digest = hashlib.sha256(
        (
            _sha256_file(pipeline.onnx_path)
            + _sha256_file(pipeline.settings_path)
            + _sha256_file(pipeline.compiled_path)
            + _sha256_file(pipeline.vk_path)
        ).encode()
    ).hexdigest()
    MODEL_HASH_PATH.write_text(digest, encoding="utf-8")
    return digest


def build_circuit(force: bool = False) -> str:
    pipeline = get_pipeline()
    if circuit_is_ready() and not force:
        return read_circuit_hash()
    grader = get_grader()
    if not pipeline.onnx_path.exists() or force:
        pipeline.export_onnx(grader.scorer)
    pipeline.setup()
    return _write_circuit_hash(pipeline)


def model_hashes() -> dict:
    circuit = read_circuit_hash() if circuit_is_ready() else None
    embedder = embedder_hash()
    return {
        "embedder_hash": embedder,
        "circuit_hash": circuit,
        "zone1_model_hash": embedder,
        "zone2_model_hash": circuit,
    }


def questions() -> list[dict]:
    return load_questions()


def _grade_paths(grade_id: str) -> dict[str, Path]:
    return {
        "public": GRADE_DIR / f"{grade_id}_public.json",
        "packed": GRADE_DIR / f"{grade_id}_packed.json",
    }


def grade(
    answer: str,
    criteria: list[str],
    reference: str = "",
    misconception_anchors: list[str | None] | None = None,
    extra_protected: list[str] | None = None,
) -> dict:
    result = get_grader().grade(
        answer=answer,
        criteria=criteria,
        reference=reference,
        misconception_anchors=misconception_anchors,
        extra_protected=extra_protected,
    )
    public = result.to_public_dict()
    grade_id = uuid.uuid4().hex
    paths = _grade_paths(grade_id)
    result_json = json.dumps(public, sort_keys=True, separators=(",", ":"))
    paths["public"].write_text(result_json, encoding="utf-8")
    paths["packed"].write_text(json.dumps(result.packed_inputs), encoding="utf-8")
    packed_hash = _sha256_json(result.packed_inputs)
    rubric_binding_hash = _sha256_json(
        {
            "criteria": criteria,
            "reference": reference or "",
            "misconception_anchors": [a or "" for a in (misconception_anchors or [])],
            "extra_protected": extra_protected or [],
        }
    )
    return {
        "grade_id": grade_id,
        "packed_inputs_hash": packed_hash,
        "rubric_binding_hash": rubric_binding_hash,
        "result_json": result_json,
        "result": public,
    }


def _extract_score(pretty: dict | None, fallback: int | None = None) -> int | None:
    if not pretty:
        return fallback
    outputs = pretty.get("rescaled_outputs") or []
    if len(outputs) >= 2 and outputs[1]:
        return int(round(float(outputs[1][0])))
    if len(outputs) == 1 and outputs[0]:
        # Single concatenated output — last value is often the sum.
        return int(round(float(outputs[0][-1])))
    return fallback


def prove(grade_id: str, tag: str | None = None) -> dict:
    if not circuit_is_ready():
        raise RuntimeError("circuit is not ready")
    paths = _grade_paths(grade_id)
    if not paths["packed"].exists():
        raise FileNotFoundError(f"unknown grade_id {grade_id}")
    packed = json.loads(paths["packed"].read_text(encoding="utf-8"))
    public = json.loads(paths["public"].read_text(encoding="utf-8")) if paths["public"].exists() else {}
    tag = tag or grade_id
    pipeline = get_pipeline()
    grader = get_grader()
    tagged_proof = PROOF_DIR / f"{tag}_proof.json"
    tagged_witness = PROOF_DIR / f"{tag}_witness.json"
    tagged_input = PROOF_DIR / f"{tag}_input.json"
    tagged_packed = PROOF_DIR / f"{tag}_packed.json"

    with _prove_lock:
        proof = pipeline.prove(packed, scorer=grader.scorer, reuse_setup=True)
        shutil.copy2(proof.proof_path, tagged_proof)
        if pipeline.witness_path.exists():
            shutil.copy2(pipeline.witness_path, tagged_witness)
        if pipeline.data_path.exists():
            shutil.copy2(pipeline.data_path, tagged_input)
        shutil.copy2(paths["packed"], tagged_packed)

    pretty = {}
    if tagged_proof.exists():
        proof_json = json.loads(tagged_proof.read_text(encoding="utf-8"))
        pretty = proof_json.get("pretty_public_inputs") or {}

    public_inputs = {
        "rescaled_outputs": pretty.get("rescaled_outputs"),
        "rescaled_inputs": pretty.get("rescaled_inputs"),
    }
    final_score = _extract_score(pretty, fallback=public.get("score"))
    return {
        "proof_path": str(tagged_proof),
        "witness_path": str(tagged_witness) if tagged_witness.exists() else None,
        "packed_path": str(tagged_packed),
        "packed_inputs_hash": _sha256_json(packed),
        "proof_public_inputs": public_inputs,
        "final_score": final_score,
        "verified": proof.verified,
        "timings": proof.timings,
    }


def verify_proof(proof_path: str) -> dict:
    path = Path(proof_path)
    if not path.exists():
        return {"verified": False, "error": f"proof not found: {proof_path}", "pretty_public_inputs": None}
    try:
        pipeline = get_pipeline()
        ezkl = __import__("ezkl")
        from app.grader.zk.pipeline import run_ezkl

        ok = bool(
            run_ezkl(
                ezkl.verify,
                str(path),
                str(pipeline.settings_path),
                str(pipeline.vk_path),
                srs_path=str(pipeline.srs_path),
            )
        )
    except ZkUnavailable as exc:
        return {"verified": False, "error": str(exc), "pretty_public_inputs": None}
    except Exception as exc:
        return {"verified": False, "error": str(exc), "pretty_public_inputs": None}

    proof_json = json.loads(path.read_text(encoding="utf-8"))
    pretty = proof_json.get("pretty_public_inputs") or {}
    packed_path = path.with_name(path.name.replace("_proof.json", "_packed.json"))
    packed_hash = None
    if packed_path.exists():
        packed_hash = _sha256_json(json.loads(packed_path.read_text(encoding="utf-8")))
    return {
        "verified": ok,
        "pretty_public_inputs": pretty,
        "packed_inputs_hash": packed_hash,
        "final_score": _extract_score(pretty),
        "error": None if ok else "proof failed structural verification",
    }


def recompute_rubric_binding(
    criteria: list[str],
    reference: str = "",
    misconception_anchors: list[str | None] | None = None,
    extra_protected: list[str] | None = None,
) -> dict:
    return {
        "rubric_binding_hash": _sha256_json(
            {
                "criteria": criteria,
                "reference": reference or "",
                "misconception_anchors": [a or "" for a in (misconception_anchors or [])],
                "extra_protected": extra_protected or [],
            }
        )
    }
