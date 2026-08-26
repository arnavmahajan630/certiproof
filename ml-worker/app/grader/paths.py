from pathlib import Path

HERE = Path(__file__).resolve().parent  # ml-worker/app/grader
DATA_DIR = HERE / "data"
ARTIFACTS_DIR = HERE.parent / "models" / "scorer_circuit"
QUESTIONS_PATH = DATA_DIR / "questions.json"
DEFAULT_HEAD_PATH = ARTIFACTS_DIR / "criterion_head.json"
ONNX_PATH = ARTIFACTS_DIR / "criterion_scorer.onnx"

ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)
