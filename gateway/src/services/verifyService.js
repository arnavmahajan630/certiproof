const db = require("../db/client");
const ml = require("./mlWorkerClient");
const auditChain = require("./auditChain");
const { sha256Hex } = require("./hashing");
const { rubricToGradePayload } = require("./rubric");

function gradeResultJson(evaluation) {
  return evaluation.grade_result_json || evaluation.criterion_scores_json || "";
}

function getEvaluationBundle(evaluationId) {
  const evaluation = db.prepare("SELECT * FROM evaluations WHERE evaluation_id = ?").get(evaluationId);
  if (!evaluation) return null;
  const submission = db.prepare("SELECT * FROM submissions WHERE submission_id = ?").get(evaluation.submission_id);
  const batch = db.prepare("SELECT * FROM exam_batches WHERE batch_id = ?").get(submission.batch_id);
  return { evaluation, submission, batch };
}

function derivedFinalScore(proofPublicInputs) {
  const outputs = proofPublicInputs?.rescaled_outputs;
  if (Array.isArray(outputs) && outputs.length >= 2 && outputs[1]?.length) {
    return Math.round(Number(outputs[1][0]));
  }
  if (Array.isArray(outputs) && outputs[0]?.length) {
    return Math.round(Number(outputs[0][outputs[0].length - 1]));
  }
  return null;
}

async function runVerification(evaluationId) {
  const bundle = getEvaluationBundle(evaluationId);
  const checks = [];
  let diff = null;

  if (!bundle) {
    return {
      overall_valid: false,
      checks: [{ name: "lookup", passed: false, detail: "evaluation_id not found" }],
      diff: null,
    };
  }
  const { evaluation, batch } = bundle;

  let check1Passed = false;
  let check1Detail = null;
  let verifyResult = null;
  try {
    verifyResult = await ml.verifyProof(evaluation.proof_path);
    if (!verifyResult.verified) {
      check1Detail = verifyResult.error || "proof failed structural verification";
    } else {
      const stored = JSON.parse(evaluation.proof_public_inputs_json || "null");
      const embeddedOutputs = verifyResult.pretty_public_inputs?.rescaled_outputs ?? null;
      if (JSON.stringify(stored?.rescaled_outputs ?? null) !== JSON.stringify(embeddedOutputs)) {
        check1Detail = "stored proof_public_inputs_json does not match values embedded in the proof file";
        diff = diff || {};
        diff.proof_public_inputs = { expected: embeddedOutputs, found: stored?.rescaled_outputs };
      } else {
        const parsedInputs = JSON.parse(evaluation.proof_public_inputs_json);
        const derived = derivedFinalScore(parsedInputs);
        if (derived == null || Number(derived) !== Number(evaluation.final_score)) {
          check1Detail = "stored final_score does not match the value derived from proof_public_inputs_json";
          diff = diff || {};
          diff.final_score = { expected: String(derived), found: String(evaluation.final_score) };
        } else {
          check1Passed = true;
        }
      }
    }
  } catch (e) {
    check1Detail = e.message;
  }
  checks.push({ name: "proof_validity", passed: check1Passed, detail: check1Passed ? null : check1Detail });

  let bindingPassed = false;
  let bindingDetail = null;
  if (verifyResult?.verified) {
    const storedPacked = evaluation.packed_inputs_hash;
    const proofPacked = verifyResult.packed_inputs_hash;
    if (!storedPacked) {
      bindingDetail = "evaluation has no packed_inputs_hash";
    } else if (!proofPacked) {
      bindingDetail = "packed embeddings file next to the proof is missing — cannot bind public inputs";
    } else if (proofPacked !== storedPacked) {
      bindingDetail = "packed embeddings on disk do not match the hash stored at prove time";
      diff = diff || {};
      diff.packed_inputs_hash = { expected: storedPacked, found: proofPacked };
    } else {
      try {
        const rubric = JSON.parse(batch.rubric_json);
        const payload = rubricToGradePayload(rubric, "");
        const recomputed = await ml.recomputeRubricBinding({
          criteria: payload.criteria,
          reference: payload.reference,
          misconception_anchors: payload.misconception_anchors,
          extra_protected: payload.extra_protected,
        });
        if (recomputed.rubric_binding_hash !== evaluation.rubric_binding_hash) {
          bindingDetail =
            "the proven rubric binding does not match this batch's current rubric — possible score tampering or wrong-batch re-association";
          diff = diff || {};
          diff.rubric_binding_hash = {
            expected: evaluation.rubric_binding_hash,
            found: recomputed.rubric_binding_hash,
          };
        } else {
          bindingPassed = true;
        }
      } catch (e) {
        bindingDetail = `could not recompute rubric binding: ${e.message}`;
      }
    }
  } else {
    bindingDetail = "skipped — proof did not structurally verify (see proof_validity)";
  }
  checks.push({ name: "input_binding", passed: bindingPassed, detail: bindingPassed ? null : bindingDetail });

  const storedGrade = gradeResultJson(evaluation);
  const recomputedWitnessHash = sha256Hex(storedGrade);
  const witnessPassed = recomputedWitnessHash === evaluation.witness_hash;
  if (!witnessPassed) {
    diff = diff || {};
    diff.witness_hash = { expected: evaluation.witness_hash, found: recomputedWitnessHash };
  }
  checks.push({
    name: "witness_hash",
    passed: witnessPassed,
    detail: witnessPassed ? null : "hash(stored grade result) does not match the witness_hash committed before proving",
  });

  let check3Passed = false;
  let check3Detail = null;
  try {
    const hashes = await ml.modelHash();
    const mismatches = [];
    if (hashes.zone1_model_hash !== batch.zone1_model_hash) mismatches.push("embedder_hash");
    if (hashes.zone2_model_hash !== batch.zone2_model_hash) mismatches.push("circuit_hash");
    const recomputedRubricHash = sha256Hex(batch.rubric_json);
    if (recomputedRubricHash !== batch.rubric_hash) {
      mismatches.push("rubric_hash");
      diff = diff || {};
      diff.rubric_hash = { expected: batch.rubric_hash, found: recomputedRubricHash };
    }
    if (mismatches.length > 0) {
      check3Detail = `drifted from certification: ${mismatches.join(", ")}`;
      diff = diff || {};
      if (mismatches.includes("embedder_hash")) {
        diff.zone1_model_hash = { expected: batch.zone1_model_hash, found: hashes.zone1_model_hash };
      }
      if (mismatches.includes("circuit_hash")) {
        diff.zone2_model_hash = { expected: batch.zone2_model_hash, found: hashes.zone2_model_hash };
      }
    } else {
      check3Passed = true;
    }
  } catch (e) {
    check3Detail = `could not reach ML-Worker to confirm model commitment: ${e.message}`;
  }
  checks.push({ name: "model_rubric_commitment", passed: check3Passed, detail: check3Detail });

  const integrity = auditChain.verifyChainIntegrity();
  checks.push({
    name: "audit_chain_integrity",
    passed: integrity.intact,
    detail: integrity.intact ? null : `chain broken at entry_id=${integrity.brokenAtEntryId}`,
  });

  const overall_valid = checks.every((c) => c.passed);
  return { overall_valid, checks, diff: overall_valid ? null : diff };
}

