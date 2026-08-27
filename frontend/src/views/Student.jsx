import { useEffect, useState } from "react";
import { api } from "../api/client.js";
import { decodeScorecardQr } from "../qrDecode.js";

const CHECK_LABEL = {
  scorecard_hash: "Scorecard file",
  scorecard_token: "Scorecard QR token",
  scorecard_parse: "Scorecard QR / VERIFY-ID",
  lookup: "Evaluation lookup",
  proof_validity: "ZK proof",
  poseidon_commitment: "Poseidon commitment",
  witness_hash: "Witness hash",
  model_rubric_commitment: "Model / rubric",
  audit_chain_integrity: "Audit chain",
};

function formatWhen(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function scoreBand(score) {
  if (score >= 70) return "";
  if (score >= 40) return "mid";
  return "low";
}

function parseScores(json) {
  if (!json) return null;
  try {
    return typeof json === "string" ? JSON.parse(json) : json;
  } catch {
    return null;
  }
}

export default function Student({ initialScan }) {
  const [studentId, setStudentId] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [lookedUpId, setLookedUpId] = useState("");
  const [evaluations, setEvaluations] = useState(null);
  const [selectedId, setSelectedId] = useState(null);

  const lookup = async (e) => {
    e.preventDefault();
    const id = studentId.trim();
    if (!id) return;

    setLoading(true);
    setError(null);
    setEvaluations(null);
    setSelectedId(null);
    setLookedUpId(id);

    try {
      const data = await api.lookupStudentEvaluations(id);
      const rows = data.evaluations || [];
      setEvaluations(rows);
      const firstWithEval = rows.find((row) => row.evaluation_id) || rows[0];
      setSelectedId(firstWithEval?.submission_id || null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const reset = () => {
    setEvaluations(null);
    setSelectedId(null);
    setError(null);
    setLookedUpId("");
  };

  const selected = evaluations?.find((row) => row.submission_id === selectedId) || null;
  const scores = parseScores(selected?.criterion_scores_json);

  return (
    <div className="student-view">
      <VerifyScorecardPanel initialScan={initialScan} />

      <section className="panel">
        <h2>Your results</h2>
        <p className="muted">
          Enter your student ID to see your evaluation score, submission time, and when it was graded.
        </p>

        <form className="row" onSubmit={lookup}>
          <label style={{ flex: 1, minWidth: 220 }}>
            Student ID
            <input
              type="text"
              value={studentId}
              onChange={(e) => setStudentId(e.target.value)}
              placeholder="e.g. AD_123_L1"
              disabled={loading}
              autoComplete="username"
            />
          </label>
          <button className="primary" type="submit" disabled={loading || !studentId.trim()}>
            {loading ? "Looking up..." : "Look up"}
          </button>
        </form>

        {error && <div className="status fail">✗ {error}</div>}
      </section>

      {evaluations && (
        <section className="panel">
          {evaluations.length === 0 ? (
            <div className="empty-state">No evaluations found for {lookedUpId}.</div>
          ) : (
            <>
              {evaluations.length > 1 && (
                <table className="eval-table">
                  <thead>
                    <tr>
                      <th>Score</th>
                      <th>Submitted</th>
                      <th>Evaluated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {evaluations.map((row) => (
                      <tr
                        key={row.submission_id}
                        className={row.submission_id === selectedId ? "selected" : ""}
                        onClick={() => setSelectedId(row.submission_id)}
                      >
                        <td>
                          {row.evaluation_id ? (
                            <>
                              <span className={`score-pill ${scoreBand((row.display_score ?? row.final_score) || 0)}`}>
                                {Math.round(row.display_score ?? row.final_score || 0)}/100
                              </span>
                              {row.modified_score != null && <div className="score-note">modified</div>}
                            </>
                          ) : (
                            <span className="muted">Pending</span>
                          )}
                        </td>
                        <td className="muted">{formatWhen(row.submitted_at)}</td>
                        <td className="muted">{formatWhen(row.evaluated_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {selected && (
                <div className="student-detail">
                  {selected.evaluation_id ? (
                    <div className="complete-banner">
                      <div className="label">
                        {selected.modified_score != null ? "Modified marks" : "Evaluation result"}
                      </div>
                      <div className="score-hero" style={{ justifyContent: "center" }}>
                        <span className="value">{Math.round(selected.display_score ?? selected.final_score || 0)}</span>
                        <span className="of">/ 100</span>
                      </div>
                      {selected.modified_score != null && (
                        <p className="muted" style={{ margin: "0 0 8px" }}>
                          Official modified marks from Teacher 2. ZK-proven score remains{" "}
                          {Math.round(selected.zk_score ?? selected.final_score)}/100.
                        </p>
                      )}
                      {selected.review_status === "pending_teacher2" && (
                        <div className="status pending">Under review by Teacher 2</div>
                      )}
                    </div>
                  ) : (
                    <div className="status pending">Submitted — evaluation not ready yet</div>
                  )}

                  <dl>
                    <dt>Student ID</dt>
                    <dd>{selected.student_id}</dd>
                    <dt>Submitted</dt>
                    <dd>{formatWhen(selected.submitted_at)}</dd>
                    <dt>Evaluated</dt>
                    <dd>{formatWhen(selected.evaluated_at)}</dd>
                    {selected.scorecard_generated_at && (
                      <>
                        <dt>Scorecard issued</dt>
                        <dd>{formatWhen(selected.scorecard_generated_at)}</dd>
                      </>
                    )}
                    <dt>Status</dt>
                    <dd>{selected.proof_status || "pending"}</dd>
                  </dl>

                  {scores?.criterion_scores && (
                    <>
                      <h3 style={{ fontSize: "0.85rem", margin: "16px 0 8px" }}>Per-criterion scores</h3>
                      <div className="criteria-list">
                        {scores.criterion_scores.map((s, i) =>
                          scores.rubric_weights?.[i] > 0 ? (
                            <div className="criteria-row" key={i}>
                              <span className="name">Criterion {i + 1}</span>
                              <span className="criteria-bar">
                                <span style={{ width: `${Math.round(Math.max(0, s) * 100)}%` }} />
                              </span>
                              <span className="pct">{Number(s).toFixed(2)}</span>
                            </div>
                          ) : null
                        )}
                      </div>
                    </>
                  )}

                  {selected.evaluation_id && (
                    <div style={{ marginTop: 16 }}>
                      <a href={api.scorecardUrl(selected.evaluation_id)} target="_blank" rel="noreferrer">
                        <button type="button" className="primary">
                          Download scorecard PDF
                        </button>
                      </a>
                    </div>
                  )}
                </div>
              )}

              <button onClick={reset} style={{ marginTop: 16 }}>
                Look up another ID
              </button>
            </>
          )}
        </section>
      )}
    </div>
  );
}

function VerifyScorecardPanel({ initialScan }) {
  const [dragActive, setDragActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);

  const runScan = async (payload) => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const data = await api.verifyScorecardScan(payload);
      setResult(data);
    } catch (err) {
      if (err.body?.checks) setResult(err.body);
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (initialScan?.evaluation_id && initialScan?.token) {
      runScan({ evaluation_id: initialScan.evaluation_id, token: initialScan.token });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const acceptFile = async (file) => {
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
        const fd = new FormData();
        fd.append("file", file);
        const data = await api.verifyScorecard(fd);
        setResult(data);
        return;
      }
      if (!file.type.startsWith("image/")) {
        setError("Upload the scorecard PDF, or a photo of the printed QR code.");
        return;
      }
      const qrPayload = await decodeScorecardQr(file);
      if (!qrPayload) {
        setError("Could not read a QR code in that photo. Try the PDF, or a closer shot of the code.");
        return;
      }
      const data = await api.verifyScorecardScan({ qr_payload: qrPayload });
      setResult(data);
    } catch (err) {
      if (err.body?.checks) setResult(err.body);
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const onDrop = (e) => {
    e.preventDefault();
    setDragActive(false);
    acceptFile(e.dataTransfer.files?.[0] || null);
  };

  const card = result?.evaluation;

  return (
    <section className="panel">
      <h2>Verify my scorecard</h2>
      <p className="muted">
        Upload the issued PDF, or a photo of the printed QR code. We check the QR token against the
        evaluation on file and show your score plus whether the cryptographic checks still pass.
      </p>

      <div
        className={`dropzone${dragActive ? " active" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={onDrop}
      >
        <p className="dropzone-hint">{busy ? "Checking scorecard..." : "Drop the scorecard PDF or a QR photo"}</p>
        <p className="dropzone-or">or</p>
        <label className="file-picker-btn" htmlFor="scorecard-input">
          Choose file
        </label>
        <input
          id="scorecard-input"
          className="file-input-hidden"
          type="file"
          accept="application/pdf,image/*"
          onChange={(e) => acceptFile(e.target.files?.[0] || null)}
          disabled={busy}
        />
        <p className="dropzone-note">PDF (full file integrity) or JPG/PNG of the QR</p>
      </div>

      {error && <div className="status fail">✗ {error}</div>}

      {result && (
        <div className="result-box">
          <div className={`status ${result.overall_valid ? "ok" : "fail"}`}>
            {result.overall_valid ? "✓ Scorecard valid" : "✗ Scorecard could not be verified"}
          </div>

          {card?.final_score != null && (
            <div className="score-hero" style={{ justifyContent: "center", marginTop: 12 }}>
              <span className="value">{Math.round(card.final_score)}</span>
              <span className="of">/ 100</span>
            </div>
          )}
          {card?.modified_score != null && (
            <p className="muted" style={{ textAlign: "center" }}>
              Modified marks (Teacher 2): {Math.round(card.display_score ?? card.modified_score)}/100 — the
              scorecard and ZK proof still attest to {Math.round(card.zk_score ?? card.final_score)}/100.
            </p>
          )}

          {card && (
            <dl>
              <dt>Student ID</dt>
              <dd>{card.student_id}</dd>
              <dt>Evaluation ID</dt>
              <dd className="mono small">{card.evaluation_id}</dd>
              <dt>Submitted</dt>
              <dd>{formatWhen(card.submitted_at)}</dd>
              <dt>Evaluated</dt>
              <dd>{formatWhen(card.evaluated_at)}</dd>
            </dl>
          )}

          {Array.isArray(result.checks) && (
            <ul className="check-list">
              {result.checks.map((c) => (
                <li className={c.passed ? "ok" : "fail"} key={c.name}>
                  {c.passed ? "✓" : "✗"} {CHECK_LABEL[c.name] || c.name}
                  {c.detail && <span className="check-note">({c.detail})</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}