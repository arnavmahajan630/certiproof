const db = require("../db/client");
const ml = require("./mlWorkerClient");
const auditChain = require("./auditChain");
const { sha256Hex } = require("./hashing");

function getEvaluationBundle(evaluationId) {
  const evaluation = db.prepare("SELECT * FROM evaluations WHERE evaluation_id = ?").get(evaluationId);
  if (!evaluation) return null;
  const submission = db.prepare("SELECT * FROM submissions WHERE submission_id = ?").get(evaluation.submission_id);
  const batch = db.prepare("SELECT * FROM exam_batches WHERE batch_id = ?").get(submission.batch_id);
  return { evaluation, submission, batch };
}

// The four-check chain (doc 00 Section 8 / api_contract.md).
// Returns { overall_valid, checks: [...], diff }.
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
  const { evaluation, submission, batch } = bundle;

  // Check 1: proof validity — two sub-steps.
  // (a) structural: does the proof file itself verify against the vk?
  // (b) binding: does the DB's stored proof_public_inputs_json match what's
  //     actually embedded in that proof file (pretty_public_inputs)?
  let check1Passed = false;
  let check1Detail = null;
  try {
    const v = await ml.ezklVerify(evaluation.proof_path);
    if (!v.verified) {
      check1Detail = v.error || "proof failed structural verification";
    } else {
      const storedInputs = JSON.stringify(JSON.parse(evaluation.proof_public_inputs_json || "null"));
      const embeddedInputs = JSON.stringify({
        rescaled_inputs: v.pretty_public_inputs.rescaled_inputs,
        rescaled_outputs: v.pretty_public_inputs.rescaled_outputs,
      });
      if (storedInputs !== embeddedInputs) {
        check1Detail = "stored proof_public_inputs_json does not match values embedded in the proof file";
        diff = diff || {};
        diff.proof_public_inputs = { expected: embeddedInputs, found: storedInputs };
      } else {
        // proof_public_inputs_json matches the proof file itself — but final_score is a
        // separate denormalized column, written once at evaluation time from that same
        // response. Re-derive it from proof_public_inputs_json and confirm the stored
        // final_score wasn't independently edited after the fact (it's cheap to edit
        // final_score alone while leaving proof_public_inputs_json untouched, and that
        // must not silently pass).
        const parsedInputs = JSON.parse(evaluation.proof_public_inputs_json);
        const derivedFinalScore = parseFloat(parsedInputs.rescaled_outputs[0][0]);
        if (derivedFinalScore !== evaluation.final_score) {
          check1Detail = "stored final_score does not match the value derived from proof_public_inputs_json";
          diff = diff || {};
          diff.final_score = { expected: String(derivedFinalScore), found: String(evaluation.final_score) };
        } else {
          check1Passed = true;
        }
      }
    }
  } catch (e) {
    check1Detail = e.message;
  }
  checks.push({ name: "proof_validity", passed: check1Passed, detail: check1Passed ? null : check1Detail });

  // Check 2: witness_hash — re-hash the exact stored criterion_scores_json string bytes.
  const recomputedWitnessHash = sha256Hex(evaluation.criterion_scores_json);
  const check2Passed = recomputedWitnessHash === evaluation.witness_hash;
  if (!check2Passed) {
    diff = diff || {};
    diff.witness_hash = { expected: evaluation.witness_hash, found: recomputedWitnessHash };
  }
  checks.push({
    name: "witness_hash",
    passed: check2Passed,
    detail: check2Passed ? null : "hash(stored criterion_scores) does not match the witness_hash committed before proving",
  });

  // Check 3: model/rubric commitment — compare batch's certified hashes against
  // what's currently reported live by the ML-Worker (drift-from-certified detection),
  // plus rubric_hash self-consistency (catches rubric_json edited in place after certification).
  let check3Passed = false;
  let check3Detail = null;
  try {
    const [z1, z2] = await Promise.all([ml.zone1ModelHash(), ml.zone2ModelHash()]);
    const mismatches = [];
    if (z1.zone1_model_hash !== batch.zone1_model_hash) mismatches.push("zone1_model_hash");
    if (z2.zone2_model_hash !== batch.zone2_model_hash) mismatches.push("zone2_model_hash");
    const recomputedRubricHash = sha256Hex(batch.rubric_json);
    if (recomputedRubricHash !== batch.rubric_hash) {
      mismatches.push("rubric_hash");
      diff = diff || {};
      diff.rubric_hash = { expected: batch.rubric_hash, found: recomputedRubricHash };
    }
    if (mismatches.length > 0) {
      check3Detail = `drifted from certification: ${mismatches.join(", ")}`;
      diff = diff || {};
      if (mismatches.includes("zone1_model_hash")) {
        diff.zone1_model_hash = { expected: batch.zone1_model_hash, found: z1.zone1_model_hash };
      }
      if (mismatches.includes("zone2_model_hash")) {
        diff.zone2_model_hash = { expected: batch.zone2_model_hash, found: z2.zone2_model_hash };
      }
    } else {
      check3Passed = true;
    }
  } catch (e) {
    check3Detail = `could not reach ML-Worker to confirm model commitment: ${e.message}`;
  }
  checks.push({ name: "model_rubric_commitment", passed: check3Passed, detail: check3Detail });

  // Check 3b: rubric binding — the rubric_weights actually proven (the second half of
  // proof_public_inputs_json's rescaled_inputs) must match the weights currently on the
  // batch this evaluation is linked to. Catches "wrong-batch re-association": an
  // evaluation whose proof was generated against one batch's rubric getting pointed at
  // a different (also validly certified) batch — the model/rubric commitment check above
  // wouldn't catch this on its own, since the wrong batch's own hashes are self-consistent.
  let check3bPassed = false;
  let check3bDetail = null;
  try {
    const rubric = JSON.parse(batch.rubric_json);
    const batchWeights = rubric.criteria.map((c) => Number(c.weight));
    while (batchWeights.length < 10) batchWeights.push(0);

    const provenInputs = JSON.parse(evaluation.proof_public_inputs_json);
    const provenWeights = provenInputs.rescaled_inputs[0].slice(10, 20).map(Number);

    const weightsMatch = batchWeights.every((w, i) => Math.abs(w - provenWeights[i]) < 1e-6);
    if (weightsMatch) {
      check3bPassed = true;
    } else {
      check3bDetail = "this evaluation's proven rubric weights do not match the batch it's currently linked to";
      diff = diff || {};
      diff.rubric_weights = { expected: JSON.stringify(batchWeights), found: JSON.stringify(provenWeights) };
    }
  } catch (e) {
    check3bDetail = `could not compare rubric binding: ${e.message}`;
  }
  checks.push({ name: "rubric_binding", passed: check3bPassed, detail: check3bDetail });

  // Check 4: audit chain integrity, up to this entry.
  const integrity = auditChain.verifyChainIntegrity();
  checks.push({
    name: "audit_chain_integrity",
    passed: integrity.intact,
    detail: integrity.intact ? null : `chain broken at entry_id=${integrity.brokenAtEntryId}`,
  });

  const overall_valid = checks.every((c) => c.passed);
  return { overall_valid, checks, diff: overall_valid ? null : diff };
}

// Scorecard-specific pre-checks (plan Part D step 2-3), run before the four-check chain.
// Short-circuits: if either fails, checks 3-6 (the shifted four-check chain) don't run.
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

module.exports = { runVerification, verifyScorecard, getEvaluationBundle };
