import { useState } from "react";
import { api } from "../api/client.js";

export default function Auditor() {
  const [evaluationId, setEvaluationId] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [chain, setChain] = useState(null);

  const runVerify = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await api.verify({ evaluation_id: evaluationId });
      setResult(res);
    } catch (err) {
      setError(err.message);
      setResult(err.body || null);
    } finally {
      setBusy(false);
    }
  };

  const loadChain = async () => {
    try {
      setChain(await api.auditChain());
    } catch (err) {
      setError(err.message);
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

  return (
    <div>
      <h1 className="view-title">Auditor</h1>
      <p className="view-sub">Verify any evaluation from public data alone — no trust in the institution's word required.</p>

      <div className="card">
        <h3>Verify an evaluation</h3>
        <form onSubmit={runVerify}>
          <label>Evaluation ID</label>
          <input type="text" value={evaluationId} onChange={(e) => setEvaluationId(e.target.value)} />
          <button type="submit" disabled={busy}>
            {busy ? "Verifying..." : "Verify"}
          </button>
        </form>

        {error && !result && <div className="error-banner">{error}</div>}

        {result && (
          <div style={{ marginTop: "1.25rem" }}>
            <span className={`pill ${result.overall_valid ? "ok" : "fail"}`} style={{ fontSize: "0.9rem" }}>
              {result.overall_valid ? "VALID" : "INVALID"}
            </span>
            <table style={{ marginTop: "1rem" }}>
              <thead>
                <tr>
                  <th>Check</th>
                  <th>Result</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {(result.checks || []).map((c) => (
                  <tr key={c.name}>
                    <td>{c.name}</td>
                    <td>
                      <span className={`pill ${c.passed ? "ok" : "fail"}`}>{c.passed ? "pass" : "fail"}</span>
                    </td>
                    <td>{c.detail || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {!result.overall_valid && result.diff && (
              <div className="card" style={{ marginTop: "1rem", background: "var(--danger-soft)" }}>
                <h3 style={{ color: "var(--danger)" }}>Tamper diff</h3>
                <table>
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
                        <td className="mono">{String(v.expected)}</td>
                        <td className="mono" style={{ color: "var(--danger)" }}>
                          {String(v.found)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <button type="button" className="secondary" onClick={exportReport}>
              Export verification report
            </button>
          </div>
        )}
      </div>

      <div className="card">
        <h3>Audit chain</h3>
        <button type="button" className="secondary" onClick={loadChain}>
          Load chain
        </button>
        {chain && (
          <table style={{ marginTop: "1rem" }}>
            <thead>
              <tr>
                <th>#</th>
                <th>Event</th>
                <th>Ref</th>
                <th>Entry hash</th>
              </tr>
            </thead>
            <tbody>
              {(chain.entries || chain).map((e) => (
                <tr key={e.entry_id}>
                  <td>{e.entry_id}</td>
                  <td>{e.event_type}</td>
                  <td className="mono">{e.ref_id}</td>
                  <td className="mono">{(e.entry_hash || "").slice(0, 16)}…</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
