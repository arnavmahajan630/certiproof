const express = require("express");

const db = require("../db/client");
const ml = require("../services/mlWorkerClient");
const copyDetect = require("../services/copyDetect");
const { requireRole } = require("../middleware/roleAuth");
const { normalizeId } = require("../services/hashing");

const router = express.Router();
router.use(requireRole("investigator"));

router.get("/batches", (_req, res) => {
  const batches = db
    .prepare(
      `SELECT
         b.batch_id,
         b.certified_at,
         b.certified_by,
         COUNT(DISTINCT s.student_id) AS student_count,
         COUNT(s.submission_id) AS submission_count
       FROM exam_batches b
       LEFT JOIN submissions s ON s.batch_id = b.batch_id
       GROUP BY b.batch_id
       ORDER BY b.certified_at DESC`
    )
    .all();
  res.json({ batches });
});

async function ensureEmbedding(row) {
  const existing = db.prepare("SELECT submission_id FROM answer_embeddings WHERE submission_id = ?").get(row.submission_id);
  if (existing) return;
  const embedded = await ml.embedAnswer(row.answer_text);
  db.prepare(
    `INSERT INTO answer_embeddings (submission_id, embedding_json, embedder, created_at)
     VALUES (?, ?, ?, ?)`
  ).run(
    row.submission_id,
    JSON.stringify(embedded.embedding),
    embedded.embedder || copyDetect.EMBEDDER,
    new Date().toISOString()
  );
}

router.get("/batches/:batch_id/flags", async (req, res) => {
  const batchId = normalizeId(req.params.batch_id);
  const batch = db.prepare("SELECT batch_id FROM exam_batches WHERE batch_id = ?").get(batchId);
  if (!batch) return res.status(404).json({ error: "batch_not_found" });

  const submissions = db
    .prepare(
      `SELECT submission_id, student_id, answer_text, submitted_at
       FROM submissions WHERE batch_id = ? ORDER BY submitted_at ASC`
    )
    .all(batchId);

  for (const row of submissions) {
    try {
      await ensureEmbedding(row);
    } catch (e) {
      console.error("copy embed backfill skipped:", row.submission_id, e.message);
    }
  }

  const joined = db
    .prepare(
      `SELECT s.submission_id, s.student_id, s.answer_text, s.submitted_at, e.embedding_json
       FROM submissions s
       JOIN answer_embeddings e ON e.submission_id = s.submission_id
       WHERE s.batch_id = ?
       ORDER BY s.submitted_at ASC`
    )
    .all(batchId);

  const rows = joined
    .map((r) => {
      try {
        return { ...r, vec: JSON.parse(r.embedding_json) };
      } catch {
        return null;
      }
    })
    .filter((r) => r && Array.isArray(r.vec));

  res.json(copyDetect.clusterRows(rows));
});

module.exports = router;
