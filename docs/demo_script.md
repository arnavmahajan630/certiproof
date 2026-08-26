# CertiProof Demo Script — Seven Acts

*Acts 1-6 are the base six-act demo (doc `00` Appendix 8.3); Act 3.5 is the OCR→scorecard track inserted between evaluation and Break-It.*

## Act 1 — Certify
Teacher view. Pick **Question bank → q01** (photosynthesis) or type a custom five-mark rubric. No weights, no extra criteria. Certify → Gateway hashes rubric, MiniLM embedder identity, and scoring-head circuit into `exam_batches`, locked before any submission exists. Say aloud: "This is the point of no return — anything that changes after this is exactly what the rest of the demo catches." Mention the trust boundary once: the proof covers the scoring head on public embeddings; it does not hide the answer, and it does not prove OCR.

## Act 2 — Submit & Receipt
Student view. Paste the strong photosynthesis answer, submit. Gateway returns `input_hash` immediately, before grading starts — "you get a receipt for exactly what you submitted, before anything else happens to it." Scoring and proving then run in the same request.

## Act 3 — Evaluate & Prove
On Teacher, use **Grade typed answer** (or stay on Student). Show the staged OCR/grade labels if using a sheet: transcribe → normalize/embed → scoring head → EZKL prove. Final score is an integer **/ 5** with earned/missing marks. Point out: "the witness_hash was written to the audit chain the instant grading finished — before proving even started."

## Act 3.5 — OCR → Scorecard (new track)
Switch to Teacher view. Upload a photographed answer sheet for a different student. Gemini transcribes it live (or falls back to a pre-cached transcription if the API is unreachable — see note below). Same pipeline runs. Once evaluated, download the scorecard PDF — show the QR code (scan with a phone, opens the Auditor verify page pre-filled) and the five-mark breakdown. Switch to Student view, upload that exact PDF to "Verify My Scorecard" → passes.

## Act 4 — Break-It (centerpiece)
Pick one of: edit the stored final score directly in the DB, fabricate `grade_result_json`, corrupt the proof file, or edit the just-downloaded scorecard PDF. Re-run `/verify` (or re-upload the edited scorecard). Show the *specific* check that fails — "proof valid, but witness_hash doesn't match" or "scorecard hash doesn't match — this file was modified after issuance." This is the whole claim of the project in one moment.

## Act 5 — Teacher Override
Teacher reviews the (untampered) evaluation, overrides the score with an integer 0–5 and a reason. Show that this created a *new* `overrides` row — the original evaluation and its proof are untouched, still independently verifiable.

## Act 6 — Close
Auditor view: pull up the full audit chain for the batch, show it's hash-linked end to end. One line to land: "every one of these checks runs from public data only — no one has to trust our word for it."

---

**Network dependency note:** everything except Act 3.5's live Gemini call runs fully offline. Have a pre-cached transcription result ready (a known image → known text pair, cached locally) as fallback if the venue's network drops mid-demo — swap to it without breaking flow, and say so plainly rather than pretending it was live.

**Pre-cached artifacts:** per doc `00` Appendix 8.3, EZKL proof generation is pre-cached for the two seeded demo records (`scripts/seed_demo_data.sh`) — proving is not run live on stage; verification (fast) is what runs live. Act 3's live proving is optional/bonus if time allows and hardware cooperates; the pre-cached records are the reliable fallback.
