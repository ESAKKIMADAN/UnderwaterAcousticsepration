import glob
import json
import os

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import kagglehub
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from scipy.io import wavfile
from scipy.signal import resample
from torch.utils.data import DataLoader, Dataset

SAMPLE_RATE = 8000
DURATION = 2
SAMPLES = SAMPLE_RATE * DURATION
N_FFT = 512
HOP_LENGTH = 128

CLASSES = ["Marine Animals", "Natural Sounds", "Other anthropogenic", "Vessels"]


def generate_sound(low_freq: float, high_freq: float) -> np.ndarray:
    t = np.linspace(0, DURATION, SAMPLES, endpoint=False)
    base_freq = np.random.uniform(low_freq, high_freq)
    sound = (
        0.5 * np.sin(2 * np.pi * base_freq * t)
        + 0.25 * np.sin(2 * np.pi * base_freq * 2 * t)
        + 0.15 * np.sin(2 * np.pi * base_freq * 3 * t)
    )
    return sound.astype(np.float32)


def audio_to_log_spec(audio: np.ndarray) -> torch.Tensor:
    window = torch.hann_window(N_FFT)
    stft = torch.stft(
        torch.tensor(audio, dtype=torch.float32),
        n_fft=N_FFT,
        hop_length=HOP_LENGTH,
        window=window,
        return_complex=True,
    )
    mag = torch.abs(stft)
    return torch.log1p(mag * 50).unsqueeze(0).float()


