import { useEffect, useRef, useState } from "react";
import { api } from "../api/client.js";

const emptyCriterion = () => ({ criterion_text: "", weight: 1, reference_answer: "" });

const OCR_STEPS = [
  "Answer sheet uploaded",
  "Gemini transcribing image",
  "Zone 1: semantic scoring",
  "Committing witness hash",
  "Zone 2: aggregation + EZKL proving",
];

const CHECK_LABEL = {
  proof_validity: "ZK Proof",
  poseidon_commitment: "Poseidon Commitment",
  witness_hash: "Witness Hash",
  model_rubric_commitment: "Model / Rubric Commitment",
  audit_chain_integrity: "Audit Chain Integrity",
};

function scoreBand(score) {
  if (score >= 70) return "";
  if (score >= 40) return "mid";
  return "low";
}

export default function Teacher() {
  const [teacherId, setTeacherId] = useState("ms_kamble");
  const [batchId, setBatchId] = useState("");
  const [reviewerRole, setReviewerRole] = useState("teacher1");

  return (
    <div>
      <h2 style={{ marginBottom: 4 }}>Teacher</h2>
      <p className="muted" style={{ marginBottom: 20 }}>
        Certify a rubric, grade submissions — typed or scanned — and review evaluations.
      </p>

      <div className="row" style={{ marginBottom: 0, alignItems: "flex-end" }}>
        <label style={{ minWidth: 220 }}>
          Certified / acting as (teacher id)
          <input type="text" value={teacherId} onChange={(e) => setTeacherId(e.target.value)} />
        </label>
        <div className="role-toggle" role="group" aria-label="Reviewer role">
          <button
            type="button"
            className={reviewerRole === "teacher1" ? "primary" : ""}
            onClick={() => setReviewerRole("teacher1")}
          >
            Teacher 1
          </button>
          <button
            type="button"
            className={reviewerRole === "teacher2" ? "primary" : ""}
            onClick={() => setReviewerRole("teacher2")}
          >
            Teacher 2
          </button>
        </div>
      </div>
      <p className="muted" style={{ margin: "8px 0 16px", fontSize: "0.82rem" }}>
        Same review screen for both. Teacher 1 may dispute a ZK score; that transfers it to Teacher 2,
        who sets the official modified marks. The proof is never rewritten.
      </p>

      <CertifyPanel teacherId={teacherId} onCertified={setBatchId} />
      <UploadSheetPanel teacherId={teacherId} batchId={batchId} setBatchId={setBatchId} />
      <BatchReviewPanel
        teacherId={teacherId}
        batchId={batchId}
        setBatchId={setBatchId}
        reviewerRole={reviewerRole}
      />
    </div>
  );
}

