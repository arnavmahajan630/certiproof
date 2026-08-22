"""Train Zone 2 (ScoreAggregator MLP) on synthetic data. Minutes on CPU."""
import os

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import torch
import torch.nn as nn

from app.zone2.model import ScoreAggregator
from app.zone2.synthetic_data import generate_batch

HERE = os.path.dirname(__file__)
MODELS_DIR = os.path.join(os.path.dirname(os.path.dirname(HERE)), "app", "models")
os.makedirs(MODELS_DIR, exist_ok=True)


def train(epochs: int = 400, n_train: int = 20000, n_val: int = 2000, lr: float = 3e-3, batch_size: int = 256):
    torch.manual_seed(42)
    model = ScoreAggregator()
    opt = torch.optim.Adam(model.parameters(), lr=lr)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)
    loss_fn = nn.MSELoss()

    x_train, y_train = generate_batch(n_train, seed=1)
    x_val, y_val = generate_batch(n_val, seed=2)

    train_losses, val_losses = [], []
    n_batches = n_train // batch_size

    for epoch in range(epochs):
        model.train()
        perm = torch.randperm(n_train)
        epoch_loss = 0.0
        for b in range(n_batches):
            idx = perm[b * batch_size:(b + 1) * batch_size]
            opt.zero_grad()
            pred = model(x_train[idx])
            loss = loss_fn(pred, y_train[idx])
            loss.backward()
            opt.step()
            epoch_loss += loss.item()
        sched.step()
        epoch_loss /= n_batches

        model.eval()
        with torch.no_grad():
            val_pred = model(x_val)
            val_loss = loss_fn(val_pred, y_val)

        train_losses.append(epoch_loss)
        val_losses.append(val_loss.item())

        if epoch % 25 == 0 or epoch == epochs - 1:
            print(f"epoch {epoch:4d}  train_mse={epoch_loss:.4f}  val_mse={val_loss.item():.4f}")

    plt.figure(figsize=(6, 4))
    plt.plot(train_losses, label="train")
    plt.plot(val_losses, label="val")
    plt.xlabel("epoch")
    plt.ylabel("MSE loss")
    plt.legend()
    plt.title("Zone 2 (ScoreAggregator) training")
    plot_path = os.path.join(MODELS_DIR, "zone2_training_loss.png")
    plt.savefig(plot_path)
    print(f"saved loss plot -> {plot_path}")

    weights_path = os.path.join(MODELS_DIR, "zone2_weights.pt")
    torch.save(model.state_dict(), weights_path)
    print(f"saved weights -> {weights_path}")

    return model


if __name__ == "__main__":
    train()
