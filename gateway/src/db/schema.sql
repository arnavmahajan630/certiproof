CREATE TABLE IF NOT EXISTS exam_batches (
  batch_id TEXT PRIMARY KEY,
  rubric_json TEXT NOT NULL,          -- full rubric spec: criteria text + weights
  rubric_hash TEXT NOT NULL,
  zone1_model_hash TEXT NOT NULL,     -- hash of reranker identity + frozen normalization config
  zone2_model_hash TEXT NOT NULL,     -- hash of ONNX + circuit settings + compiled circuit + verifying key
  certified_at TEXT NOT NULL,
  certified_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS submissions (
  submission_id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES exam_batches(batch_id),
  student_id TEXT NOT NULL,
  answer_text TEXT NOT NULL,
  input_hash TEXT NOT NULL,           -- hash of answer_text, returned as receipt at submission
  input_source TEXT NOT NULL DEFAULT 'student_typed',  -- 'student_typed' | 'teacher_ocr'
  answer_sheet_hash TEXT,             -- sha256 of uploaded image bytes, teacher_ocr only; audit-trail only, not proof-bound
  submitted_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS evaluations (
  evaluation_id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES submissions(submission_id),
  criterion_scores_json TEXT NOT NULL,     -- Zone 1's raw output, exact JSON string as received (see hashing.js)
  witness_hash TEXT NOT NULL,              -- sha256(criterion_scores_json), committed BEFORE Zone 2 runs
  proof_public_inputs_json TEXT,           -- EZKL's own public outputs, verbatim from /ezkl/prove (no rescaled_inputs since Eval 1.5 -- see poseidon_commitment)
  poseidon_commitment TEXT,                -- Eval 1.5: EZKL's own commitment of the (now-private) criterion_scores++rubric_weights input, verbatim from /ezkl/prove
  final_score REAL,                        -- from /ezkl/prove's proof_public_inputs, never recomputed
  proof_path TEXT,
  proof_status TEXT,
  scorecard_hash TEXT,
  scorecard_token TEXT,
  scorecard_path TEXT,
  scorecard_generated_at TEXT,
  evaluated_at TEXT
);

CREATE TABLE IF NOT EXISTS overrides (
  override_id TEXT PRIMARY KEY,
  evaluation_id TEXT NOT NULL REFERENCES evaluations(evaluation_id),
  teacher_id TEXT NOT NULL,
  original_score REAL NOT NULL,
  overridden_score REAL NOT NULL,
  reason TEXT,
  overridden_at TEXT NOT NULL
);

-- Human review overlay. Never written into evaluations / proofs / the ZK audit
-- payload of an evaluation — Teacher 1 disputes, Teacher 2 sets modified marks.
CREATE TABLE IF NOT EXISTS disputes (
  dispute_id TEXT PRIMARY KEY,
  evaluation_id TEXT NOT NULL UNIQUE REFERENCES evaluations(evaluation_id),
  raised_by TEXT NOT NULL,
  reason TEXT,
  proposed_score REAL,
  status TEXT NOT NULL,                 -- 'pending_teacher2' | 'resolved'
  assigned_to TEXT NOT NULL DEFAULT 'teacher_2',
  teacher2_id TEXT,
  teacher2_score REAL,
  teacher2_reason TEXT,
  raised_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS audit_chain (
  entry_id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,           -- 'certify' | 'submit' | 'ocr_transcribe' | 'witness_commit' | 'proof_generated' | 'scorecard_generated' | 'override' | 'verify'
  ref_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  prev_entry_hash TEXT,
  entry_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Investigator copy-case overlay. Not on the ZK path; join submissions for batch/student.
CREATE TABLE IF NOT EXISTS answer_embeddings (
  submission_id TEXT PRIMARY KEY REFERENCES submissions(submission_id),
  embedding_json TEXT NOT NULL,
  embedder TEXT NOT NULL DEFAULT 'minilm-l6-v2',
  created_at TEXT NOT NULL
);
