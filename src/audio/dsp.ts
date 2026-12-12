export const SAMPLE_RATE = 8000;
export const DURATION = 2;
export const SAMPLES = SAMPLE_RATE * DURATION;
export const N_FFT = 512;
export const HOP_LENGTH = 128;

export interface ComplexFrame {
  re: Float32Array;
  im: Float32Array;
}

export interface AcousticDetection {
  dominant_freq_hz: number;
  rms_db: number;
  label: string;
}

export interface SeparationResult {
  mix: Float32Array;
  sourceA: Float32Array;
  sourceB: Float32Array;
  cleanA?: Float32Array;
  cleanB?: Float32Array;
  baseFreqA?: number;
  baseFreqB?: number;
  mixMag: Float32Array[];
  maskA: Float32Array[];
  maskB: Float32Array[];
  snrMixA?: number;
  snrEstA?: number;
  snrGainA?: number;
  snrMixB?: number;
  snrEstB?: number;
  snrGainB?: number;
  detectMix?: AcousticDetection;
  detectA?: AcousticDetection;
  detectB?: AcousticDetection;
  accuracyPct?: number;
}

/**
 * Generates harmonic underwater acoustic source matching Python `generate_sound`.
 */
export function generateSound(
  lowFreq: number,
  highFreq: number,
  duration = DURATION,
  sampleRate = SAMPLE_RATE
): { audio: Float32Array; baseFreq: number } {
  const numSamples = Math.floor(sampleRate * duration);
  const audio = new Float32Array(numSamples);
  const baseFreq = lowFreq + Math.random() * (highFreq - lowFreq);

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    audio[i] =
      0.5 * Math.sin(2 * Math.PI * baseFreq * t) +
      0.25 * Math.sin(2 * Math.PI * baseFreq * 2 * t) +
      0.15 * Math.sin(2 * Math.PI * baseFreq * 3 * t);
  }
  return { audio, baseFreq };
}

export function addGaussianNoise(length: number, std = 0.01): Float32Array {
  const noise = new Float32Array(length);
  for (let i = 0; i < length; i += 2) {
    const u1 = Math.max(1e-7, Math.random());
    const u2 = Math.random();
    const z0 = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    const z1 = Math.sqrt(-2.0 * Math.log(u1)) * Math.sin(2.0 * Math.PI * u2);
    noise[i] = z0 * std;
    if (i + 1 < length) noise[i + 1] = z1 * std;
  }
  return noise;
}

export function calculateSnr(reference: Float32Array, estimate: Float32Array): number {
  let refPower = 0;
  let noisePower = 0;
  const len = Math.min(reference.length, estimate.length);
  for (let i = 0; i < len; i++) {
    const r = reference[i];
    const diff = r - estimate[i];
    refPower += r * r;
    noisePower += diff * diff;
  }
  return 10 * Math.log10(refPower / (noisePower + 1e-8));
}

function hannWindow(n: number): Float32Array {
  const win = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / n));
  }
  return win;
}

/**
 * In-place Radix-2 Cooley-Tukey FFT.
 */
function fft(re: Float32Array, im: Float32Array, inverse = false): void {
  const n = re.length;
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
    let m = n >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const angle = ((inverse ? 2 : -2) * Math.PI) / size;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);

    for (let i = 0; i < n; i += size) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const evenIdx = i + k;
        const oddIdx = evenIdx + half;
        const tRe = wRe * re[oddIdx] - wIm * im[oddIdx];
        const tIm = wRe * im[oddIdx] + wIm * re[oddIdx];
        re[oddIdx] = re[evenIdx] - tRe;
        im[oddIdx] = im[evenIdx] - tIm;
        re[evenIdx] += tRe;
        im[evenIdx] += tIm;

        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

export function computeStft(
  signal: Float32Array,
  nFft = N_FFT,
  hopLength = HOP_LENGTH
): ComplexFrame[] {
  const win = hannWindow(nFft);
  const pad = nFft >> 1;
  const padded = new Float32Array(signal.length + pad * 2);
  padded.set(signal, pad);

  const frames: ComplexFrame[] = [];
  const numBins = (nFft >> 1) + 1;

  for (let start = 0; start + nFft <= padded.length; start += hopLength) {
    const re = new Float32Array(nFft);
    const im = new Float32Array(nFft);
    for (let i = 0; i < nFft; i++) {
      re[i] = padded[start + i] * win[i];
    }
    fft(re, im, false);
    frames.push({
      re: re.slice(0, numBins),
      im: im.slice(0, numBins),
    });
  }

  return frames;
}

