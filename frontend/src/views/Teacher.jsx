import { useEffect, useRef, useState } from "react";
import { api } from "../api/client.js";
import GradeResultCard, { parseGradeResult, scoreBand } from "../components/GradeResultCard.jsx";

const emptyCriteria = () =>
  Array.from({ length: 5 }, () => ({ expectation: "", misconception_anchor: "" }));

const OCR_STEPS = [
  "Answer sheet uploaded",
  "Gemini transcribing image",
  "Normalize and embed answer",
  "Scoring head (five marks)",
  "EZKL proving",
];

const CHECK_LABEL = {
  proof_validity: "ZK Proof",
  input_binding: "Input binding",
  poseidon_commitment: "Input binding",
  witness_hash: "Witness Hash",
  model_rubric_commitment: "Model / Rubric Commitment",
  audit_chain_integrity: "Audit Chain Integrity",
};

export default function Teacher() {
  const [teacherId, setTeacherId] = useState("ms_kamble");
  const [batchId, setBatchId] = useState("");

  return (
    <div>
      <h2 style={{ marginBottom: 4 }}>Teacher</h2>
      <p className="muted" style={{ marginBottom: 20 }}>
        Certify a five-mark rubric, grade submissions — typed or scanned — and review evaluations.
      </p>

      <div className="row" style={{ marginBottom: 0 }}>
        <label style={{ minWidth: 220 }}>
          Certified / acting as (teacher id)
          <input type="text" value={teacherId} onChange={(e) => setTeacherId(e.target.value)} />
        </label>
      </div>

      <CertifyPanel teacherId={teacherId} onCertified={setBatchId} />
      <TypedGradePanel teacherId={teacherId} batchId={batchId} setBatchId={setBatchId} />
      <UploadSheetPanel teacherId={teacherId} batchId={batchId} setBatchId={setBatchId} />
      <BatchReviewPanel teacherId={teacherId} batchId={batchId} setBatchId={setBatchId} />
    </div>
  );
}

