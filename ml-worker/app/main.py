import logging

from dotenv import load_dotenv

load_dotenv()

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.grader import backend as grader
from app.routes import router

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("certiproof.ml-worker")

app = FastAPI(title="CertiProof ML-Worker")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(router)


@app.on_event("startup")
async def startup():
    logger.info("loading MiniLM embedder (all-MiniLM-L6-v2) ...")
    scorer = grader.get_grader()
    logger.info("embedder ready, embedder_hash=%s", grader.embedder_hash())
    logger.info("building/loading EZKL circuit for the 5-bit scoring head ...")
    circuit_hash = grader.build_circuit()
    logger.info("circuit_hash = %s", circuit_hash)
    _ = scorer


@app.get("/health")
def health():
    return {"status": "ok", "circuit_ready": grader.circuit_is_ready()}
