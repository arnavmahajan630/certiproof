# Judge Q&A Prep

## The two answers worth having word-for-word

**"Couldn't someone just prove whatever score they want?"**
No — the ZK proof alone would let a compromised proving step prove *consistency* with a fabricated input, but it can't prove that input's provenance. That's why there's a second, independent mechanism: the moment the Gateway receives Zone 1's real `criterion_scores`, before Zone 2 or EZKL ever runs, it hashes those scores and commits `witness_hash` to the audit chain. If someone later substitutes different scores at the proving step, the resulting proof is internally consistent and verifies fine on its own — but `hash(the scores actually used)` no longer matches the independently-committed `witness_hash`. The ZK proof and the witness_hash check different things on purpose: the proof binds the *math*, the witness_hash binds the *provenance*. Both have to pass.

**"How do you know the OCR transcription is accurate or genuine?"**
We don't cryptographically verify it, and we say so directly rather than overclaiming. The teacher-upload → Gemini-transcribe path is a convenience feature, not a proof input — the transcribed text is trusted at exactly the level a human-typed answer already is. The ZK/witness_hash machinery starts *after* `answer_text` exists, regardless of whether a student typed it or a teacher's photo was OCR'd. Proving OCR provenance would need a separate mechanism (e.g. a signed attestation from the OCR provider) that's out of scope for this build and disclosed as such.

**"So the per-criterion scores are just... public?" (Eval 1.5 update — the honest answer changed, for the better)**
No, not anymore. Originally `criterion_scores`/`rubric_weights` were public EZKL inputs — a defensible position (they're not sensitive), but not ideal. As of Eval 1.5, they're private (`hashed`) circuit inputs: the proof exposes only a Poseidon commitment of them as a public output, never the raw values. Precision worth having ready: EZKL 23.0.5's Python binding turned out to have no per-input visibility override (confirmed live — only one global `input_visibility` setting for the whole circuit), so `rubric_weights` ended up committed too, alongside `criterion_scores`, rather than staying separately public as originally sketched — a strict privacy superset, not a compromise. Tamper-detection strength is unchanged either way: a tampered score fails to match the commitment exactly as reliably as it used to fail to match the public value.

## Supporting context

**Scale (India):** Indian examination systems process crores of students annually — 1.4 crore+ in Class 12 boards, 20 lakh+ in NEET, 11.6 lakh+ in CUET. This is the argument for why tamper-evident, privacy-preserving grading verification matters at scale, not something the demo itself simulates.

**Regulatory anchor:** DPDP Act 2023 and its 2025 rules govern consent-based processing and data minimization for exactly the data this system touches (student answers, scores). The architecture's core privacy claim — verification without exposing raw answer text or model internals — aligns with data-minimization by design, not as an afterthought.

**Feasibility grounding:** Published EZKL benchmarks on models larger than Zone 2 already prove in the 15-90 second range on ordinary hardware; full LLM proving (7B params) currently takes 6+ minutes. This is the evidence base behind the two-zone split — semantic judgment off-circuit, a small aggregator on-circuit.

**On novelty:** the underlying ZK primitives (Halo2/Plonk via EZKL) aren't novel — say this plainly if asked. The contribution here is the application: a two-part commitment scheme (in-circuit Poseidon commitment binding + independently-timed SHA-256 `witness_hash`) that closes a gap the on-circuit binding alone leaves open, applied to a real, disclosed, staged pipeline for exam grading verification.

**Why a plain MLP, not the model's real judgment, is what's proven:** current ZK tooling can't put a ~278M-parameter semantic model inside a provable circuit at reasonable cost. This version proves the aggregation math is bound and tamper-evident — a complete, honest, two-part claim on its own. A more ambitious next iteration (moving the actual semantic judgment into the proof itself, via a trained transformer with an in-circuit embedding commitment) is a deliberate future stage, not a gap in this one.

## The ten tamper vectors, in one line each

1. Zone 2 model/circuit swap after certification → `zone2_model_hash` mismatch.
2. Zone 1 model/config swap after certification → `zone1_model_hash` mismatch.
3. Answer altered after submission → `input_hash` mismatch.
4. Recorded final score edited in DB → proof's embedded public output no longer matches the stored value.
5. Stored criterion scores edited after proving → recomputed `poseidon_commitment` no longer matches the proof's embedded commitment (pre-Eval-1.5: proof's embedded public inputs no longer matched directly — scores are private now, so this moved to the commitment check).
6. **Criterion scores fabricated at the proving step itself** → proof verifies structurally fine, but `witness_hash` (committed independently, earlier) doesn't match. *This is the one to lead with if asked "what's the actual innovation here."*
7. Proof artifact corrupted/forged → EZKL verifier rejects outright.
8. Historical audit-chain row edited → hash-link verification finds the first broken link.
9. Evaluation re-associated with a different (also validly certified) batch → the `poseidon_commitment` check catches it: recomputing `Poseidon(stored criterion_scores ++ the batch's *current* rubric_weights)` no longer matches the proof's embedded commitment, since it was originally computed against a different batch's weights. The wrong batch's own hashes stay internally self-consistent, which is exactly why this needs its own check rather than relying on the model/rubric commitment check alone. (Pre-Eval-1.5 this was a separate `rubric_binding` check reading weights back out of public proof data — folded into `poseidon_commitment` once weights became private too, since both vectors 5 and 9 collapse into the same recompute-and-compare computation under the current design.)
10. **Scorecard PDF edited after issuance** (new in this build, beyond the base nine) → `sha256` of the re-uploaded PDF no longer matches `scorecard_hash` recorded at generation time — independent of, and complementary to, checks 1-9.
