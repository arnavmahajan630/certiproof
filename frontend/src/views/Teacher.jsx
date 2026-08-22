import { useState } from "react";
import { api } from "../api/client.js";

const emptyCriterion = () => ({ criterion_text: "", weight: 1 });

export default function Teacher() {
  const [teacherId, setTeacherId] = useState("ms_kamble");
  const [batchId, setBatchId] = useState("");
  const [criteria, setCriteria] = useState([emptyCriterion()]);
  const [certifying, setCertifying] = useState(false);
  const [certifyResult, setCertifyResult] = useState(null);
  const [certifyError, setCertifyError] = useState(null);

  const [ocrBatchId, setOcrBatchId] = useState("");
  const [ocrStudentId, setOcrStudentId] = useState("");
  const [ocrFile, setOcrFile] = useState(null);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrResult, setOcrResult] = useState(null);
  const [ocrError, setOcrError] = useState(null);

  const updateCriterion = (i, field, value) => {
    setCriteria((c) => c.map((row, idx) => (idx === i ? { ...row, [field]: value } : row)));
  };

  const certify = async (e) => {
    e.preventDefault();
    setCertifying(true);
    setCertifyError(null);
    try {
      const result = await api.certifyBatch(
        { rubric: { criteria: criteria.filter((c) => c.criterion_text.trim()) } },
        teacherId
      );
      setCertifyResult(result);
      setBatchId(result.batch_id || result.batchId || "");
    } catch (err) {
      setCertifyError(err.message);
    } finally {
      setCertifying(false);
    }
  };

  const uploadSheet = async (e) => {
    e.preventDefault();
    if (!ocrFile || !ocrBatchId || !ocrStudentId) return;
    setOcrBusy(true);
    setOcrError(null);
    setOcrResult(null);
    try {
      const fd = new FormData();
      fd.append("student_id", ocrStudentId);
      fd.append("file", ocrFile);
      const result = await api.uploadAnswerSheet(ocrBatchId, fd, teacherId);
      setOcrResult(result);
    } catch (err) {
      setOcrError(err.message);
    } finally {
      setOcrBusy(false);
    }
  };

  return (
    <div>
      <h1 className="view-title">Teacher</h1>
      <p className="view-sub">Certify a rubric, then grade submissions — typed or scanned.</p>

      <div className="card">
        <h3>1. Certify a batch</h3>
        <label>Certified by (teacher id)</label>
        <input type="text" value={teacherId} onChange={(e) => setTeacherId(e.target.value)} />
        <form onSubmit={certify}>
          {criteria.map((c, i) => (
            <div className="criterion-row" key={i}>
              <div>
                <label>Criterion {i + 1}</label>
                <input
                  type="text"
                  value={c.criterion_text}
                  onChange={(e) => updateCriterion(i, "criterion_text", e.target.value)}
                  placeholder="e.g. Mentions oxygen as a byproduct"
                />
              </div>
              <div>
                <label>Weight</label>
                <input
                  type="number"
                  step="0.1"
                  value={c.weight}
                  onChange={(e) => updateCriterion(i, "weight", parseFloat(e.target.value))}
                />
              </div>
              <button
                type="button"
                className="secondary"
                onClick={() => setCriteria((cs) => cs.filter((_, idx) => idx !== i))}
              >
                Remove
              </button>
            </div>
          ))}
          <button type="button" className="secondary" onClick={() => setCriteria((c) => [...c, emptyCriterion()])}>
            + Add criterion
          </button>
          <br />
          <button type="submit" disabled={certifying}>
            {certifying ? "Certifying..." : "Certify batch"}
          </button>
        </form>
        {certifyError && <div className="error-banner">{certifyError}</div>}
        {certifyResult && (
          <div className="info-banner">
            Certified. batch_id: <span className="hash-chip">{certifyResult.batch_id}</span>
            <br />
            rubric_hash: <span className="hash-chip">{certifyResult.rubric_hash}</span>
          </div>
        )}
      </div>

      <div className="card">
        <h3>2. Upload a scanned answer sheet (Gemini transcribes it)</h3>
        <form onSubmit={uploadSheet}>
          <label>Batch ID</label>
          <input type="text" value={ocrBatchId} onChange={(e) => setOcrBatchId(e.target.value)} placeholder={batchId || "batch id"} />
          <label>Student ID</label>
          <input type="text" value={ocrStudentId} onChange={(e) => setOcrStudentId(e.target.value)} placeholder="e.g. student-042" />
          <label>Answer sheet photo</label>
          <input type="file" accept="image/*" onChange={(e) => setOcrFile(e.target.files?.[0] || null)} />
          <button type="submit" disabled={ocrBusy}>
            {ocrBusy ? "Transcribing + grading..." : "Upload & grade"}
          </button>
        </form>
        {ocrError && <div className="error-banner">{ocrError}</div>}
        {ocrResult && (
          <div className="info-banner">
            Submission created. submission_id: <span className="hash-chip">{ocrResult.submission_id}</span>
            <br />
            Transcribed text is trusted at the same level as a typed answer — OCR provenance
            is not cryptographically verified (by design; see judge_qa_prep.md).
          </div>
        )}
      </div>
    </div>
  );
}
