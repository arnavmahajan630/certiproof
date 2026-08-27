const ML_WORKER_URL = process.env.ML_WORKER_URL || "http://127.0.0.1:8001";

class MlWorkerError extends Error {
  constructor(status, body) {
    super(`ML-Worker error ${status}: ${JSON.stringify(body)}`);
    this.status = status;
    this.body = body;
  }
}

async function postRaw(path, body) {
  const res = await fetch(`${ML_WORKER_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: "unknown", detail: text };
    }
    throw new MlWorkerError(res.status, parsed);
  }
  return text; // raw response body string
}

async function getJson(path) {
  const res = await fetch(`${ML_WORKER_URL}${path}`);
  const text = await res.text();
  if (!res.ok) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: "unknown", detail: text };
    }
    throw new MlWorkerError(res.status, parsed);
  }
  return JSON.parse(text);
}

// Returns { raw, parsed } — `raw` is the exact response body string, which is what
// witness_hash must be computed over (numeric precision contract, plan Part B item 1).
async function zone1Score(answerText, criteria) {
  const raw = await postRaw("/zone1/score", { answer_text: answerText, criteria });
  return { raw, parsed: JSON.parse(raw) };
}

async function zone2Evaluate(criterionScores, rubricWeights) {
  const raw = await postRaw("/zone2/evaluate", {
    criterion_scores: criterionScores,
    rubric_weights: rubricWeights,
  });
  return JSON.parse(raw);
}

async function ezklProve(criterionScores, rubricWeights, tag) {
  const raw = await postRaw("/ezkl/prove", {
    criterion_scores: criterionScores,
    rubric_weights: rubricWeights,
    tag,
  });
  return JSON.parse(raw);
}

async function ezklVerify(proofPath) {
  const raw = await postRaw("/ezkl/verify", { proof_path: proofPath });
  return JSON.parse(raw);
}

// Eval 1.5: independently recompute Poseidon(criterion_scores ++ rubric_weights)
// from arbitrary (typically DB-stored) values, for the new poseidon_commitment check.
async function ezklRecomputeCommitment(criterionScores, rubricWeights, tag) {
  const raw = await postRaw("/ezkl/recompute-commitment", {
    criterion_scores: criterionScores,
    rubric_weights: rubricWeights,
    tag,
  });
  return JSON.parse(raw);
}

async function zone1ModelHash() {
  return getJson("/zone1/model-hash");
}

async function zone2ModelHash() {
  return getJson("/zone2/model-hash");
}

async function ocrTranscribe(fileBuffer, filename, mimeType) {
  const form = new FormData();
  form.append("file", new Blob([fileBuffer], { type: mimeType }), filename);
  const res = await fetch(`${ML_WORKER_URL}/ocr/transcribe`, { method: "POST", body: form });
  const text = await res.text();
  if (!res.ok) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: "unknown", detail: text };
    }
    throw new MlWorkerError(res.status, parsed);
  }
  return JSON.parse(text);
}

async function embedAnswer(text) {
  const raw = await postRaw("/embed", { text: text == null ? "" : String(text) });
  return JSON.parse(raw);
}

module.exports = {
  MlWorkerError,
  zone1Score,
  zone2Evaluate,
  ezklProve,
  ezklVerify,
  ezklRecomputeCommitment,
  zone1ModelHash,
  zone2ModelHash,
  ocrTranscribe,
  embedAnswer,
};
