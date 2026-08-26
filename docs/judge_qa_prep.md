# Judge Q&A Prep

## The two answers worth having word-for-word

**"Couldn't someone just prove whatever score they want?"**
No — the ZK proof alone would let a compromised proving step prove *consistency* with a fabricated input, but it can't prove that input's provenance. That's why there's a second, independent mechanism: the moment the Gateway receives the public `GradeResult` JSON from `POST /grade`, before EZKL ever runs, it hashes that exact string and commits `witness_hash` to the audit chain. If someone later substitutes a different grade at the proving step, the resulting proof is internally consistent and verifies fine on its own — but `hash(the grade actually used)` no longer matches the independently-committed `witness_hash`. The ZK proof and the witness_hash check different things on purpose: the proof binds the *scoring-head math*, the witness_hash binds the *provenance*. Both have to pass.

**"How do you know the OCR transcription is accurate or genuine?"**
We don't cryptographically verify it, and we say so directly rather than overclaiming. The teacher-upload → Gemini-transcribe path is a convenience feature, not a proof input — the transcribed text is trusted at exactly the level a human-typed answer already is. The ZK/witness_hash machinery starts *after* `answer_text` exists, regardless of whether a student typed it or a teacher's photo was OCR'd. Proving OCR provenance would need a separate mechanism (e.g. a signed attestation from the OCR provider) that's out of scope for this build and disclosed as such.

**"Are the embeddings private?"**
No. MiniLM embeddings of the answer and rubric are **public circuit inputs**. The proof attests that a fixed five-mark scoring graph ran on those embeddings and produced five earned/not-earned bits plus their sum. It does not hide answer geometry, and it does not prove that the embeddings are a faithful transcript of a handwritten sheet. What stays off the public proof is the raw 384-d tensors in the browser payload — they stay on the ml-worker disk keyed by `grade_id` — but anyone with the proof file can read the flattened public inputs EZKL embeds.

## Supporting context

**Scale (India):** Indian examination systems process crores of students annually — 1.4 crore+ in Class 12 boards, 20 lakh+ in NEET, 11.6 lakh+ in CUET. This is the argument for why tamper-evident grading verification matters at scale, not something the demo itself simulates.

**Regulatory anchor:** DPDP Act 2023 and its 2025 rules govern consent-based processing and data minimization for exactly the data this system touches (student answers, scores). The architecture does **not** hide answer embeddings; the honest claim is *tamper-evident scoring*, not privacy-preserving embeddings.

**Feasibility grounding:** Published EZKL benchmarks on small ONNX graphs already prove in the tens of seconds on ordinary hardware; a full MiniLM encoder is still too large to put on-circuit at reasonable cost. That is why embedding stays off-circuit and only the 5-bit scoring head is proven.

**On novelty:** the underlying ZK primitives (Halo2/Plonk via EZKL) aren't novel — say this plainly if asked. The contribution here is the application: a two-part commitment scheme (on-circuit public outputs + independently-timed SHA-256 `witness_hash`) that closes a gap the on-circuit binding alone leaves open, applied to a real, disclosed, staged pipeline for exam grading verification.

**Why the scoring head, not MiniLM, is what's proven:** current ZK tooling can't put a transformer encoder inside a provable circuit at reasonable cost. This version proves the five-bit head on frozen embeddings — a complete, honest claim on its own. Moving the embedder on-circuit is a deliberate future stage, not a gap we paper over.

## The ten tamper vectors, in one line each

1. Scoring-head circuit swap after certification → `circuit_hash` / `zone2_model_hash` mismatch.
2. MiniLM embedder swap after certification → `embedder_hash` / `zone1_model_hash` mismatch.
3. Answer altered after submission → `input_hash` mismatch.
4. Recorded final score edited in DB → proof's embedded public `score` output no longer matches the stored value.
5. Stored grade JSON edited after proving → independently-committed `witness_hash` no longer matches.
6. **Grade result fabricated at the proving step itself** → proof verifies structurally fine, but `witness_hash` (committed independently, earlier) doesn't match. *This is the one to lead with if asked "what's the actual innovation here."*
7. Proof artifact corrupted/forged → EZKL verifier rejects outright.
8. Historical audit-chain row edited → hash-link verification finds the first broken link.
9. Evaluation re-associated with a different (also validly certified) batch → `input_binding`: the rubric-binding hash recomputed against the linked batch's current expectations no longer matches the hash stored at prove time.
10. **Scorecard PDF edited after issuance** → `sha256` of the re-uploaded PDF no longer matches `scorecard_hash` recorded at generation time — independent of, and complementary to, checks 1-9.
