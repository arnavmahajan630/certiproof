import { useEffect, useMemo, useState } from "react";
import { api } from "../api/client.js";

function formatWhen(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function examLabel(b) {
  const when = formatWhen(b.certified_at);
  const students = Number(b.student_count) || 0;
  const shortId = String(b.batch_id || "").slice(-8);
  return `${when} · ${students} student${students === 1 ? "" : "s"} · …${shortId}`;
}

export default function Investigator() {
  const [exams, setExams] = useState([]);
  const [batchId, setBatchId] = useState("");
  const [studentFilter, setStudentFilter] = useState("");
  const [loadingExams, setLoadingExams] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setLoadingExams(true);
    api
      .listExams()
      .then((data) => {
        if (cancelled) return;
        const list = data.batches || [];
        setExams(list);
        if (list[0]?.batch_id) setBatchId(list[0].batch_id);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoadingExams(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const scan = async (e) => {
    e?.preventDefault();
    if (!batchId) return;
    setScanning(true);
    setError(null);
    setResult(null);
    try {
      setResult(await api.listCopyFlags(batchId));
    } catch (err) {
      setError(err.message);
    } finally {
      setScanning(false);
    }
  };

  const needle = studentFilter.trim().toLowerCase();
  const days = useMemo(() => {
    const raw = result?.days || [];
    if (!needle) return raw;
    return raw
      .map((day) => {
        const clusters = (day.clusters || []).filter((c) =>
          (c.students || []).some((s) => String(s).toLowerCase().includes(needle))
        );
        const flagged = new Set();
        clusters.forEach((c) => (c.students || []).forEach((s) => flagged.add(s)));
        return { ...day, clusters, flagged_students: flagged.size, cluster_count: clusters.length };
      })
      .filter((day) => day.clusters.length > 0);
  }, [result, needle]);

  const thresholdPct = Math.round((result?.threshold ?? 0.95) * 100);

  return (
    <div>
      <h2 style={{ marginBottom: 4 }}>Investigator</h2>
      <p className="muted" style={{ marginBottom: 20 }}>
        Semantic near-duplicate check across students in one exam. Not proof-backed — MiniLM cosine only.
        A student is never compared to their own answers.
      </p>

      <section className="panel">
        <h2>Scan an exam</h2>
        <form className="row" onSubmit={scan}>
          <label style={{ flex: 2, minWidth: 260 }}>
            Exam
            <select value={batchId} onChange={(e) => setBatchId(e.target.value)} disabled={loadingExams || scanning}>
              {exams.length === 0 && <option value="">No certified exams yet</option>}
              {exams.map((b) => (
                <option key={b.batch_id} value={b.batch_id}>
                  {examLabel(b)}
                </option>
              ))}
            </select>
          </label>
          <label style={{ flex: 1, minWidth: 180 }}>
            Filter student id
            <input
              type="text"
              value={studentFilter}
              onChange={(e) => setStudentFilter(e.target.value)}
              placeholder="optional"
              disabled={scanning}
            />
          </label>
          <button className="primary" type="submit" disabled={scanning || !batchId}>
            {scanning ? "Scanning..." : "Scan"}
          </button>
        </form>
        <p className="muted" style={{ fontSize: "0.76rem", marginTop: 0 }}>
          Flags cosine &gt; {thresholdPct}% between different students. First scan may download MiniLM.
        </p>
        {error && <div className="status fail">✗ {error}</div>}
      </section>

      {result && (
        <section className="panel">
          {days.length === 0 ? (
            <div className="empty-state">
              {needle
                ? `No flagged clusters include “${studentFilter.trim()}”.`
                : `No cross-student pairs above ${thresholdPct}% in this exam.`}
            </div>
          ) : (
            days.map((day) => (
              <div key={day.date} style={{ marginBottom: 28 }}>
                <h3 style={{ fontSize: "0.95rem", margin: "0 0 8px" }}>
                  {day.date} — {day.cluster_count} cluster{day.cluster_count === 1 ? "" : "s"},{" "}
                  {day.flagged_students} student{day.flagged_students === 1 ? "" : "s"} flagged
                </h3>
                {(day.clusters || []).map((cluster, i) => (
                  <div key={`${day.date}-${i}`} className="result-box" style={{ marginTop: 10 }}>
                    <div className="row" style={{ margin: "0 0 8px", alignItems: "center" }}>
                      <span className="badge warn" style={{ margin: 0 }}>
                        {Math.round((cluster.max_similarity || 0) * 100)}% similar
                      </span>
                      <span className="muted" style={{ fontSize: "0.82rem" }}>
                        {(cluster.students || []).join(" · ")}
                      </span>
                    </div>
                    <table className="eval-table">
                      <thead>
                        <tr>
                          <th>Student</th>
                          <th>Submitted</th>
                          <th>Answer</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(cluster.members || []).map((m) => (
                          <tr key={m.submission_id} style={{ cursor: "default" }}>
                            <td className="mono small">{m.student_id}</td>
                            <td className="muted">{formatWhen(m.submitted_at)}</td>
                            <td>{m.snippet}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            ))
          )}
        </section>
      )}
    </div>
  );
}
