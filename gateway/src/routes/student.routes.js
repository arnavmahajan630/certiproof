const express = require("express");
const multer = require("multer");
const fs = require("fs");
const pdfParse = require("pdf-parse");

const db = require("../db/client");
const evaluationPipeline = require("../services/evaluationPipeline");
const verifyService = require("../services/verifyService");
const scorecardService = require("../services/scorecardService");
const gradeReview = require("../services/gradeReview");
const { requireRole } = require("../middleware/roleAuth");
const { normalizeId } = require("../services/hashing");

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

function studentFacingCard(evaluationId) {
  const bundle = verifyService.getEvaluationBundle(evaluationId);
  if (!bundle) return null;
  const { evaluation, submission } = bundle;
  const dispute = db.prepare("SELECT * FROM disputes WHERE evaluation_id = ?").get(evaluationId);
  const overlay = gradeReview.fromDispute(evaluation.final_score, dispute);
  return {
    evaluation_id: evaluation.evaluation_id,
    student_id: submission.student_id,
    batch_id: submission.batch_id,
    final_score: evaluation.final_score,
    zk_score: overlay.zk_score,
    modified_score: overlay.modified_score,
    display_score: overlay.display_score,
    review_status: overlay.review_status,
    submitted_at: submission.submitted_at,
    evaluated_at: evaluation.evaluated_at,
    scorecard_generated_at: evaluation.scorecard_generated_at,
    proof_status: evaluation.proof_status,
  };
}

// POST /student/submissions — typed answer submission. Synchronous: the response only
// returns once the full pipeline (Zone1 -> witness commit -> Zone2/prove -> persist ->
// scorecard) has completed.
router.post("/submissions", requireRole("student"), async (req, res) => {
  const batch_id = normalizeId(req.body.batch_id);
  const student_id = normalizeId(req.body.student_id);
  const { answer_text } = req.body;
  if (!batch_id || !student_id || !answer_text) {
    return res.status(422).json({ error: "missing_fields", detail: "batch_id, student_id, answer_text are required" });
  }
  try {
    const result = await evaluationPipeline.submitAndEvaluate({
      batchId: batch_id,
      studentId: student_id,
      answerText: answer_text,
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

// GET /student/submissions/:submission_id — status + score once evaluated.
router.get("/submissions/:submission_id", (req, res) => {
  const submission = db.prepare("SELECT * FROM submissions WHERE submission_id = ?").get(req.params.submission_id);
  if (!submission) return res.status(404).json({ error: "submission_not_found" });
  const evaluation = db.prepare("SELECT * FROM evaluations WHERE submission_id = ?").get(req.params.submission_id);
  res.json({ submission, evaluation: evaluation || null });
});

// GET /student/evaluations?student_id=... — student-facing lookup. Answer text and
// cryptographic internals are omitted; the student only needs score + timestamps.
router.get("/evaluations", requireRole("student"), (req, res) => {
  const studentId = normalizeId(req.query.student_id);
  if (!studentId) {
    return res.status(422).json({ error: "missing_student_id", detail: "student_id is required" });
  }

  const evaluations = db
    .prepare(
      `SELECT
         s.submission_id,
         s.batch_id,
         s.student_id,
         s.input_source,
         s.submitted_at,
         e.evaluation_id,
         e.final_score,
         e.proof_status,
         e.evaluated_at,
         e.scorecard_generated_at,
         e.criterion_scores_json,
         ${gradeReview.DISPUTE_JOIN}
       FROM submissions s
       LEFT JOIN evaluations e ON e.submission_id = s.submission_id
       LEFT JOIN disputes d ON d.evaluation_id = e.evaluation_id
       WHERE s.student_id = ?
       ORDER BY s.submitted_at DESC`
    )
    .all(studentId);

  res.json({ student_id: studentId, evaluations: evaluations.map(gradeReview.attachToRow) });
});

// GET /student/evaluations/:evaluation_id/scorecard — download the PDF.
router.get("/evaluations/:evaluation_id/scorecard", (req, res) => {
  const evaluation = db.prepare("SELECT * FROM evaluations WHERE evaluation_id = ?").get(req.params.evaluation_id);
  if (!evaluation || !evaluation.scorecard_path) {
    return res.status(404).json({ error: "scorecard_not_found" });
  }
  res.download(evaluation.scorecard_path, `${req.params.evaluation_id}_scorecard.pdf`);
});

// POST /student/verify-scorecard — multipart PDF upload, integrity + full verify chain.
router.post("/verify-scorecard", upload.single("file"), async (req, res) => {
  if (!req.file) return res.status(422).json({ error: "missing_file" });

  let text;
  try {
    const parsed = await pdfParse(req.file.buffer);
    text = parsed.text;
  } catch (e) {
    return res.status(422).json({ error: "unreadable_pdf", detail: e.message });
  }

  const parsedLine = scorecardService.parseVerifyLine(text) || scorecardService.parseVerifyUrl(text);
  if (!parsedLine) {
    return res.status(422).json({
      overall_valid: false,
      checks: [{ name: "scorecard_parse", passed: false, detail: "could not find embedded VERIFY-ID in this PDF" }],
      diff: null,
      evaluation: null,
    });
  }

  const result = await verifyService.verifyScorecard(parsedLine.evaluationId, parsedLine.scorecardToken, req.file.buffer);
  res.json({ ...result, evaluation: studentFacingCard(parsedLine.evaluationId) });
});

// POST /student/verify-scorecard-scan — QR payload {evaluation_id, token}.
// Used when the student photographs the printed scorecard (bytes won't match the PDF hash).
router.post("/verify-scorecard-scan", requireRole("student"), async (req, res) => {
  const parsed =
    scorecardService.parseVerifyUrl(req.body?.qr_payload) ||
    (req.body?.evaluation_id && req.body?.token
      ? { evaluationId: String(req.body.evaluation_id).trim(), scorecardToken: String(req.body.token).trim() }
      : null);
  if (!parsed?.evaluationId || !parsed?.scorecardToken) {
    return res.status(422).json({
      overall_valid: false,
      checks: [{ name: "scorecard_parse", passed: false, detail: "QR did not contain an evaluation id and token" }],
      diff: null,
      evaluation: null,
    });
  }

  const result = await verifyService.verifyScorecardToken(parsed.evaluationId, parsed.scorecardToken);
  res.json({ ...result, evaluation: studentFacingCard(parsed.evaluationId) });
});

module.exports = router;
