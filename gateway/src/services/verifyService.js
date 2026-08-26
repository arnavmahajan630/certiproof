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

// The check chain (doc 00 Section 8 / api_contract.md; poseidon_commitment added
// by Eval 1.5, see plan/Poseidon_PLAN.md): proof_validity, poseidon_commitment,
// witness_hash, model_rubric_commitment, audit_chain_integrity.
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
  // (b) binding: does the DB's stored proof_public_inputs_json (final_score's
  //     source, unaffected by Eval 1.5 -- inputs are private now, not this) match
  //     what's actually embedded in that proof file (pretty_public_inputs)?
  // Also captures `ezklVerifyResult` for check 2 (poseidon_commitment) below, so
  // the ML-Worker's /ezkl/verify only gets called once per /verify request.
  let check1Passed = false;
  let check1Detail = null;
  let ezklVerifyResult = null;
  try {
    ezklVerifyResult = await ml.ezklVerify(evaluation.proof_path);
    if (!ezklVerifyResult.verified) {
      check1Detail = ezklVerifyResult.error || "proof failed structural verification";
    } else {
      const storedOutputs = JSON.stringify(JSON.parse(evaluation.proof_public_inputs_json || "null"));
      const embeddedOutputs = JSON.stringify({
        rescaled_outputs: ezklVerifyResult.pretty_public_inputs.rescaled_outputs,
      });
      if (storedOutputs !== embeddedOutputs) {
        check1Detail = "stored proof_public_inputs_json does not match values embedded in the proof file";
        diff = diff || {};
        diff.proof_public_inputs = { expected: embeddedOutputs, found: storedOutputs };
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

  // Check 2 (Eval 1.5, doc Poseidon_PLAN.md Section 3.4): poseidon_commitment.
  // criterion_scores are no longer public EZKL inputs (Tier B -- the whole
  // concatenated (criterion_scores ++ rubric_weights) input is hashed as one
  // commitment; mixed per-input visibility isn't supported by this EZKL version,
  // confirmed live -- see ezkl_pipeline.py's module docstring). This single check
  // now covers what used to be two separate checks under public-input binding:
  //   - proving-step fabrication (tamper vector 6): stored criterion_scores no
  //     longer match what was actually proven.
  //   - wrong-batch re-association (tamper vector 9): this evaluation's proof was
  //     generated against a different batch's rubric_weights than the one it's
  //     currently linked to.
  // Both collapse into the same computation under Tier B (any change to either
  // criterion_scores or rubric_weights changes the single combined commitment),
  // so they're intentionally no longer reported as independently-triggerable
  // checks the way the old public-input `rubric_binding` check was.
  let poseidonCheckPassed = false;
  let poseidonCheckDetail = null;
  if (ezklVerifyResult?.verified) {
    const embeddedCommitment = ezklVerifyResult?.embedded_poseidon_commitment;
    if (!embeddedCommitment) {
      poseidonCheckDetail = "proof file has no embedded Poseidon commitment (unexpected for an Eval 1.5 proof)";
    } else if (embeddedCommitment !== evaluation.poseidon_commitment) {
      poseidonCheckDetail = "stored poseidon_commitment does not match the commitment embedded in the proof file";
      diff = diff || {};
      diff.poseidon_commitment = { expected: embeddedCommitment, found: evaluation.poseidon_commitment };
    } else {
      try {
        const scores = JSON.parse(evaluation.criterion_scores_json);
        const rubric = JSON.parse(batch.rubric_json);
        const currentRubricWeights = rubric.criteria.map((c) => Number(c.weight));
        while (currentRubricWeights.length < 10) currentRubricWeights.push(0);

        const recomputed = await ml.ezklRecomputeCommitment(
          scores.criterion_scores,
          currentRubricWeights,
          `verify_${evaluationId}`
        );
        if (recomputed.poseidon_commitment !== embeddedCommitment) {
          poseidonCheckDetail =
            "the proven commitment doesn't match what's expected from the currently-stored scores and this batch's rubric — possible score tampering or wrong-batch re-association";
          diff = diff || {};
          diff.poseidon_commitment = { expected: embeddedCommitment, found: recomputed.poseidon_commitment };
        } else {
          poseidonCheckPassed = true;
        }
      } catch (e) {
        poseidonCheckDetail = `could not recompute commitment: ${e.message}`;
      }
    }
  } else {
    poseidonCheckDetail = "skipped — proof did not structurally verify (see proof_validity)";
  }
  checks.push({ name: "poseidon_commitment", passed: poseidonCheckPassed, detail: poseidonCheckPassed ? null : poseidonCheckDetail });

  // Check 3: witness_hash — re-hash the exact stored criterion_scores_json string bytes.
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

  // Check 4: model/rubric commitment — compare batch's certified hashes against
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

  // (Eval 1.5 note: the old check here, "rubric_binding", read rubric_weights back
  // out of public proof data to catch wrong-batch re-association. Under Tier B that
  // data is private now -- the same tamper is caught by the poseidon_commitment
  // check above instead, which recomputes against the batch's *current* rubric
  // weights. See that check's comment for why the two collapsed into one.)

  // Check 5: audit chain integrity, up to this entry.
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

// QR-scan path: the printed scorecard's QR encodes evaluation_id + token.
// A photo of the paper cannot match scorecard_hash (different bytes than the
// issued PDF), so token match is the integrity check for this path.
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

module.exports = { runVerification, verifyScorecard, verifyScorecardToken, getEvaluationBundle };
