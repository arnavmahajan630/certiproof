# CertiProof

## Docker (recommended — cross-platform, one command)

```bash
cp .env.example .env      # fill in GEMINI_API_KEY if you want live OCR transcription
docker compose up -d
```

Brings up all three services, networked by Docker Compose's built-in DNS (`ml-worker`,
`gateway`, `frontend` resolve to each other by service name — see `docker-compose.yml`
and `frontend/nginx.conf`), on the same ports as local dev:

- Frontend: `http://localhost:5173`
- Gateway: `http://localhost:4000`
- ML-Worker: `http://localhost:8001`

First `up` takes a few minutes: the ml-worker image build installs torch/EZKL/etc,
then first *container startup* downloads `BAAI/bge-reranker-base` (~1.1GB) from
Hugging Face and builds the EZKL circuit (compile → calibrate → SRS → trusted setup).
Both are cached into named volumes (`hf_cache`, `ezkl_cache`, `ml_worker_circuit`) —
every restart after that is fast (~15s), confirmed by actually stopping/restarting
the stack and checking neither the model nor the circuit re-downloads/re-builds.
`gateway`'s `depends_on: condition: service_healthy` means it won't start accepting
traffic until `ml-worker`'s `/health` reports ready; `frontend` waits on `gateway` the
same way — `docker compose up` without `-d` will visibly block in the right order.

```bash
docker compose logs -f ml-worker   # watch first-run model download / circuit build
docker compose ps                  # check health status of all three
docker compose down                # stop (add -v to also wipe the named volumes/DB)
```

Tested end-to-end on this machine: full certify → submit → prove → verify flow
through the dockerized stack (via the frontend's nginx proxy, exactly as a browser
would hit it), plus a stop/restart to confirm volume persistence of the DB, the
EZKL circuit, and the downloaded model.

**Cross-platform note:** images are built from `python:3.12-slim` and `node:20-slim`
(both official multi-arch bases covering linux/amd64 and linux/arm64, i.e. Apple
Silicon under Docker Desktop). `torch`/`onnx`/`onnxruntime`/`ezkl` all publish
prebuilt wheels for both; `better-sqlite3` ships prebuilt binaries for both too. Each
image also includes a source-build fallback (`build-essential`, plus `python3` in the
gateway image for node-gyp) in case a platform-specific wheel/prebuild is ever
unavailable — untested on arm64 specifically since this machine is x86_64, so if a
build ever falls through to compiling from source there, it'll be slower but should
still complete rather than fail outright.

**Both containers run as a non-root user at uid/gid 1000** (`node:20-slim`'s
built-in `node` user for the gateway; a created `appuser` for ml-worker), not root —
`ml-worker/app/models/{zone2_circuit,proofs}` and `gateway/data` are bind-mounted
from the host (not named volumes) specifically so `scripts/tamper_suite.sh` and
`seed_demo_data.sh` can edit the proof files and SQLite DB directly by host path,
exactly as they do against local dev; a root-owned container process would leave
those files unwritable from the host afterward. 1000 is the common first-user id on
Linux and macOS — if your host user's `id -u` is different, rebuild with
`docker compose build --build-arg APP_UID=$(id -u) --build-arg APP_GID=$(id -g) ml-worker`
(the gateway image reuses `node:20-slim`'s fixed uid 1000 and isn't build-arg
configurable — on a mismatched host, `gateway/data` will need a one-time
`sudo chown -R $(id -u):$(id -g) gateway/data` instead).

## Local dev (no Docker)

Three independent services, no shared root `package.json` / workspace. Run each from its own directory.

### 1. ML-Worker (FastAPI, Python)

```bash
cd ml-worker
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env   # fill in GEMINI_API_KEY if you want live OCR transcription
uvicorn app.main:app --port 8001
```

First startup downloads `BAAI/bge-reranker-base` (~278M params) from Hugging Face and builds the EZKL circuit for Zone 2 (settings → calibrate → compile → SRS → trusted setup) — this can take a couple of minutes the first time; both are cached afterward. Confirm it's ready:

```bash
curl http://127.0.0.1:8001/health
# {"status":"ok","circuit_ready":true}
```

### 2. Gateway (Express, Node)

```bash
cd gateway
npm install
cp .env.example .env   # ML_WORKER_URL defaults to http://127.0.0.1:8001
npm start
```

Owns `data/certiproof.db` (SQLite) — the system of record for batches, submissions, evaluations, overrides, and the audit chain. The ML-Worker must already be running; the Gateway calls it over HTTP for every scoring/proving step.

### 3. Frontend (React + Vite)

```bash
cd frontend
npm install
npm run dev
```

Opens on `http://localhost:5173`, proxies `/api/*` to the Gateway (`http://127.0.0.1:4000` by default — see `vite.config.js`).

## Demo data & test fixtures

```bash
cd scripts
./seed_demo_data.sh   # builds one clean + one tampered evaluation, writes fixtures/demo_records.json
./tamper_suite.sh     # scripted run of all 10 tamper vectors against the live system
```

`seed_demo_data.sh` builds the two pre-cached records (one clean, one deliberately
tampered via the witness-substitution vector) the Break-It act (`docs/demo_script.md`)
uses, so that act doesn't depend on live proving during the actual demo — the
tampered record shows exactly `proof_validity: true, witness_hash: false`, the
project's core claim in one API response.

`fixtures/papers.json` + `fixtures/answers.json` define 3 rubrics ("papers") x 5
answer scenarios each (excellent / partial / off-topic / minimal / verbose-padding)
— 15 total. `generate_test_sheets.py` renders each as a simulated scanned answer
sheet (handwriting-style font on lined paper) into `fixtures/sheets/`, for testing
the Teacher OCR-upload flow without needing real handwriting yet:

```bash
cd scripts && source ../ml-worker/.venv/bin/activate && python3 generate_test_sheets.py
```

Drop real handwritten photos into `fixtures/sheets/` alongside them (or use them in
place of the generated ones) to test with genuine handwriting — the upload flow
doesn't care which. `fixtures/sheets/manifest.json` maps each image to its paper,
scenario, and ground-truth answer text, so OCR output can be sanity-checked against
what was actually written.

### Start order (local dev only — Docker handles this automatically via `depends_on`/healthchecks)

ML-Worker → Gateway → Frontend. The Gateway will fail evaluation calls (not startup) if the ML-Worker isn't reachable yet.

## Demo scripts & fixtures — works against either Docker or local dev

`scripts/*.sh` and `scripts/*.py` talk to whatever's listening on `:4000`/`:8001` —
they don't care whether that's the Docker stack or locally-run processes.
