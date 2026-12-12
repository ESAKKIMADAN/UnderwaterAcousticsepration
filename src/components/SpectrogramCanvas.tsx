import React, { useEffect, useRef } from 'react';

interface SpectrogramCanvasProps {
  frames: Float32Array[];
  mask?: Float32Array[];
  accentColor?: 'cyan' | 'green' | 'amber';
  height?: number;
}

function getSonarColor(norm: number, accent: 'cyan' | 'green' | 'amber'): [number, number, number] {
  const v = Math.max(0, Math.min(1, norm));
  if (accent === 'green') {
    if (v < 0.25) return [3, Math.floor(15 + v * 120), Math.floor(25 + v * 80)];
    if (v < 0.65) return [0, Math.floor(80 + (v - 0.25) * 320), Math.floor(70 + (v - 0.25) * 180)];
    return [Math.floor((v - 0.65) * 450), 245, Math.floor(160 + (v - 0.65) * 200)];
  }
  if (accent === 'amber') {
    if (v < 0.25) return [10, 12, 24];
    if (v < 0.65) return [Math.floor(40 + (v - 0.25) * 450), Math.floor(25 + (v - 0.25) * 240), 15];
    return [255, Math.floor(160 + (v - 0.65) * 240), Math.floor(40 + (v - 0.65) * 350)];
  }
  // cyan default
  if (v < 0.25) return [4, 14, Math.floor(30 + v * 160)];
  if (v < 0.65) return [0, Math.floor(60 + (v - 0.25) * 350), Math.floor(110 + (v - 0.25) * 340)];
  return [Math.floor((v - 0.65) * 500), 235, 255];
}

export const SpectrogramCanvas: React.FC<SpectrogramCanvasProps> = ({
  frames,
  mask,
  accentColor = 'cyan',
  height = 150,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || frames.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const numFrames = frames.length;
    const numBins = frames[0].length;
    // Focus on 0 - 1500 Hz (first ~96 bins out of 257 at 8kHz/512FFT) for clear underwater detail
    const displayBins = Math.min(numBins, 100);

    canvas.width = numFrames;
    canvas.height = displayBins;

    const imgData = ctx.createImageData(numFrames, displayBins);
    const data = imgData.data;

    let maxVal = 1e-6;
    for (let t = 0; t < numFrames; t++) {
      for (let f = 0; f < displayBins; f++) {
        const m = frames[t][f] * (mask ? mask[t][f] : 1);
        const logVal = Math.log1p(m * 50);
        if (logVal > maxVal) maxVal = logVal;
      }
    }

    for (let t = 0; t < numFrames; t++) {
      for (let f = 0; f < displayBins; f++) {
        const m = frames[t][f] * (mask ? mask[t][f] : 1);
        const norm = Math.log1p(m * 50) / maxVal;
        const [r, g, b] = getSonarColor(norm, accentColor);
        const y = displayBins - 1 - f;
        const idx = (y * numFrames + t) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imgData, 0, 0);
  }, [frames, mask, accentColor]);

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: `${height}px`,
        borderRadius: '8px',
        overflow: 'hidden',
        border: '1px solid rgba(0, 217, 245, 0.2)',
        background: '#020810',
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          height: '100%',
          display: 'block',
          imageRendering: 'auto',
        }}
      />
      <div
        className="font-mono"
        style={{
          position: 'absolute',
          top: '6px',
          right: '8px',
          fontSize: '10px',
          color: 'rgba(226, 232, 240, 0.65)',
          background: 'rgba(3, 9, 18, 0.7)',
          padding: '2px 6px',
          borderRadius: '4px',
        }}
      >
        0–1.5 kHz
      </div>
    </div>
  );
};
