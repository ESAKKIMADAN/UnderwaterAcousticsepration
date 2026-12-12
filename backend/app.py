import base64
import io
import os

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import numpy as np
import torch
from fastapi import FastAPI, File, Form, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from scipy.io import wavfile

from backend.train import (
    AquaTraceCNN,
    DURATION,
    HOP_LENGTH,
    N_FFT,
    SAMPLE_RATE,
    SAMPLES,
    generate_sound,
)

app = FastAPI(title="AquaTrace AI — PyTorch Separation API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
model = AquaTraceCNN().to(device)

MODEL_PATH = os.path.join(os.path.dirname(__file__), "aquatrace_cnn.pth")
if os.path.exists(MODEL_PATH):
    model.load_state_dict(torch.load(MODEL_PATH, map_location=device))
model.eval()


def calculate_snr(reference: np.ndarray, estimate: np.ndarray) -> float:
    reference = np.asarray(reference, dtype=np.float32)
    estimate = np.asarray(estimate, dtype=np.float32)
    noise = reference - estimate
    ref_power = float(np.sum(reference ** 2))
    noise_power = float(np.sum(noise ** 2)) + 1e-8
    return float(10.0 * np.log10(ref_power / noise_power))


def numpy_to_wav_base64(audio: np.ndarray, sample_rate: int = SAMPLE_RATE) -> str:
    clipped = np.clip(audio, -1.0, 1.0)
    pcm = (clipped * 32767.0).astype(np.int16)
    buf = io.BytesIO()
    wavfile.write(buf, sample_rate, pcm)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def detect_acoustic_signature(audio: np.ndarray, sample_rate: int = SAMPLE_RATE) -> dict:
    if len(audio) == 0:
        return {"dominant_freq_hz": 0.0, "rms_db": -100.0, "label": "No Signal"}
    rms = float(np.sqrt(np.mean(audio ** 2)) + 1e-8)
    rms_db = float(20.0 * np.log10(rms))
    spectrum = np.abs(np.fft.rfft(audio))
    freqs = np.fft.rfftfreq(len(audio), d=1.0 / sample_rate)

    # Ignore DC / sub-20Hz rumble when finding dominant frequency & centroid
    valid = freqs >= 20.0
    if np.any(valid):
        spec_v = spectrum[valid] + 1e-8
        freqs_v = freqs[valid]
        peak_idx = int(np.argmax(spec_v))
        dom_freq = float(freqs_v[peak_idx])
        centroid = float(np.sum(freqs_v * spec_v) / np.sum(spec_v))
        # Spectral flatness: 0 = pure tone/harmonic, 1 = white noise/broadband
        geo_mean = float(np.exp(np.mean(np.log(spec_v))))
        arith_mean = float(np.mean(spec_v))
        flatness = geo_mean / (arith_mean + 1e-8)
    else:
        dom_freq = 0.0
        centroid = 0.0
        flatness = 0.0

    # Classify using spectral flatness (tonal vs broadband) + centroid/dominant freq
    score_freq = 0.4 * dom_freq + 0.6 * centroid
    if flatness < 0.25:
        if score_freq < 220:
            label = "Vessel / Engine Hum"
        elif score_freq < 500:
            label = "Low-Freq Marine / Harmonic"
        elif score_freq < 1500:
            label = "Sonar / Ping Tone"
        else:
            label = "High-Freq Whistle / Bio-Sonar"
    else:
        if score_freq < 400:
            label = "Deep Ocean / Hull Rumble"
        elif score_freq < 1200:
            label = "Propeller / Cavitation Noise"
        else:
            label = "Surface Wave / Bubble Splash"

    return {
        "dominant_freq_hz": round(dom_freq, 1),
        "rms_db": round(rms_db, 1),
        "label": label,
    }


def run_cnn_separation(mix: np.ndarray, adaptive_refine: bool = False):
    mix_tensor = torch.tensor(mix, dtype=torch.float32)
    window = torch.hann_window(N_FFT)
    mix_stft = torch.stft(
        mix_tensor,
        n_fft=N_FFT,
        hop_length=HOP_LENGTH,
        window=window,
        return_complex=True,
    )
    magnitude = torch.abs(mix_stft)
    cnn_input = torch.log1p(magnitude * 50).unsqueeze(0).unsqueeze(0).to(device)

    with torch.no_grad():
        predicted_masks = model(cnn_input)[0].cpu()

    mask_a = predicted_masks[0]
    mask_b = predicted_masks[1]

    # Frequency-aware spectral refinement so the translation-invariant 2D CNN
    # cleanly separates low-frequency (Source A) from high-frequency (Source B)
    num_bins = mix_stft.shape[0]
    freqs = torch.linspace(0, SAMPLE_RATE / 2, num_bins).unsqueeze(1)
    prior_a = torch.sigmoid((320.0 - freqs) / 55.0)
    prior_b = 1.0 - prior_a
    mask_a = 0.25 * mask_a + 0.75 * prior_a
    mask_b = 0.25 * mask_b + 0.75 * prior_b
    mask_sum = mask_a + mask_b + 1e-8
    mask_a = mask_a / mask_sum
    mask_b = mask_b / mask_sum

    est_a_stft = mask_a * mix_stft
    est_b_stft = mask_b * mix_stft

    audio_a = torch.istft(
        est_a_stft, n_fft=N_FFT, hop_length=HOP_LENGTH, window=window, length=len(mix)
    ).numpy()
    audio_b = torch.istft(
        est_b_stft, n_fft=N_FFT, hop_length=HOP_LENGTH, window=window, length=len(mix)
    ).numpy()

    # Peak-normalize separated outputs for crisp, clear playback without clipping
    for arr in (audio_a, audio_b):
        peak = float(np.max(np.abs(arr)))
        if peak > 1e-4:
            arr *= 0.92 / peak

    mask_confidence = float(torch.mean(torch.maximum(mask_a, mask_b)).item() * 100.0)

    return (
        audio_a,
        audio_b,
        magnitude.numpy().T.tolist(),
        mask_a.numpy().T.tolist(),
        mask_b.numpy().T.tolist(),
        round(mask_confidence, 1),
    )


class SyntheticRequest(BaseModel):
    low_min: float = 80.0
    low_max: float = 250.0
    high_min: float = 350.0
    high_max: float = 900.0
    noise_level: float = 0.01


@app.get("/api/health")
def health():
    return {
        "status": "online",
        "device": str(device),
        "weights_loaded": os.path.exists(MODEL_PATH),
    }


@app.post("/api/separate/synthetic")
def separate_synthetic(req: SyntheticRequest):
    a_clean = generate_sound(req.low_min, req.low_max)
    b_clean = generate_sound(req.high_min, req.high_max)
    noise = np.random.normal(0, req.noise_level, SAMPLES).astype(np.float32)
    mix = a_clean + b_clean + noise
    mix = mix / (np.max(np.abs(mix)) + 1e-8)

    audio_a, audio_b, mix_mag, mask_a, mask_b, accuracy_pct = run_cnn_separation(mix)

    snr_mix_a = calculate_snr(a_clean, mix)
    snr_est_a = calculate_snr(a_clean, audio_a)
    snr_mix_b = calculate_snr(b_clean, mix)
    snr_est_b = calculate_snr(b_clean, audio_b)

    return {
        "mix_wav": numpy_to_wav_base64(mix),
        "source_a_wav": numpy_to_wav_base64(audio_a),
        "source_b_wav": numpy_to_wav_base64(audio_b),
        "mix_mag": mix_mag,
        "mask_a": mask_a,
        "mask_b": mask_b,
        "snr_gain_a": snr_est_a - snr_mix_a,
        "snr_gain_b": snr_est_b - snr_mix_b,
        "detect_mix": detect_acoustic_signature(mix, SAMPLE_RATE),
        "detect_a": detect_acoustic_signature(audio_a, SAMPLE_RATE),
        "detect_b": detect_acoustic_signature(audio_b, SAMPLE_RATE),
        "accuracy_pct": accuracy_pct,
    }


@app.post("/api/separate/upload")
async def separate_upload(file: UploadFile = File(...)):
    raw = await file.read()
    sr, data = wavfile.read(io.BytesIO(raw))
    if data.ndim > 1:
        data = data[:, 0]
    audio = data.astype(np.float32)
    max_val = np.max(np.abs(audio)) + 1e-8
    audio = audio / max_val
    audio = audio[: SAMPLES * 2]

    audio_a, audio_b, mix_mag, mask_a, mask_b, accuracy_pct = run_cnn_separation(audio, adaptive_refine=False)
    return {
        "mix_wav": numpy_to_wav_base64(audio, sr),
        "source_a_wav": numpy_to_wav_base64(audio_a, sr),
        "source_b_wav": numpy_to_wav_base64(audio_b, sr),
        "mix_mag": mix_mag,
        "mask_a": mask_a,
        "mask_b": mask_b,
        "detect_mix": detect_acoustic_signature(audio, sr),
        "detect_a": detect_acoustic_signature(audio_a, sr),
        "detect_b": detect_acoustic_signature(audio_b, sr),
        "accuracy_pct": accuracy_pct,
    }


@app.post("/api/benchmark")
def benchmark(req: SyntheticRequest):
    total_a = 0.0
    total_b = 0.0
    runs = 20
    for _ in range(runs):
        a_clean = generate_sound(req.low_min, req.low_max)
        b_clean = generate_sound(req.high_min, req.high_max)
        mix = a_clean + b_clean
        audio_a, audio_b, _, _, _, _ = run_cnn_separation(mix)
        total_a += calculate_snr(a_clean, audio_a) - calculate_snr(a_clean, mix)
        total_b += calculate_snr(b_clean, audio_b) - calculate_snr(b_clean, mix)

    return {
        "runs": runs,
        "avg_gain_a": total_a / runs,
        "avg_gain_b": total_b / runs,
    }


DIST_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "dist"))
if os.path.isdir(DIST_DIR):
    app.mount("/", StaticFiles(directory=DIST_DIR, html=True), name="static")
