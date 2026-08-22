import asyncio
import logging

from dotenv import load_dotenv

load_dotenv()

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.routes import router
from app.zk import ezkl_pipeline as zk
from app.zone1.encoder import get_scorer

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
    logger.info("building/loading EZKL circuit for Zone 2 ...")
    model_hash = await zk.build_circuit()
    logger.info("zone2_model_hash = %s", model_hash)

    logger.info("loading Zone 1 reranker (bge-reranker-base) ...")
    scorer = get_scorer()
    logger.info("zone1 ready on device=%s, zone1_model_hash=%s", scorer.device, scorer.model_hash())


@app.get("/health")
def health():
    return {"status": "ok", "circuit_ready": zk.circuit_is_ready()}
