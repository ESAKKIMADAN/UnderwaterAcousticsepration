import React, { useEffect, useRef, useState } from 'react';
import { Download, Play, Square } from 'lucide-react';
import { encodeWav, SAMPLE_RATE } from '../audio/dsp';

interface WaveformPlayerProps {
  audio: Float32Array;
  sampleRate?: number;
  label: string;
  accentColor: string;
  filename: string;
}

export const WaveformPlayer: React.FC<WaveformPlayerProps> = ({
  audio,
  sampleRate = SAMPLE_RATE,
  label,
  accentColor,
  filename,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number>(0);
  const startTimeRef = useRef<number>(0);
  const [isPlaying, setIsPlaying] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || audio.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    const duration = audio.length / sampleRate;
    const freqData = new Uint8Array(128);
    const timeData = new Uint8Array(256);

    const renderFrame = (now: number) => {
      ctx.clearRect(0, 0, width, height);

      // Center baseline
      ctx.strokeStyle = 'rgba(0, 217, 245, 0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, height / 2);
      ctx.lineTo(width, height / 2);
      ctx.stroke();

      // Static waveform envelope
      const step = Math.max(1, Math.floor(audio.length / width));
      ctx.strokeStyle = isPlaying ? `${accentColor}55` : accentColor;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (let x = 0; x < width; x++) {
        const idx = x * step;
        let min = 1;
        let max = -1;
        for (let j = 0; j < step && idx + j < audio.length; j++) {
          const v = audio[idx + j];
          if (v < min) min = v;
          if (v > max) max = v;
        }
        const yMin = ((1 - max) * 0.5) * height;
        const yMax = ((1 - min) * 0.5) * height;
        ctx.moveTo(x, yMin);
        ctx.lineTo(x, yMax);
      }
      ctx.stroke();

      if (isPlaying && analyserRef.current) {
        analyserRef.current.getByteFrequencyData(freqData);
        analyserRef.current.getByteTimeDomainData(timeData);

        // Find dominant pitch bin and overall energy
        let maxBin = 0;
        let maxVal = 0;
        let energySum = 0;
        for (let i = 1; i < freqData.length; i++) {
          const v = freqData[i];
          energySum += v;
          if (v > maxVal) {
            maxVal = v;
            maxBin = i;
          }
        }
        const avgEnergy = energySum / (freqData.length * 255);
        const pitchFactor = 1 + (maxBin / freqData.length) * 3.5;

        const barCount = 56;
        const barW = width / barCount;

        // Tall, reactive frequency bars driven by pitch & amplitude
        for (let i = 0; i < barCount; i++) {
          const val = freqData[i % freqData.length] / 255;
          const boosted = Math.min(1, Math.pow(val, 0.75) * 1.45);
          const barH = Math.max(4, boosted * height * 0.94);
          ctx.fillStyle = `${accentColor}77`;
          ctx.fillRect(i * barW + 1, (height - barH) / 2, Math.max(2, barW - 2), barH);
        }

        // Real-time time-domain oscilloscope wave (reacts directly to sound pitch & height)
        ctx.strokeStyle = '#ffffffcc';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (let x = 0; x < width; x += 2) {
          const tIdx = Math.floor((x / width) * (timeData.length - 1));
          const sample = (timeData[tIdx] - 128) / 128;
          const y = height / 2 + sample * (height * 0.46) * (1.2 + avgEnergy * 1.5);
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();

        // Glowing pitch-modulated harmonic wave
        const t = now * 0.012 * pitchFactor;
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 2.4;
        ctx.shadowColor = accentColor;
        ctx.shadowBlur = 12;
        ctx.beginPath();
        for (let x = 0; x < width; x += 2) {
          const bin = Math.floor((x / width) * (barCount - 1));
          const localEnergy = Math.min(1, 0.25 + (freqData[bin] / 255) * 1.15);
          const y =
            height / 2 +
            Math.sin(x * 0.05 * pitchFactor + t) * (height * 0.42 * localEnergy) +
            Math.cos(x * 0.11 * pitchFactor - t * 1.6) * (height * 0.16 * localEnergy);
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.shadowBlur = 0;

        // Playhead progress line
        const elapsed = (audioCtxRef.current?.currentTime ?? 0) - startTimeRef.current;
        const progress = Math.min(1, Math.max(0, elapsed / duration));
        const px = progress * width;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, height);
        ctx.stroke();
      } else {
        // Subtle idle sonar-wave shimmer
        const t = now * 0.0025;
        ctx.strokeStyle = `${accentColor}88`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (let x = 0; x < width; x += 3) {
          const y = height / 2 + Math.sin(x * 0.045 + t) * 4;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      rafRef.current = requestAnimationFrame(renderFrame);
    };

    rafRef.current = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafRef.current);
  }, [audio, accentColor, isPlaying, sampleRate]);

  useEffect(() => {
    return () => {
      cancelAnimationFrame(rafRef.current);
      sourceRef.current?.stop();
      audioCtxRef.current?.close();
    };
  }, []);

  const togglePlay = async () => {
    if (isPlaying) {
      sourceRef.current?.stop();
      setIsPlaying(false);
      return;
    }

    const ctx = audioCtxRef.current || new AudioContext({ sampleRate });
    audioCtxRef.current = ctx;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyserRef.current = analyser;

    const buffer = ctx.createBuffer(1, audio.length, sampleRate);
    buffer.getChannelData(0).set(audio);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(analyser);
    analyser.connect(ctx.destination);
    src.onended = () => setIsPlaying(false);
    sourceRef.current = src;
    startTimeRef.current = ctx.currentTime;
    src.start();
    setIsPlaying(true);
  };

  const handleDownload = () => {
    const blob = encodeWav(audio, sampleRate);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <canvas
        ref={canvasRef}
        width={420}
        height={80}
        style={{
          width: '100%',
          height: '80px',
          background: 'rgba(2, 8, 16, 0.75)',
          borderRadius: '6px',
          border: '1px solid rgba(0, 217, 245, 0.15)',
        }}
      />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <button className="btn-icon" onClick={togglePlay} type="button">
          {isPlaying ? <Square size={14} /> : <Play size={14} />}
          <span>{isPlaying ? 'Stop' : `Play ${label}`}</span>
        </button>
        <button className="btn-icon" onClick={handleDownload} type="button" title="Download WAV">
          <Download size={14} />
          <span>WAV</span>
        </button>
      </div>
    </div>
  );
};
