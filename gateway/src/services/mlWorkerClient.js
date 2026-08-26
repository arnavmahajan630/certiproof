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
  return text;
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

async function grade(payload) {
  const raw = await postRaw("/grade", payload);
  return { raw, parsed: JSON.parse(raw) };
}

async function prove(gradeId, tag) {
  const raw = await postRaw("/prove", { grade_id: gradeId, tag });
  return JSON.parse(raw);
}

async function verifyProof(proofPath) {
  const raw = await postRaw("/verify", { proof_path: proofPath });
  return JSON.parse(raw);
}

async function recomputeRubricBinding(payload) {
  const raw = await postRaw("/recompute-rubric-binding", payload);
  return JSON.parse(raw);
}

async function modelHash() {
  return getJson("/model-hash");
}

async function questions() {
  return getJson("/questions");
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

module.exports = {
  MlWorkerError,
  grade,
  prove,
  verifyProof,
  recomputeRubricBinding,
  modelHash,
  questions,
  ocrTranscribe,
};
