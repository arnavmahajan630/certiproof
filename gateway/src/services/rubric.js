function rubricToGradePayload(rubric, answerText) {
  const criteria = (rubric.criteria || []).map((c) => c.expectation || c.criterion_text || "");
  const misconceptionAnchors = (rubric.criteria || []).map((c) => c.misconception_anchor || "");
  return {
    answer: answerText,
    criteria,
    reference: rubric.reference || rubric.reference_answer || "",
    misconception_anchors: misconceptionAnchors,
    extra_protected: rubric.protected_terms || [],
  };
}

function normalizeRubric(rubric) {
  const criteria = (rubric?.criteria || []).map((c) => ({
    expectation: (c.expectation || c.criterion_text || "").trim(),
    misconception_anchor: (c.misconception_anchor || "").trim() || "",
  }));
  return {
    question_id: rubric.question_id || null,
    question_text: rubric.question_text || "",
    reference: (rubric.reference || rubric.reference_answer || "").trim(),
    protected_terms: Array.isArray(rubric.protected_terms) ? rubric.protected_terms : [],
    criteria,
  };
}

function validateRubric(rubric) {
  if (!rubric || !Array.isArray(rubric.criteria)) {
    return { ok: false, error: "bad_rubric", detail: "rubric.criteria must be an array of 5 expectations" };
  }
  if (rubric.criteria.length !== 5) {
    return { ok: false, error: "bad_criteria_count", detail: "exactly 5 one-mark rubric expectations are required" };
  }
  if (rubric.criteria.some((c) => !(c.expectation || c.criterion_text || "").trim())) {
    return { ok: false, error: "empty_criterion", detail: "all five rubric expectations must be non-empty" };
  }
  return { ok: true };
}

module.exports = { rubricToGradePayload, normalizeRubric, validateRubric };
