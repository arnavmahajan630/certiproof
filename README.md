# CertiProof

**CertiProof proves that a specific AI-generated exam score was produced by a specific certified model, on a specific candidate's exact answer, using a specific rubric — and lets anyone check that claim from public data alone, without seeing the raw answer text or the model's internals.**

It's a two-zone grading pipeline (real semantic matching off-circuit, a small aggregator proven on-circuit via a zero-knowledge SNARK) backed by a second, independent commitment that closes a gap the ZK proof alone can't: a proof can only attest to consistency with whatever input it's given, not to that input's *provenance*. CertiProof binds both.

## What's actually proven — and what isn't

| Claim | Mechanism | Covers |
|---|---|---|
| "This final score is exactly what you get from running the certified aggregator on these exact per-criterion scores and weights" | EZKL zero-knowledge proof — `final_score` public, `criterion_scores`/`rubric_weights` private with a Poseidon `poseidon_commitment` exposed as a public output instead (Eval 1.5) | The math. Tamper with any of these after the fact and the recomputed commitment/output no longer matches. |
| "Those per-criterion scores are the genuine, unaltered output of the real semantic-matching step on the real answer" | `witness_hash` — committed to an append-only, hash-linked audit chain the instant Zone 1 finishes, *before* proving even starts | The provenance. A proof alone can't distinguish genuine scores from a compromised proving step's fabricated-but-internally-consistent ones; this closes that gap. |

Both checks run at verification time; both have to pass. This two-part split — not one bigger proof — is the actual design decision here, and it's deliberate: current ZK tooling can't put a ~278M-parameter semantic model inside a provable circuit at reasonable cost, so the real judgment happens off-circuit (reproducible, not proven) and only the aggregation is proven. See `docs/judge_qa_prep.md` for the fuller reasoning.

**Eval 1.5 privacy upgrade:** per-criterion scores were originally public EZKL inputs — deliberate and defensible, but not ideal. As of this migration, they're private, with only a Poseidon commitment made public. Confirmed live against the actual installed EZKL version (`plan/Poseidon_PLAN.md`'s own instruction: verify, don't assume) that per-input visibility mixing isn't supported by this EZKL Python binding, so `rubric_weights` ended up committed alongside `criterion_scores` rather than staying separately public — a strict privacy superset of the original design, not a compromise.

**Explicitly not covered, by design, not oversight:** whether the semantic judgment itself was *correct* (Zone 1 is an off-the-shelf, unfine-tuned reranker — reproducible, not a proof of grading accuracy), and whether an OCR'd answer sheet was genuinely transcribed by the claimed model (that path is a disclosed convenience feature, trusted at the same level a typed answer already is — see the Q&A in `docs/judge_qa_prep.md`).

## Architecture

```
                    ┌──────────────────────┐
  Browser ──REST──▶ │  Gateway (Express)    │ ── system of record ──▶ SQLite
(React/Vite,        │  batches · submissions│      (batches, submissions,
 nginx in Docker)   │  evaluations · audit  │       evaluations, overrides,
                     └──────────┬───────────┘       audit_chain — see
                                │ HTTP                gateway/src/db/schema.sql)
                                ▼
                     ┌──────────────────────┐
                     │  ML-Worker (FastAPI)  │
                     │  Zone 1: bge-reranker │  semantic matching, off-circuit
                     │  Zone 2: MLP + EZKL   │  aggregation, on-circuit (proven)
                     │  Gemini OCR (optional)│  answer-sheet transcription
                     └──────────────────────┘
```

Node owns state and the audit trail's timing guarantees; Python owns computation and is stateless with respect to what happened in what order. Full request/response shapes: `docs/api_contract.md`.