function CertifyPanel({ teacherId, onCertified }) {
  const [source, setSource] = useState("bank");
  const [questions, setQuestions] = useState([]);
  const [questionId, setQuestionId] = useState("");
  const [questionText, setQuestionText] = useState("");
  const [reference, setReference] = useState("");
  const [protectedTerms, setProtectedTerms] = useState("");
  const [criteria, setCriteria] = useState(emptyCriteria());
  const [sampleLabel, setSampleLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    api
      .listQuestions()
      .then((data) => {
        const rows = data.questions || [];
        setQuestions(rows);
        if (rows[0]) applyQuestion(rows[0]);
      })
      .catch(() => setQuestions([]));
  }, []);

  const applyQuestion = (q) => {
    setQuestionId(q.question_id);
    setQuestionText(q.question_text || "");
    setReference(q.reference_answer || "");
    setProtectedTerms((q.protected_terms || []).join(", "));
    setCriteria(
      (q.criteria || []).slice(0, 5).map((c) => ({
        expectation: c.expectation || "",
        misconception_anchor: c.misconception_anchor || "",
      }))
    );
    setSampleLabel(q.sample_answers?.[0]?.label || "");
  };

  const selected = questions.find((q) => q.question_id === questionId);

  const updateCriterion = (i, field, value) => {
    setCriteria((c) => c.map((row, idx) => (idx === i ? { ...row, [field]: value } : row)));
  };

  const certify = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.certifyBatch(
        {
          rubric: {
            question_id: source === "bank" ? questionId : null,
            question_text: questionText,
            reference,
            protected_terms: protectedTerms
              .split(",")
              .map((t) => t.trim())
              .filter(Boolean),
            criteria,
          },
        },
        teacherId
      );
      setResult(res);
      if (res.batch_id) onCertified?.(res.batch_id);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel">
      <h2>Certify a Batch</h2>
      <p className="muted">
        The five-mark rubric and the embedder + scoring-head circuit identity are hashed and locked here
        — before any submission can exist.
      </p>
      <p className="muted" style={{ fontSize: "0.8rem" }}>
        The proof attests that a fixed scoring graph ran on MiniLM embeddings of this answer and rubric.
        It does not prove OCR accuracy, and embeddings are public circuit inputs.
      </p>

      <div className="row">
        <label>
          Rubric source
          <select
            value={source}
            onChange={(e) => {
              const next = e.target.value;
              setSource(next);
              if (next === "bank" && selected) applyQuestion(selected);
              if (next === "custom") {
                setQuestionId("");
                setCriteria(emptyCriteria());
              }
            }}
          >
            <option value="bank">Question bank</option>
            <option value="custom">Custom</option>
          </select>
        </label>
      </div>

      <form onSubmit={certify}>
        {source === "bank" && (
          <>
            <label className="stacked">
              CBSE Class 10 Science question
              <select
                value={questionId}
                onChange={(e) => {
                  const q = questions.find((row) => row.question_id === e.target.value);
                  if (q) applyQuestion(q);
                }}
              >
                {questions.map((q) => (
                  <option key={q.question_id} value={q.question_id}>
                    {q.question_id} — {(q.question_text || "").slice(0, 88)}
                  </option>
                ))}
              </select>
            </label>
            {questionText && <p className="muted">{questionText}</p>}
            {selected?.sample_answers?.length > 0 && (
              <label className="stacked">
                Sample answer (preview only — does not submit)
                <select
                  value={sampleLabel}
                  onChange={(e) => setSampleLabel(e.target.value)}
                >
                  {selected.sample_answers.map((s) => (
                    <option key={s.label} value={s.label}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {selected?.sample_answers?.length > 0 && (
              <p className="muted" style={{ fontSize: "0.8rem", whiteSpace: "pre-wrap" }}>
                {selected.sample_answers.find((s) => s.label === sampleLabel)?.text ||
                  selected.sample_answers[0].text}
              </p>
            )}
          </>
        )}

        {source === "custom" && (
          <label className="stacked">
            Question prompt (optional)
            <textarea rows={2} value={questionText} onChange={(e) => setQuestionText(e.target.value)} />
          </label>
        )}

        <label className="stacked">
          Ideal / reference answer (optional)
          <textarea rows={3} value={reference} onChange={(e) => setReference(e.target.value)} />
        </label>
        <label className="stacked">
          Protected terms (comma-separated)
          <input type="text" value={protectedTerms} onChange={(e) => setProtectedTerms(e.target.value)} placeholder="CO2, O2, chlorophyll" />
        </label>

        <h3 style={{ fontSize: "0.9rem", margin: "16px 0 8px" }}>Five one-mark rubric expectations</h3>
        {criteria.map((c, i) => (
          <div key={i} style={{ borderTop: i > 0 ? "1px solid var(--border)" : "none", paddingTop: i > 0 ? 10 : 0, marginTop: i > 0 ? 10 : 0 }}>
            <label className="stacked">
              Criterion {i + 1}
              <input
                type="text"
                value={c.expectation}
                required
                onChange={(e) => updateCriterion(i, "expectation", e.target.value)}
              />
            </label>
          </div>
        ))}

        <details className="tech-details" style={{ marginTop: 12 }}>
          <summary>Misconception anchors (optional, one per criterion)</summary>
          {criteria.map((c, i) => (
            <label className="stacked" key={i}>
              Anchor {i + 1}
              <input
                type="text"
                value={c.misconception_anchor}
                onChange={(e) => updateCriterion(i, "misconception_anchor", e.target.value)}
              />
            </label>
          ))}
        </details>

        <div className="row" style={{ marginTop: 14 }}>
          <button className="primary" type="submit" disabled={busy}>
            {busy ? "Certifying..." : "Certify Batch"}
          </button>
        </div>
      </form>

      {error && <div className="status fail">✗ {error}</div>}
      {result && (
        <div className="result-box">
          <div className="status ok">✓ Batch certified</div>
          <dl>
            <dt>Batch ID</dt>
            <dd className="mono small">{result.batch_id}</dd>
            <dt>Rubric Hash</dt>
            <dd className="mono small">{result.rubric_hash}</dd>
            <dt>Embedder Hash</dt>
            <dd className="mono small">{result.embedder_hash || result.zone1_model_hash}</dd>
            <dt>Circuit Hash</dt>
            <dd className="mono small">{result.circuit_hash || result.zone2_model_hash}</dd>
          </dl>
        </div>
      )}
    </section>
  );
}

function TypedGradePanel({ teacherId, batchId, setBatchId }) {
  const [studentId, setStudentId] = useState("");
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const run = async (e) => {
    e.preventDefault();
    if (!batchId || !studentId || !answer.trim()) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const data = await api.gradeTypedAnswer(
        batchId.replace(/\s+/g, ""),
        { student_id: studentId.replace(/\s+/g, ""), answer_text: answer, batch_id: batchId.replace(/\s+/g, "") },
        teacherId
      );
      setResult(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const grade = parseGradeResult(result?.evaluation?.grade_result_json);

  return (
    <section className="panel">
      <h2>Grade typed answer</h2>
      <p className="muted">Paste a transcript and run the same grade-and-prove pipeline as a student submission.</p>
      <form onSubmit={run}>
        <div className="row">
          <label style={{ flex: 1, minWidth: 200 }}>
            Batch ID
            <input type="text" value={batchId} onChange={(e) => setBatchId(e.target.value)} disabled={busy} />
          </label>
          <label style={{ flex: 1, minWidth: 200 }}>
            Student ID
            <input type="text" value={studentId} onChange={(e) => setStudentId(e.target.value)} disabled={busy} />
          </label>
        </div>
        <label className="stacked">
          Student answer
          <textarea rows={6} value={answer} onChange={(e) => setAnswer(e.target.value)} disabled={busy} />
        </label>
        <button className="primary" type="submit" disabled={busy || !batchId || !studentId || !answer.trim()}>
          {busy ? "Grading and proving..." : "Grade and prove"}
        </button>
      </form>
      {error && <div className="status fail">✗ {error}</div>}
      {result && (
        <div className="result-box">
          <div className="complete-banner">
            <div className="label">✓ Evaluation Complete</div>
            <div className="eval-id-hero">
              <div className="label">Evaluation ID</div>
              <div className="mono small muted">{result.evaluation_id}</div>
            </div>
          </div>
          <GradeResultCard result={grade} score={result.evaluation?.final_score} />
        </div>
      )}
    </section>
  );
}

function UploadSheetPanel({ teacherId, batchId, setBatchId }) {
  const [studentId, setStudentId] = useState("");
  const [file, setFile] = useState(null);
  const [dragActive, setDragActive] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [stepIndex, setStepIndex] = useState(-1);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const timerRef = useRef(null);

  useEffect(() => () => clearInterval(timerRef.current), []);

  const acceptFile = (f) => {
    if (!f) return;
    if (!f.type.startsWith("image/")) {
      setError("Only image files are supported.");
      return;
    }
    setFile(f);
    setResult(null);
    setError(null);
  };

  const onDrop = (e) => {
    e.preventDefault();
    setDragActive(false);
    if (processing) return;
    acceptFile(e.dataTransfer.files?.[0] || null);
  };

  const runUpload = async () => {
    if (!file || !batchId || !studentId) return;
    setProcessing(true);
    setError(null);
    setResult(null);
    setStepIndex(0);

    timerRef.current = setInterval(() => {
      setStepIndex((i) => (i < OCR_STEPS.length - 1 ? i + 1 : i));
    }, 900);

    try {
      const fd = new FormData();
      const cleanBatchId = batchId.replace(/\s+/g, "");
      const cleanStudentId = studentId.replace(/\s+/g, "");
      fd.append("student_id", cleanStudentId);
      fd.append("batch_id", cleanBatchId);
      fd.append("file", file);
      const data = await api.uploadAnswerSheet(cleanBatchId, fd, teacherId);
      clearInterval(timerRef.current);
      setStepIndex(OCR_STEPS.length);
      setResult(data);
    } catch (err) {
      clearInterval(timerRef.current);
      setError(err.message);
    } finally {
      setProcessing(false);
    }
  };

  const reset = () => {
    setFile(null);
    setResult(null);
    setError(null);
    setStepIndex(-1);
  };

  const grade = parseGradeResult(result?.evaluation?.grade_result_json);

  return (
    <section className="panel">
      <h2>Upload Answer Sheet</h2>
      <p className="muted">
        Extracts text from a photographed answer sheet via the Gemini API, then runs it through the same
        real scoring and proving pipeline as a typed submission.
      </p>
      <span className="badge">OCR provenance not cryptographically verified — trusted like a typed answer</span>

      <div className="row">
        <label style={{ flex: 1, minWidth: 200 }}>
          Batch ID
          <input
            type="text"
            value={batchId}
            onChange={(e) => setBatchId(e.target.value)}
            placeholder="filled after you certify, or paste a batch id"
            disabled={processing}
          />
        </label>
        <label style={{ flex: 1, minWidth: 200 }}>
          Student ID
          <input type="text" value={studentId} onChange={(e) => setStudentId(e.target.value)} disabled={processing} />
        </label>
      </div>

      {!result && !file && (
        <div
          className={`dropzone${dragActive ? " active" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={onDrop}
        >
          <p className="dropzone-hint">Drag &amp; drop the answer sheet photo</p>
          <p className="dropzone-or">or</p>
          <label className="file-picker-btn" htmlFor="sheet-input">
            Choose Image
          </label>
          <input
            id="sheet-input"
            className="file-input-hidden"
            type="file"
            accept="image/*"
            onChange={(e) => acceptFile(e.target.files?.[0] || null)}
            disabled={processing}
          />
          <p className="dropzone-note">JPG or PNG</p>
        </div>
      )}

      {!result && file && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div className="file-chip">
            ✓ <span className="name">{file.name}</span>
          </div>
          {!processing && (
            <button onClick={() => setFile(null)} style={{ alignSelf: "flex-start", marginTop: 4 }}>
              Choose a different file
            </button>
          )}
          <button
            className="primary"
            onClick={runUpload}
            disabled={processing || !batchId || !studentId}
            style={{ alignSelf: "flex-start", marginTop: 8 }}
          >
            {processing ? "Evaluating..." : "Upload & Grade"}
          </button>
        </div>
      )}

      {(processing || (stepIndex >= 0 && !result && !error)) && (
        <div className="step-list">
          {OCR_STEPS.map((label, i) => {
            const isDone = i < stepIndex || (i === stepIndex && !processing);
            const isActive = processing && i === stepIndex;
            return (
              <div className={`step-row ${isDone ? "done" : isActive ? "active" : ""}`} key={label}>
                <span className="marker">{isDone ? "✓" : isActive ? "●" : "○"}</span>
                {label}
              </div>
            );
          })}
        </div>
      )}

      {error && <div className="status fail">✗ {error}</div>}

      {result && (
        <div className="result-box">
          <div className="complete-banner">
            <div className="label">✓ Evaluation Complete</div>
            <div className="eval-id-hero">
              <div className="label">Evaluation ID</div>
              <div className="mono small muted">{result.evaluation?.evaluation_id}</div>
            </div>
          </div>
          <GradeResultCard result={grade} score={result.evaluation?.final_score} />
          <details className="tech-details" open>
            <summary>Transcribed text</summary>
            <p className="muted" style={{ marginTop: 8 }}>{result.transcribed_text}</p>
          </details>
          <button onClick={reset} style={{ marginTop: 14 }}>
            Upload Another Sheet
          </button>
        </div>
      )}
    </section>
  );
}

function BatchReviewPanel({ teacherId, batchId, setBatchId }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [submissions, setSubmissions] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [proofStatus, setProofStatus] = useState({});

  const load = async (e) => {
    e?.preventDefault();
    if (!batchId) return;
    setLoading(true);
    setError(null);
    setSubmissions(null);
    setSelectedId(null);
    setProofStatus({});
    try {
      const res = await api.listBatchSubmissions(batchId);
      setSubmissions(res.submissions || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const evaluated = (submissions || []).filter((s) => s.evaluation_id);

  const selectRow = async (evaluationId) => {
    setSelectedId(evaluationId);
    if (proofStatus[evaluationId]) return;
    setProofStatus((prev) => ({ ...prev, [evaluationId]: "checking" }));
    try {
      const res = await api.verify({ evaluation_id: evaluationId });
      setProofStatus((prev) => ({ ...prev, [evaluationId]: res }));
    } catch (err) {
      setProofStatus((prev) => ({ ...prev, [evaluationId]: { overall_valid: false, error: err.message } }));
    }
  };

  const total = evaluated.length;
  const avgScore = total > 0 ? Math.round(evaluated.reduce((s, e) => s + (e.final_score || 0), 0) / total) : 0;
  const students = new Set(evaluated.map((e) => e.student_id)).size;

  const selected = evaluated.find((e) => e.evaluation_id === selectedId);
  const selectedProof = selectedId ? proofStatus[selectedId] : null;
  const selectedGrade = parseGradeResult(selected?.grade_result_json);

  return (
    <section className="panel">
      <h2>Review Evaluations</h2>
      <p className="muted">Every score, mark breakdown, and proof status for a certified batch.</p>
      <form className="row" onSubmit={load}>
        <label style={{ flex: 1, minWidth: 260 }}>
          Batch ID
          <input type="text" value={batchId} onChange={(e) => setBatchId(e.target.value)} placeholder="filled after you certify, or paste a batch id" />
        </label>
        <button className="primary" type="submit" disabled={loading || !batchId}>
          {loading ? "Loading..." : "Load Batch"}
        </button>
      </form>

      {error && <div className="status fail">✗ {error}</div>}

      {submissions && (
        <>
          <div className="stat-grid">
            <div className="stat-card">
              <div className="stat-label">Total Evaluations</div>
              <div className="stat-value">{total}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Average Score</div>
              <div className="stat-value">{avgScore}/5</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Students</div>
              <div className="stat-value">{students}</div>
            </div>
          </div>

          <div className="split-layout">
            <div>
              {total === 0 ? (
                <div className="empty-state">No evaluated submissions in this batch yet.</div>
              ) : (
                <table className="eval-table">
                  <thead>
                    <tr>
                      <th>Student</th>
                      <th>Source</th>
                      <th>Score</th>
                      <th>Submitted</th>
                    </tr>
                  </thead>
                  <tbody>
                    {evaluated.map((s) => (
                      <tr
                        key={s.evaluation_id}
                        className={s.evaluation_id === selectedId ? "selected" : ""}
                        onClick={() => selectRow(s.evaluation_id)}
                      >
                        <td className="mono small">{s.student_id}</td>
                        <td className="muted">{s.input_source === "teacher_ocr" ? "OCR" : "typed"}</td>
                        <td>
                          <span className={`score-pill ${scoreBand(s.final_score || 0)}`}>
                            {Math.round(s.final_score || 0)}/5
                          </span>
                        </td>
                        <td className="muted">{new Date(s.submitted_at).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="panel" style={{ margin: 0 }}>
              <h2>Evaluation Detail</h2>
              {!selected && <p className="muted">Select an evaluation from the table to view details.</p>}
              {selected && (
                <div>
                  {selectedProof === "checking" && (
                    <div className="status pending">
                      <span className="spinner" /> Checking ZK proof...
                    </div>
                  )}
                  {selectedProof && selectedProof !== "checking" && (
                    <>
                      <div className={`status ${selectedProof.overall_valid ? "ok" : "fail"}`}>
                        {selectedProof.overall_valid ? "✓ Evaluation Valid" : "✗ Evaluation Invalid"}
                      </div>
                      {selectedProof.error && <p className="muted">{selectedProof.error}</p>}
                      {Array.isArray(selectedProof.checks) && (
                        <ul className="check-list">
                          {selectedProof.checks.map((c) => (
                            <li className={c.passed ? "ok" : "fail"} key={c.name}>
                              {c.passed ? "✓" : "✗"} {CHECK_LABEL[c.name] || c.name}
                              {c.detail && <span className="check-note">({c.detail})</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}

                  <dl>
                    <dt>Evaluation ID</dt>
                    <dd className="mono small">{selected.evaluation_id}</dd>
                    <dt>Student</dt>
                    <dd>{selected.student_id}</dd>
                    <dt>Witness Hash</dt>
                    <dd className="mono small">{selected.witness_hash?.slice(0, 24)}...</dd>
                  </dl>

                  <GradeResultCard result={selectedGrade} score={selected.final_score} compact />
                  <OverrideForm evaluationId={selected.evaluation_id} teacherId={teacherId} currentScore={selected.final_score} />
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function OverrideForm({ evaluationId, teacherId, currentScore }) {
  const [score, setScore] = useState(currentScore ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    setScore(currentScore ?? "");
    setReason("");
    setResult(null);
    setError(null);
  }, [evaluationId, currentScore]);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.overrideEvaluation(
        evaluationId,
        { overriddenScore: Number.parseInt(score, 10), reason },
        teacherId
      );
      setResult(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="tech-details" style={{ marginTop: 16 }}>
      <summary>Override this score</summary>
      <p className="muted" style={{ margin: "8px 0" }}>
        Writes a new, separate record — the original evaluation and its proof are never modified.
      </p>
      <form onSubmit={submit}>
        <div className="row">
          <label style={{ width: 120 }}>
            New score
            <input type="number" min="0" max="5" step="1" value={score} onChange={(e) => setScore(e.target.value)} />
          </label>
          <label style={{ flex: 1, minWidth: 200 }}>
            Reason
            <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="why this score changed" />
          </label>
          <button className="primary" type="submit" disabled={busy}>
            {busy ? "Saving..." : "Save Override"}
          </button>
        </div>
      </form>
      {error && <div className="status fail">✗ {error}</div>}
      {result && (
        <div className="status ok">
          ✓ Override recorded: {result.original_score} → {result.overridden_score}
        </div>
      )}
    </details>
  );
}
