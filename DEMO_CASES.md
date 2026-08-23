# Demo Cases

Two ready-to-paste cases for the live walkthrough. Each block below maps directly onto a field in the **Teacher → Certify a Batch** form — copy the text straight in, no editing needed.

*Note: the frontend currently only accepts a student answer via the Teacher's OCR image upload (drag a photo in) — there's no typed-answer textarea yet. These two cases cover the rubric-certification step; bring your own answer sheet photo (or use `scripts/generate_test_sheets.py`) for the grading step.*

> **Gotcha if you've switched between Docker and local dev mid-session:** each evaluation's `proof_path` is recorded as an absolute path at creation time — a Docker-run evaluation stores a container path (`/app/app/models/proofs/...`), a local-run one stores a host path. If the ml-worker process that's *currently* answering `/verify` isn't the same one (Docker vs. local) that created the evaluation, it can't find the proof file at all, and you'll see `proof_validity: false` with a `proof_not_found` detail — that's a stale-path artifact, not a real tamper result. **Always create the batch and submission fresh, right before the demo, under whichever mode (Docker or local) is currently running** — don't reuse an evaluation ID left over from before a mode switch.

---

## Case 1 — Biology: Photosynthesis (clean, expect a strong score)

**Certified by:** `ms_kamble` *(or your own teacher id)*

**Criterion 1** — weight `1.0`
```
Mentions sunlight as the energy source
```
Reference answer:
```
Sunlight provides the energy that drives the reaction.
```

**Criterion 2** — weight `1.0`
```
Mentions water and carbon dioxide as inputs
```
Reference answer:
```
Water absorbed by the roots and carbon dioxide taken in from the air are the raw materials for the reaction.
```

**Criterion 3** — weight `1.0`
```
Mentions glucose and oxygen as outputs
```
Reference answer:
```
The reaction produces glucose as food for the plant and releases oxygen as a byproduct.
```

**Criterion 4** — weight `0.5`
```
Mentions chlorophyll or the chloroplast as the site of the reaction
```
Reference answer:
```
The reaction takes place inside the chloroplast, using the green pigment chlorophyll to capture light energy.
```

**A strong student answer to feed through OCR for this batch:**
```
Photosynthesis is the process by which plants use sunlight as their energy source to convert water absorbed from the soil and carbon dioxide taken in from the air into glucose, releasing oxygen as a byproduct. This reaction takes place inside the chloroplast, using the green pigment chlorophyll to capture light energy.
```
Expect a high score and every check in the Auditor view to pass clean.

---

## Case 2 — Newton's Laws (the Break-It case — this is the one to lead with)

**Certified by:** `ms_kamble` *(or your own teacher id)*

**Criterion 1** — weight `1.0`
```
States that an object at rest stays at rest unless acted on by a net force
```
Reference answer:
```
An object remains at rest, or in uniform motion, unless a net external force acts on it.
```

**Criterion 2** — weight `1.0`
```
States that force equals mass times acceleration
```
Reference answer:
```
The net force on an object equals its mass multiplied by its acceleration, F = ma.
```

**Criterion 3** — weight `1.0`
```
States that every action has an equal and opposite reaction
```
Reference answer:
```
For every action there is an equal and opposite reaction between two bodies.
```

**A weaker (but genuine) student answer to feed through OCR for this batch:**
```
Objects don't move unless you push them. If you push something harder it speeds up faster. When two things push on each other they push back the same amount.
```

**What to do live:** after this evaluation comes back with a moderate score, open **Teacher → Review Evaluations**, load the batch, select this row, and note the `witness_has
h`. Then go into the database and fabricate the stored per-criterion scores — as if a compromised proving step substituted inflated numbers after the fact:

```bash
sqlite3 gateway/data/certiproof.db \
  "UPDATE evaluations SET criterion_scores_json = '{\"criterion_scores\":[0.98,0.97,0.95,0,0,0,0,0,0,0],\"rubric_weights\":[1.0,1.0,1.0,0,0,0,0,0,0,0]}' WHERE evaluation_id = 'PASTE_THE_EVALUATION_ID_HERE';"
```

Then paste that same evaluation ID into the **Auditor → Verify an Evaluation** field and hit Verify.

**What happens on screen:** `ZK Proof` passes (the proof itself was generated against the real, original scores and is structurally untouched) — but `Witness Hash` fails. Say aloud: *"The proof alone can't tell genuine scores from a compromised proving step's fabricated-but-internally-consistent ones. That's why the witness hash was committed to the audit chain the instant Zone 1 finished — before proving even started. `proof valid` + `witness hash mismatch` in the same result is the whole two-part design paying off in one screen."*

---

See `docs/demo_script.md` for the full seven-act walkthrough these two cases slot into (Act 1 Certify → Act 4 Break-It), and `scripts/seed_demo_data.sh` for a scripted, non-interactive version of Case 2 that doesn't depend on the OCR step.
