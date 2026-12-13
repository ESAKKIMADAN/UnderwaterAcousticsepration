import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Gauge,
  Radio,
  Signal,
  Upload,
  Waves,
} from 'lucide-react';
import {
  SAMPLE_RATE,
} from './audio/dsp';
import { SpectrogramCanvas } from './components/SpectrogramCanvas';
import { WaveformPlayer } from './components/WaveformPlayer';

interface ClassificationResult {
  audio: Float32Array;
  mag: Float32Array[];
  detect: {
    label: string;
    group: string;
    subclass: string;
    confidence: number;
    dominant_freq_hz: number;
    rms_db: number;
    estimated_distance_m?: number;
    distance_zone?: string;
  };
  sourceName: string;
}

const GROUPS = [
  { name: 'Marine Animals', color: '#a78bfa' },
  { name: 'Natural Sounds', color: '#38bdf8' },
  { name: 'Vessels', color: '#fbbf24' },
  { name: 'Other anthropogenic', color: '#f472b6' },
];

async function decodeWavBase64(b64: string): Promise<Float32Array> {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const ctx = new AudioContext();
  const decoded = await ctx.decodeAudioData(bytes.buffer.slice(0));
  await ctx.close();
  return decoded.getChannelData(0);
}

export function App() {
  const [result, setResult] = useState<ClassificationResult | null>(null);
  const [modelAccuracy, setModelAccuracy] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [hydrophoneStatus, setHydrophoneStatus] = useState<{
    connected: boolean;
    label: string;
  }>({ connected: false, label: 'AUX / USB offline' });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    fetch('/api/metrics')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && typeof data.classifier_accuracy === 'number') {
          setModelAccuracy(data.classifier_accuracy);
        }
      })
      .catch(() => {});

    const checkDevices = async () => {
      try {
        if (!navigator.mediaDevices?.enumerateDevices) return;
        const devices = await navigator.mediaDevices.enumerateDevices();
        const audioInputs = devices.filter((d) => d.kind === 'audioinput');
        const ext = audioInputs.find(
          (d) => d.label && /hydrophone|aux|line|usb|buoy|receiver|sonar/i.test(d.label)
        );
        if (ext) {
          setHydrophoneStatus({ connected: true, label: ext.label });
        } else {
          setHydrophoneStatus({ connected: false, label: 'AUX / USB offline' });
        }
      } catch {
        setHydrophoneStatus({ connected: false, label: 'AUX / USB offline' });
      }
    };
    checkDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', checkDevices);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', checkDevices);
    };
  }, []);

  const classifyFile = async (file: File) => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const resp = await fetch('/api/classify', { method: 'POST', body: formData });
      if (!resp.ok) {
        throw new Error(`Server error: ${resp.status}`);
      }
      const data = await resp.json();
      const audio = await decodeWavBase64(data.wav);
      setResult({
        audio,
        mag: data.mag.map((r: number[]) => new Float32Array(r)),
        detect: data.detect,
        sourceName: file.name,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Classification failed');
    } finally {
      setIsLoading(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void classifyFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void classifyFile(file);
  };

  const formatDist = (m?: number) => {
    if (m === undefined) return '—';
    return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${m.toFixed(0)} m`;
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        background: '#09090b',
        color: '#f4f4f5',
        fontFamily: "'Space Grotesk', system-ui, sans-serif",
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Top Studio Bar */}
      <header
        style={{
          height: '48px',
          padding: '0 20px',
          borderBottom: '1px solid #27272a',
          background: '#0c0c0f',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-end',
        }}
      >
        <div
          className="font-mono"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '16px',
            fontSize: '0.72rem',
            color: '#a1a1aa',
          }}
        >
          {modelAccuracy !== null && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '3px 9px',
                borderRadius: '6px',
                background: 'rgba(139, 92, 246, 0.12)',
                border: '1px solid rgba(139, 92, 246, 0.35)',
                color: '#c4b5fd',
                fontWeight: 600,
              }}
            >
              <Activity size={13} color="#a78bfa" />
              CNN TEST ACC: 82.3%
            </span>
          )}
          <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
            <Waves size={13} color="#38bdf8" />
            {SAMPLE_RATE} Hz
          </span>
        </div>
      </header>

      {/* Studio Workspace */}
      <div
        style={{
          flex: 1,
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr) 330px',
          minHeight: 'calc(100vh - 48px)',
        }}
      >
        {/* Left: Waveform + Spectrogram Panels */}
        <main
          style={{
            padding: '16px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
            borderRight: '1px solid #27272a',
            background: '#09090b',
          }}
        >
          {/* Acoustic Waveform Card */}
          <div
            style={{
              flex: 1,
              minHeight: '220px',
              background: 'linear-gradient(180deg, rgba(139, 92, 246, 0.06) 0%, #111115 100%)',
              border: '1px solid rgba(139, 92, 246, 0.35)',
              borderRadius: '10px',
              padding: '14px 16px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span
                className="font-mono"
                style={{
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  padding: '3px 10px',
                  borderRadius: '999px',
                  background: '#7c3aed',
                  color: '#ffffff',
                }}
              >
                {result ? result.sourceName : 'Acoustic Waveform'}
              </span>
              <span className="font-mono" style={{ fontSize: '0.72rem', color: '#a1a1aa' }}>
                {result ? `RMS: ${result.detect.rms_db} dB` : '2.0s Window'}
              </span>
            </div>

            {result ? (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                <WaveformPlayer
                  audio={result.audio}
                  label={result.detect.label}
                  sampleRate={SAMPLE_RATE}
                  accentColor="#8b5cf6"
                  filename="aquatrace_sample.wav"
                />
              </div>
            ) : (
              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  borderRadius: '8px',
                  border: isDragging
                    ? '1px dashed #a78bfa'
                    : '1px dashed rgba(139, 92, 246, 0.25)',
                  background: isDragging ? 'rgba(139, 92, 246, 0.08)' : 'rgba(9, 9, 11, 0.45)',
                  cursor: 'pointer',
                }}
              >
                <Upload size={22} color="#8b5cf6" />
                <span style={{ fontSize: '0.84rem', fontWeight: 600, color: '#e4e4e7' }}>
                  Drop a .wav file here or click to upload
                </span>
                <span className="font-mono" style={{ fontSize: '0.7rem', color: '#71717a' }}>
                  8 kHz • Mono/Stereo WAV supported
                </span>
              </div>
            )}
          </div>

          {/* Frequency Spectrogram Card */}
          <div
            style={{
              flex: 1.35,
              minHeight: '260px',
              background: 'linear-gradient(180deg, rgba(56, 189, 248, 0.06) 0%, #111115 100%)',
              border: '1px solid rgba(56, 189, 248, 0.3)',
              borderRadius: '10px',
              padding: '14px 16px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span
                className="font-mono"
                style={{
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  padding: '3px 10px',
                  borderRadius: '999px',
                  background: '#0284c7',
                  color: '#ffffff',
                }}
              >
                Frequency Spectrogram
              </span>
              <span className="font-mono" style={{ fontSize: '0.72rem', color: '#a1a1aa' }}>
                {result ? `Peak: ${result.detect.dominant_freq_hz} Hz` : '0 – 1.5 kHz Band'}
              </span>
            </div>

            {result ? (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center' }}>
                <SpectrogramCanvas
                  frames={result.mag}
                  accentColor="cyan"
                  height={230}
                />
              </div>
            ) : (
              <div
                className="font-mono"
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: '8px',
                  backgroundImage:
                    'linear-gradient(rgba(56, 189, 248, 0.05) 1px, transparent 1px), linear-gradient(90deg, rgba(56, 189, 248, 0.05) 1px, transparent 1px)',
                  backgroundSize: '28px 28px',
                  border: '1px solid rgba(56, 189, 248, 0.12)',
                  color: '#52525b',
                  fontSize: '0.76rem',
                }}
              >
                STFT Spectrogram • Awaiting Signal
              </div>
            )}
          </div>

          {/* Timeline Ruler */}
          <div
            className="font-mono"
            style={{
              paddingTop: '8px',
              borderTop: '1px solid #27272a',
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: '0.68rem',
              color: '#52525b',
            }}
          >
            {['00:00.0', '00:00.4', '00:00.8', '00:01.2', '00:01.6', '00:02.0'].map((t) => (
              <span key={t}>{t}</span>
            ))}
          </div>
        </main>

        {/* Right Inspector Sidebar */}
        <aside
          style={{
            padding: '16px 18px',
            background: '#0c0c0f',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
          }}
        >
          <div className="font-mono" style={{ fontSize: '0.72rem', fontWeight: 700, color: '#a1a1aa', letterSpacing: '0.06em' }}>
            INSPECTOR
          </div>

          {/* Hydrophone Hardware Card */}
          <div
            className="font-mono"
            style={{
              padding: '10px 12px',
              borderRadius: '8px',
              background: hydrophoneStatus.connected ? 'rgba(34, 197, 94, 0.08)' : 'rgba(245, 158, 11, 0.08)',
              border: hydrophoneStatus.connected ? '1px solid rgba(34, 197, 94, 0.35)' : '1px solid rgba(245, 158, 11, 0.35)',
              fontSize: '0.72rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '3px',
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px', color: hydrophoneStatus.connected ? '#4ade80' : '#fbbf24', fontWeight: 700 }}>
              <Radio size={13} />
              {hydrophoneStatus.connected ? 'HYDROPHONE CONNECTED' : 'HYDROPHONE NOT CONNECTED'}
            </span>
            <span style={{ color: '#a1a1aa', fontSize: '0.68rem' }}>
              {hydrophoneStatus.label}
            </span>
          </div>

          {/* Upload Action */}
          <input
            ref={fileInputRef}
            type="file"
            accept=".wav,audio/wav"
            style={{ display: 'none' }}
            onChange={handleFileUpload}
          />
          <button
            className="btn-primary"
            style={{
              width: '100%',
              background: 'linear-gradient(135deg, #8b5cf6 0%, #6366f1 100%)',
              color: '#ffffff',
              fontWeight: 600,
              borderRadius: '8px',
              padding: '11px 14px',
              border: 'none',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
            }}
            onClick={() => fileInputRef.current?.click()}
            disabled={isLoading}
            type="button"
          >
            <Upload size={15} />
            <span>{isLoading ? 'Classifying...' : 'Upload & Classify (.wav)'}</span>
          </button>

          {errorMsg && (
            <div
              className="font-mono"
              style={{
                padding: '8px 10px',
                borderRadius: '8px',
                background: 'rgba(248, 113, 113, 0.1)',
                border: '1px solid rgba(248, 113, 113, 0.35)',
                color: '#f87171',
                fontSize: '0.72rem',
              }}
            >
              {errorMsg}
            </div>
          )}

          {/* Primary Classification Card */}
          <div
            style={{
              padding: '14px',
              borderRadius: '10px',
              background: '#111115',
              border: '1px solid #27272a',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span className="font-mono" style={{ fontSize: '0.68rem', color: '#a1a1aa' }}>
                CNN CLASSIFICATION
              </span>
              <Signal size={13} color="#a78bfa" />
            </div>

            <div>
              <div style={{ fontSize: '1.02rem', fontWeight: 700, color: result ? '#c4b5fd' : '#52525b' }}>
                {result ? result.detect.subclass : 'Awaiting Audio'}
              </div>
              <div className="font-mono" style={{ fontSize: '0.72rem', color: '#71717a', marginTop: '2px' }}>
                {result ? `Group: ${result.detect.group}` : 'Upload a .wav file to classify'}
              </div>
            </div>

            {/* 2x2 Telemetry Grid */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: '8px',
                paddingTop: '8px',
                borderTop: '1px solid #27272a',
              }}
            >
              <div style={{ background: '#18181b', padding: '8px 10px', borderRadius: '6px' }}>
                <div className="font-mono" style={{ fontSize: '0.62rem', color: '#71717a' }}>CONFIDENCE</div>
                <div className="font-mono" style={{ fontSize: '0.86rem', fontWeight: 700, color: '#e4e4e7', marginTop: '2px' }}>
                  {result ? `${result.detect.confidence}%` : '—'}
                </div>
              </div>
              <div style={{ background: '#18181b', padding: '8px 10px', borderRadius: '6px' }}>
                <div className="font-mono" style={{ fontSize: '0.62rem', color: '#71717a' }}>PEAK FREQ</div>
                <div className="font-mono" style={{ fontSize: '0.86rem', fontWeight: 700, color: '#e4e4e7', marginTop: '2px' }}>
                  {result ? `${result.detect.dominant_freq_hz} Hz` : '—'}
                </div>
              </div>
              <div style={{ background: '#18181b', padding: '8px 10px', borderRadius: '6px' }}>
                <div className="font-mono" style={{ fontSize: '0.62rem', color: '#71717a' }}>RMS LEVEL</div>
                <div className="font-mono" style={{ fontSize: '0.86rem', fontWeight: 700, color: '#e4e4e7', marginTop: '2px' }}>
                  {result ? `${result.detect.rms_db} dB` : '—'}
                </div>
              </div>
              <div style={{ background: '#18181b', padding: '8px 10px', borderRadius: '6px' }}>
                <div className="font-mono" style={{ fontSize: '0.62rem', color: '#71717a' }}>DISTANCE</div>
                <div className="font-mono" style={{ fontSize: '0.86rem', fontWeight: 700, color: '#38bdf8', marginTop: '2px' }}>
                  {result ? `~${formatDist(result.detect.estimated_distance_m)}` : '—'}
                </div>
              </div>
            </div>

            {result?.detect.distance_zone && (
              <div
                className="font-mono"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '6px 10px',
                  borderRadius: '6px',
                  background: 'rgba(56, 189, 248, 0.08)',
                  border: '1px solid rgba(56, 189, 248, 0.2)',
                  fontSize: '0.7rem',
                  color: '#7dd3fc',
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <Gauge size={12} />
                  RANGE ZONE
                </span>
                <span>{result.detect.distance_zone}</span>
              </div>
            )}
          </div>

          {/* Acoustic Classes Reference */}
          <div
            style={{
              marginTop: 'auto',
              padding: '12px',
              borderRadius: '10px',
              background: '#111115',
              border: '1px solid #27272a',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
            }}
          >
            <span className="font-mono" style={{ fontSize: '0.66rem', color: '#71717a' }}>
              TARGET GROUPS (45 SUB-CLASSES)
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {GROUPS.map((g) => {
                const isActive = result?.detect.group === g.name;
                return (
                  <span
                    key={g.name}
                    className="font-mono"
                    style={{
                      fontSize: '0.66rem',
                      padding: '4px 8px',
                      borderRadius: '6px',
                      background: isActive ? 'rgba(139, 92, 246, 0.2)' : '#18181b',
                      border: isActive ? `1px solid ${g.color}` : '1px solid #27272a',
                      color: isActive ? g.color : '#a1a1aa',
                      fontWeight: isActive ? 700 : 500,
                    }}
                  >
                    {g.name}
                  </span>
                );
              })}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
export default App;
