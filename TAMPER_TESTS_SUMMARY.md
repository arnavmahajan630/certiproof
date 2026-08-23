# Auditor "Tests" Panel — Summary

A new section on the **Auditor** view (`frontend/src/views/Auditor.jsx`), below Audit Chain, that lets you run all ten tamper vectors live, in the browser, and see the real cryptographic `/verify` response for each — no terminal, no pre-baked data.

## What it does

1. **Set Up Fresh Test Case** — certifies a throwaway rubric (3 photosynthesis criteria), submits a genuine answer through the real pipeline (Zone 1 → witness commit → Zone 2 → EZKL proof → scorecard), and shows the baseline result: everything valid.
2. Pick any vector (or **Run All Vectors**) — each one:
   - applies the tamper (a DB edit, a corrupted proof byte, a swapped PDF, etc.)
   - calls the actual `/verify` chain (or the scorecard-verify path)
   - shows the real check list and diff table, exactly like the main Verify panel
   - **automatically restores** the original state before returning, so the test case stays reusable and the rest of the demo is unaffected
3. Everything is live — this isn't mocked data, it's the same verification code path a real auditor hits.

## The ten vectors, grouped

**Input tampering**
- **Answer edited after the fact** — `answer_text` changed post-submission; re-hashing it no longer matches the `input_hash` receipt issued at submit time.

**Model / grading tampering**
- **Witness-substitution (the flagship vector)** — per-criterion scores swapped for fabricated ones, as if a compromised proving step lied. The EZKL proof itself was generated against the *real* scores and stays structurally valid — only the independent `witness_hash` / `poseidon_commitment` catch it. This is the one moment that proves the two-part design (proof + provenance commitment) earns its keep.
- **Final score edited directly in the DB** — the proof's own embedded public output no longer matches the stored score.
- **Zone 1 model swapped** — certified `zone1_model_hash` no longer matches what the live ML-Worker reports.
- **Zone 2 model/circuit swapped** — same, for the ONNX + circuit + verifying key identity.

**Proof & artifact tampering**
- **Proof file corrupted** — one byte flipped inside the EZKL proof on disk; the verifier rejects it outright.
- **Scorecard PDF edited after issuance** — re-uploaded PDF's SHA-256 no longer matches the hash recorded at generation time.

**Record & chain tampering**
- **Certified rubric edited in place** — a criterion weight changed after certification; `rubric_hash` self-consistency check fails.
- **Evaluation re-associated with a different batch** — submission re-pointed at another (also validly certified) batch with different weights; `poseidon_commitment`, recomputed against the new weights, no longer matches.
- **Historical audit-chain entry edited** — a row in the append-only chain is altered directly; hash-link verification finds the first broken link.

## How it's built

- **Backend:** `gateway/src/routes/devTamper.routes.js`, mounted at `/dev/tamper` in `gateway/src/app.js`.
  - `POST /dev/tamper/setup` — fresh batch + submission + evaluation, returns baseline `/verify` result.
  - `GET /dev/tamper/vectors` — vector metadata (id, category, label, description) for the UI to render.
  - `POST /dev/tamper/run` — `{ evaluation_id, vector }` → applies, verifies, restores, returns the check list.
- **Frontend:** `TestsPanel` component inside `Auditor.jsx`, calling three new `api.tamper*` methods in `frontend/src/api/client.js`.
- Mirrors the existing `scripts/tamper_suite.sh` vectors — same underlying tamper technique for each — just exposed over HTTP so it can be driven from the UI live, instead of the terminal.

## Verified

All ten vectors tested end-to-end against a fresh evaluation: every one reports `caught: true`, and a `/verify` re-check afterward confirms the record is fully valid again — restore works cleanly, so the panel can be run repeatedly during a live demo without leaving the system in a broken state.

One bug found and fixed during testing: `input_tamper`'s pass/fail logic was initially inverted (reported "not caught" when it actually was) — a double-negation mistake, now corrected and re-verified.
