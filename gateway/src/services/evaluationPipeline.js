const db = require("../db/client");
const ml = require("./mlWorkerClient");
const auditChain = require("./auditChain");
const { sha256Hex, witnessHashFromRawJson, newId, normalizeId } = require("./hashing");
const scorecardService = require("./scorecardService");

// Shared evaluation flow (api_contract.md "Evaluation pipeline" section). Order is
// load-bearing — do not reorder, in particular do not call /ezkl/prove before the
// witness_hash is committed.
async function submitAndEvaluate({ batchId, studentId, answerText, inputSource, answerSheetHash }) {
  batchId = normalizeId(batchId);
  studentId = normalizeId(studentId);
  const batch = db.prepare("SELECT * FROM exam_batches WHERE batch_id = ?").get(batchId);
  if (!batch) {
    const err = new Error(`batch ${batchId} not found`);
    err.code = "BATCH_NOT_FOUND";
    throw err;
  }
  const rubric = JSON.parse(batch.rubric_json);

  // Step 1: input_hash receipt, immediately.
  const submissionId = newId("sub");
  const inputHash = sha256Hex(answerText);
  const submittedAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO submissions (submission_id, batch_id, student_id, answer_text, input_hash, input_source, answer_sheet_hash, submitted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(submissionId, batchId, studentId, answerText, inputHash, inputSource, answerSheetHash || null, submittedAt);
  auditChain.append("submit", submissionId, inputHash);

  // Copy-case embedding — side channel. Must not affect grading or the audit chain.
  try {
    const embedded = await ml.embedAnswer(answerText);
    db.prepare(
      `INSERT INTO answer_embeddings (submission_id, embedding_json, embedder, created_at)
       VALUES (?, ?, ?, ?)`
    ).run(
      submissionId,
      JSON.stringify(embedded.embedding),
      embedded.embedder || "minilm-l6-v2",
      submittedAt
    );
  } catch (e) {
    console.error("copy embed skipped:", e.message);
  }

  // Step 2: Zone 1 scoring. reference_answer is optional -- Zone1Scorer.score() falls
  // back to criterion_text when it's absent, so rubrics without it are unaffected.
  const criteria = rubric.criteria.map((c) => ({
    criterion_text: c.criterion_text,
    weight: c.weight,
    reference_answer: c.reference_answer || null,
  }));
  const { raw: zone1Raw, parsed: zone1Parsed } = await ml.zone1Score(answerText, criteria);

  // Step 3: witness_hash committed BEFORE Zone 2 / proving — exact raw JSON string bytes.
  const witnessHash = witnessHashFromRawJson(zone1Raw);
  const evaluationId = newId("eval");
  auditChain.append("witness_commit", evaluationId, witnessHash);

  // Step 4: prove — same criterion_scores/rubric_weights just witness-committed.
  const proveResult = await ml.ezklProve(
    zone1Parsed.criterion_scores,
    zone1Parsed.rubric_weights,
    evaluationId
  );

  // Step 5: persist.
  const evaluatedAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO evaluations
       (evaluation_id, submission_id, criterion_scores_json, witness_hash, proof_public_inputs_json, poseidon_commitment, final_score, proof_path, proof_status, evaluated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    evaluationId,
    submissionId,
    zone1Raw,
    witnessHash,
    JSON.stringify(proveResult.proof_public_inputs),
    proveResult.poseidon_commitment,
    proveResult.final_score,
    proveResult.proof_path,
    "proved",
    evaluatedAt
  );
  auditChain.append("proof_generated", evaluationId, sha256Hex(proveResult.proof_path));

  // Step 6: scorecard.
  const scorecard = await scorecardService.generateScorecard(evaluationId);

  const evaluation = db.prepare("SELECT * FROM evaluations WHERE evaluation_id = ?").get(evaluationId);

  return {
    submission_id: submissionId,
    input_hash: inputHash,
    evaluation_id: evaluationId,
    evaluation,
    scorecard,
  };
}

module.exports = { submitAndEvaluate };
