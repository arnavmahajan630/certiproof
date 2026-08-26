const db = require("../db/client");
const ml = require("./mlWorkerClient");
const auditChain = require("./auditChain");
const { sha256Hex, witnessHashFromRawJson, newId, normalizeId } = require("./hashing");
const scorecardService = require("./scorecardService");
const { rubricToGradePayload } = require("./rubric");

function insertEvaluation({
  evaluationId,
  submissionId,
  gradeRaw,
  witnessHash,
  proofPublicInputsJson,
  packedInputsHash,
  rubricBindingHash,
  finalScore,
  proofPath,
  evaluatedAt,
}) {
  const hasLegacy = db.evaluationsHasLegacyScoresColumn && db.evaluationsHasLegacyScoresColumn();
  if (hasLegacy) {
    db.prepare(
      `INSERT INTO evaluations
         (evaluation_id, submission_id, criterion_scores_json, grade_result_json, witness_hash,
          proof_public_inputs_json, packed_inputs_hash, rubric_binding_hash, final_score, proof_path, proof_status, evaluated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      evaluationId,
      submissionId,
      gradeRaw,
      gradeRaw,
      witnessHash,
      proofPublicInputsJson,
      packedInputsHash,
      rubricBindingHash,
      finalScore,
      proofPath,
      "proved",
      evaluatedAt
    );
    return;
  }
  db.prepare(
    `INSERT INTO evaluations
       (evaluation_id, submission_id, grade_result_json, witness_hash,
        proof_public_inputs_json, packed_inputs_hash, rubric_binding_hash, final_score, proof_path, proof_status, evaluated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    evaluationId,
    submissionId,
    gradeRaw,
    witnessHash,
    proofPublicInputsJson,
    packedInputsHash,
    rubricBindingHash,
    finalScore,
    proofPath,
    "proved",
    evaluatedAt
  );
}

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

  const submissionId = newId("sub");
  const inputHash = sha256Hex(answerText);
  const submittedAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO submissions (submission_id, batch_id, student_id, answer_text, input_hash, input_source, answer_sheet_hash, submitted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(submissionId, batchId, studentId, answerText, inputHash, inputSource, answerSheetHash || null, submittedAt);
  auditChain.append("submit", submissionId, inputHash);

  const { parsed: gradeParsed } = await ml.grade(rubricToGradePayload(rubric, answerText));
  const gradeRaw = gradeParsed.result_json || JSON.stringify(gradeParsed.result);

  const witnessHash = witnessHashFromRawJson(gradeRaw);
  const evaluationId = newId("eval");
  auditChain.append("witness_commit", evaluationId, witnessHash);

  const proveResult = await ml.prove(gradeParsed.grade_id, evaluationId);

  const evaluatedAt = new Date().toISOString();
  insertEvaluation({
    evaluationId,
    submissionId,
    gradeRaw,
    witnessHash,
    proofPublicInputsJson: JSON.stringify(proveResult.proof_public_inputs),
    packedInputsHash: proveResult.packed_inputs_hash,
    rubricBindingHash: gradeParsed.rubric_binding_hash,
    finalScore: proveResult.final_score,
    proofPath: proveResult.proof_path,
    evaluatedAt,
  });
  auditChain.append("proof_generated", evaluationId, sha256Hex(proveResult.proof_path));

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
