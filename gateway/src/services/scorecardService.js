const fs = require("fs");
const path = require("path");
const PDFDocument = require("pdfkit");
const QRCode = require("qrcode");

const { sha256Buffer, randomToken } = require("./hashing");
const db = require("../db/client");
const auditChain = require("./auditChain");

const SCORECARDS_DIR = path.join(__dirname, "..", "..", "data", "scorecards");
fs.mkdirSync(SCORECARDS_DIR, { recursive: true });

const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || "http://localhost:5173";

// Machine-readable line embedded in the PDF body — parsed back out on re-upload
// instead of decoding the QR raster (deliberately avoided, see plan Part D).
function verifyLine(evaluationId, scorecardToken) {
  return `VERIFY-ID: ${evaluationId}:${scorecardToken}`;
}

function parseVerifyLine(text) {
  const match = String(text || "").match(/VERIFY-ID:\s*([A-Za-z0-9_-]+):([0-9a-f]+)/);
  if (!match) return null;
  return { evaluationId: match[1], scorecardToken: match[2] };
}

function parseVerifyUrl(raw) {
  const text = String(raw || "").trim();
  const fromLine = parseVerifyLine(text);
  if (fromLine) return fromLine;
  try {
    const url = new URL(text);
    const evaluationId = url.searchParams.get("evaluation_id");
    const scorecardToken = url.searchParams.get("token");
    if (evaluationId && scorecardToken) return { evaluationId, scorecardToken };
  } catch {
    /* not a URL */
  }
  return null;
}

async function generateScorecard(evaluationId) {
  const evaluation = db.prepare("SELECT * FROM evaluations WHERE evaluation_id = ?").get(evaluationId);
  if (!evaluation) throw new Error(`evaluation ${evaluationId} not found`);
  const submission = db.prepare("SELECT * FROM submissions WHERE submission_id = ?").get(evaluation.submission_id);
  const batch = db.prepare("SELECT * FROM exam_batches WHERE batch_id = ?").get(submission.batch_id);
  const rubric = JSON.parse(batch.rubric_json);
  let gradeResult = {};
  try {
    gradeResult = JSON.parse(evaluation.grade_result_json || evaluation.criterion_scores_json || "{}");
  } catch {
    gradeResult = {};
  }

  const scorecardToken = randomToken(16);
  const verifyUrl = `${PUBLIC_BASE_URL}/verify?evaluation_id=${evaluationId}&token=${scorecardToken}`;
  const qrDataUrl = await QRCode.toDataURL(verifyUrl);
  const qrBuffer = Buffer.from(qrDataUrl.split(",")[1], "base64");

  const doc = new PDFDocument({ size: "A4", margin: 50 });
  const chunks = [];
  doc.on("data", (c) => chunks.push(c));

  const donePromise = new Promise((resolve) => doc.on("end", resolve));

  doc.fontSize(20).text("CertiProof — Scorecard", { align: "center" });
  doc.moveDown();
  doc.fontSize(11);
  doc.text(`Student ID: ${submission.student_id}`);
  doc.text(`Batch ID: ${batch.batch_id}`);
  doc.text(`Evaluation ID: ${evaluationId}`);
  doc.text(`Certified: ${batch.certified_at} by ${batch.certified_by}`);
  doc.text(`Evaluated: ${evaluation.evaluated_at}`);
  doc.moveDown();

  doc.fontSize(14).text("Marks (0–5)", { underline: true });
  doc.fontSize(11);
  const decisions = gradeResult.decisions || [];
  (rubric.criteria || []).forEach((c, i) => {
    const expectation = c.expectation || c.criterion_text || `Criterion ${i + 1}`;
    const earned = decisions[i]?.earned;
    const mark = earned === true ? "earned" : earned === false ? "missing" : "—";
    doc.text(`${i + 1}. ${expectation} — ${mark}`);
  });
  if (Array.isArray(gradeResult.missing) && gradeResult.missing.length) {
    doc.moveDown(0.5);
    doc.fontSize(11).text(`Missing: ${gradeResult.missing.join("; ")}`);
  }
  if (Array.isArray(gradeResult.edits) && gradeResult.edits.length) {
    doc.moveDown(0.5);
    doc.fontSize(10).text(
      `Spelling edits: ${gradeResult.edits.map((e) => `${e.original} → ${e.replacement}`).join("; ")}`
    );
  }
  doc.moveDown();

  doc.fontSize(16).text(`Final Score: ${evaluation.final_score} / 5`, { underline: true });
  doc.moveDown();

  doc.fontSize(10).text("Scan to verify this scorecard, or re-upload this PDF at the Student portal.");
  doc.image(qrBuffer, { width: 120 });
  doc.moveDown();

  // Machine-readable verification line — the primary path the re-upload flow uses.
  doc.fontSize(9).fillColor("#666").text(verifyLine(evaluationId, scorecardToken));

  doc.end();
  await donePromise;

  const pdfBuffer = Buffer.concat(chunks);
  const scorecardHash = sha256Buffer(pdfBuffer);
  const scorecardPath = path.join(SCORECARDS_DIR, `${evaluationId}.pdf`);
  fs.writeFileSync(scorecardPath, pdfBuffer);

  const generatedAt = new Date().toISOString();
  db.prepare(
    `UPDATE evaluations
     SET scorecard_hash = ?, scorecard_token = ?, scorecard_path = ?, scorecard_generated_at = ?
     WHERE evaluation_id = ?`
  ).run(scorecardHash, scorecardToken, scorecardPath, generatedAt, evaluationId);

  auditChain.append("scorecard_generated", evaluationId, scorecardHash);

  return { scorecardHash, scorecardToken, scorecardPath, generatedAt };
}

module.exports = { generateScorecard, parseVerifyLine, parseVerifyUrl, SCORECARDS_DIR };