**End-to-end flow:** Teacher certifies a rubric (hashes rubric + both zones' model identity, locked before any submission exists) → Student submits an answer (or a Teacher uploads a scanned sheet, transcribed via Gemini) and gets an `input_hash` receipt immediately → Zone 1 scores each criterion → Gateway commits `witness_hash` *before* calling Zone 2 → Zone 2 aggregates and EZKL proves it → a scorecard PDF (QR-coded) is generated → anyone — the student, an auditor, a re-uploaded scorecard — can independently `/verify` the whole chain.

## Quick start (Docker — recommended, cross-platform)

```bash
cp .env.example .env      # fill in GEMINI_API_KEY if you want live OCR transcription
docker compose up -d
```

| Service | URL |
|---|---|
| Frontend (Teacher / Student / Auditor views) | http://localhost:5173 |
| Gateway API | http://localhost:4000 |
| ML-Worker API | http://localhost:8001 |

First `up` takes a few minutes — the ml-worker image build installs torch/EZKL/etc, then first *container startup* downloads `BAAI/bge-reranker-base` (~1.1GB) and builds the EZKL circuit (compile → calibrate → SRS → trusted setup). Both are cached (`hf_cache`, `ezkl_cache` volumes); every restart after that is fast (~15s). `depends_on: condition: service_healthy` means `docker compose up` (without `-d`) visibly blocks in the right startup order — ml-worker, then gateway, then frontend.

```bash
docker compose logs -f ml-worker   # watch first-run model download / circuit build
docker compose ps                  # health status of all three
docker compose down                # stop (add -v to also wipe cache volumes)
```

**Code changes do not need an image rebuild.** Source is bind-mounted: save a frontend file and the browser hot-reloads; save gateway JS and Node restarts itself; for Python, `docker compose restart ml-worker`.

Only rebuild when `Dockerfile`, `package.json`, or `requirements.txt` changed — and pass `--no-deps` so compose does not also rebuild ml-worker (the pip/torch layer):

```bash
docker compose up -d --build --no-deps gateway     # or frontend, or ml-worker
```

<details>
<summary><strong>Cross-platform & permissions notes</strong> — read if something's not building/writable</summary>

**Multi-arch:** images build from `python:3.12-slim` and `node:20-slim` (official multi-arch bases: linux/amd64 and linux/arm64, i.e. Apple Silicon under Docker Desktop). `torch`/`onnx`/`onnxruntime`/`ezkl` all publish prebuilt wheels for both; `better-sqlite3` ships prebuilt binaries for both. Each image also includes a source-build fallback (`build-essential`, plus `python3` in the gateway image for node-gyp) in case a platform wheel is ever unavailable — untested on arm64 specifically (this machine is x86_64), so a source-build fallback there would be slower but should still complete.

**Non-root, uid 1000:** both containers run as a non-root user at uid/gid 1000 (`node:20-slim`'s built-in `node` user for the gateway; a created `appuser` for ml-worker) — not root. `ml-worker/app/models/{zone2_circuit,proofs}` and `gateway/data` are *bind-mounted* from the host (not named volumes), specifically so `scripts/tamper_suite.sh` and `seed_demo_data.sh` can edit the proof files and SQLite DB directly by host path, exactly as they do against local dev. A root-owned container process would leave those files unwritable from the host afterward. 1000 is the common first-user id on Linux and macOS — if your host user's `id -u` is different, rebuild with:
```bash
docker compose build --build-arg APP_UID=$(id -u) --build-arg APP_GID=$(id -g) ml-worker
```
(the gateway image reuses `node:20-slim`'s fixed uid 1000 and isn't build-arg configurable — on a mismatched host, run `sudo chown -R $(id -u):$(id -g) gateway/data` once instead.)

</details>

## Local dev (no Docker)

Three independent services, no shared root `package.json` / workspace.

<details>
<summary><strong>1. ML-Worker</strong> (FastAPI, Python)</summary>

```bash
cd ml-worker
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env   # fill in GEMINI_API_KEY if you want live OCR transcription
uvicorn app.main:app --port 8001
```

First startup downloads `BAAI/bge-reranker-base` and builds the EZKL circuit — a couple of minutes the first time, cached afterward.

```bash
curl http://127.0.0.1:8001/health   # {"status":"ok","circuit_ready":true}
```
</details>

<details>
<summary><strong>2. Gateway</strong> (Express, Node)</summary>

```bash
cd gateway
npm install
cp .env.example .env   # ML_WORKER_URL defaults to http://127.0.0.1:8001
npm start
```

Owns `data/certiproof.db` (SQLite) — batches, submissions, evaluations, overrides, audit chain. The ML-Worker must already be running.
</details>

<details>
<summary><strong>3. Frontend</strong> (React + Vite)</summary>

```bash
cd frontend
npm install
npm run dev
```

Opens on `http://localhost:5173`, proxies `/api/*` to the Gateway (see `vite.config.js`).
</details>

Start order matters here (Docker handles it automatically via healthchecks): **ML-Worker → Gateway → Frontend.** The Gateway fails evaluation *calls*, not startup, if the ML-Worker isn't reachable yet.

## Project structure

```
certiproof/
├── gateway/          Express + SQLite — system of record, audit chain, scorecard PDF/QR
├── ml-worker/         FastAPI — Zone 1 (reranker), Zone 2 (MLP + EZKL circuit), Gemini OCR
├── frontend/          React + Vite — Teacher / Student / Auditor views
├── docs/
│   ├── api_contract.md      full request/response contract between all three services
│   ├── demo_script.md       the seven-act demo walkthrough
│   └── judge_qa_prep.md     the two answers worth memorizing + all ten tamper vectors
└── scripts/            demo data, test fixtures, and the tamper suite — see below
```

## Demo data, test fixtures & the tamper suite

```bash
cd scripts
./seed_demo_data.sh                 # one clean + one deliberately-tampered evaluation
./tamper_suite.sh                   # all 10 tamper vectors, scripted, against the live system
python3 run_fixture_tests.py        # 15 (paper × answer-quality) fixtures through the real pipeline
```

Works against either Docker or local dev — these just talk to whatever's listening on `:4000`/`:8001`.

- **`seed_demo_data.sh`** builds the two pre-cached records the demo's Break-It act uses, so that act doesn't depend on live proving on stage. The tampered one shows exactly `proof_validity: true, witness_hash: false` — the project's core claim, in one API response.
- **`tamper_suite.sh`** exercises every row in the table below against the running system and asserts `/verify` catches each one, then restores state.
- **`fixtures/papers.json`** + **`answers.json`** define 3 rubrics × 5 answer-quality scenarios (excellent / partial / off-topic / minimal / verbose-padding) — 15 cases, used by `run_fixture_tests.py` to check both correctness (`/verify` passes) and scoring quality (does `excellent` actually outscore `off_topic`?). `generate_test_sheets.py` renders each as a simulated scanned answer sheet for testing the OCR-upload flow without real handwriting; drop real handwritten photos into `fixtures/sheets/` to test with the genuine article instead — the upload flow doesn't care which.
- **`calibrate_zone1_temperature.py`** — evidence-based tool for recalibrating Zone 1's score normalization against the fixture set, rather than guessing.

### The ten tamper vectors `tamper_suite.sh` checks

| # | Vector | Caught by |
|---|---|---|
| 1 | Zone 2 model/circuit swapped after certification | `zone2_model_hash` mismatch |
| 2 | Zone 1 model/config swapped after certification | `zone1_model_hash` mismatch |
| 3 | Answer altered after submission | `input_hash` mismatch |
| 4 | Recorded final score edited in the DB | proof's embedded public output no longer matches |
| 5 | Stored criterion scores edited after proving | recomputed `poseidon_commitment` no longer matches the proof's embedded commitment |
| 6 | **Criterion scores fabricated at the proving step itself** | proof verifies structurally fine, but the independently-committed `witness_hash` doesn't match — *the one to lead with; this is what the two-part design is for* |
| 7 | Proof artifact corrupted/forged | EZKL verifier rejects outright |
| 8 | Historical audit-chain row edited | hash-link verification finds the first broken link |
| 9 | Evaluation re-associated with a different (also validly certified) batch | `poseidon_commitment` check — recomputed against the batch's *current* rubric weights, no longer matches |
| 10 | Scorecard PDF edited after issuance | re-uploaded file's SHA-256 no longer matches `scorecard_hash` recorded at generation time |

Full one-line-each version with more context: `docs/judge_qa_prep.md`.

## Further reading

- **`docs/api_contract.md`** — the exact contract every route is built against; update this first if either service needs to deviate.
- **`docs/demo_script.md`** — the seven-act walkthrough (certify → submit → prove → OCR/scorecard → break-it → override → close).
- **`docs/judge_qa_prep.md`** — the two Q&A answers worth having word-for-word, India-context/regulatory grounding, and the tamper-vector table above with full reasoning.