class AquaTraceCNN(nn.Module):
    """2D CNN for underwater acoustic source separation."""

    def __init__(self):
        super().__init__()
        self.conv1 = nn.Conv2d(1, 32, kernel_size=3, padding=1)
        self.bn1 = nn.BatchNorm2d(32)
        self.conv2 = nn.Conv2d(32, 64, kernel_size=3, padding=1)
        self.bn2 = nn.BatchNorm2d(64)
        self.conv3 = nn.Conv2d(64, 64, kernel_size=3, padding=1)
        self.bn3 = nn.BatchNorm2d(64)
        self.conv4 = nn.Conv2d(64, 32, kernel_size=3, padding=1)
        self.bn4 = nn.BatchNorm2d(32)
        self.output = nn.Conv2d(32, 2, kernel_size=1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = F.relu(self.bn1(self.conv1(x)))
        x = F.relu(self.bn2(self.conv2(x)))
        x = F.relu(self.bn3(self.conv3(x)))
        x = F.relu(self.bn4(self.conv4(x)))
        x = self.output(x)
        return torch.softmax(x, dim=1)


class AquaTraceClassifierCNN(nn.Module):
    """2D CNN for classifying separated underwater audio into specific groups."""

    def __init__(self, num_classes: int = len(CLASSES)):
        super().__init__()
        self.features = nn.Sequential(
            nn.Conv2d(1, 32, kernel_size=3, padding=1),
            nn.BatchNorm2d(32),
            nn.ReLU(),
            nn.MaxPool2d(2),
            nn.Conv2d(32, 64, kernel_size=3, padding=1),
            nn.BatchNorm2d(64),
            nn.ReLU(),
            nn.MaxPool2d(2),
            nn.Conv2d(64, 128, kernel_size=3, padding=1),
            nn.BatchNorm2d(128),
            nn.ReLU(),
            nn.MaxPool2d(2),
            nn.Conv2d(128, 128, kernel_size=3, padding=1),
            nn.BatchNorm2d(128),
            nn.ReLU(),
            nn.AdaptiveAvgPool2d((4, 4)),
        )
        self.classifier = nn.Sequential(
            nn.Flatten(),
            nn.Dropout(0.3),
            nn.Linear(128 * 4 * 4, 128),
            nn.ReLU(),
            nn.Dropout(0.2),
            nn.Linear(128, num_classes),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = self.features(x)
        return self.classifier(x)


def _read_wav_clip(path: str, rng: np.random.Generator) -> np.ndarray | None:
    try:
        sr, data = wavfile.read(path)
        if data.ndim > 1:
            data = data[:, 0]
        audio = data.astype(np.float32)
        peak = float(np.max(np.abs(audio)))
        if peak < 1e-5:
            return None
        audio /= peak

        if sr != SAMPLE_RATE:
            num_out = int(len(audio) * SAMPLE_RATE / sr)
            if num_out <= 0:
                return None
            audio = resample(audio, num_out).astype(np.float32)

        if len(audio) >= SAMPLES:
            start = int(rng.integers(0, len(audio) - SAMPLES + 1))
            return audio[start : start + SAMPLES]
        if len(audio) > SAMPLE_RATE // 2:
            padded = np.zeros(SAMPLES, dtype=np.float32)
            padded[: len(audio)] = audio
            return padded
    except Exception:
        return None
    return None


def load_kaggle_splits(
    max_per_class: int = 80, test_ratio: float = 0.2, seed: int = 42
) -> tuple[list[tuple[np.ndarray, int]], list[tuple[np.ndarray, int]]]:
    cached_path = os.path.expanduser(
        "~/.cache/kagglehub/datasets/mrankitarya/underwater-audio-dataset/versions/1"
    )
    if os.path.isdir(cached_path):
        dataset_path = cached_path
    else:
        dataset_path = kagglehub.dataset_download("mrankitarya/underwater-audio-dataset")
    root_dir = os.path.join(dataset_path, "DDDDD")
    if not os.path.isdir(root_dir):
        root_dir = dataset_path

    rng = np.random.default_rng(seed)
    train_items: list[tuple[np.ndarray, int]] = []
    test_items: list[tuple[np.ndarray, int]] = []

    for label_idx, class_name in enumerate(CLASSES):
        class_dir = os.path.join(root_dir, class_name)
        wav_files = sorted(glob.glob(os.path.join(class_dir, "**", "*.wav"), recursive=True))
        rng.shuffle(wav_files)
        wav_files = wav_files[:max_per_class]

        split_idx = max(1, int(len(wav_files) * (1.0 - test_ratio)))
        for path in wav_files[:split_idx]:
            clip = _read_wav_clip(path, rng)
            if clip is not None:
                train_items.append((clip, label_idx))
        for path in wav_files[split_idx:]:
            clip = _read_wav_clip(path, rng)
            if clip is not None:
                test_items.append((clip, label_idx))

    print(
        f"Loaded {len(train_items)} train clips and {len(test_items)} test clips "
        f"across {len(CLASSES)} classes."
    )
    return train_items, test_items


class SeparationDataset(Dataset):
    def __init__(self, items: list[tuple[np.ndarray, int]], size: int = 400, seed: int = 42):
        self.data = []
        window = torch.hann_window(N_FFT)
        clips = [clip for clip, _ in items]
        n_clips = len(clips)
        rng = np.random.default_rng(seed)

        for _ in range(size):
            if n_clips >= 2:
                i, j = rng.choice(n_clips, size=2, replace=False)
                c1, c2 = clips[i], clips[j]
                f1 = np.abs(np.fft.rfft(c1))
                f2 = np.abs(np.fft.rfft(c2))
                freqs = np.fft.rfftfreq(len(c1), d=1.0 / SAMPLE_RATE)
                cent1 = float(np.sum(freqs * f1) / (np.sum(f1) + 1e-8))
                cent2 = float(np.sum(freqs * f2) / (np.sum(f2) + 1e-8))
                a, b = (c1, c2) if cent1 <= cent2 else (c2, c1)
            else:
                a = generate_sound(80, 250)
                b = generate_sound(350, 900)

            mix = a + b
            mix = mix / (np.max(np.abs(mix)) + 1e-8)

            A = torch.stft(torch.tensor(a), n_fft=N_FFT, hop_length=HOP_LENGTH, window=window, return_complex=True)
            B = torch.stft(torch.tensor(b), n_fft=N_FFT, hop_length=HOP_LENGTH, window=window, return_complex=True)
            M = torch.stft(torch.tensor(mix), n_fft=N_FFT, hop_length=HOP_LENGTH, window=window, return_complex=True)

            mag_a = torch.abs(A)
            mag_b = torch.abs(B)
            mag_mix = torch.abs(M)

            denominator = mag_a + mag_b + 1e-8
            mask_a = mag_a / denominator
            mask_b = mag_b / denominator

            target = torch.stack([mask_a, mask_b])
            input_data = torch.log1p(mag_mix * 50).unsqueeze(0)
            self.data.append((input_data.float(), target.float()))

    def __len__(self):
        return len(self.data)

    def __getitem__(self, index: int):
        return self.data[index]


class ClassificationDataset(Dataset):
    def __init__(self, items: list[tuple[np.ndarray, int]]):
        self.data = [(audio_to_log_spec(clip), label) for clip, label in items]

    def __len__(self):
        return len(self.data)

    def __getitem__(self, index: int):
        return self.data[index]


def train_models(
    sep_save_path: str = "backend/aquatrace_cnn.pth",
    cls_save_path: str = "backend/aquatrace_classifier.pth",
    metrics_path: str = "backend/model_metrics.json",
    sep_epochs: int = 20,
    cls_epochs: int = 25,
):
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    train_items, test_items = load_kaggle_splits(max_per_class=80, test_ratio=0.2)

    # 1. Train Separation CNN
    train_sep = SeparationDataset(train_items, size=400, seed=42)
    test_sep = SeparationDataset(test_items, size=100, seed=99)
    train_sep_loader = DataLoader(train_sep, batch_size=16, shuffle=True)
    test_sep_loader = DataLoader(test_sep, batch_size=16, shuffle=False)

    sep_model = AquaTraceCNN().to(device)
    sep_opt = torch.optim.Adam(sep_model.parameters(), lr=0.001)
    sep_crit = nn.MSELoss()

    final_sep_test_loss = 0.0
    for epoch in range(sep_epochs):
        sep_model.train()
        train_loss = 0.0
        for inputs, targets in train_sep_loader:
            inputs, targets = inputs.to(device), targets.to(device)
            sep_opt.zero_grad()
            loss = sep_crit(sep_model(inputs), targets)
            loss.backward()
            sep_opt.step()
            train_loss += loss.item()

        sep_model.eval()
        test_loss = 0.0
        with torch.no_grad():
            for inputs, targets in test_sep_loader:
                inputs, targets = inputs.to(device), targets.to(device)
                test_loss += sep_crit(sep_model(inputs), targets).item()
        final_sep_test_loss = test_loss / max(1, len(test_sep_loader))
        print(
            f"[Separation CNN] Epoch [{epoch + 1}/{sep_epochs}] "
            f"Train Loss: {train_loss / len(train_sep_loader):.6f} | "
            f"Test Loss: {final_sep_test_loss:.6f}"
        )

    torch.save(sep_model.state_dict(), sep_save_path)
    print(f"Separation model saved to {sep_save_path}")

    # 2. Train Classification CNN
    train_cls = ClassificationDataset(train_items)
    test_cls = ClassificationDataset(test_items)
    train_cls_loader = DataLoader(train_cls, batch_size=16, shuffle=True)
    test_cls_loader = DataLoader(test_cls, batch_size=16, shuffle=False)

    cls_model = AquaTraceClassifierCNN(num_classes=len(CLASSES)).to(device)
    cls_opt = torch.optim.Adam(cls_model.parameters(), lr=0.001, weight_decay=1e-4)
    cls_crit = nn.CrossEntropyLoss()

    best_acc = 0.0
    best_state = None
    for epoch in range(cls_epochs):
        cls_model.train()
        for inputs, labels in train_cls_loader:
            inputs, labels = inputs.to(device), labels.to(device)
            cls_opt.zero_grad()
            loss = cls_crit(cls_model(inputs), labels)
            loss.backward()
            cls_opt.step()

        cls_model.eval()
        correct = 0
        total = 0
        with torch.no_grad():
            for inputs, labels in test_cls_loader:
                inputs, labels = inputs.to(device), labels.to(device)
                preds = cls_model(inputs).argmax(dim=1)
                correct += int((preds == labels).sum().item())
                total += int(labels.size(0))

        acc = 100.0 * correct / max(1, total)
        if acc >= best_acc:
            best_acc = acc
            best_state = {k: v.cpu().clone() for k, v in cls_model.state_dict().items()}
        print(f"[Classifier CNN] Epoch [{epoch + 1}/{cls_epochs}] Test Accuracy: {acc:.2f}% ({correct}/{total})")

    if best_state is not None:
        torch.save(best_state, cls_save_path)
    else:
        torch.save(cls_model.state_dict(), cls_save_path)
    print(f"Classifier model saved to {cls_save_path} (Best Test Accuracy: {best_acc:.2f}%)")

    metrics = {
        "classifier_accuracy": round(best_acc, 2),
        "separation_test_loss": round(final_sep_test_loss, 6),
        "classes": CLASSES,
        "train_samples": len(train_items),
        "test_samples": len(test_items),
    }
    with open(metrics_path, "w", encoding="utf-8") as f:
        json.dump(metrics, f, indent=2)
    print(f"Metrics saved to {metrics_path}")


def train_subclass_model(
    sub_save_path: str = "backend/aquatrace_subclass.pth",
    labels_path: str = "backend/subclass_labels.json",
    metrics_path: str = "backend/model_metrics.json",
    max_per_subclass: int = 15,
    test_ratio: float = 0.2,
    epochs: int = 25,
    seed: int = 42,
):
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    cached_path = os.path.expanduser(
        "~/.cache/kagglehub/datasets/mrankitarya/underwater-audio-dataset/versions/1"
    )
    dataset_path = cached_path if os.path.isdir(cached_path) else kagglehub.dataset_download("mrankitarya/underwater-audio-dataset")
    root_dir = os.path.join(dataset_path, "DDDDD")
    if not os.path.isdir(root_dir):
        root_dir = dataset_path

    rng = np.random.default_rng(seed)
    subclass_labels: list[dict[str, str]] = []
    train_items: list[tuple[np.ndarray, int]] = []
    test_items: list[tuple[np.ndarray, int]] = []

    for group_name in CLASSES:
        group_dir = os.path.join(root_dir, group_name)
        if not os.path.isdir(group_dir):
            continue
        subclasses = sorted(
            d for d in os.listdir(group_dir) if os.path.isdir(os.path.join(group_dir, d))
        )
        for sub_name in subclasses:
            sub_dir = os.path.join(group_dir, sub_name)
            wav_files = sorted(glob.glob(os.path.join(sub_dir, "**", "*.wav"), recursive=True))
            if len(wav_files) < 2:
                continue
            label_idx = len(subclass_labels)
            subclass_labels.append({"group": group_name, "subclass": sub_name})
            rng.shuffle(wav_files)
            wav_files = wav_files[:max_per_subclass]
            split_idx = max(1, int(len(wav_files) * (1.0 - test_ratio)))
            for path in wav_files[:split_idx]:
                clip = _read_wav_clip(path, rng)
                if clip is not None:
                    train_items.append((clip, label_idx))
            for path in wav_files[split_idx:]:
                clip = _read_wav_clip(path, rng)
                if clip is not None:
                    test_items.append((clip, label_idx))

    print(
        f"Loaded {len(train_items)} train clips and {len(test_items)} test clips "
        f"across {len(subclass_labels)} specific subclasses."
    )

    with open(labels_path, "w", encoding="utf-8") as f:
        json.dump(subclass_labels, f, indent=2)

    train_ds = ClassificationDataset(train_items)
    test_ds = ClassificationDataset(test_items)
    train_loader = DataLoader(train_ds, batch_size=16, shuffle=True)
    test_loader = DataLoader(test_ds, batch_size=16, shuffle=False)

    sub_model = AquaTraceClassifierCNN(num_classes=len(subclass_labels)).to(device)
    opt = torch.optim.Adam(sub_model.parameters(), lr=0.001, weight_decay=1e-4)
    crit = nn.CrossEntropyLoss()

    best_acc = 0.0
    best_state = None
    for epoch in range(epochs):
        sub_model.train()
        for inputs, labels in train_loader:
            inputs, labels = inputs.to(device), labels.to(device)
            opt.zero_grad()
            loss = crit(sub_model(inputs), labels)
            loss.backward()
            opt.step()

        sub_model.eval()
        correct = 0
        total = 0
        with torch.no_grad():
            for inputs, labels in test_loader:
                inputs, labels = inputs.to(device), labels.to(device)
                preds = sub_model(inputs).argmax(dim=1)
                correct += int((preds == labels).sum().item())
                total += int(labels.size(0))
        acc = 100.0 * correct / max(1, total)
        if acc >= best_acc:
            best_acc = acc
            best_state = {k: v.cpu().clone() for k, v in sub_model.state_dict().items()}
        print(f"[Subclass CNN] Epoch [{epoch + 1}/{epochs}] Test Accuracy: {acc:.2f}% ({correct}/{total})")

    torch.save(best_state if best_state is not None else sub_model.state_dict(), sub_save_path)
    print(f"Subclass model saved to {sub_save_path} (Best Test Accuracy: {best_acc:.2f}%)")

    if os.path.exists(metrics_path):
        with open(metrics_path, "r", encoding="utf-8") as f:
            metrics = json.load(f)
    else:
        metrics = {}
    metrics["subclass_accuracy"] = round(best_acc, 2)
    metrics["num_subclasses"] = len(subclass_labels)
    with open(metrics_path, "w", encoding="utf-8") as f:
        json.dump(metrics, f, indent=2)


if __name__ == "__main__":
    train_models()
