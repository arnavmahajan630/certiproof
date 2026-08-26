export function parseGradeResult(json) {
  if (!json) return null;
  try {
    const parsed = typeof json === "string" ? JSON.parse(json) : json;
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function scoreBand(score) {
  const n = Number(score);
  if (n >= 4) return "";
  if (n >= 3) return "mid";
  return "low";
}

export default function GradeResultCard({ result, score, compact = false }) {
  const grade = result && typeof result === "object" ? result : parseGradeResult(result);
  const value = score ?? grade?.score;
  const decisions = grade?.decisions || [];
  const edits = grade?.edits || [];
  const missing = grade?.missing || [];
  const showAnchors = decisions.some((d) => d.misconception_anchor);

  return (
    <div className="grade-result">
      {value != null && (
        <div className={`score-hero ${scoreBand(value)}`} style={{ justifyContent: compact ? "flex-start" : "center" }}>
          <span className="value">{Math.round(Number(value))}</span>
          <span className="of">/ 5</span>
        </div>
      )}

      {edits.length > 0 && (
        <p className="muted" style={{ fontSize: "0.8rem" }}>
          Spelling: {edits.map((e) => `${e.original} → ${e.replacement}`).join("; ")}
        </p>
      )}
      {grade?.normalized_text && edits.length > 0 && (
        <p className="muted" style={{ fontSize: "0.76rem" }}>
          Normalized: {grade.normalized_text}
        </p>
      )}

      {decisions.length > 0 && (
        <table className="eval-table decisions-table">
          <thead>
            <tr>
              <th>Mark</th>
              <th>Decision</th>
              <th>Expectation</th>
              <th>Support</th>
              <th>Contradiction</th>
              {showAnchors && <th>Anchor</th>}
            </tr>
          </thead>
          <tbody>
            {decisions.map((d) => (
              <tr key={d.index} style={{ cursor: "default" }}>
                <td>{d.index}</td>
                <td>{d.earned ? "Earned" : "Missing"}</td>
                <td>{d.expectation}</td>
                <td className="muted">{Number(d.support_similarity ?? 0).toFixed(3)}</td>
                <td className="muted">{Number(d.contradiction_similarity ?? 0).toFixed(3)}</td>
                {showAnchors && <td className="muted">{d.misconception_anchor || "—"}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {missing.length > 0 ? (
        <div style={{ marginTop: 12 }}>
          <h3 style={{ fontSize: "0.85rem", margin: "8px 0" }}>Missing from the answer</h3>
          <ul className="missing-list">
            {missing.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ) : (
        decisions.length > 0 && (
          <div className="status ok" style={{ marginTop: 12 }}>
            All five rubric expectations were detected.
          </div>
        )
      )}
    </div>
  );
}
