import asyncio
import os

from fastapi import APIRouter, File, HTTPException, UploadFile
from pydantic import BaseModel

from app.grader import backend as grader
from app.grader.ml.criterion_scorer import N_CRITERIA
from app.ocr.gemini_client import GeminiNotConfigured, GeminiRequestFailed, NotAnAnswerSheet
from app.ocr.gemini_client import transcribe as gemini_transcribe

router = APIRouter()


class GradeRequest(BaseModel):
    answer: str
    criteria: list[str] | None = None
    reference: str = ""
    misconception_anchors: list[str | None] | None = None
    extra_protected: list[str] | None = None
    question_id: str | None = None


class ProveRequest(BaseModel):
    grade_id: str
    tag: str | None = None


class VerifyRequest(BaseModel):
    proof_path: str


class RubricBindingRequest(BaseModel):
    criteria: list[str]
    reference: str = ""
    misconception_anchors: list[str | None] | None = None
    extra_protected: list[str] | None = None


def _require_five(criteria: list[str]):
    if len(criteria) != N_CRITERIA:
        raise HTTPException(
            status_code=422,
            detail={
                "error": "bad_criteria_count",
                "detail": f"exactly {N_CRITERIA} rubric expectations are required",
            },
        )
    if any(not (c or "").strip() for c in criteria):
        raise HTTPException(
            status_code=422,
            detail={"error": "empty_criterion", "detail": "all five rubric expectations must be non-empty"},
        )


@router.post("/grade")
def grade(req: GradeRequest):
    criteria = list(req.criteria or [])
    reference = req.reference
    anchors = req.misconception_anchors
    extra = req.extra_protected
    if req.question_id and (not criteria or not any((c or "").strip() for c in criteria)):
        match = next((q for q in grader.questions() if q.get("question_id") == req.question_id), None)
        if not match:
            raise HTTPException(
                status_code=404,
                detail={"error": "unknown_question", "detail": req.question_id},
            )
        criteria = [item["expectation"] for item in match["criteria"]]
        reference = reference or match.get("reference_answer") or ""
        anchors = anchors or [item.get("misconception_anchor") or "" for item in match["criteria"]]
        extra = extra or match.get("protected_terms") or []
    _require_five(criteria)
    if not (req.answer or "").strip():
        raise HTTPException(
            status_code=422,
            detail={"error": "empty_answer", "detail": "answer is required"},
        )
    try:
        return grader.grade(
            answer=req.answer,
            criteria=criteria,
            reference=reference or "",
            misconception_anchors=anchors,
            extra_protected=extra,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"error": "grade_rejected", "detail": str(exc)}) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail={"error": "grade_failure", "detail": str(exc)}) from exc


@router.post("/prove")
def prove(req: ProveRequest):
    if not grader.circuit_is_ready():
        raise HTTPException(
            status_code=503,
            detail={"error": "circuit_not_ready", "detail": "EZKL circuit not built yet"},
        )
    try:
        return grader.prove(req.grade_id, tag=req.tag)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail={"error": "unknown_grade", "detail": str(exc)}) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail={"error": "proving_failure", "detail": str(exc)}) from exc


@router.post("/verify")
def verify(req: VerifyRequest):
    if not os.path.exists(req.proof_path):
        raise HTTPException(
            status_code=404,
            detail={"error": "proof_not_found", "detail": req.proof_path},
        )
    return grader.verify_proof(req.proof_path)


@router.post("/recompute-rubric-binding")
def recompute_rubric_binding(req: RubricBindingRequest):
    _require_five(req.criteria)
    return grader.recompute_rubric_binding(
        criteria=req.criteria,
        reference=req.reference,
        misconception_anchors=req.misconception_anchors,
        extra_protected=req.extra_protected,
    )


@router.get("/model-hash")
def model_hash():
    if not grader.circuit_is_ready():
        raise HTTPException(
            status_code=503,
            detail={"error": "circuit_not_ready", "detail": "EZKL circuit not built yet"},
        )
    return grader.model_hashes()


@router.get("/questions")
def questions():
    return {"questions": grader.questions()}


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