function CertifyPanel({ teacherId, onCertified }) {
  const [criteria, setCriteria] = useState([emptyCriterion()]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const updateCriterion = (i, field, value) => {
    setCriteria((c) => c.map((row, idx) => (idx === i ? { ...row, [field]: value } : row)));
  };

  const certify = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const cleanCriteria = criteria
        .filter((c) => c.criterion_text.trim())
        .map((c) => ({
          criterion_text: c.criterion_text,
          weight: c.weight,
          ...(c.reference_answer?.trim() ? { reference_answer: c.reference_answer.trim() } : {}),
        }));
      const res = await api.certifyBatch({ rubric: { criteria: cleanCriteria } }, teacherId);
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
        The rubric and both zones' model identity are hashed and locked here — before any submission can exist.
      </p>

      <form onSubmit={certify}>
        {criteria.map((c, i) => (
          <div key={i} style={{ borderTop: i > 0 ? "1px solid var(--border)" : "none", paddingTop: i > 0 ? 10 : 0, marginTop: i > 0 ? 10 : 0 }}>
            <div className="row">
              <label style={{ flex: 2, minWidth: 220 }}>
                Criterion {i + 1}
                <input
                  type="text"
                  value={c.criterion_text}
                  onChange={(e) => updateCriterion(i, "criterion_text", e.target.value)}
                  placeholder="e.g. Mentions oxygen as a byproduct"
                />
              </label>
              <label style={{ width: 90 }}>
                Weight
                <input
                  type="number"
                  step="0.1"
                  value={c.weight}
                  onChange={(e) => updateCriterion(i, "weight", parseFloat(e.target.value))}
                />
              </label>
              <button type="button" onClick={() => setCriteria((cs) => cs.filter((_, idx) => idx !== i))}>
                Remove
              </button>
            </div>
            <label className="stacked">
              Reference answer (optional, recommended)
              <textarea
                rows={2}
                value={c.reference_answer}
                onChange={(e) => updateCriterion(i, "reference_answer", e.target.value)}
                placeholder="A concrete correct answer for this criterion — scoring against this discriminates on the specific claim, not just shared topic vocabulary."
              />
            </label>
          </div>
        ))}
        <div className="row">
          <button type="button" onClick={() => setCriteria((c) => [...c, emptyCriterion()])}>
            + Add criterion
          </button>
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
            <dt>Zone 1 Model Hash</dt>
            <dd className="mono small">{result.zone1_model_hash}</dd>
            <dt>Zone 2 Model Hash</dt>
            <dd className="mono small">{result.zone2_model_hash}</dd>
          </dl>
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
            <div className="score-hero" style={{ justifyContent: "center" }}>
              <span className="value">{result.evaluation.final_score?.toFixed?.(1) ?? result.evaluation.final_score}</span>
              <span className="of">/ 100</span>
            </div>
            <div className="eval-id-hero">
              <div className="label">Evaluation ID</div>
              <div className="mono small muted">{result.evaluation.evaluation_id}</div>
            </div>
          </div>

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

function displayScore(row) {
  if (row?.display_score != null) return row.display_score;
  return row?.final_score;
}

function BatchReviewPanel({ teacherId, batchId, setBatchId, reviewerRole }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [submissions, setSubmissions] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [proofStatus, setProofStatus] = useState({});

  const load = async (e, { keepSelection } = {}) => {
    e?.preventDefault?.();
    if (!batchId) return;
    setLoading(true);
    setError(null);
    if (!keepSelection) {
      setSubmissions(null);
      setSelectedId(null);
      setProofStatus({});
    }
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
  const avgScore =
    total > 0 ? Math.round(evaluated.reduce((s, e) => s + (displayScore(e) || 0), 0) / total) : 0;
  const students = new Set(evaluated.map((e) => e.student_id)).size;

  const selected = evaluated.find((e) => e.evaluation_id === selectedId);
  const selectedProof = selectedId ? proofStatus[selectedId] : null;
  const selectedScores = selected?.criterion_scores_json ? JSON.parse(selected.criterion_scores_json) : null;

  return (
    <section className="panel">
      <h2>Review Evaluations</h2>
      <p className="muted">Every score, criterion breakdown, and proof status for a certified batch — real per-criterion data, never a sample or placeholder. Disputed scores stay on this screen for Teacher 2.</p>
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
              <div className="stat-value">{avgScore}</div>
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
                      <th>Review</th>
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
                          <span className={`score-pill ${scoreBand(displayScore(s) || 0)}`}>
                            {Math.round(displayScore(s) || 0)}/100
                          </span>
                          {s.modified_score != null && <div className="score-note">modified</div>}
                        </td>
                        <td>
                          {s.review_status === "pending_teacher2" && <span className="badge warn">Teacher 2</span>}
                          {s.review_status === "resolved" && <span className="badge ok">Modified</span>}
                          {!s.review_status && <span className="muted">—</span>}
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
                  <div className="score-hero">
                    <span className="value">{Math.round(displayScore(selected) || 0)}</span>
                    <span className="of">/ 100</span>
                  </div>
                  {selected.modified_score != null && (
                    <p className="muted" style={{ marginTop: -8, marginBottom: 12 }}>
                      Modified marks (Teacher 2). ZK-proven score remains {Math.round(selected.zk_score ?? selected.final_score)}/100.
                    </p>
                  )}
                  {selected.review_status === "pending_teacher2" && (
                    <div className="status pending">Transferred to Teacher 2 — awaiting final grade</div>
                  )}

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

                  {selectedScores && (
                    <>
                      <h3 style={{ fontSize: "0.85rem", margin: "16px 0 8px" }}>Per-Criterion Scores</h3>
                      <div className="criteria-list">
                        {selectedScores.criterion_scores.map((sc, i) =>
                          selectedScores.rubric_weights[i] > 0 ? (
                            <div className="criteria-row" key={i}>
                              <span className="name">Criterion {i + 1}</span>
                              <span className="criteria-bar">
                                <span style={{ width: `${Math.round(Math.max(0, sc) * 100)}%` }} />
                              </span>
                              <span className="pct">{sc.toFixed(2)}</span>
                            </div>
                          ) : null
                        )}
                      </div>
                      <p className="muted" style={{ fontSize: "0.76rem" }}>
                        Visible here via your authenticated batch review — the public cryptographic proof
                        never exposes these scores, only a commitment to them.
                      </p>
                    </>
                  )}

                  <ReviewActions
                    evaluation={selected}
                    teacherId={teacherId}
                    reviewerRole={reviewerRole}
                    onChanged={() => load(undefined, { keepSelection: true })}
                  />
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function ReviewActions({ evaluation, teacherId, reviewerRole, onChanged }) {
  const review = evaluation.review;
  const zkScore = evaluation.zk_score ?? evaluation.final_score;
  const status = evaluation.review_status;

  if (status === "resolved") {
    return (
      <div className="review-box">
        <h3 style={{ fontSize: "0.85rem", margin: "16px 0 8px" }}>Modified marks</h3>
        <p className="muted" style={{ margin: "0 0 8px" }}>
          Teacher 2 set the official grade. The ZK proof still attests to {Number(zkScore).toFixed(1)}/100.
        </p>
        <dl>
          <dt>ZK-proven score</dt>
          <dd>{Number(zkScore).toFixed(1)}</dd>
          <dt>Modified marks</dt>
          <dd>{Number(evaluation.modified_score).toFixed(1)}</dd>
          <dt>Teacher 2</dt>
          <dd>{review?.teacher2_id || "teacher_2"}</dd>
          {review?.teacher2_reason && (
            <>
              <dt>Reason</dt>
              <dd>{review.teacher2_reason}</dd>
            </>
          )}
        </dl>
      </div>
    );
  }

  if (status === "pending_teacher2" && reviewerRole !== "teacher2") {
    return (
      <div className="review-box">
        <h3 style={{ fontSize: "0.85rem", margin: "16px 0 8px" }}>Awaiting Teacher 2</h3>
        <p className="muted" style={{ margin: 0 }}>
          Disputed by {review?.raised_by || "Teacher 1"}. Switch to Teacher 2 on this same screen to set the final grade.
        </p>
        {review?.reason && <p style={{ margin: "8px 0 0", fontSize: "0.85rem" }}>Reason: {review.reason}</p>}
        {review?.proposed_score != null && (
          <p className="muted" style={{ margin: "4px 0 0", fontSize: "0.82rem" }}>
            Proposed marks: {Number(review.proposed_score).toFixed(1)}
          </p>
        )}
      </div>
    );
  }

  if (status === "pending_teacher2" && reviewerRole === "teacher2") {
    return (
      <FinalGradeForm
        evaluationId={evaluation.evaluation_id}
        teacherId={teacherId}
        zkScore={zkScore}
        proposedScore={review?.proposed_score}
        disputeReason={review?.reason}
        onChanged={onChanged}
      />
    );
  }

  if (reviewerRole === "teacher2") {
    return (
      <p className="muted" style={{ marginTop: 16 }}>
        Teacher 2 only grades papers Teacher 1 has disputed. This evaluation has not been transferred yet.
      </p>
    );
  }

  return (
    <DisputeForm
      evaluationId={evaluation.evaluation_id}
      teacherId={teacherId}
      currentScore={zkScore}
      onChanged={onChanged}
    />
  );
}

function DisputeForm({ evaluationId, teacherId, currentScore, onChanged }) {
  const [score, setScore] = useState(currentScore ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    setScore(currentScore ?? "");
    setReason("");
    setError(null);
  }, [evaluationId, currentScore]);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const proposed = score === "" ? null : parseFloat(score);
      await api.disputeEvaluation(
        evaluationId,
        { reason, proposedScore: Number.isFinite(proposed) ? proposed : null },
        teacherId
      );
      await onChanged?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="tech-details" style={{ marginTop: 16 }} open>
      <summary>Dispute this score</summary>
      <p className="muted" style={{ margin: "8px 0" }}>
        Transfers this evaluation to Teacher 2 on the same review screen. The ZK-proven score and proof are not changed.
      </p>
      <form onSubmit={submit}>
        <div className="row">
          <label style={{ width: 140 }}>
            Proposed marks
            <input type="number" step="0.1" value={score} onChange={(e) => setScore(e.target.value)} />
          </label>
          <label style={{ flex: 1, minWidth: 200 }}>
            Reason
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="why Teacher 2 should review this"
              required
            />
          </label>
          <button className="primary" type="submit" disabled={busy || !reason.trim()}>
            {busy ? "Transferring..." : "Dispute → Teacher 2"}
          </button>
        </div>
      </form>
      {error && <div className="status fail">✗ {error}</div>}
    </details>
  );
}

function FinalGradeForm({ evaluationId, teacherId, zkScore, proposedScore, disputeReason, onChanged }) {
  const [score, setScore] = useState(proposedScore ?? zkScore ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    setScore(proposedScore ?? zkScore ?? "");
    setReason("");
    setError(null);
  }, [evaluationId, proposedScore, zkScore]);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.setFinalGrade(evaluationId, { finalScore: parseFloat(score), reason }, teacherId);
      await onChanged?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="tech-details" style={{ marginTop: 16 }} open>
      <summary>Teacher 2 — set final grade</summary>
      <p className="muted" style={{ margin: "8px 0" }}>
        This becomes the displayed modified marks. The ZK-proven score stays {Number(zkScore).toFixed(1)}/100 and is still what `/verify` checks.
      </p>
      {disputeReason && <p style={{ margin: "0 0 8px", fontSize: "0.85rem" }}>Dispute reason: {disputeReason}</p>}
      <form onSubmit={submit}>
        <div className="row">
          <label style={{ width: 140 }}>
            Final marks
            <input type="number" step="0.1" value={score} onChange={(e) => setScore(e.target.value)} required />
          </label>
          <label style={{ flex: 1, minWidth: 200 }}>
            Reason
            <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="why these marks are accepted" />
          </label>
          <button className="primary" type="submit" disabled={busy || score === ""}>
            {busy ? "Saving..." : "Accept as official grade"}
          </button>
        </div>
      </form>
      {error && <div className="status fail">✗ {error}</div>}
    </details>
  );
}
