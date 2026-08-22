"""Export trained Zone 2 model to ONNX (static shapes) and run a PyTorch-vs-ONNXRuntime
parity test, including edge cases (all-masked, single-active-criterion).
"""
import os

import numpy as np
import onnxruntime as ort
import torch

from app.zone2.model import INPUT_DIM, ScoreAggregator
from app.zone2.synthetic_data import generate_batch, masked_edge_cases

HERE = os.path.dirname(__file__)
MODELS_DIR = os.path.join(os.path.dirname(os.path.dirname(HERE)), "app", "models")
WEIGHTS_PATH = os.path.join(MODELS_DIR, "zone2_weights.pt")
ONNX_PATH = os.path.join(MODELS_DIR, "zone2.onnx")

TOLERANCE = 1e-4


def load_model() -> ScoreAggregator:
    model = ScoreAggregator()
    model.load_state_dict(torch.load(WEIGHTS_PATH, map_location="cpu"))
    model.eval()
    return model


def export():
    model = load_model()
    dummy = torch.zeros(1, INPUT_DIM)
    torch.onnx.export(
        model,
        dummy,
        ONNX_PATH,
        input_names=["input"],
        output_names=["output"],
        opset_version=17,
        dynamo=False,
        dynamic_axes=None,  # static shapes throughout — non-negotiable for EZKL
    )
    print(f"exported ONNX -> {ONNX_PATH}")


def parity_test():
    model = load_model()
    sess = ort.InferenceSession(ONNX_PATH, providers=["CPUExecutionProvider"])
    input_name = sess.get_inputs()[0].name

    x_rand, _ = generate_batch(10, seed=99)
    x_edge = masked_edge_cases()
    x_all = torch.cat([x_rand, x_edge], dim=0)

    max_diff = 0.0
    with torch.no_grad():
        for i in range(x_all.shape[0]):
            xi = x_all[i:i + 1]
            torch_out = model(xi).numpy()
            onnx_out = sess.run(None, {input_name: xi.numpy().astype(np.float32)})[0]
            diff = float(np.max(np.abs(torch_out - onnx_out)))
            max_diff = max(max_diff, diff)
            assert diff < TOLERANCE, f"parity mismatch at case {i}: diff={diff}"

    print(f"parity test PASSED across {x_all.shape[0]} cases (incl. all-masked, single-active). max_diff={max_diff:.2e}")


if __name__ == "__main__":
    export()
    parity_test()
