const express = require("express");
const multer = require("multer");

const db = require("../db/client");
const ml = require("../services/mlWorkerClient");
const auditChain = require("../services/auditChain");
const evaluationPipeline = require("../services/evaluationPipeline");
const { sha256Hex, sha256Buffer, newId, normalizeId } = require("../services/hashing");
const { requireRole } = require("../middleware/roleAuth");
const { normalizeRubric, validateRubric } = require("../services/rubric");

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

router.use(requireRole("teacher"));

router.get("/questions", async (req, res) => {
  try {
    const data = await ml.questions();
    res.json(data);
  } catch (e) {
    res.status(502).json({ error: "ml_worker_unreachable", detail: e.message });
  }
});

router.post("/batches", async (req, res) => {
  const { rubric, certifiedBy } = req.body;
  const check = validateRubric(rubric);
  if (!check.ok) return res.status(422).json({ error: check.error, detail: check.detail });

  let hashes;
  try {
    hashes = await ml.modelHash();
  } catch (e) {
    return res.status(502).json({ error: "ml_worker_unreachable", detail: e.message });
  }

  const normalized = normalizeRubric(rubric);
  const batchId = newId("batch");
  const rubricJson = JSON.stringify(normalized);
  const rubricHash = sha256Hex(rubricJson);
  const certifiedAt = new Date().toISOString();

  db.prepare(
    `INSERT INTO exam_batches (batch_id, rubric_json, rubric_hash, zone1_model_hash, zone2_model_hash, certified_at, certified_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    batchId,
    rubricJson,
    rubricHash,
    hashes.zone1_model_hash,
    hashes.zone2_model_hash,
    certifiedAt,
    certifiedBy || req.actorId
  );

  auditChain.append("certify", batchId, rubricHash);

  res.status(201).json({
    batch_id: batchId,
    rubric_hash: rubricHash,
    zone1_model_hash: hashes.zone1_model_hash,
    zone2_model_hash: hashes.zone2_model_hash,
    embedder_hash: hashes.embedder_hash,
    circuit_hash: hashes.circuit_hash,
    certified_at: certifiedAt,
  });
});

router.get("/batches/:batch_id/submissions", (req, res) => {
  const batchId = normalizeId(req.params.batch_id);
  const rows = db
    .prepare(
      `SELECT s.*, e.evaluation_id, e.final_score, e.proof_status, ${db.gradeResultSelectSql("e")}, e.witness_hash
       FROM submissions s LEFT JOIN evaluations e ON e.submission_id = s.submission_id
       WHERE s.batch_id = ? ORDER BY s.submitted_at ASC`
    )
    .all(batchId);
  res.json({ submissions: rows });
});

router.post("/submissions/:batch_id/typed-answer", async (req, res) => {
  const batch_id = normalizeId(req.body?.batch_id) || normalizeId(req.params.batch_id);
  const student_id = normalizeId(req.body?.student_id);
  const answer_text = req.body?.answer_text;
  if (!student_id) return res.status(422).json({ error: "missing_student_id" });
  if (!batch_id) return res.status(422).json({ error: "missing_batch_id" });
  if (!answer_text || !String(answer_text).trim()) {
    return res.status(422).json({ error: "missing_answer_text" });
  }

  try {
    const result = await evaluationPipeline.submitAndEvaluate({
      batchId: batch_id,
      studentId: student_id,
      answerText: String(answer_text),
      inputSource: "student_typed",
    });
    res.status(201).json(result);
  } catch (e) {
    if (e.code === "BATCH_NOT_FOUND") {
      return res.status(404).json({ error: "batch_not_found", detail: `No certified batch with id '${batch_id}'` });
    }
    res.status(502).json({ error: "evaluation_failure", detail: e.message });
  }
});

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

router.post("/evaluations/:evaluation_id/override", (req, res) => {
  const { evaluation_id } = req.params;
  const { overriddenScore, reason } = req.body;
  const evaluation = db.prepare("SELECT * FROM evaluations WHERE evaluation_id = ?").get(evaluation_id);
  if (!evaluation) return res.status(404).json({ error: "evaluation_not_found" });
  if (!Number.isInteger(overriddenScore) || overriddenScore < 0 || overriddenScore > 5) {
    return res.status(422).json({ error: "bad_overridden_score", detail: "overriddenScore must be an integer 0–5" });
  }

  const overrideId = newId("override");
  const overriddenAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO overrides (override_id, evaluation_id, teacher_id, original_score, overridden_score, reason, overridden_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(overrideId, evaluation_id, req.actorId, evaluation.final_score, overriddenScore, reason || null, overriddenAt);

  auditChain.append("override", overrideId, sha256Hex(String(overriddenScore)));

  res.status(201).json({
    override_id: overrideId,
    evaluation_id,
    original_score: evaluation.final_score,
    overridden_score: overriddenScore,
    overridden_at: overriddenAt,
  });
});

module.exports = router;
