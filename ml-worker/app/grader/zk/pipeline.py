"""EZKL compile / setup / prove / verify. Intended to run in WSL, not native Windows."""

from __future__ import annotations

import asyncio
import inspect
import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from app.grader.ml.criterion_scorer import CriterionScorer
from app.grader.paths import ARTIFACTS_DIR


class ZkUnavailable(RuntimeError):
    pass


def _import_ezkl():
    try:
        import ezkl  # type: ignore
    except ImportError as exc:
        raise ZkUnavailable("ezkl is not installed") from exc
    return ezkl


def run_ezkl(fn, *args, **kwargs):
    """Call ezkl from inside a running event loop.

    ezkl 23's get_srs uses asyncio.get_running_loop() internally, so invoking
    it from plain sync code raises RuntimeError: no running event loop.
    """

    async def _invoke():
        try:
            result = fn(*args, **kwargs)
        except TypeError:
            if "srs_path" not in kwargs:
                raise
            retry = dict(kwargs)
            retry.pop("srs_path")
            result = fn(*args, **retry)
        if inspect.isawaitable(result):
            return await result
        return result

    def _run():
        return asyncio.run(_invoke())

    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return _run()
    with ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(_run).result()


@dataclass
class ProofResult:
    proof_path: Path
    verified: bool
    settings_path: Path
    vk_path: Path
    timings: dict


