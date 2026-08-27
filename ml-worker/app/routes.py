import asyncio
import os
import uuid

from fastapi import APIRouter, File, HTTPException, UploadFile
from pydantic import BaseModel

from app.ocr.gemini_client import GeminiNotConfigured, GeminiRequestFailed, NotAnAnswerSheet
from app.ocr.gemini_client import transcribe as gemini_transcribe
from app.zk import ezkl_pipeline as zk
from app.zone1.encoder import MAX_CRITERIA, get_scorer
from app.zone2 import infer as zone2_infer
from app import copy_embed

router = APIRouter()

PROOF_DIR = os.path.join(os.path.dirname(__file__), "models", "proofs")
os.makedirs(PROOF_DIR, exist_ok=True)


class Criterion(BaseModel):
    criterion_text: str
    weight: float
    reference_answer: str | None = None


class Zone1Request(BaseModel):
    answer_text: str
    criteria: list[Criterion]


class Zone2Request(BaseModel):
    criterion_scores: list[float]
    rubric_weights: list[float]


class ProveRequest(BaseModel):
    criterion_scores: list[float]
    rubric_weights: list[float]
    tag: str | None = None


class VerifyRequest(BaseModel):
    proof_path: str


class RecomputeCommitmentRequest(BaseModel):
    criterion_scores: list[float]
    rubric_weights: list[float]
    tag: str | None = None


class EmbedRequest(BaseModel):
    text: str


def _validate_vec(name: str, v: list[float]):
    if len(v) != MAX_CRITERIA:
        raise HTTPException(
            status_code=422,
            detail={"error": "bad_input_shape", "detail": f"{name} must have exactly {MAX_CRITERIA} entries (padded)"},
        )


@router.post("/zone1/score")
def zone1_score(req: Zone1Request):
    if not (1 <= len(req.criteria) <= MAX_CRITERIA):
        raise HTTPException(
            status_code=422,
            detail={"error": "bad_criteria_count", "detail": "criteria count must be 1..10"},
        )
    try:
        scorer = get_scorer()
        result = scorer.score(req.answer_text, [c.model_dump() for c in req.criteria])
    except Exception as e:
        raise HTTPException(status_code=500, detail={"error": "zone1_failure", "detail": str(e)})
    return result


@router.post("/zone2/evaluate")
def zone2_evaluate(req: Zone2Request):
    _validate_vec("criterion_scores", req.criterion_scores)
    _validate_vec("rubric_weights", req.rubric_weights)
    try:
        final_score = zone2_infer.evaluate(req.criterion_scores, req.rubric_weights)
    except Exception as e:
        raise HTTPException(status_code=500, detail={"error": "zone2_failure", "detail": str(e)})
    return {"final_score": final_score}


@router.post("/ezkl/prove")
def ezkl_prove(req: ProveRequest):
    _validate_vec("criterion_scores", req.criterion_scores)
    _validate_vec("rubric_weights", req.rubric_weights)
    if not zk.circuit_is_ready():
        raise HTTPException(
            status_code=503,
            detail={"error": "circuit_not_ready", "detail": "EZKL circuit not built — run build_circuit() at startup"},
        )
    tag = req.tag or uuid.uuid4().hex
    try:
        result = zk.prove(req.criterion_scores, req.rubric_weights, PROOF_DIR, tag=tag)
    except Exception as e:
        raise HTTPException(status_code=500, detail={"error": "proving_failure", "detail": str(e)})
    return result


@router.post("/ezkl/recompute-commitment")
def ezkl_recompute_commitment(req: RecomputeCommitmentRequest):
    """Eval 1.5: independently recompute Poseidon(criterion_scores ++ rubric_weights)
    from arbitrary (typically DB-stored) values — the Gateway's /verify calls this
    with the stored values and compares against the proof's own embedded commitment
    (see /ezkl/verify's `embedded_poseidon_commitment`) and/or the stored
    `poseidon_commitment` column."""
    _validate_vec("criterion_scores", req.criterion_scores)
    _validate_vec("rubric_weights", req.rubric_weights)
    if not zk.circuit_is_ready():
        raise HTTPException(
            status_code=503,
            detail={"error": "circuit_not_ready", "detail": "EZKL circuit not built"},
        )
    tag = req.tag or uuid.uuid4().hex
    try:
        commitment = zk.recompute_poseidon_commitment(req.criterion_scores, req.rubric_weights, tag=tag)
    except Exception as e:
        raise HTTPException(status_code=500, detail={"error": "commitment_recompute_failure", "detail": str(e)})
    return {"poseidon_commitment": commitment}


@router.post("/ezkl/verify")
def ezkl_verify(req: VerifyRequest):
    if not os.path.exists(req.proof_path):
        raise HTTPException(
            status_code=404,
            detail={"error": "proof_not_found", "detail": req.proof_path},
        )
    return zk.verify(req.proof_path)


@router.get("/zone2/model-hash")
def zone2_model_hash():
    if not zk.circuit_is_ready():
        raise HTTPException(
            status_code=503,
            detail={"error": "circuit_not_ready", "detail": "EZKL circuit not built yet"},
        )
    return {"zone2_model_hash": zk.read_model_hash()}


@router.get("/zone1/model-hash")
def zone1_model_hash():
    return {"zone1_model_hash": get_scorer().model_hash()}


@router.post("/embed")
def embed_text(req: EmbedRequest):
    """MiniLM vector for copy-case detection. Independent of Zone 1 / EZKL."""
    try:
        embedding = copy_embed.embed(req.text if req.text is not None else "")
    except Exception as e:
        raise HTTPException(status_code=500, detail={"error": "embed_failure", "detail": str(e)})
    return {"embedding": embedding, "embedder": copy_embed.EMBEDDER_ID}


@router.post("/ocr/transcribe")
async def ocr_transcribe(file: UploadFile = File(...)):
    image_bytes = await file.read()
    if not image_bytes:
        raise HTTPException(status_code=422, detail={"error": "empty_file", "detail": "no image data received"})
    try:
        loop = asyncio.get_event_loop()
        result = await loop.run_in_executor(
            None, gemini_transcribe, image_bytes, file.content_type or "image/jpeg"
        )
    except GeminiNotConfigured as e:
        raise HTTPException(status_code=503, detail={"error": "gemini_not_configured", "detail": str(e)})
    except NotAnAnswerSheet as e:
        raise HTTPException(status_code=422, detail={"error": "not_an_answer_sheet", "detail": str(e)})
    except GeminiRequestFailed as e:
        raise HTTPException(status_code=502, detail={"error": "ocr_failure", "detail": str(e)})
    except Exception as e:
        raise HTTPException(status_code=502, detail={"error": "ocr_failure", "detail": str(e)})
    return result