async function verifyScorecard(evaluationId, scorecardToken, uploadedPdfBuffer) {
  const evaluation = db.prepare("SELECT * FROM evaluations WHERE evaluation_id = ?").get(evaluationId);
  if (!evaluation) {
    return {
      overall_valid: false,
      checks: [{ name: "lookup", passed: false, detail: "evaluation_id not found" }],
      diff: null,
    };
  }

  const uploadedHash = sha256Hex(uploadedPdfBuffer);
  const scorecardHashPassed = uploadedHash === evaluation.scorecard_hash;
  const checks = [
    {
      name: "scorecard_hash",
      passed: scorecardHashPassed,
      detail: scorecardHashPassed ? null : "this scorecard has been modified since issuance",
    },
  ];
  if (!scorecardHashPassed) {
    return {
      overall_valid: false,
      checks,
      diff: { scorecard_hash: { expected: evaluation.scorecard_hash, found: uploadedHash } },
    };
  }

  const tokenPassed = scorecardToken === evaluation.scorecard_token;
  checks.push({
    name: "scorecard_token",
    passed: tokenPassed,
    detail: tokenPassed ? null : "scorecard token does not match this evaluation record",
  });
  if (!tokenPassed) {
    return { overall_valid: false, checks, diff: null };
  }

  const chainResult = await runVerification(evaluationId);
  return {
    overall_valid: chainResult.overall_valid,
    checks: [...checks, ...chainResult.checks],
    diff: chainResult.diff,
  };
}

async function verifyScorecardToken(evaluationId, scorecardToken) {
  const evaluation = db.prepare("SELECT * FROM evaluations WHERE evaluation_id = ?").get(evaluationId);
  if (!evaluation) {
    return {
      overall_valid: false,
      checks: [{ name: "lookup", passed: false, detail: "evaluation_id not found" }],
      diff: null,
    };
  }

  const tokenPassed = scorecardToken && scorecardToken === evaluation.scorecard_token;
  const checks = [
    {
      name: "scorecard_token",
      passed: !!tokenPassed,
      detail: tokenPassed ? null : "QR token does not match this evaluation's issued scorecard",
    },
  ];
  if (!tokenPassed) {
    return { overall_valid: false, checks, diff: null };
  }

  const chainResult = await runVerification(evaluationId);
  return {
    overall_valid: chainResult.overall_valid,
    checks: [...checks, ...chainResult.checks],
    diff: chainResult.diff,
  };
}

module.exports = { runVerification, verifyScorecard, verifyScorecardToken, getEvaluationBundle, gradeResultJson };
