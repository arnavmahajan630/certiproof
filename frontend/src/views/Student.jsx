import { useEffect, useRef, useState } from "react";
import { api } from "../api/client.js";

const STEPS = [
  "Answer submitted, receipt issued",
  "Zone 1: semantic scoring",
  "Committing witness hash",
  "Zone 2: aggregation + EZKL proving",
  "Generating scorecard",
];

export default function Student({ onViewVerification }) {
  const [batchId, setBatchId] = useState("");
  const [studentId, setStudentId] = useState("");
  const [answerText, setAnswerText] = useState("");
  const [processing, setProcessing] = useState(false);
  const [stepIndex, setStepIndex] = useState(-1);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const timerRef = useRef(null);

  useEffect(() => () => clearInterval(timerRef.current), []);

  const submit = async (e) => {
    e.preventDefault();
    setProcessing(true);
    setError(null);
    setResult(null);
    setStepIndex(0);

    // The Gateway does submit -> zone1 -> witness -> zone2 -> prove -> scorecard as one
    // request; this timer paces the checklist through the real stages while we wait,
    // capping below the final step until the response actually arrives.
    timerRef.current = setInterval(() => {
      setStepIndex((i) => (i < STEPS.length - 1 ? i + 1 : i));
    }, 900);

    try {
      const data = await api.submitAnswer({ batch_id: batchId, student_id: studentId, answer_text: answerText });
      clearInterval(timerRef.current);
      setStepIndex(STEPS.length);
      setResult(data);
    } catch (err) {
      clearInterval(timerRef.current);
      setError(err.message);
    } finally {
      setProcessing(false);
    }
  };

  const reset = () => {
    setResult(null);
    setError(null);
    setStepIndex(-1);
  };

  const evaluation = result?.evaluation;
  const scores = evaluation ? JSON.parse(evaluation.criterion_scores_json) : null;
  const proofInputs = evaluation ? JSON.parse(evaluation.proof_public_inputs_json || "null") : null;

  return (
    <div>
      <h2 style={{ marginBottom: 4 }}>Student</h2>
      <p className="muted" style={{ marginBottom: 20 }}>
        Submit an answer, watch it get scored and proven, then download or verify your scorecard.
      </p>

      {!result && (
        <section className="panel">
          <h2>Submit an Answer</h2>
          <p className="muted">
            Scored by a real semantic-matching model, aggregated and proven with a real EZKL zero-knowledge
            proof — every score is independently verifiable, not just trusted.
          </p>

          <form onSubmit={submit}>
            <div className="row">
              <label style={{ flex: 1, minWidth: 220 }}>
                Batch ID
                <input type="text" value={batchId} onChange={(e) => setBatchId(e.target.value)} disabled={processing} />
              </label>
              <label style={{ flex: 1, minWidth: 220 }}>
                Student ID
                <input
                  type="text"
                  value={studentId}
                  onChange={(e) => setStudentId(e.target.value)}
                  placeholder="e.g. student-017"
                  disabled={processing}
                />
              </label>
            </div>
            <label className="stacked">
              Your answer
              <textarea
                rows={5}
                value={answerText}
                onChange={(e) => setAnswerText(e.target.value)}
                disabled={processing}
              />
            </label>
            <button className="primary" type="submit" disabled={processing || !batchId || !studentId || !answerText}>
              {processing ? "Evaluating..." : "Submit Answer"}
            </button>
          </form>

          {stepIndex >= 0 && !error && (
            <div className="step-list">
              {STEPS.map((label, i) => {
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
        </section>
      )}

      {result && evaluation && (
        <section className="panel">
          <div className="complete-banner">
            <div className="label">✓ Evaluation Complete</div>
            <div className="score-hero" style={{ justifyContent: "center" }}>
              <span className="value">{evaluation.final_score?.toFixed?.(1) ?? evaluation.final_score}</span>
              <span className="of">/ 100</span>
            </div>

            <div className="eval-id-hero">
              <div className="label">Evaluation ID</div>
              <div className="mono small muted" style={{ marginTop: 2 }}>
                {evaluation.evaluation_id}
              </div>
            </div>

            <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap" }}>
              <button className="primary" onClick={() => onViewVerification?.(evaluation.evaluation_id)}>
                View Verification
              </button>
              <a href={api.scorecardUrl(evaluation.evaluation_id)} target="_blank" rel="noreferrer">
                <button type="button">Download Scorecard PDF</button>
              </a>
            </div>
          </div>

          <p className="muted" style={{ marginTop: 10 }}>
            In plain language: your answer was scored against each rubric criterion independently, then
            combined by a small aggregation model whose output is cryptographically proven — anyone can
            confirm this exact score came from this exact process, without seeing your raw answer text or
            the model's internals.
          </p>

          {scores && (
            <>
              <h3 style={{ fontSize: "0.85rem", margin: "16px 0 8px" }}>Per-Criterion Scores</h3>
              <div className="criteria-list">
                {scores.criterion_scores.map((s, i) =>
                  scores.rubric_weights[i] > 0 ? (
                    <div className="criteria-row" key={i}>
                      <span className="name">Criterion {i + 1}</span>
                      <span className="criteria-bar">
                        <span style={{ width: `${Math.round(Math.max(0, s) * 100)}%` }} />
                      </span>
                      <span className="pct">{s.toFixed(2)}</span>
                    </div>
                  ) : null
                )}
              </div>
              <p className="muted" style={{ fontSize: "0.76rem" }}>
                Visible only to you and your teacher here — the public cryptographic proof never exposes
                these scores, only a commitment to them.
              </p>
            </>
          )}

          <details className="tech-details">
            <summary>Cryptographic details</summary>
            <dl>
              <dt>Witness Hash</dt>
              <dd className="mono small">{evaluation.witness_hash}</dd>
              <dt>Scorecard Hash</dt>
              <dd className="mono small">{evaluation.scorecard_hash}</dd>
              <dt>Proof Status</dt>
              <dd>{evaluation.proof_status}</dd>
              {proofInputs && (
                <>
                  <dt>Proven Final Score</dt>
                  <dd className="mono small">{proofInputs.rescaled_outputs?.[0]?.[0]}</dd>
                </>
              )}
              <dt>Evaluated At</dt>
              <dd>{new Date(evaluation.evaluated_at).toLocaleString()}</dd>
            </dl>
          </details>

          <button onClick={reset} style={{ marginTop: 14 }}>
            Submit Another Answer
          </button>
        </section>
      )}

      <VerifyScorecardPanel />
    </div>
  );
}

function VerifyScorecardPanel() {
  const [file, setFile] = useState(null);
  const [dragActive, setDragActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const acceptFile = (f) => {
    if (!f) return;
    if (f.type !== "application/pdf" && !f.name.toLowerCase().endsWith(".pdf")) {
      setError("Only PDF files are supported.");
      return;
    }
    setFile(f);
    setResult(null);
    setError(null);
  };

  const onDrop = (e) => {
    e.preventDefault();
    setDragActive(false);
    if (busy) return;
    acceptFile(e.dataTransfer.files?.[0] || null);
  };

  const runVerify = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await api.verifyScorecard(fd);
      setResult(res);
    } catch (err) {
      setError(err.message);
      setResult(err.body || null);
    } finally {
      setBusy(false);
    }
  };

  const clearFile = () => {
    setFile(null);
    setResult(null);
    setError(null);
  };

  return (
    <section className="panel">
      <h2>Verify My Scorecard</h2>
      <p className="muted">
        Upload the exact scorecard PDF you were given. Checks that it hasn't been edited since issuance,
        then independently re-verifies the underlying proof and audit trail.
      </p>

      {!file && (
        <div
          className={`dropzone${dragActive ? " active" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={onDrop}
        >
          <p className="dropzone-hint">Drag &amp; drop your scorecard</p>
          <p className="dropzone-or">or</p>
          <label className="file-picker-btn" htmlFor="scorecard-input">
            Choose PDF
          </label>
          <input
            id="scorecard-input"
            className="file-input-hidden"
            type="file"
            accept="application/pdf"
            onChange={(e) => acceptFile(e.target.files?.[0] || null)}
            disabled={busy}
          />
          <p className="dropzone-note">PDF only</p>
        </div>
      )}

      {file && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div className="file-chip">
            ✓ <span className="name">{file.name}</span>
          </div>
          {!busy && !result && (
            <button onClick={clearFile} style={{ alignSelf: "flex-start", marginTop: 4 }}>
              Choose a different file
            </button>
          )}
          {!result && (
            <button className="primary" onClick={runVerify} disabled={busy} style={{ alignSelf: "flex-start", marginTop: 8 }}>
              {busy ? "Verifying..." : "Verify"}
            </button>
          )}
        </div>
      )}

      {error && !result && <div className="status fail">✗ {error}</div>}

      {result && (
        <div className="result-box">
          <div className={`status ${result.overall_valid ? "ok" : "fail"}`}>
            {result.overall_valid ? "✓ Scorecard Verified" : "✗ Scorecard Verification Failed"}
          </div>
          <ul className="check-list">
            {(result.checks || []).map((c) => (
              <li className={c.passed ? "ok" : "fail"} key={c.name}>
                {c.passed ? "✓" : "✗"} {c.name}
                {c.detail && <span className="check-note">({c.detail})</span>}
              </li>
            ))}
          </ul>
          <button onClick={clearFile} style={{ marginTop: 10 }}>
            Verify Another Scorecard
          </button>
        </div>
      )}
    </section>
  );
}
