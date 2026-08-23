import { useEffect, useState } from "react";
import { api } from "../api/client.js";

export default function Auditor({ initialEvaluationId }) {
  const [evaluationId, setEvaluationId] = useState(initialEvaluationId || "");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [chain, setChain] = useState(null);
  const [chainLoading, setChainLoading] = useState(false);

  const runVerify = async (id) => {
    const targetId = (id ?? evaluationId).trim();
    if (!targetId) return;
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const data = await api.verify({ evaluation_id: targetId });
      setResult(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialEvaluationId) {
      setEvaluationId(initialEvaluationId);
      runVerify(initialEvaluationId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialEvaluationId]);

  const loadChain = async () => {
    setChainLoading(true);
    try {
      setChain(await api.auditChain());
    } catch (err) {
      setError(err.message);
    } finally {
      setChainLoading(false);
    }
  };

  const exportReport = () => {
    if (!result) return;
    const blob = new Blob([JSON.stringify(result, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `verification-report-${evaluationId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const CHECK_LABEL = {
    proof_validity: "ZK Proof",
    poseidon_commitment: "Poseidon Commitment",
    witness_hash: "Witness Hash",
    model_rubric_commitment: "Model / Rubric Commitment",
    audit_chain_integrity: "Audit Chain Integrity",
    scorecard_hash: "Scorecard Hash",
    scorecard_token: "Scorecard Token",
  };

  const entries = chain?.entries || (Array.isArray(chain) ? chain : null);

  return (
    <div>
      <h2 style={{ marginBottom: 4 }}>Auditor</h2>
      <p className="muted" style={{ marginBottom: 20 }}>
        Independently verify an evaluation's cryptographic proof and audit trail using only public data —
        no trust in the institution's word required.
      </p>

      <div className="panel">
        <h2>Verify an Evaluation</h2>
        <div className="row">
          <label>
            Evaluation ID
            <input
              value={evaluationId}
              onChange={(e) => setEvaluationId(e.target.value)}
              placeholder="paste evaluation ID"
              style={{ minWidth: 280 }}
            />
          </label>
          <button className="primary" onClick={() => runVerify()} disabled={loading || !evaluationId.trim()}>
            {loading ? "Verifying..." : "Verify"}
          </button>
        </div>

        {loading && (
          <div className="status pending">
            <span className="spinner" /> Running independent cryptographic verification...
          </div>
        )}
        {error && !result && <div className="status fail">✗ {error}</div>}

        {result && (
          <div className="result-box">
            <div className={`status ${result.overall_valid ? "ok" : "fail"}`}>
              {result.overall_valid ? "✓ Evaluation Verified" : "✗ Evaluation Verification Failed"}
            </div>

            <ul className="check-list">
              {(result.checks || []).map((c) => (
                <li className={c.passed ? "ok" : "fail"} key={c.name}>
                  {c.passed ? "✓" : "✗"} {CHECK_LABEL[c.name] || c.name}
                  {c.detail && <span className="check-note">({c.detail})</span>}
                </li>
              ))}
            </ul>

            {result.diff && (
              <table className="diff-table">
                <thead>
                  <tr>
                    <th>Field</th>
                    <th>Expected (committed)</th>
                    <th>Found (current)</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(result.diff).map(([field, v]) => (
                    <tr key={field}>
                      <td>{field}</td>
                      <td className="mono small expected">{String(v.expected)}</td>
                      <td className="mono small found">{String(v.found)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            <button onClick={exportReport} style={{ marginTop: 14 }}>
              Export Verification Report
            </button>
          </div>
        )}
      </div>

      <div className="panel">
        <h2>Audit Chain</h2>
        <p className="muted">Full hash-linked chain, viewable independently of any single evaluation.</p>
        <button onClick={loadChain} disabled={chainLoading}>
          {chainLoading ? "Loading..." : "Load Chain"}
        </button>

        {entries && (
          entries.length === 0 ? (
            <div className="empty-state">No entries yet.</div>
          ) : (
            <table className="eval-table" style={{ marginTop: 14 }}>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Event</th>
                  <th>Ref</th>
                  <th>Entry Hash</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <tr key={e.entry_id}>
                    <td className="muted">{e.entry_id}</td>
                    <td>{e.event_type}</td>
                    <td className="mono small">{e.ref_id}</td>
                    <td className="mono small">{(e.entry_hash || "").slice(0, 20)}...</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}
      </div>
    </div>
  );
}
