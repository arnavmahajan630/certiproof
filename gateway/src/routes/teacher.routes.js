const express = require("express");
const multer = require("multer");

const db = require("../db/client");
const ml = require("../services/mlWorkerClient");
const auditChain = require("../services/auditChain");
const evaluationPipeline = require("../services/evaluationPipeline");
const gradeReview = require("../services/gradeReview");
const { sha256Hex, sha256Buffer, newId, normalizeId } = require("../services/hashing");
const { requireRole } = require("../middleware/roleAuth");

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

router.use(requireRole("teacher"));

// POST /teacher/batches — create + certify a batch.
router.post("/batches", async (req, res) => {
  const { rubric, certifiedBy } = req.body;
  if (!rubric || !Array.isArray(rubric.criteria) || rubric.criteria.length === 0) {
    return res.status(422).json({ error: "bad_rubric", detail: "rubric.criteria must be a non-empty array" });
  }
  if (rubric.criteria.length > 10) {
    return res.status(422).json({ error: "too_many_criteria", detail: "max 10 criteria" });
  }

  let zone1Hash, zone2Hash;
  try {
    [zone1Hash, zone2Hash] = await Promise.all([ml.zone1ModelHash(), ml.zone2ModelHash()]);
  } catch (e) {
    return res.status(502).json({ error: "ml_worker_unreachable", detail: e.message });
  }

  const batchId = newId("batch");
  const rubricJson = JSON.stringify(rubric);
  const rubricHash = sha256Hex(rubricJson);
  const certifiedAt = new Date().toISOString();

  db.prepare(
    `INSERT INTO exam_batches (batch_id, rubric_json, rubric_hash, zone1_model_hash, zone2_model_hash, certified_at, certified_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(batchId, rubricJson, rubricHash, zone1Hash.zone1_model_hash, zone2Hash.zone2_model_hash, certifiedAt, certifiedBy || req.actorId);

  auditChain.append("certify", batchId, rubricHash);

  res.status(201).json({
    batch_id: batchId,
    rubric_hash: rubricHash,
    zone1_model_hash: zone1Hash.zone1_model_hash,
    zone2_model_hash: zone2Hash.zone2_model_hash,
    certified_at: certifiedAt,
  });
});

// GET /teacher/batches/:batch_id/submissions — list for review.
router.get("/batches/:batch_id/submissions", (req, res) => {
  const batchId = normalizeId(req.params.batch_id);
  const rows = db
    .prepare(
      `SELECT s.*, e.evaluation_id, e.final_score, e.proof_status, e.criterion_scores_json, e.witness_hash,
              ${gradeReview.DISPUTE_JOIN}
       FROM submissions s
       LEFT JOIN evaluations e ON e.submission_id = s.submission_id
       LEFT JOIN disputes d ON d.evaluation_id = e.evaluation_id
       WHERE s.batch_id = ? ORDER BY s.submitted_at ASC`
    )
    .all(batchId);
  res.json({ submissions: rows.map(gradeReview.attachToRow) });
});

// POST /teacher/submissions/:batch_id/upload-answer-sheet — OCR ingestion (plan Part C).
router.post("/submissions/:batch_id/upload-answer-sheet", upload.single("file"), async (req, res) => {
  const batch_id = normalizeId(req.body?.batch_id) || normalizeId(req.params.batch_id);
  const student_id = normalizeId(req.body?.student_id);
  if (!req.file) return res.status(422).json({ error: "missing_file", detail: "file is required" });
  if (!student_id) return res.status(422).json({ error: "missing_student_id" });
  if (!batch_id) return res.status(422).json({ error: "missing_batch_id" });

  const batch = db.prepare("SELECT batch_id FROM exam_batches WHERE batch_id = ?").get(batch_id);
  if (!batch) {
    return res.status(404).json({ error: "batch_not_found", detail: `No certified batch with id '${batch_id}'` });
  }

  const answerSheetHash = sha256Buffer(req.file.buffer);

  let ocrResult;
  try {
    ocrResult = await ml.ocrTranscribe(req.file.buffer, req.file.originalname, req.file.mimetype);
  } catch (e) {
    // e.body is the ML-Worker's structured {error, detail} (see mlWorkerClient.js) when
    // the failure came from a clean HTTP error response; unwrap it for a legible message
    // instead of surfacing the raw "ML-Worker error 503: {...}" wrapper. Distinguish
    // "not configured" (no GEMINI_API_KEY set) from "configured but the live call failed"
    // (bad key, quota, network, unreadable image) so the Teacher view can say something
    // more useful than a generic failure.
    const inner = e.body?.detail || e.body;
    const errorType = inner?.error || "ocr_failure";
    const detail = inner?.detail || e.message;
    const status =
      errorType === "gemini_not_configured" ? 503 : errorType === "not_an_answer_sheet" ? 422 : 502;
    return res.status(status).json({ error: errorType, detail });
  }

  auditChain.append("ocr_transcribe", `${batch_id}:${student_id}`, answerSheetHash);

  try {
    const result = await evaluationPipeline.submitAndEvaluate({
      batchId: batch_id,
      studentId: student_id,
      answerText: ocrResult.answer_text,
      inputSource: "teacher_ocr",
      answerSheetHash,
    });
    res.status(201).json({ ...result, ocr_raw_response_hash: ocrResult.ocr_raw_response_hash, transcribed_text: ocrResult.answer_text });
  } catch (e) {
    if (e.code === "BATCH_NOT_FOUND") {
      return res.status(404).json({ error: "batch_not_found", detail: `No certified batch with id '${batch_id}'` });
    }
    res.status(502).json({ error: "evaluation_failure", detail: e.message });
  }
});

// POST /teacher/evaluations/:evaluation_id/override
router.post("/evaluations/:evaluation_id/override", (req, res) => {
  const { evaluation_id } = req.params;
  const { overriddenScore, reason } = req.body;
  const evaluation = db.prepare("SELECT * FROM evaluations WHERE evaluation_id = ?").get(evaluation_id);
  if (!evaluation) return res.status(404).json({ error: "evaluation_not_found" });
  if (typeof overriddenScore !== "number") {
    return res.status(422).json({ error: "bad_overridden_score" });
  }

  const overrideId = newId("override");
  const overriddenAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO overrides (override_id, evaluation_id, teacher_id, original_score, overridden_score, reason, overridden_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(overrideId, evaluation_id, req.actorId, evaluation.final_score, overriddenScore, reason || null, overriddenAt);

  auditChain.append("override", overrideId, sha256Hex(String(overriddenScore)));

  res.status(201).json({ override_id: overrideId, evaluation_id, original_score: evaluation.final_score, overridden_score: overriddenScore, overridden_at: overriddenAt });
});

function parseOptionalScore(value, field) {
  if (value == null || value === "") return { ok: true, score: null };
  const score = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(score)) return { ok: false, error: field };
  return { ok: true, score };
}

// POST /teacher/evaluations/:evaluation_id/dispute
// Teacher 1 flags the ZK score. Does not mutate evaluations, proofs, or the audit chain.
router.post("/evaluations/:evaluation_id/dispute", (req, res) => {
  const { evaluation_id } = req.params;
  const { reason, proposedScore } = req.body || {};
  const evaluation = db.prepare("SELECT * FROM evaluations WHERE evaluation_id = ?").get(evaluation_id);
  if (!evaluation) return res.status(404).json({ error: "evaluation_not_found" });

  const trimmedReason = typeof reason === "string" ? reason.trim() : "";
  if (!trimmedReason) return res.status(422).json({ error: "missing_reason", detail: "a dispute reason is required" });

  const parsed = parseOptionalScore(proposedScore, "bad_proposed_score");
  if (!parsed.ok) return res.status(422).json({ error: parsed.error });

  const existing = db.prepare("SELECT * FROM disputes WHERE evaluation_id = ?").get(evaluation_id);
  if (existing) {
    const detail =
      existing.status === "resolved"
        ? "Teacher 2 already set the final grade for this evaluation"
        : "This score is already transferred to Teacher 2";
    return res.status(409).json({ error: "already_disputed", detail, ...gradeReview.fromDispute(evaluation.final_score, existing) });
  }

  const disputeId = newId("dispute");
  const raisedAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO disputes
       (dispute_id, evaluation_id, raised_by, reason, proposed_score, status, assigned_to, raised_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(disputeId, evaluation_id, req.actorId, trimmedReason, parsed.score, "pending_teacher2", "teacher_2", raisedAt);

  const dispute = db.prepare("SELECT * FROM disputes WHERE dispute_id = ?").get(disputeId);
  res.status(201).json({
    dispute_id: disputeId,
    evaluation_id,
    zk_score: evaluation.final_score,
    ...gradeReview.fromDispute(evaluation.final_score, dispute),
  });
});

// POST /teacher/evaluations/:evaluation_id/final-grade
// Teacher 2 sets modified marks. Accepted as the displayed grade; ZK record is unchanged.
router.post("/evaluations/:evaluation_id/final-grade", (req, res) => {
  const { evaluation_id } = req.params;
  const { finalScore, reason } = req.body || {};
  const evaluation = db.prepare("SELECT * FROM evaluations WHERE evaluation_id = ?").get(evaluation_id);
  if (!evaluation) return res.status(404).json({ error: "evaluation_not_found" });

  const parsed = parseOptionalScore(finalScore, "bad_final_score");
  if (!parsed.ok || parsed.score == null) {
    return res.status(422).json({ error: "bad_final_score", detail: "finalScore must be a number" });
  }

  const dispute = db.prepare("SELECT * FROM disputes WHERE evaluation_id = ?").get(evaluation_id);
  if (!dispute) {
    return res.status(409).json({ error: "not_disputed", detail: "Teacher 1 must dispute this score before Teacher 2 can set a final grade" });
  }
  if (dispute.status === "resolved") {
    return res.status(409).json({ error: "already_resolved", detail: "Teacher 2 has already set the final grade", ...gradeReview.fromDispute(evaluation.final_score, dispute) });
  }

  const resolvedAt = new Date().toISOString();
  const teacher2Reason = typeof reason === "string" && reason.trim() ? reason.trim() : null;
  db.prepare(
    `UPDATE disputes
     SET status = ?, teacher2_id = ?, teacher2_score = ?, teacher2_reason = ?, resolved_at = ?
     WHERE dispute_id = ?`
  ).run("resolved", req.actorId, parsed.score, teacher2Reason, resolvedAt, dispute.dispute_id);

  const updated = db.prepare("SELECT * FROM disputes WHERE dispute_id = ?").get(dispute.dispute_id);
  res.status(201).json({
    dispute_id: updated.dispute_id,
    evaluation_id,
    zk_score: evaluation.final_score,
    ...gradeReview.fromDispute(evaluation.final_score, updated),
  });
});

module.exports = router;
