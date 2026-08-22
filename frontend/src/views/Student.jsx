import { useEffect, useRef, useState } from "react";
import { api } from "../api/client.js";

const STEPS = [
  "Submitting answer & receipt",
  "Zone 1: semantic scoring",
  "Committing witness hash",
  "Zone 2: aggregation + EZKL proving",
  "Done",
];

export default function Student() {
  const [batchId, setBatchId] = useState("");
  const [studentId, setStudentId] = useState("");
  const [answerText, setAnswerText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [stepIndex, setStepIndex] = useState(-1);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const timerRef = useRef(null);

  useEffect(() => () => clearInterval(timerRef.current), []);

  const submit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setResult(null);
    setStepIndex(0);

    timerRef.current = setInterval(() => {
      setStepIndex((i) => (i < STEPS.length - 2 ? i + 1 : i));
    }, 700);

    try {
      const res = await api.submitAnswer({ batch_id: batchId, student_id: studentId, answer_text: answerText });
      clearInterval(timerRef.current);
      setStepIndex(STEPS.length - 1);
      setResult(res);
    } catch (err) {
      clearInterval(timerRef.current);
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const evaluation = result?.evaluation;

  return (
    <div>
      <h1 className="view-title">Student</h1>
      <p className="view-sub">Submit an answer, watch it get scored and proven, then verify your scorecard.</p>

      <div className="card">
        <h3>Submit an answer</h3>
        <form onSubmit={submit}>
          <label>Batch ID</label>
          <input type="text" value={batchId} onChange={(e) => setBatchId(e.target.value)} />
          <label>Student ID</label>
          <input type="text" value={studentId} onChange={(e) => setStudentId(e.target.value)} placeholder="e.g. student-017" />
          <label>Your answer</label>
          <textarea value={answerText} onChange={(e) => setAnswerText(e.target.value)} />
          <button type="submit" disabled={submitting}>
            {submitting ? "Working..." : "Submit"}
          </button>
        </form>

        {stepIndex >= 0 && (
          <div className="progress-steps">
            {STEPS.map((label, i) => (
              <div
                key={label}
                className={`progress-step ${i < stepIndex ? "done" : i === stepIndex ? "active" : ""}`}
              >
                <span className="dot" /> {label}
              </div>
            ))}
          </div>
        )}

        {error && <div className="error-banner">{error}</div>}

        {result && (
          <div className="info-banner">
            input_hash (your receipt): <span className="hash-chip">{result.input_hash}</span>
            <br />
            submission_id: <span className="hash-chip">{result.submission_id}</span>
          </div>
        )}
      </div>

      {evaluation && (
        <div className="card">
          <h3>Your score</h3>
          <p style={{ fontSize: "2rem", fontFamily: "var(--serif)", margin: "0.25rem 0" }}>
            {evaluation.final_score?.toFixed?.(1) ?? evaluation.final_score}
          </p>
          <p className="view-sub" style={{ marginBottom: "0.5rem" }}>
            In plain language: your answer was scored against each rubric criterion independently, then
            combined by a small aggregation model whose output is cryptographically proven — anyone can
            confirm this exact score came from this exact process, without seeing your raw answer text or
            the model's internals.
          </p>
          {result?.evaluation_id && (
            <a href={api.scorecardUrl(result.evaluation_id)} target="_blank" rel="noreferrer">
              <button type="button">Download scorecard PDF</button>
            </a>
          )}
        </div>
      )}

      <VerifyScorecardPanel />
    </div>
  );
}

function VerifyScorecardPanel() {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const [error, setError] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setError(null);
    setRes(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const result = await api.verifyScorecard(fd);
      setRes(result);
    } catch (err) {
      setError(err.message);
      setRes(err.body || null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <h3>Verify my scorecard</h3>
      <p className="view-sub" style={{ marginBottom: "0.5rem" }}>
        Upload the exact scorecard PDF you were given to confirm it's genuine and unaltered.
      </p>
      <form onSubmit={submit}>
        <input type="file" accept="application/pdf" onChange={(e) => setFile(e.target.files?.[0] || null)} />
        <button type="submit" disabled={busy}>
          {busy ? "Checking..." : "Verify"}
        </button>
      </form>
      {error && !res && <div className="error-banner">{error}</div>}
      {res && (
        <div style={{ marginTop: "1rem" }}>
          <span className={`pill ${res.overall_valid ? "ok" : "fail"}`}>
            {res.overall_valid ? "VALID" : "INVALID"}
          </span>
          <ul>
            {(res.checks || []).map((c) => (
              <li key={c.name}>
                <span className={`pill ${c.passed ? "ok" : "fail"}`}>{c.passed ? "pass" : "fail"}</span>{" "}
                {c.name}
                {c.detail ? ` — ${c.detail}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