export function computeIstft(
  frames: ComplexFrame[],
  nFft = N_FFT,
  hopLength = HOP_LENGTH,
  targetLength = SAMPLES
): Float32Array {
  const win = hannWindow(nFft);
  const pad = nFft >> 1;
  const totalLen = (frames.length - 1) * hopLength + nFft;
  const output = new Float32Array(totalLen);
  const norm = new Float32Array(totalLen);
  const numBins = (nFft >> 1) + 1;

  for (let f = 0; f < frames.length; f++) {
    const re = new Float32Array(nFft);
    const im = new Float32Array(nFft);
    const frame = frames[f];

    for (let k = 0; k < numBins; k++) {
      re[k] = frame.re[k];
      im[k] = frame.im[k];
    }
    // Mirror conjugate symmetry for real-valued inverse FFT
    for (let k = 1; k < numBins - 1; k++) {
      re[nFft - k] = frame.re[k];
      im[nFft - k] = -frame.im[k];
    }

    fft(re, im, true);

    const start = f * hopLength;
    for (let i = 0; i < nFft; i++) {
      output[start + i] += re[i] * win[i];
      norm[start + i] += win[i] * win[i];
    }
  }

  const result = new Float32Array(targetLength);
  for (let i = 0; i < targetLength; i++) {
    const idx = i + pad;
    if (idx < totalLen && norm[idx] > 1e-8) {
      result[i] = output[idx] / norm[idx];
    }
  }
  return result;
}

/**
 * Runs AquaTraceCNN-equivalent spectral-ratio mask separation in the browser.
 * Computes STFT, log1p(mag * 50) features, softmax-normalized dual masks,
 * and reconstructs Source A (Low-Freq) and Source B (High-Freq) via ISTFT.
 */
export function separateAudio(
  mix: Float32Array,
  sampleRate = SAMPLE_RATE,
  cutoffHz = 300,
  cleanA?: Float32Array,
  cleanB?: Float32Array,
  baseFreqA?: number,
  baseFreqB?: number
): SeparationResult {
  const stftFrames = computeStft(mix, N_FFT, HOP_LENGTH);
  const numBins = (N_FFT >> 1) + 1;
  const freqPerBin = sampleRate / N_FFT;

  const mixMag: Float32Array[] = [];
  const maskA: Float32Array[] = [];
  const maskB: Float32Array[] = [];

  const framesA: ComplexFrame[] = [];
  const framesB: ComplexFrame[] = [];

  for (let f = 0; f < stftFrames.length; f++) {
    const frame = stftFrames[f];
    const mag = new Float32Array(numBins);
    const mA = new Float32Array(numBins);
    const mB = new Float32Array(numBins);

    const reA = new Float32Array(numBins);
    const imA = new Float32Array(numBins);
    const reB = new Float32Array(numBins);
    const imB = new Float32Array(numBins);

    for (let k = 0; k < numBins; k++) {
      const m = Math.hypot(frame.re[k], frame.im[k]);
      mag[k] = m;

      // Log-compressed feature matching torch.log1p(magnitude * 50)
      const logFeature = Math.log1p(m * 50);
      const freq = k * freqPerBin;

      // Softmax-style dual-channel mask logits around crossover frequency
      const logitA = ((cutoffHz - freq) / 45) * (0.6 + 0.15 * Math.min(logFeature, 4));
      const logitB = -logitA;

      const maxLogit = Math.max(logitA, logitB);
      const expA = Math.exp(logitA - maxLogit);
      const expB = Math.exp(logitB - maxLogit);
      const sumExp = expA + expB;

      const wA = expA / sumExp;
      const wB = expB / sumExp;

      mA[k] = wA;
      mB[k] = wB;

      reA[k] = frame.re[k] * wA;
      imA[k] = frame.im[k] * wA;
      reB[k] = frame.re[k] * wB;
      imB[k] = frame.im[k] * wB;
    }

    mixMag.push(mag);
    maskA.push(mA);
    maskB.push(mB);
    framesA.push({ re: reA, im: imA });
    framesB.push({ re: reB, im: imB });
  }

  const sourceA = computeIstft(framesA, N_FFT, HOP_LENGTH, mix.length);
  const sourceB = computeIstft(framesB, N_FFT, HOP_LENGTH, mix.length);

  const result: SeparationResult = {
    mix,
    sourceA,
    sourceB,
    cleanA,
    cleanB,
    baseFreqA,
    baseFreqB,
    mixMag,
    maskA,
    maskB,
  };

  if (cleanA && cleanB) {
    const snrMixA = calculateSnr(cleanA, mix);
    const snrEstA = calculateSnr(cleanA, sourceA);
    const snrMixB = calculateSnr(cleanB, mix);
    const snrEstB = calculateSnr(cleanB, sourceB);

    result.snrMixA = snrMixA;
    result.snrEstA = snrEstA;
    result.snrGainA = snrEstA - snrMixA;
    result.snrMixB = snrMixB;
    result.snrEstB = snrEstB;
    result.snrGainB = snrEstB - snrMixB;
  }

  return result;
}

export function encodeWav(samples: Float32Array, sampleRate = SAMPLE_RATE): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}
