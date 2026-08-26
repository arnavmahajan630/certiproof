# CertiProof API Contract

## ML-Worker (FastAPI, stateless, no DB access)

### `POST /grade`
Request:
```json
{
  "answer": "transcribed student answer",
  "criteria": ["mark 1 expectation", "mark 2", "mark 3", "mark 4", "mark 5"],
  "reference": "optional ideal answer",
  "misconception_anchors": ["", "", "", "", ""],
  "extra_protected": ["CO2", "O2"],
  "question_id": "q01"
}
```
Exactly **five** non-empty `criteria` strings are required, unless `question_id` is set and `criteria` is omitted (filled from the question bank). `batch_id` / `student_id` are not accepted.

Response:
```json
{
  "grade_id": "hex",
  "packed_inputs_hash": "sha256 of packed embedding tensors (kept on disk, not in this payload's result)",
  "rubric_binding_hash": "sha256 of criteria+reference+anchors+protected terms",
  "result_json": "{...canonical public GradeResult...}",
  "result": {
    "score": 4,
    "decisions": [{ "index": 1, "expectation": "...", "earned": true, "support_similarity": 0.72, "contradiction_similarity": 0.11, "reference_similarity": 0.65, "misconception_anchor": "..." }],
    "raw_text": "...",
    "normalized_text": "...",
    "edits": [{ "original": "sunlght", "replacement": "sunlight", "reason": "unique_one_edit" }],
    "missing": ["..."]
  }
}
```
`packed_inputs` (384-d tensors) stay on the ml-worker disk keyed by `grade_id`. Do not send them to a browser.

### `POST /prove`
Request: `{ "grade_id": str, "tag": str }` (`tag` = `evaluation_id`, used to namespace `{tag}_proof.json` so concurrent evals do not clobber each other).
Response:
```json
{
  "proof_path": "path/to/{tag}_proof.json",
  "witness_path": "...",
  "packed_path": "...",
  "packed_inputs_hash": "...",
  "proof_public_inputs": { "rescaled_outputs": "...", "rescaled_inputs": "..." },
  "final_score": 4,
  "verified": true,
  "timings": {}
}
```
`final_score` and `proof_public_inputs` come from EZKL artifacts (integer 0–5). Circuit inputs and outputs are **public** (no Poseidon).

### `POST /verify`
Request: `{ "proof_path": str }`
Response: `{ "verified": bool, "pretty_public_inputs": {...} | null, "packed_inputs_hash": str | null, "final_score": int | null, "error": str | null }`

### `POST /recompute-rubric-binding`
Request: same rubric fields as `/grade` (no answer).
Response: `{ "rubric_binding_hash": str }` — Gateway `/verify` compares this to the hash stored at prove time (wrong-batch / rubric swap).

### `GET /model-hash`
Response: `{ "embedder_hash": str, "circuit_hash": str, "zone1_model_hash": str, "zone2_model_hash": str }`
`zone1_model_hash` aliases the MiniLM embedder identity; `zone2_model_hash` aliases sha256(onnx || settings || compiled || vk).

### `GET /questions`
Response: `{ "questions": [ ... ] }` from the CBSE Class 10 Science bank.

### `POST /ocr/transcribe`
Unchanged: multipart image → `{ "answer_text": str, "ocr_raw_response_hash": str }`.

### `GET /health`
`{ "status": "ok", "circuit_ready": bool }`

---

## Gateway (Express + SQLite, owns state)

### Teacher
- `GET /teacher/questions` — question bank for the certify picker.
- `POST /teacher/batches` — certify. Rubric must have **exactly 5** `criteria[].expectation` strings; optional `misconception_anchor`, shared `reference`, `protected_terms`, `question_id`, `question_text`. Locks embedder + circuit hashes.
- `POST /teacher/submissions/:batch_id/typed-answer` — `{ student_id, answer_text }` → same evaluation pipeline as the student path.
- `POST /teacher/submissions/:batch_id/upload-answer-sheet` — OCR then evaluate.
- `POST /teacher/evaluations/:evaluation_id/override` — integer 0–5, original proof untouched.
- `GET /teacher/batches/:batch_id/submissions` — includes `grade_result_json` and `final_score` (0–5).

### Student
- `POST /student/submissions` — `{ batch_id, student_id, answer_text }` → grade + prove + scorecard.
- `GET /student/evaluations?student_id=...` — lookup with `grade_result_json`.
- Scorecard download / verify-scorecard / verify-scorecard-scan — unchanged shape, scores are `/5`.

### Auditor
- `GET /verify?evaluation_id=...` — checks: `proof_validity`, `input_binding`, `witness_hash`, `model_rubric_commitment`, `audit_chain_integrity`.

### Evaluation pipeline
1. `input_hash` receipt on `answer_text`.
2. `POST /grade` with the certified rubric mapped to five expectations + anchors + reference + protected terms.
3. `witness_hash = sha256(result_json)` committed **before** prove — the exact public GradeResult string from the ML-Worker, not a JS re-stringify.
4. `POST /prove` with `grade_id` + `evaluation_id` tag.
5. Persist `grade_result_json`, `witness_hash`, `proof_public_inputs_json`, `packed_inputs_hash`, `rubric_binding_hash`, `final_score` (0–5), `proof_path`.
6. Scorecard PDF.

This document is the single source of truth both services build against — if either side needs to deviate, update this file first.
