CREATE TABLE IF NOT EXISTS exam_batches (
  batch_id TEXT PRIMARY KEY,
  rubric_json TEXT NOT NULL,          -- 5 expectations + optional anchors, shared reference, protected_terms
  rubric_hash TEXT NOT NULL,
  zone1_model_hash TEXT NOT NULL,     -- MiniLM embedder identity (weight files + scoring head params)
  zone2_model_hash TEXT NOT NULL,     -- sha256(onnx || settings || compiled circuit || verifying key)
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
  grade_result_json TEXT NOT NULL,         -- public GradeResult JSON (no packed embeddings), exact string as received
  witness_hash TEXT NOT NULL,              -- sha256(grade_result_json), committed BEFORE proving
  proof_public_inputs_json TEXT,           -- EZKL pretty_public_inputs (earned, score, features), verbatim
  packed_inputs_hash TEXT,                 -- sha256 of packed embedding tensors proven on-circuit
  rubric_binding_hash TEXT,                -- hash of the rubric fields used at grade time
  final_score REAL,                        -- integer 0–5 from the proof's public score output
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

CREATE TABLE IF NOT EXISTS audit_chain (
  entry_id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,           -- 'certify' | 'submit' | 'ocr_transcribe' | 'witness_commit' | 'proof_generated' | 'scorecard_generated' | 'override' | 'verify'
  ref_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  prev_entry_hash TEXT,
  entry_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
