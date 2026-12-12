import os
os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import Dataset, DataLoader

SAMPLE_RATE = 8000
DURATION = 2
SAMPLES = SAMPLE_RATE * DURATION
N_FFT = 512
HOP_LENGTH = 128


def generate_sound(low_freq: float, high_freq: float) -> np.ndarray:
    t = np.linspace(0, DURATION, SAMPLES, endpoint=False)
    base_freq = np.random.uniform(low_freq, high_freq)
    sound = (
        0.5 * np.sin(2 * np.pi * base_freq * t)
        + 0.25 * np.sin(2 * np.pi * base_freq * 2 * t)
        + 0.15 * np.sin(2 * np.pi * base_freq * 3 * t)
    )
    return sound.astype(np.float32)


class AquaTraceCNN(nn.Module):
    def __init__(self):
        super().__init__()
        self.conv1 = nn.Conv2d(1, 16, kernel_size=3, padding=1)
        self.conv2 = nn.Conv2d(16, 32, kernel_size=3, padding=1)
        self.conv3 = nn.Conv2d(32, 64, kernel_size=3, padding=1)
        self.output = nn.Conv2d(64, 2, kernel_size=1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = F.relu(self.conv1(x))
        x = F.relu(self.conv2(x))
        x = F.relu(self.conv3(x))
        x = self.output(x)
        return torch.softmax(x, dim=1)


def generate_diverse_source(low_freq: float, high_freq: float) -> np.ndarray:
    t = np.linspace(0, DURATION, SAMPLES, endpoint=False)
    base_freq = np.random.uniform(low_freq, high_freq)
    amp = np.random.uniform(0.3, 1.0)
    kind = np.random.randint(0, 3)
    if kind == 0:
        # Multi-harmonic tone
        sound = (
            0.5 * np.sin(2 * np.pi * base_freq * t)
            + 0.25 * np.sin(2 * np.pi * base_freq * 2 * t)
            + 0.15 * np.sin(2 * np.pi * base_freq * 3 * t)
        )
    elif kind == 1:
        # Frequency-modulated / chirp-like sound
        mod = 1.0 + 0.2 * np.sin(2 * np.pi * np.random.uniform(1.0, 5.0) * t)
        sound = 0.6 * np.sin(2 * np.pi * base_freq * mod * t)
    else:
        # Amplitude-modulated pulse
        env = 0.5 * (1.0 + np.sin(2 * np.pi * np.random.uniform(2.0, 8.0) * t))
        sound = 0.7 * env * np.sin(2 * np.pi * base_freq * t)
    return (amp * sound).astype(np.float32)


def create_example():
    a = generate_diverse_source(40, 380)
    b = generate_diverse_source(420, 3200)
    noise = np.random.normal(0, np.random.uniform(0.005, 0.03), SAMPLES).astype(np.float32)
    mix = a + b + noise

    A = torch.stft(torch.tensor(a), n_fft=N_FFT, hop_length=HOP_LENGTH, return_complex=True)
    B = torch.stft(torch.tensor(b), n_fft=N_FFT, hop_length=HOP_LENGTH, return_complex=True)
    M = torch.stft(torch.tensor(mix), n_fft=N_FFT, hop_length=HOP_LENGTH, return_complex=True)

    mag_a = torch.abs(A)
    mag_b = torch.abs(B)
    mag_mix = torch.abs(M)

    denominator = mag_a + mag_b + 1e-8
    mask_a = mag_a / denominator
    mask_b = mag_b / denominator

    target = torch.stack([mask_a, mask_b])
    input_data = torch.log1p(mag_mix * 50).unsqueeze(0)
    return input_data.float(), target.float()


class AudioDataset(Dataset):
    def __init__(self, size: int):
        self.data = [create_example() for _ in range(size)]

    def __len__(self):
        return len(self.data)

    def __getitem__(self, index: int):
        return self.data[index]


def train_model(save_path: str = "aquatrace_cnn.pth", epochs: int = 80):
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    train_dataset = AudioDataset(500)
    train_loader = DataLoader(train_dataset, batch_size=16, shuffle=True)

    model = AquaTraceCNN().to(device)
    optimizer = torch.optim.Adam(model.parameters(), lr=0.001)
    criterion = nn.MSELoss()

    for epoch in range(epochs):
        model.train()
        total_loss = 0.0
        for inputs, targets in train_loader:
            inputs, targets = inputs.to(device), targets.to(device)
            optimizer.zero_grad()
            predictions = model(inputs)
            loss = criterion(predictions, targets)
            loss.backward()
            optimizer.step()
            total_loss += loss.item()
        print(f"Epoch [{epoch + 1}/{epochs}] Loss: {total_loss / len(train_loader):.6f}")

    torch.save(model.state_dict(), save_path)
    print(f"Model saved to {save_path}")


if __name__ == "__main__":
    train_model()
