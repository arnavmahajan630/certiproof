# CertiProof API Contract

## ML-Worker (FastAPI, stateless, no DB access)

### `POST /zone1/score`
Request: `{ "answer_text": str, "criteria": [{"criterion_text": str, "weight": float, "reference_answer": str|null}, ...] }` (1-10 criteria). `reference_answer` is optional — when present, Zone 1 scores `(answer_text, reference_answer)` instead of `(answer_text, criterion_text)`, which discriminates on the specific correct claim rather than shared topic vocabulary (see `plan/hi-fancy-rain.md`, "Scoring Quality" plan). Omitting it falls back to the original criterion-phrase comparison unchanged.
Response: `{ "criterion_scores": [float, ...10], "rubric_weights": [float, ...10] }` — padded to `MAX_CRITERIA=10` with zero-score/zero-weight slots. Order preserved; padding at the end.

### `POST /zone2/evaluate`
Request: `{ "criterion_scores": [float x10], "rubric_weights": [float x10] }`
Response: `{ "final_score": float }` — non-proving forward pass (PyTorch), used only for a fast preview before the real proving call. **Not** the value that ends up in `proof_public_inputs_json` — that comes only from `/ezkl/prove`.

### `POST /ezkl/prove`
Request: `{ "criterion_scores": [float x10], "rubric_weights": [float x10], "tag": str }` (`tag` = unique id, e.g. `evaluation_id`, used to namespace proof artifacts on disk)
Response:
```json
{
  "proof_path": "path/to/proof.json",
  "witness_path": "path/to/witness.json",
  "poseidon_commitment": "245d2bc4...",
  "proof_public_inputs": { "rescaled_outputs": [["74.13"]] },
  "final_score": 74.13
}
```
**Eval 1.5** (`plan/Poseidon_PLAN.md`): `criterion_scores`/`rubric_weights` are private (`hashed`) EZKL inputs, not public ones — `proof_public_inputs` no longer has `rescaled_inputs`. `poseidon_commitment` is EZKL's own commitment of the whole concatenated (criterion_scores ++ rubric_weights) input, from `ezkl.poseidon_hash` — confirmed live that EZKL 23.0.5's Python binding has no per-input visibility override (only one global `input_visibility` string), so the two aren't committed separately (Tier B from the migration plan; `rubric_weights` ends up private too, a strict privacy superset of the original design, not a compromise). `final_score`, `proof_public_inputs`, and `poseidon_commitment` all come verbatim from EZKL's own artifacts — **the Gateway must store these values verbatim**, never recompute independently (numeric precision contract, plan Part B).

### `POST /ezkl/recompute-commitment`
Request: `{ "criterion_scores": [float x10], "rubric_weights": [float x10], "tag": str }`
Response: `{ "poseidon_commitment": str }`
**Eval 1.5.** Independently recomputes the commitment for arbitrary (typically DB-stored) values via a fresh witness — the Gateway's `/verify` calls this with the stored `criterion_scores` and the batch's *current* `rubric_weights`, then compares against the proof's own embedded commitment (doc Section 3.4, check 2). Catches both proving-step fabrication and wrong-batch re-association under one check (see `verifyService.js`'s `poseidon_commitment` check).

### `POST /ezkl/verify`
Request: `{ "proof_path": str }`
Response: `{ "verified": bool, "pretty_public_inputs": {...} | null, "embedded_poseidon_commitment": str | null, "error": str | null }`
Structural check only — confirms the proof is cryptographically valid against the verifying key. Does **not** compare against any DB row; that comparison (stored `proof_public_inputs_json`/`poseidon_commitment` vs. this response's `pretty_public_inputs`/`embedded_poseidon_commitment`) is the Gateway's responsibility. `embedded_poseidon_commitment` is `instances[0][0]` from the proof file, in `ezkl.poseidon_hash`'s own format (little-endian hex, no `0x` prefix) — confirmed live to be directly string-comparable against `/ezkl/recompute-commitment`'s output, no reformatting needed.

### `GET /zone2/model-hash`
Response: `{ "zone2_model_hash": str }` — sha256(onnx || settings || compiled-circuit || vk), computed once at circuit build time.

### `POST /ocr/transcribe`
Request: multipart file upload (image).
Response: `{ "answer_text": str, "ocr_raw_response_hash": str }`. Calls Gemini's free-tier vision model — verify exact current model/package name at build time. No DB access; the Gateway persists everything.

All ML-Worker routes return `{"error": "...", "detail": "..."}` with a 4xx/5xx status and a distinguishable error type on failure, so the Gateway's `/verify` can report which artifact diverged (per doc `00` Phase 4).

---

## Gateway (Express + SQLite, owns state)

### Teacher
- `POST /teacher/batches` — create + certify an `exam_batches` row (rubric, hashes rubric + Zone1/Zone2 model identity).
- `POST /teacher/submissions/:batch_id/upload-answer-sheet` — `{student_id, file}` → OCR → creates a `submissions` row with `input_source='teacher_ocr'`, then evaluates (see below).
- `POST /teacher/evaluations/:evaluation_id/override` — new `overrides` row, original evaluation untouched.
- `GET /teacher/batches/:batch_id/submissions` — list for review. Each row is the `submissions` columns plus `evaluation_id`, `final_score`, `proof_status`, `criterion_scores_json` (stringified — parse for the frontend's per-criterion bars), `witness_hash`.

### Student
- `POST /student/submissions` — `{batch_id, student_id, answer_text}` → `input_source='student_typed'` → same evaluation pipeline as OCR path.
- `GET /student/submissions/:submission_id` — status + score once evaluated.
- `GET /student/evaluations?student_id=...` — student-facing lookup. Returns `{ student_id, evaluations[] }` with score, submitted/evaluated/scorecard timestamps, batch, and criterion scores. Omits answer text and cryptographic internals.
- `GET /student/evaluations/:evaluation_id/scorecard` — downloads the generated scorecard PDF.
- `POST /student/verify-scorecard` — multipart PDF upload → integrity + full `/verify` chain, response shaped for a student audience.

### Auditor
- `GET /verify?evaluation_id=...` (or `?token=...`) — runs the check chain (doc `00` Section 8, extended by Eval 1.5): proof validity, **poseidon_commitment match**, witness_hash match, model/rubric commitment match, audit chain integrity. Returns which check failed, if any. (The pre-Eval-1.5 `rubric_binding` check was folded into `poseidon_commitment` — see `verifyService.js`'s comment on why they collapsed into one check under Tier B.)
- `GET /audit-chain` — raw chain for inspection/demo.

### Evaluation pipeline (shared by both submission paths, Gateway-orchestrated)
1. Compute `input_hash` immediately on `answer_text`, return as receipt.
2. Call ML-Worker `/zone1/score` → `criterion_scores[]`.
3. **Immediately**, before anything else: `witness_hash = sha256(exact JSON string returned by /zone1/score)`, write to `audit_chain`.
4. Call ML-Worker `/ezkl/prove` with the same `criterion_scores`/`rubric_weights` → `proof_public_inputs`, `poseidon_commitment`, `final_score`, `proof_path`.
5. Persist `evaluations` row: `criterion_scores_json` (raw, from step 2), `witness_hash`, `proof_public_inputs_json` + `poseidon_commitment` (from step 4, EZKL's own values), `final_score` (from step 4), `proof_path`.
6. Once persisted, generate the scorecard PDF (`scorecardService.js`) → `scorecard_hash`, `scorecard_token`.

This document is the single source of truth both services build against — if either side needs to deviate, update this file first.
