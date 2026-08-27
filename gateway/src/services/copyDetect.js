const THRESHOLD = 0.95;
const SNIPPET_LEN = 140;
const EMBEDDER = "minilm-l6-v2";

function cosine(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  if (!denom) return 0;
  return dot / denom;
}

function snippet(text) {
  const compact = String(text || "").replace(/\s+/g, " ").trim();
  if (compact.length <= SNIPPET_LEN) return compact;
  return `${compact.slice(0, SNIPPET_LEN)}…`;
}

function dateKey(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || "").slice(0, 10) || "unknown";
  return d.toISOString().slice(0, 10);
}

function find(parent, i) {
  while (parent[i] !== i) {
    parent[i] = parent[parent[i]];
    i = parent[i];
  }
  return i;
}

function union(parent, i, j) {
  const a = find(parent, i);
  const b = find(parent, j);
  if (a !== b) parent[b] = a;
}

function clusterRows(rows) {
  const n = rows.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const edgeMax = Array.from({ length: n }, () => 0);

  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (rows[i].student_id === rows[j].student_id) continue;
      const sim = cosine(rows[i].vec, rows[j].vec);
      if (sim > THRESHOLD) {
        union(parent, i, j);
        edgeMax[i] = Math.max(edgeMax[i], sim);
        edgeMax[j] = Math.max(edgeMax[j], sim);
      }
    }
  }

  const groups = new Map();
  for (let i = 0; i < n; i += 1) {
    const root = find(parent, i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(i);
  }

  const clusters = [];
  for (const idxs of groups.values()) {
    if (idxs.length < 2) continue;
    const members = idxs
      .map((i) => {
        const r = rows[i];
        return {
          student_id: r.student_id,
          submission_id: r.submission_id,
          submitted_at: r.submitted_at,
          snippet: snippet(r.answer_text),
        };
      })
      .sort((a, b) => String(a.submitted_at).localeCompare(String(b.submitted_at)));
    const maxSimilarity = idxs.reduce((m, i) => Math.max(m, edgeMax[i]), 0);
    const earliest = members[0]?.submitted_at;
    clusters.push({
      students: [...new Set(members.map((m) => m.student_id))],
      max_similarity: Math.round(maxSimilarity * 1000) / 1000,
      members,
      date: dateKey(earliest),
    });
  }

  clusters.sort((a, b) => b.max_similarity - a.max_similarity);

  const byDate = new Map();
  for (const c of clusters) {
    if (!byDate.has(c.date)) byDate.set(c.date, []);
    byDate.get(c.date).push(c);
  }

  const days = [...byDate.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, dayClusters]) => {
      const flagged = new Set();
      for (const c of dayClusters) c.students.forEach((s) => flagged.add(s));
      return {
        date,
        flagged_students: flagged.size,
        cluster_count: dayClusters.length,
        clusters: dayClusters.map(({ date: _d, ...rest }) => rest),
      };
    });

  return { threshold: THRESHOLD, days };
}

module.exports = { THRESHOLD, EMBEDDER, cosine, snippet, clusterRows };
