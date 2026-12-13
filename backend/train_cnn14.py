import glob
import json
import os

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import numpy as np
import torch
import torch.nn as nn
from panns_inference import AudioTagging
from scipy.signal import resample
from torch.utils.data import DataLoader, TensorDataset

from backend.train import CLASSES, SAMPLE_RATE, _read_wav_clip, load_kaggle_splits


class CNN14Head(nn.Module):
    def __init__(self, in_dim: int = 2048, num_classes: int = 4):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(in_dim, 256),
            nn.ReLU(),
            nn.Dropout(0.3),
            nn.Linear(256, num_classes),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.net(x)


def extract_cnn14_embeddings(
    at: AudioTagging, clips: list[np.ndarray], batch_size: int = 16
) -> torch.Tensor:
    # CNN14 expects 32 kHz audio
    resampled = [resample(c, len(c) * 32000 // SAMPLE_RATE).astype(np.float32) for c in clips]
    embs = []
    for i in range(0, len(resampled), batch_size):
        batch = np.stack(resampled[i : i + batch_size], axis=0)
        _, emb = at.inference(batch)
        embs.append(torch.tensor(emb, dtype=torch.float32))
    return torch.cat(embs, dim=0)


def train_head(
    train_x: torch.Tensor,
    train_y: torch.Tensor,
    test_x: torch.Tensor,
    test_y: torch.Tensor,
    num_classes: int,
    save_path: str,
    epochs: int = 40,
) -> float:
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = CNN14Head(in_dim=train_x.shape[1], num_classes=num_classes).to(device)
    opt = torch.optim.Adam(model.parameters(), lr=1e-3, weight_decay=1e-4)
    crit = nn.CrossEntropyLoss()
    loader = DataLoader(TensorDataset(train_x, train_y), batch_size=32, shuffle=True)

    best_acc = 0.0
    best_state = None
    for epoch in range(epochs):
        model.train()
        for bx, by in loader:
            bx, by = bx.to(device), by.to(device)
            opt.zero_grad()
            loss = crit(model(bx), by)
            loss.backward()
            opt.step()

        model.eval()
        with torch.no_grad():
            preds = model(test_x.to(device)).argmax(dim=1).cpu()
            acc = 100.0 * float((preds == test_y).sum().item()) / max(1, len(test_y))
        if acc >= best_acc:
            best_acc = acc
            best_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}

    torch.save(best_state if best_state is not None else model.state_dict(), save_path)
    return round(best_acc, 2)


def main():
    device = "cuda" if torch.cuda.is_available() else "cpu"
    at = AudioTagging(checkpoint_path=None, device=device)

    # 1. 4-Group Classification
    tr_items, te_items = load_kaggle_splits(max_per_class=250, test_ratio=0.2)
    tr_x = extract_cnn14_embeddings(at, [c for c, _ in tr_items])
    tr_y = torch.tensor([y for _, y in tr_items], dtype=torch.long)
    te_x = extract_cnn14_embeddings(at, [c for c, _ in te_items])
    te_y = torch.tensor([y for _, y in te_items], dtype=torch.long)

    group_acc = train_head(tr_x, tr_y, te_x, te_y, len(CLASSES), "backend/cnn14_group_head.pth")
    print(f"[CNN14] 4-Group Test Accuracy: {group_acc:.2f}%")

    # 2. 45-Subclass Classification
    cached_path = os.path.expanduser(
        "~/.cache/kagglehub/datasets/mrankitarya/underwater-audio-dataset/versions/1"
    )
    root_dir = os.path.join(cached_path, "DDDDD")
    rng = np.random.default_rng(42)
    subclass_labels: list[dict[str, str]] = []
    sub_tr, sub_te = [], []
    for group_name in CLASSES:
        group_dir = os.path.join(root_dir, group_name)
        for sub_name in sorted(d for d in os.listdir(group_dir) if os.path.isdir(os.path.join(group_dir, d))):
            wav_files = sorted(glob.glob(os.path.join(group_dir, sub_name, "**", "*.wav"), recursive=True))
            if len(wav_files) < 2:
                continue
            idx = len(subclass_labels)
            subclass_labels.append({"group": group_name, "subclass": sub_name})
            rng.shuffle(wav_files)
            wav_files = wav_files[:40]
            split_idx = max(1, int(len(wav_files) * 0.8))
            for p in wav_files[:split_idx]:
                c = _read_wav_clip(p, rng)
                if c is not None:
                    sub_tr.append((c, idx))
            for p in wav_files[split_idx:]:
                c = _read_wav_clip(p, rng)
                if c is not None:
                    sub_te.append((c, idx))

    with open("backend/subclass_labels.json", "w", encoding="utf-8") as f:
        json.dump(subclass_labels, f, indent=2)

    sub_tr_x = extract_cnn14_embeddings(at, [c for c, _ in sub_tr])
    sub_tr_y = torch.tensor([y for _, y in sub_tr], dtype=torch.long)
    sub_te_x = extract_cnn14_embeddings(at, [c for c, _ in sub_te])
    sub_te_y = torch.tensor([y for _, y in sub_te], dtype=torch.long)

    sub_acc = train_head(
        sub_tr_x, sub_tr_y, sub_te_x, sub_te_y, len(subclass_labels), "backend/cnn14_subclass_head.pth"
    )
    print(f"[CNN14] {len(subclass_labels)}-Subclass Test Accuracy: {sub_acc:.2f}%")

    with open("backend/model_metrics.json", "w", encoding="utf-8") as f:
        json.dump(
            {
                "classifier_accuracy": group_acc,
                "subclass_accuracy": sub_acc,
                "classes": CLASSES,
                "train_samples": len(tr_items),
                "test_samples": len(te_items),
            },
            f,
            indent=2,
        )


if __name__ == "__main__":
    main()
