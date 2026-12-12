import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Anchor,
  AudioLines,
  Compass,
  Cpu,
  Gauge,
  Upload,
  Waves,
} from 'lucide-react';
import {
  addGaussianNoise,
  DURATION,
  encodeWav,
  generateSound,
  HOP_LENGTH,
  N_FFT,
  SAMPLE_RATE,
  SAMPLES,
  separateAudio,
  SeparationResult,
} from './audio/dsp';
import { SpectrogramCanvas } from './components/SpectrogramCanvas';
import { WaveformPlayer } from './components/WaveformPlayer';
import { AsciiAquarium } from './components/ui/ascii-aquarium';
import { LiquidMetalButton } from './components/ui/liquid-metal-button';

interface BenchmarkStats {
  avgGainA: number;
  avgGainB: number;
  runs: number;
}

export function App() {
  const [lowMin, setLowMin] = useState(80);
  const [lowMax, setLowMax] = useState(250);
  const [highMin, setHighMin] = useState(350);
  const [highMax, setHighMax] = useState(900);
  const [noiseLevel, setNoiseLevel] = useState(0.01);
  const [cutoffHz, setCutoffHz] = useState(300);

  const [result, setResult] = useState<SeparationResult | null>(null);
  const [benchmark, setBenchmark] = useState<BenchmarkStats | null>(null);
  const [sourceMode, setSourceMode] = useState<'synthetic' | 'uploaded'>('synthetic');
  const [uploadedName, setUploadedName] = useState<string>('');
  const [backendMode, setBackendMode] = useState<'python' | 'browser'>('browser');
  const [mixFiles, setMixFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mixInputRef = useRef<HTMLInputElement | null>(null);

  const decodeWavBase64 = async (b64: string): Promise<Float32Array> => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    const decoded = await ctx.decodeAudioData(bytes.buffer);
    const data = new Float32Array(decoded.getChannelData(0));
    await ctx.close();
    return data;
  };

  const runSyntheticSeparation = useCallback(async () => {
    try {
      const resp = await fetch('/api/separate/synthetic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          low_min: lowMin,
          low_max: lowMax,
          high_min: highMin,
          high_max: highMax,
          noise_level: noiseLevel,
        }),
      });
      if (resp.ok) {
        const data = await resp.json();
        const [mix, sourceA, sourceB] = await Promise.all([
          decodeWavBase64(data.mix_wav),
          decodeWavBase64(data.source_a_wav),
          decodeWavBase64(data.source_b_wav),
        ]);
        setBackendMode('python');
        setSourceMode('synthetic');
        setResult({
          mix,
          sourceA,
          sourceB,
          mixMag: data.mix_mag.map((r: number[]) => new Float32Array(r)),
          maskA: data.mask_a.map((r: number[]) => new Float32Array(r)),
          maskB: data.mask_b.map((r: number[]) => new Float32Array(r)),
          snrGainA: data.snr_gain_a,
          snrGainB: data.snr_gain_b,
          detectMix: data.detect_mix,
          detectA: data.detect_a,
          detectB: data.detect_b,
          accuracyPct: data.accuracy_pct,
        });
        return;
      }
    } catch {
      // Fallback to in-browser DSP when Python backend is not running
    }

    const a = generateSound(lowMin, lowMax, DURATION, SAMPLE_RATE);
    const b = generateSound(highMin, highMax, DURATION, SAMPLE_RATE);
    const noise = addGaussianNoise(SAMPLES, noiseLevel);

    const mix = new Float32Array(SAMPLES);
    let maxAbs = 1e-8;
    for (let i = 0; i < SAMPLES; i++) {
      mix[i] = a.audio[i] + b.audio[i] + noise[i];
      const abs = Math.abs(mix[i]);
      if (abs > maxAbs) maxAbs = abs;
    }
    for (let i = 0; i < SAMPLES; i++) {
      mix[i] /= maxAbs;
    }

    const res = separateAudio(
      mix,
      SAMPLE_RATE,
      cutoffHz,
      a.audio,
      b.audio,
      a.baseFreq,
      b.baseFreq
    );
    setBackendMode('browser');
    setSourceMode('synthetic');
    setResult(res);
  }, [lowMin, lowMax, highMin, highMax, noiseLevel, cutoffHz]);

  useEffect(() => {
    if (sourceMode !== 'synthetic') return;
    const timer = setTimeout(() => {
      runSyntheticSeparation();
    }, 180);
    return () => clearTimeout(timer);
  }, [runSyntheticSeparation, sourceMode]);

  const runBenchmark = () => {
    let totalA = 0;
    let totalB = 0;
    const runs = 20;

    for (let i = 0; i < runs; i++) {
      const a = generateSound(lowMin, lowMax, DURATION, SAMPLE_RATE);
      const b = generateSound(highMin, highMax, DURATION, SAMPLE_RATE);
      const mix = new Float32Array(SAMPLES);
      for (let j = 0; j < SAMPLES; j++) {
        mix[j] = a.audio[j] + b.audio[j];
      }
      const res = separateAudio(mix, SAMPLE_RATE, cutoffHz, a.audio, b.audio);
      totalA += res.snrGainA ?? 0;
      totalB += res.snrGainB ?? 0;
    }

    setBenchmark({
      avgGainA: totalA / runs,
      avgGainB: totalB / runs,
      runs,
    });
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const arrayBuffer = await file.arrayBuffer();
      const audioCtx = new AudioContext({ sampleRate: SAMPLE_RATE });
      const decoded = await audioCtx.decodeAudioData(arrayBuffer);
      const channelData = decoded.getChannelData(0);
      const slice = new Float32Array(channelData.slice(0, Math.min(channelData.length, SAMPLES * 2)));
      await audioCtx.close();

      // Try sending decoded 8kHz WAV to Python PyTorch CNN backend
      try {
        const wavBlob = encodeWav(slice, SAMPLE_RATE);
        const formData = new FormData();
        formData.append('file', wavBlob, 'upload.wav');
        const resp = await fetch('/api/separate/upload', {
          method: 'POST',
          body: formData,
        });
        if (resp.ok) {
          const data = await resp.json();
          const [mix, sourceA, sourceB] = await Promise.all([
            decodeWavBase64(data.mix_wav),
            decodeWavBase64(data.source_a_wav),
            decodeWavBase64(data.source_b_wav),
          ]);
          setBackendMode('python');
          setSourceMode('uploaded');
          setUploadedName(file.name);
          setResult({
            mix,
            sourceA,
            sourceB,
            mixMag: data.mix_mag.map((r: number[]) => new Float32Array(r)),
            maskA: data.mask_a.map((r: number[]) => new Float32Array(r)),
            maskB: data.mask_b.map((r: number[]) => new Float32Array(r)),
            detectMix: data.detect_mix,
            detectA: data.detect_a,
            detectB: data.detect_b,
            accuracyPct: data.accuracy_pct,
          });
          return;
        }
      } catch {
        // Fallback to in-browser separation
      }

      const res = separateAudio(slice, SAMPLE_RATE, cutoffHz);
      setBackendMode('browser');
      setSourceMode('uploaded');
      setUploadedName(file.name);
      setResult(res);
    } catch {
      alert('Could not decode audio/video file. Please upload a valid WAV, MP3, or MP4 file.');
    }
  };

  const handleCombineAndSeparate = async () => {
    if (mixFiles.length < 2) {
      alert('Please add at least 2 audio files to combine and separate.');
      return;
    }

    try {
      const decodeFile = async (f: File) => {
        const buf = await f.arrayBuffer();
        const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
        const decoded = await ctx.decodeAudioData(buf);
        const data = new Float32Array(decoded.getChannelData(0));
        await ctx.close();
        return data;
      };

      const tracks = await Promise.all(mixFiles.map(decodeFile));
      const len = Math.min(Math.max(...tracks.map((t) => t.length)), SAMPLES * 2);
      const combined = new Float32Array(len);
      let maxAbs = 1e-8;
      for (let i = 0; i < len; i++) {
        let sum = 0;
        for (const tr of tracks) {
          if (i < tr.length) sum += tr[i];
        }
        combined[i] = sum;
        const abs = Math.abs(sum);
        if (abs > maxAbs) maxAbs = abs;
      }
      for (let i = 0; i < len; i++) combined[i] /= maxAbs;

      try {
        const wavBlob = encodeWav(combined, SAMPLE_RATE);
        const formData = new FormData();
        formData.append('file', wavBlob, 'combined.wav');
        const resp = await fetch('/api/separate/upload', { method: 'POST', body: formData });
        if (resp.ok) {
          const data = await resp.json();
          const [mix, sourceA, sourceB] = await Promise.all([
            decodeWavBase64(data.mix_wav),
            decodeWavBase64(data.source_a_wav),
            decodeWavBase64(data.source_b_wav),
          ]);
          setBackendMode('python');
          setSourceMode('uploaded');
          setUploadedName(`${mixFiles.length} combined sounds`);
          setResult({
            mix,
            sourceA,
            sourceB,
            mixMag: data.mix_mag.map((r: number[]) => new Float32Array(r)),
            maskA: data.mask_a.map((r: number[]) => new Float32Array(r)),
            maskB: data.mask_b.map((r: number[]) => new Float32Array(r)),
            detectMix: data.detect_mix,
            detectA: data.detect_a,
            detectB: data.detect_b,
            accuracyPct: data.accuracy_pct,
          });
          return;
        }
      } catch {
        // Fallback to in-browser separation
      }

      const res = separateAudio(combined, SAMPLE_RATE, cutoffHz);
      setBackendMode('browser');
      setSourceMode('uploaded');
      setUploadedName(`${mixFiles.length} combined sounds`);
      setResult(res);
    } catch {
      alert('Could not decode one of the selected audio/video files.');
    }
  };

  return (
    <div style={{ position: 'relative', minHeight: '100vh' }}>
      <div
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 0,
          opacity: 0.45,
          pointerEvents: 'none',
        }}
      >
        <AsciiAquarium
          background="#030912"
          gridColor="#071526"
          colors={['#00f5a0', '#00d9f5', '#38bdf8', '#f59e0b']}
          shoalColor="#38bdf8"
          minnowColor="#00f5a0"
          driftColor="#1e40af"
          style={{ width: '100%', height: '100%', minHeight: 0 }}
        />
      </div>
      <div style={{ position: 'relative', zIndex: 1, maxWidth: '1400px', margin: '0 auto', padding: '20px 24px 40px' }}>
      {/* Bridge Header */}
      <header
        className="hud-panel"
        style={{
          padding: '16px 22px',
          marginBottom: '20px',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '16px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          <div
            style={{
              width: '44px',
              height: '44px',
              borderRadius: '10px',
              background: 'rgba(0, 245, 160, 0.1)',
              border: '1px solid rgba(0, 245, 160, 0.4)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--sonar-green)',
            }}
          >
            <Compass size={24} className="radar-sweep" />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <h1
                className="font-display"
                style={{ fontSize: '1.25rem', fontWeight: 700, letterSpacing: '0.06em' }}
              >
                AQUATRACE AI
              </h1>
              <span
                className="font-mono"
                style={{
                  fontSize: '0.7rem',
                  padding: '2px 8px',
                  borderRadius: '999px',
                  background: 'rgba(0, 245, 160, 0.14)',
                  color: 'var(--sonar-green)',
                  border: '1px solid rgba(0, 245, 160, 0.35)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <span
                  className="status-pulse"
                  style={{
                    width: '6px',
                    height: '6px',
                    borderRadius: '50%',
                    background: 'var(--sonar-green)',
                  }}
                />
                HYDROPHONE ONLINE
              </span>
            </div>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '2px' }}>
              Ship&apos;s Bridge Acoustic Source Separation &amp; Sonar Telemetry Console
            </p>
          </div>
        </div>

        <div
          className="font-mono"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '18px',
            fontSize: '0.75rem',
            color: 'var(--text-muted)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Cpu size={14} color="#00d9f5" />
            <span>ENGINE: {backendMode === 'python' ? 'PYTORCH CNN' : 'BROWSER DSP'}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Waves size={14} color="#00f5a0" />
            <span>SR: {SAMPLE_RATE} Hz</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Activity size={14} color="#f59e0b" />
            <span>
              N_FFT: {N_FFT} / HOP: {HOP_LENGTH}
            </span>
          </div>
        </div>
      </header>

      {/* Main Bridge Grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
          gap: '20px',
          alignItems: 'start',
        }}
      >
        {/* Left Control Deck */}
        <aside className="hud-panel" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '18px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Anchor size={18} color="#00d9f5" />
              <h2 className="font-display" style={{ fontSize: '0.95rem', letterSpacing: '0.05em' }}>
                HYDROPHONE CONTROLS
              </h2>
            </div>
            <span className="font-mono" style={{ fontSize: '0.7rem', color: 'var(--sonar-cyan)' }}>
              {sourceMode === 'synthetic' ? 'SYNTHETIC' : 'FILE INPUT'}
            </span>
          </div>

          {/* Source A Controls */}
          <div
            style={{
              padding: '12px',
              borderRadius: '8px',
              background: 'rgba(0, 245, 160, 0.04)',
              border: '1px solid rgba(0, 245, 160, 0.18)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
              <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--sonar-green)' }}>
                Source A (Vessel / Engine)
              </span>
              <span className="font-mono" style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                {lowMin}–{lowMax} Hz
              </span>
            </div>
            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>
              Min Freq: {lowMin} Hz
            </label>
            <input
              type="range"
              min={40}
              max={200}
              value={lowMin}
              onChange={(e) => setLowMin(Number(e.target.value))}
            />
            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', margin: '8px 0 4px' }}>
              Max Freq: {lowMax} Hz
            </label>
            <input
              type="range"
              min={150}
              max={320}
              value={lowMax}
              onChange={(e) => setLowMax(Number(e.target.value))}
            />
          </div>

          {/* Source B Controls */}
          <div
            style={{
              padding: '12px',
              borderRadius: '8px',
              background: 'rgba(245, 158, 11, 0.04)',
              border: '1px solid rgba(245, 158, 11, 0.18)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
              <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--sonar-amber)' }}>
                Source B (Sonar / Propeller)
              </span>
              <span className="font-mono" style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                {highMin}–{highMax} Hz
              </span>
            </div>
            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>
              Min Freq: {highMin} Hz
            </label>
            <input
              type="range"
              min={300}
              max={600}
              value={highMin}
              onChange={(e) => setHighMin(Number(e.target.value))}
            />
            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', margin: '8px 0 4px' }}>
              Max Freq: {highMax} Hz
            </label>
            <input
              type="range"
              min={650}
              max={1200}
              value={highMax}
              onChange={(e) => setHighMax(Number(e.target.value))}
            />
          </div>

          {/* Noise & Crossover */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', marginBottom: '4px' }}>
                <span style={{ color: 'var(--text-muted)' }}>Ambient Sea Noise (σ)</span>
                <span className="font-mono" style={{ color: 'var(--sonar-cyan)' }}>{noiseLevel.toFixed(3)}</span>
              </div>
              <input
                type="range"
                min={0}
                max={0.05}
                step={0.005}
                value={noiseLevel}
                onChange={(e) => setNoiseLevel(Number(e.target.value))}
              />
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', marginBottom: '4px' }}>
                <span style={{ color: 'var(--text-muted)' }}>CNN Mask Crossover</span>
                <span className="font-mono" style={{ color: 'var(--sonar-cyan)' }}>{cutoffHz} Hz</span>
              </div>
              <input
                type="range"
                min={200}
                max={450}
                step={10}
                value={cutoffHz}
                onChange={(e) => setCutoffHz(Number(e.target.value))}
              />
            </div>
          </div>

          {/* Actions */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '4px' }}>
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <LiquidMetalButton label="Synthesize & Separate" onClick={runSyntheticSeparation} />
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*,video/mp4,.mp3,.mp4,.wav,.m4a,.ogg"
              style={{ display: 'none' }}
              onChange={handleFileUpload}
            />
            <button
              className="btn-secondary"
              onClick={() => fileInputRef.current?.click()}
              type="button"
            >
              <Upload size={15} />
              <span>{uploadedName ? `Loaded: ${uploadedName}` : 'Upload Custom Audio'}</span>
            </button>

            <div
              style={{
                padding: '10px',
                borderRadius: '8px',
                background: 'rgba(0, 217, 245, 0.05)',
                border: '1px solid rgba(0, 217, 245, 0.2)',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="font-mono" style={{ fontSize: '0.72rem', color: 'var(--sonar-cyan)' }}>
                  COMBINE SOUNDS ({mixFiles.length})
                </span>
                {mixFiles.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setMixFiles([])}
                    style={{ background: 'none', border: 'none', color: '#f87171', fontSize: '0.7rem', cursor: 'pointer' }}
                  >
                    Clear
                  </button>
                )}
              </div>
              <input
                ref={mixInputRef}
                type="file"
                multiple
                accept="audio/*,video/mp4,.mp3,.mp4,.wav,.m4a,.ogg"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  if (files.length > 0) setMixFiles((prev) => [...prev, ...files]);
                  e.target.value = '';
                }}
              />
              {mixFiles.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '90px', overflowY: 'auto' }}>
                  {mixFiles.map((f, idx) => (
                    <div
                      key={`${f.name}-${idx}`}
                      className="font-mono"
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        fontSize: '0.7rem',
                        padding: '3px 6px',
                        borderRadius: '4px',
                        background: 'rgba(3, 9, 18, 0.6)',
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '170px' }}>
                        {idx + 1}. {f.name}
                      </span>
                      <button
                        type="button"
                        onClick={() => setMixFiles((prev) => prev.filter((_, i) => i !== idx))}
                        style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: '0.7rem' }}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                <button
                  className="btn-icon"
                  onClick={() => mixInputRef.current?.click()}
                  type="button"
                  style={{ justifyContent: 'center' }}
                >
                  <Upload size={13} />
                  <span>+ Add Sound</span>
                </button>
                <button
                  className="btn-secondary"
                  onClick={handleCombineAndSeparate}
                  type="button"
                  disabled={mixFiles.length < 2}
                  style={{ opacity: mixFiles.length >= 2 ? 1 : 0.5, padding: '7px 10px', fontSize: '0.78rem' }}
                >
                  <span>Combine ({mixFiles.length})</span>
                </button>
              </div>
            </div>

            <button className="btn-secondary" onClick={runBenchmark} type="button">
              <Gauge size={15} />
              <span>Run 20-Sample SNR Benchmark</span>
            </button>
          </div>

          {benchmark && (
            <div
              className="font-mono"
              style={{
                padding: '12px',
                borderRadius: '8px',
                background: 'rgba(0, 217, 245, 0.08)',
                border: '1px solid rgba(0, 217, 245, 0.25)',
                fontSize: '0.76rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
              }}
            >
              <div style={{ color: 'var(--sonar-cyan)', fontWeight: 600 }}>
                BENCHMARK ({benchmark.runs} SAMPLES)
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Avg SNR Gain A:</span>
                <span style={{ color: 'var(--sonar-green)' }}>
                  {benchmark.avgGainA >= 0 ? '+' : ''}
                  {benchmark.avgGainA.toFixed(2)} dB
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Avg SNR Gain B:</span>
                <span style={{ color: 'var(--sonar-amber)' }}>
                  {benchmark.avgGainB >= 0 ? '+' : ''}
                  {benchmark.avgGainB.toFixed(2)} dB
                </span>
              </div>
            </div>
          )}
        </aside>

        {/* Right Telemetry & Spectrograms */}
        <main style={{ gridColumn: 'span 2', display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {result && (
            <>
              {/* Mixed Signal Panel */}
              <section className="hud-panel" style={{ padding: '18px 20px' }}>
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                    marginBottom: '12px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <AudioLines size={18} color="#00d9f5" />
                    <h3 className="font-display" style={{ fontSize: '0.92rem', letterSpacing: '0.04em' }}>
                      MIXED HYDROPHONE INPUT
                    </h3>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    {result.detectMix && (
                      <span
                        className="font-mono"
                        style={{
                          fontSize: '0.73rem',
                          padding: '3px 9px',
                          borderRadius: '6px',
                          background: 'rgba(0, 217, 245, 0.14)',
                          color: 'var(--sonar-cyan)',
                          border: '1px solid rgba(0, 217, 245, 0.35)',
                        }}
                      >
                        CLASS: {result.detectMix.label} ({result.detectMix.dominant_freq_hz} Hz)
                      </span>
                    )}
                    {result.accuracyPct !== undefined && (
                      <span
                        className="font-mono"
                        style={{
                          fontSize: '0.75rem',
                          padding: '3px 9px',
                          borderRadius: '6px',
                          background: 'rgba(0, 245, 160, 0.14)',
                          color: 'var(--sonar-green)',
                          border: '1px solid rgba(0, 245, 160, 0.35)',
                        }}
                      >
                        ACCURACY: {result.accuracyPct.toFixed(1)}%
                      </span>
                    )}
                    {result.baseFreqA && result.baseFreqB && (
                      <span className="font-mono" style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                        f₁ = {result.baseFreqA.toFixed(1)} Hz | f₂ = {result.baseFreqB.toFixed(1)} Hz
                      </span>
                    )}
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <SpectrogramCanvas frames={result.mixMag} accentColor="cyan" height={150} />
                  <WaveformPlayer
                    audio={result.mix}
                    label="Mixture"
                    accentColor="#00d9f5"
                    filename="aquatrace_mixture.wav"
                  />
                </div>
              </section>

              {/* Separated Sources Grid */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
                  gap: '20px',
                }}
              >
                {/* Source A */}
                <section className="hud-panel" style={{ padding: '18px 20px' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: '12px',
                    }}
                  >
                    <div>
                      <h3
                        className="font-display"
                        style={{ fontSize: '0.88rem', color: 'var(--sonar-green)', letterSpacing: '0.04em' }}
                      >
                        SOURCE A (LOW-FREQ)
                      </h3>
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                        {result.detectA
                          ? `${result.detectA.label} • ${result.detectA.dominant_freq_hz} Hz`
                          : 'Vessel / Engine Signature'}
                      </span>
                    </div>
                    {result.snrGainA !== undefined && (
                      <span
                        className="font-mono"
                        style={{
                          fontSize: '0.75rem',
                          padding: '3px 8px',
                          borderRadius: '6px',
                          background: 'rgba(0, 245, 160, 0.12)',
                          color: 'var(--sonar-green)',
                          border: '1px solid rgba(0, 245, 160, 0.3)',
                        }}
                      >
                        SNR {result.snrGainA >= 0 ? '+' : ''}
                        {result.snrGainA.toFixed(2)} dB
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    <SpectrogramCanvas
                      frames={result.mixMag}
                      mask={result.maskA}
                      accentColor="green"
                      height={135}
                    />
                    <WaveformPlayer
                      audio={result.sourceA}
                      label="Source A"
                      accentColor="#00f5a0"
                      filename="aquatrace_source_a.wav"
                    />
                  </div>
                </section>

                {/* Source B */}
                <section className="hud-panel" style={{ padding: '18px 20px' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: '12px',
                    }}
                  >
                    <div>
                      <h3
                        className="font-display"
                        style={{ fontSize: '0.88rem', color: 'var(--sonar-amber)', letterSpacing: '0.04em' }}
                      >
                        SOURCE B (HIGH-FREQ)
                      </h3>
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                        {result.detectB
                          ? `${result.detectB.label} • ${result.detectB.dominant_freq_hz} Hz`
                          : 'Sonar / Propeller Signature'}
                      </span>
                    </div>
                    {result.snrGainB !== undefined && (
                      <span
                        className="font-mono"
                        style={{
                          fontSize: '0.75rem',
                          padding: '3px 8px',
                          borderRadius: '6px',
                          background: 'rgba(245, 158, 11, 0.12)',
                          color: 'var(--sonar-amber)',
                          border: '1px solid rgba(245, 158, 11, 0.3)',
                        }}
                      >
                        SNR {result.snrGainB >= 0 ? '+' : ''}
                        {result.snrGainB.toFixed(2)} dB
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    <SpectrogramCanvas
                      frames={result.mixMag}
                      mask={result.maskB}
                      accentColor="amber"
                      height={135}
                    />
                    <WaveformPlayer
                      audio={result.sourceB}
                      label="Source B"
                      accentColor="#f59e0b"
                      filename="aquatrace_source_b.wav"
                    />
                  </div>
                </section>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
    </div>
  );
}

export default App;
