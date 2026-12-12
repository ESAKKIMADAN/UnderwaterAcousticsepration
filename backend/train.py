import glob
import os
os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import kagglehub
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from scipy.io import wavfile
from scipy.signal import resample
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


def load_kaggle_clips(max_clips: int = 120) -> list[np.ndarray]:
    dataset_path = kagglehub.dataset_download("mrankitarya/underwater-audio-dataset")
    wav_files = glob.glob(os.path.join(dataset_path, "**", "*.wav"), recursive=True)
    np.random.shuffle(wav_files)
    clips: list[np.ndarray] = []

    for path in wav_files:
        if len(clips) >= max_clips:
            break
        try:
            sr, data = wavfile.read(path)
            if data.ndim > 1:
                data = data[:, 0]
            audio = data.astype(np.float32)
            peak = float(np.max(np.abs(audio)))
            if peak < 1e-5:
                continue
            audio /= peak

            if sr != SAMPLE_RATE:
                num_out = int(len(audio) * SAMPLE_RATE / sr)
                audio = resample(audio, num_out).astype(np.float32)

            if len(audio) >= SAMPLES:
                start = np.random.randint(0, len(audio) - SAMPLES + 1)
                clips.append(audio[start : start + SAMPLES])
            elif len(audio) > SAMPLE_RATE // 2:
                padded = np.zeros(SAMPLES, dtype=np.float32)
                padded[: len(audio)] = audio
                clips.append(padded)
        except Exception:
            continue

    print(f"Loaded {len(clips)} real underwater audio clips from Kaggle dataset.")
    return clips


class KaggleAudioDataset(Dataset):
    def __init__(self, clips: list[np.ndarray], size: int = 400):
        self.data = []
        window = torch.hann_window(N_FFT)
        n_clips = len(clips)

        for _ in range(size):
            if n_clips >= 2:
                i, j = np.random.choice(n_clips, size=2, replace=False)
                c1, c2 = clips[i], clips[j]
                # Order pair by spectral centroid so Source A is lower-freq and Source B is higher-freq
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


def train_model(save_path: str = "backend/aquatrace_cnn.pth", epochs: int = 25):
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    clips = load_kaggle_clips(max_clips=120)
    train_dataset = KaggleAudioDataset(clips, size=400)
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
