import base64
import io
import json
import os

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import numpy as np
import torch
from fastapi import FastAPI, File, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from panns_inference import AudioTagging
from scipy.io import wavfile
from scipy.signal import resample

from backend.train import (
    CLASSES,
    AquaTraceClassifierCNN,
    HOP_LENGTH,
    N_FFT,
    SAMPLE_RATE,
    SAMPLES,
    audio_to_log_spec,
    load_kaggle_splits,
)
from backend.train_cnn14 import CNN14Head

app = FastAPI(title="AquaTrace AI — PyTorch CNN Classification API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
panns_model = AudioTagging(checkpoint_path=None, device=str(device))

group_head = CNN14Head(in_dim=2048, num_classes=len(CLASSES)).to(device)
GROUP_HEAD_PATH = os.path.join(os.path.dirname(__file__), "cnn14_group_head.pth")
if os.path.exists(GROUP_HEAD_PATH):
    group_head.load_state_dict(torch.load(GROUP_HEAD_PATH, map_location=device))
group_head.eval()

SUBCLASS_PATH = os.path.join(os.path.dirname(__file__), "aquatrace_subclass.pth")
SUBCLASS_LABELS_PATH = os.path.join(os.path.dirname(__file__), "subclass_labels.json")
SUBCLASS_LABELS: list[dict[str, str]] = []
subclass_model: AquaTraceClassifierCNN | None = None
if os.path.exists(SUBCLASS_LABELS_PATH) and os.path.exists(SUBCLASS_PATH):
    with open(SUBCLASS_LABELS_PATH, "r", encoding="utf-8") as f:
        SUBCLASS_LABELS = json.load(f)
    if SUBCLASS_LABELS:
        subclass_model = AquaTraceClassifierCNN(num_classes=len(SUBCLASS_LABELS)).to(device)
        subclass_model.load_state_dict(torch.load(SUBCLASS_PATH, map_location=device))
        subclass_model.eval()

METRICS_PATH = os.path.join(os.path.dirname(__file__), "model_metrics.json")
MODEL_METRICS: dict = {}
if os.path.exists(METRICS_PATH):
    with open(METRICS_PATH, "r", encoding="utf-8") as f:
        MODEL_METRICS = json.load(f)


def numpy_to_wav_base64(audio: np.ndarray, sample_rate: int = SAMPLE_RATE) -> str:
    clipped = np.clip(audio, -1.0, 1.0)
    pcm = (clipped * 32767.0).astype(np.int16)
    buf = io.BytesIO()
    wavfile.write(buf, sample_rate, pcm)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def compute_spectrogram_matrix(audio: np.ndarray) -> list[list[float]]:
    window = torch.hann_window(N_FFT)
    stft = torch.stft(
        torch.tensor(audio, dtype=torch.float32),
        n_fft=N_FFT,
        hop_length=HOP_LENGTH,
        window=window,
        return_complex=True,
    )
    mag = torch.log1p(torch.abs(stft) * 50)
    return mag.numpy().tolist()


def detect_acoustic_signature(
    audio: np.ndarray, sample_rate: int = SAMPLE_RATE, raw_rms_db: float | None = None
) -> dict:
    if len(audio) == 0:
        return {
            "dominant_freq_hz": 0.0,
            "rms_db": -100.0,
            "label": "No Signal",
            "group": "Unknown",
            "subclass": "Unknown",
            "confidence": 0.0,
        }
    rms = float(np.sqrt(np.mean(audio ** 2)) + 1e-8)
    rms_db = raw_rms_db if raw_rms_db is not None else float(20.0 * np.log10(rms))
    spectrum = np.abs(np.fft.rfft(audio))
    freqs = np.fft.rfftfreq(len(audio), d=1.0 / sample_rate)

    valid = freqs >= 20.0
    if np.any(valid):
        spec_v = spectrum[valid] + 1e-8
        freqs_v = freqs[valid]
        dom_freq = float(freqs_v[int(np.argmax(spec_v))])
    else:
        dom_freq = 0.0

    audio_32k = resample(audio, len(audio) * 32000 // sample_rate).astype(np.float32)
    _, emb = panns_model.inference(audio_32k[None, :])
    emb_tensor = torch.tensor(emb, dtype=torch.float32).to(device)

    with torch.no_grad():
        logits = group_head(emb_tensor)
        probs = torch.softmax(logits, dim=1)[0]
        pred_idx = int(torch.argmax(probs).item())
        confidence = float(probs[pred_idx].item()) * 100.0
        group_name = CLASSES[pred_idx]

        subclass_name = group_name
        label = group_name
        if subclass_model is not None and SUBCLASS_LABELS:
            spec_input = audio_to_log_spec(audio).unsqueeze(0).to(device)
            sub_logits = subclass_model(spec_input)[0]
            sub_probs = torch.softmax(sub_logits, dim=0)
            matching_indices = [
                i for i, item in enumerate(SUBCLASS_LABELS) if item["group"] == group_name
            ]
            if matching_indices:
                best_sub_idx = max(matching_indices, key=lambda i: float(sub_probs[i].item()))
            else:
                best_sub_idx = int(torch.argmax(sub_probs).item())
            subclass_name = SUBCLASS_LABELS[best_sub_idx]["subclass"]
            label = f"{group_name} — {subclass_name}"

    # Approximate underwater distance estimate from RMS level & frequency attenuation
    # Lower RMS dB and higher-frequency roll-off indicate a farther source
    atten_db = max(0.0, -rms_db)
    freq_factor = 1.0 + (dom_freq / 4000.0) * 0.35
    est_dist_m = round(float(10.0 ** (atten_db / 28.0) * 18.0 * freq_factor), 1)
    if est_dist_m < 100.0:
        dist_zone = "Near (< 100 m)"
    elif est_dist_m < 1000.0:
        dist_zone = "Medium (100 m – 1 km)"
    else:
        dist_zone = "Far (> 1 km)"

    return {
        "dominant_freq_hz": round(dom_freq, 1),
        "rms_db": round(rms_db, 1),
        "label": label,
        "group": group_name,
        "subclass": subclass_name,
        "confidence": round(confidence, 1),
        "estimated_distance_m": est_dist_m,
        "distance_zone": dist_zone,
    }


@app.get("/api/metrics")
def get_metrics():
    return {
        "classifier_accuracy": MODEL_METRICS.get("classifier_accuracy", 0.0),
        "subclass_accuracy": MODEL_METRICS.get("subclass_accuracy", 0.0),
        "classes": MODEL_METRICS.get("classes", CLASSES),
        "train_samples": MODEL_METRICS.get("train_samples", 0),
        "test_samples": MODEL_METRICS.get("test_samples", 0),
    }


@app.post("/api/classify")
async def classify_single_sound(file: UploadFile = File(...)):
    raw_bytes = await file.read()
    sr, data = wavfile.read(io.BytesIO(raw_bytes))
    if data.ndim > 1:
        data = data[:, 0]
    audio = data.astype(np.float32)
    full_scale = 32768.0 if data.dtype == np.int16 else (2147483648.0 if data.dtype == np.int32 else 1.0)
    raw_audio = audio / full_scale
    raw_rms = float(np.sqrt(np.mean(raw_audio ** 2)) + 1e-8)
    raw_rms_db = float(20.0 * np.log10(raw_rms))
    peak = float(np.max(np.abs(audio)))
    if peak > 1e-8:
        audio /= peak
    if sr != SAMPLE_RATE:
        num_out = int(len(audio) * SAMPLE_RATE / sr)
        if num_out > 0:
            audio = resample(audio, num_out).astype(np.float32)
    if len(audio) > SAMPLES:
        # Pick the loudest 2-second window so leading silence doesn't hurt classification
        hop = SAMPLES // 2
        best_start = 0
        best_rms = -1.0
        for s in range(0, len(audio) - SAMPLES + 1, hop):
            seg = audio[s : s + SAMPLES]
            seg_rms = float(np.mean(seg ** 2))
            if seg_rms > best_rms:
                best_rms = seg_rms
                best_start = s
        audio = audio[best_start : best_start + SAMPLES]
    elif len(audio) < SAMPLES:
        padded = np.zeros(SAMPLES, dtype=np.float32)
        padded[: len(audio)] = audio
        audio = padded

    detect = detect_acoustic_signature(audio, SAMPLE_RATE, raw_rms_db=raw_rms_db)
    return {
        "wav": numpy_to_wav_base64(audio, SAMPLE_RATE),
        "mag": compute_spectrogram_matrix(audio),
        "detect": detect,
    }


_TEST_ITEMS_CACHE: list[tuple[np.ndarray, int]] | None = None


@app.post("/api/test-sample")
def test_sample():
    global _TEST_ITEMS_CACHE
    if _TEST_ITEMS_CACHE is None:
        _, _TEST_ITEMS_CACHE = load_kaggle_splits(max_per_class=40, test_ratio=0.2)

    items = _TEST_ITEMS_CACHE
    rng = np.random.default_rng()
    clip, label_idx = items[int(rng.integers(0, len(items)))]
    detect = detect_acoustic_signature(clip, SAMPLE_RATE)

    return {
        "wav": numpy_to_wav_base64(clip, SAMPLE_RATE),
        "mag": compute_spectrogram_matrix(clip),
        "detect": detect,
        "true_group": CLASSES[label_idx],
    }


DIST_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "dist"))
if os.path.isdir(DIST_DIR):
    app.mount("/", StaticFiles(directory=DIST_DIR, html=True), name="static")