class ZkPipeline:
    def __init__(self, artifacts_dir: Path | None = None) -> None:
        self.root = artifacts_dir or ARTIFACTS_DIR
        self.root.mkdir(parents=True, exist_ok=True)
        self.onnx_path = self.root / "criterion_scorer.onnx"
        self.settings_path = self.root / "settings.json"
        self.compiled_path = self.root / "model.compiled"
        self.pk_path = self.root / "pk.key"
        self.vk_path = self.root / "vk.key"
        self.srs_path = self.root / "kzg.srs"
        self.witness_path = self.root / "witness.json"
        self.proof_path = self.root / "proof.json"
        self.data_path = self.root / "input.json"
        self.packed_path = self.root / "packed_inputs.json"
        self.timing_path = self.root / "prove_timing.json"

    def export_onnx(self, scorer: CriterionScorer | None = None) -> Path:
        import torch

        from app.grader.ml.criterion_scorer import EMBED_DIM, N_CHUNKS, N_CRITERIA

        model = scorer or CriterionScorer()
        model.eval()
        dummy = {
            "answer_chunks": torch.zeros(1, N_CHUNKS, EMBED_DIM),
            "reference": torch.zeros(1, EMBED_DIM),
            "criteria": torch.zeros(1, N_CRITERIA, EMBED_DIM),
            "contradictions": torch.zeros(1, N_CRITERIA, EMBED_DIM),
            "contradiction_mask": torch.ones(1, N_CRITERIA),
            "chunk_mask": torch.ones(1, N_CHUNKS),
        }
        export_kwargs = dict(
            input_names=list(dummy.keys()),
            output_names=["earned", "score", "features"],
            opset_version=13,
        )
        try:
            torch.onnx.export(
                model,
                tuple(dummy[name] for name in dummy),
                str(self.onnx_path),
                dynamo=False,
                **export_kwargs,
            )
        except TypeError:
            torch.onnx.export(
                model,
                tuple(dummy[name] for name in dummy),
                str(self.onnx_path),
                **export_kwargs,
            )
        return self.onnx_path

    def write_input(self, packed: dict[str, list]) -> Path:
        ordered = [
            packed["answer_chunks"],
            packed["reference"],
            packed["criteria"],
            packed["contradictions"],
            packed["contradiction_mask"],
            packed["chunk_mask"],
        ]
        payload = {"input_data": [_flatten(item) for item in ordered]}
        self.data_path.write_text(json.dumps(payload), encoding="utf-8")
        self.packed_path.write_text(json.dumps(packed), encoding="utf-8")
        return self.data_path

    def setup(self) -> None:
        import time

        ezkl = _import_ezkl()
        if not self.onnx_path.exists():
            self.export_onnx()
        t0 = time.perf_counter()
        py_run_args = ezkl.PyRunArgs()
        py_run_args.input_visibility = "public"
        py_run_args.output_visibility = "public"
        py_run_args.param_visibility = "fixed"
        py_run_args.input_scale = 8
        py_run_args.param_scale = 8
        run_ezkl(
            ezkl.gen_settings,
            str(self.onnx_path),
            str(self.settings_path),
            py_run_args=py_run_args,
        )
        if self.data_path.exists():
            try:
                run_ezkl(
                    ezkl.calibrate_settings,
                    str(self.data_path),
                    str(self.onnx_path),
                    str(self.settings_path),
                    "resources",
                )
            except Exception as exc:
                print(f"calibrate skipped: {exc}")
        run_ezkl(
            ezkl.compile_circuit,
            str(self.onnx_path),
            str(self.compiled_path),
            str(self.settings_path),
        )
        run_ezkl(
            ezkl.get_srs,
            settings_path=str(self.settings_path),
            srs_path=str(self.srs_path),
        )
        run_ezkl(
            ezkl.setup,
            str(self.compiled_path),
            str(self.vk_path),
            str(self.pk_path),
            srs_path=str(self.srs_path),
        )
        print(f"ezkl setup {time.perf_counter() - t0:.1f}s")

    def prove(
        self,
        packed: dict[str, list],
        scorer: CriterionScorer | None = None,
        reuse_setup: bool = True,
    ) -> ProofResult:
        import time

        ezkl = _import_ezkl()
        if not self.onnx_path.exists():
            self.export_onnx(scorer)
        self.write_input(packed)
        if not (reuse_setup and self.pk_path.exists() and self.compiled_path.exists()):
            self.setup()

        timings: dict = {}
        t0 = time.perf_counter()
        run_ezkl(
            ezkl.gen_witness,
            str(self.data_path),
            str(self.compiled_path),
            str(self.witness_path),
            srs_path=str(self.srs_path),
        )
        run_ezkl(
            ezkl.prove,
            str(self.witness_path),
            str(self.compiled_path),
            str(self.pk_path),
            str(self.proof_path),
            srs_path=str(self.srs_path),
        )
        timings["prove_s"] = round(time.perf_counter() - t0, 3)

        t0 = time.perf_counter()
        verified = bool(
            run_ezkl(
                ezkl.verify,
                str(self.proof_path),
                str(self.settings_path),
                str(self.vk_path),
                srs_path=str(self.srs_path),
            )
        )
        timings["verify_s"] = round(time.perf_counter() - t0, 3)
        timings["verified"] = verified
        timings["proof_bytes"] = self.proof_path.stat().st_size if self.proof_path.exists() else 0
        self.timing_path.write_text(json.dumps(timings, indent=2), encoding="utf-8")
        return ProofResult(
            proof_path=self.proof_path,
            verified=verified,
            settings_path=self.settings_path,
            vk_path=self.vk_path,
            timings=timings,
        )

    def prove_from_artifacts(self) -> ProofResult:
        if not self.data_path.exists():
            raise FileNotFoundError(f"missing {self.data_path}")
        packed = (
            json.loads(self.packed_path.read_text(encoding="utf-8"))
            if self.packed_path.exists()
            else None
        )
        if packed is None:
            raise FileNotFoundError(
                f"missing {self.packed_path}. Grade once in the app, then prove."
            )
        return self.prove(packed)

    def verify(self) -> bool:
        ezkl = _import_ezkl()
        return bool(
            run_ezkl(
                ezkl.verify,
                str(self.proof_path),
                str(self.settings_path),
                str(self.vk_path),
                srs_path=str(self.srs_path),
            )
        )


def _flatten(value) -> list:
    array = np.asarray(value, dtype=np.float32)
    return array.reshape(-1).tolist()
