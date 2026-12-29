import { useEffect, useRef, type MutableRefObject } from 'react';
import type { LineGuideData } from '../lib/guide';
import { estimatePitch, GUIDE_BUCKETS } from '../lib/guide';
import { clamp } from '../lib/util';

export type GuidePhase = 'idle' | 'listen' | 'leadin' | 'recording' | 'saving';

type Props = {
  guide: LineGuideData | null;
  loading?: boolean;
  failed?: boolean;
  analyser: AnalyserNode | null;
  phase: GuidePhase;
  /** Seconds relative to the line start: negative during lead-in, 0..lineDur while recording. */
  progressRef: MutableRefObject<number>;
  lineDuration: number;
  compact?: boolean;
};

const W = 800;
const H = 210;
const PAD_X = 14;
const BAND_RIGHT = 768;
const WAVE_TOP = 18;
const WAVE_BOTTOM = 104;
const WAVE_MID = (WAVE_TOP + WAVE_BOTTOM) / 2;
const WAVE_HALF = (WAVE_BOTTOM - WAVE_TOP) / 2;
const PITCH_TOP = 132;
const PITCH_BOTTOM = 198;
const METER_X = 780;
const METER_W = 14;
const BAND_W = BAND_RIGHT - PAD_X;

const PINK = '#ff4fe0';
const PINK_DEEP = '#e11d48';
const CYAN = '#35d4f0';
const YELLOW = '#ffd23f';

type LiveFrame = { t: number; peak: number; pitch: number };

function pitchToY(hz: number, min: number, max: number): number {
  const lo = Math.log(min);
  const hi = Math.log(max);
  const f = clamp((Math.log(hz) - lo) / Math.max(0.0001, hi - lo), 0, 1);
  return PITCH_BOTTOM - f * (PITCH_BOTTOM - PITCH_TOP);
}

/**
 * Waveform + pitch guide for one line (like the reference shape in dubbing
 * games): the original line stays silent; draw your voice over its shape.
 * Also shows a live microphone level meter.
 */
export function LineGuide({ guide, loading, failed, analyser, phase, progressRef, lineDuration, compact }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef({ guide, loading, failed, analyser, phase, lineDuration });
  propsRef.current = { guide, loading, failed, analyser, phase, lineDuration };

  const liveRef = useRef<LiveFrame[]>([]);
  const phaseSeenRef = useRef<GuidePhase>('idle');
  const rollPeakRef = useRef(0.08);
  const waveBufRef = useRef<Float32Array<ArrayBuffer> | null>(null);
  const meterRef = useRef(0);
  const lastPitchMsRef = useRef(0);
  const livePitchRef = useRef(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // The board and grid follow the active theme; the waveform colours do not.
    const theme = { key: '', board: '#0d0f13', line: 'rgba(255,255,255,0.07)', soft: 'rgba(255,255,255,0.4)', text: 'rgba(255,255,255,0.55)' };
    let raf = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const p = propsRef.current;
      const themeKey = document.documentElement.dataset.theme || 'night';
      if (theme.key !== themeKey) {
        const cs = getComputedStyle(document.documentElement);
        const pick = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
        theme.key = themeKey;
        theme.board = pick('--frame', '#0d0f13');
        theme.line = pick('--line', 'rgba(255,255,255,0.07)');
        theme.soft = pick('--muted', 'rgba(255,255,255,0.4)');
        theme.text = pick('--ink-2', 'rgba(255,255,255,0.55)');
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      // A new take starts: clear live history and the loudness scale.
      if (p.phase !== phaseSeenRef.current) {
        if (p.phase === 'leadin') {
          liveRef.current = [];
          rollPeakRef.current = 0.08;
        }
        phaseSeenRef.current = p.phase;
      }
      const recording = p.phase === 'recording';
      const leadin = p.phase === 'leadin';
      const progress = progressRef.current;
      const dur = Math.max(0.2, p.lineDuration);

      // ---------------------------------------------------- read microphone
      let peak = 0;
      let rms = 0;
      let pitchHz = 0;
      if (p.analyser) {
        const size = p.analyser.fftSize;
        if (!waveBufRef.current || waveBufRef.current.length !== size) waveBufRef.current = new Float32Array(size);
        const buf = waveBufRef.current;
        p.analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < size; i++) {
          const v = buf[i];
          const a = Math.abs(v);
          if (a > peak) peak = a;
          sum += v * v;
        }
        rms = Math.sqrt(sum / size);
        // Pitch is heavier to compute: about 12 times per second is plenty.
        if (now - lastPitchMsRef.current > 80) {
          lastPitchMsRef.current = now;
          livePitchRef.current = estimatePitch(buf, p.analyser.context.sampleRate);
        }
        pitchHz = livePitchRef.current;
        rollPeakRef.current = Math.max(peak, rollPeakRef.current * 0.995, 0.03);
      }
      const meter = p.analyser ? clamp((20 * Math.log10(Math.max(rms, 1e-6)) + 60) / 60, 0, 1) : 0;
      meterRef.current = meter > meterRef.current ? meter : meterRef.current * 0.9;

      if (recording && progress >= 0 && progress <= dur && peak > 0) {
        const frames = liveRef.current;
        const t = Math.min(dur, progress);
        if (!frames.length || t - frames[frames.length - 1].t > 0.012) {
          frames.push({ t, peak, pitch: pitchHz });
          if (frames.length > 4000) frames.splice(0, frames.length - 4000);
        }
      }

      // ---------------------------------------------------- background frame
      ctx.fillStyle = theme.board;
      roundRect(ctx, 0.5, 0.5, W - 1, H - 1, 14);
      ctx.fill();
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 1;
      ctx.stroke();
      // faint center line + band dividers
      ctx.strokeStyle = theme.line;
      ctx.beginPath();
      ctx.moveTo(PAD_X, WAVE_MID);
      ctx.lineTo(BAND_RIGHT, WAVE_MID);
      ctx.moveTo(PAD_X, PITCH_TOP - 8);
      ctx.lineTo(BAND_RIGHT, PITCH_TOP - 8);
      ctx.stroke();

      // ---------------------------------------------------- labels
      ctx.font = '700 10px Inter, system-ui, sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(255,155,234,0.85)';
      ctx.textAlign = 'left';
      ctx.fillText('ORIGINAL', PAD_X, 4);
      ctx.fillStyle = theme.soft;
      ctx.fillText('COPY THIS SHAPE', PAD_X + 62, 4);
      ctx.fillStyle = 'rgba(53,212,240,0.9)';
      ctx.textAlign = 'center';
      ctx.fillText('MIC', METER_X + METER_W / 2, 3);

      const g = p.guide;
      if (!g) {
        ctx.fillStyle = theme.text;
        ctx.font = '600 13px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          p.failed ? 'Could not read the original audio — you can still record.' : p.loading ? 'Loading the original waveform…' : 'Waiting for the line…',
          W / 2,
          H / 2,
        );
        drawMeter(ctx, meterRef.current, p.analyser != null, theme.line);
        drawPlayhead(ctx, leadin, recording, progress, dur);
        return;
      }

      // ---------------------------------------------------- original waveform
      const barW = Math.max(2, (BAND_W / GUIDE_BUCKETS) * 0.56);
      const radii = Math.min(4, barW / 2);
      ctx.save();
      ctx.lineCap = 'round';
      for (let b = 0; b < GUIDE_BUCKETS; b++) {
        const h = Math.max(0, g.peaks[b]) * WAVE_HALF;
        if (h < 0.8) continue;
        const x = PAD_X + ((b + 0.5) / GUIDE_BUCKETS) * BAND_W;
        // red drop shadow like the reference picture
        ctx.fillStyle = 'rgba(225,29,72,0.55)';
        roundRect(ctx, x - barW / 2, WAVE_MID - h + 4, barW, h * 2, radii);
        ctx.fill();
        ctx.fillStyle = PINK;
        roundRect(ctx, x - barW / 2, WAVE_MID - h, barW, h * 2, radii);
        ctx.fill();
      }
      ctx.restore();

      // ---------------------------------------------------- original pitch line
      ctx.save();
      ctx.strokeStyle = '#ffb86b';
      ctx.lineWidth = 2.5;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      const bw = BAND_W / GUIDE_BUCKETS;
      let penDown = false;
      ctx.beginPath();
      for (let b = 0; b < GUIDE_BUCKETS; b++) {
        const hz = g.pitch[b];
        if (hz <= 0) {
          penDown = false;
          continue;
        }
        const x = PAD_X + (b + 0.5) * bw;
        const y = pitchToY(hz, g.pitchMin, g.pitchMax);
        if (!penDown) {
          ctx.moveTo(x, y);
          penDown = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
      if (!g.hasPitch) {
        ctx.fillStyle = theme.soft;
        ctx.font = '600 10px Inter, system-ui, sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'top';
        ctx.fillText('no clear pitch in this line', BAND_RIGHT, PITCH_TOP - 9);
      }

      // ---------------------------------------------------- live voice
      const live = liveRef.current;
      if (recording || live.length) {
        // live loudness bars over the reference waveform
        const livePeaks = new Float32Array(GUIDE_BUCKETS);
        const livePitch = new Float32Array(GUIDE_BUCKETS);
        let livePitchDrawn = false;
        const scale = Math.max(rollPeakRef.current, 0.03);
        for (const f of live) {
          const bi = Math.min(GUIDE_BUCKETS - 1, Math.max(0, Math.floor((f.t / dur) * GUIDE_BUCKETS)));
          const v = clamp(f.peak / scale, 0, 1.15);
          if (v > livePeaks[bi]) livePeaks[bi] = v;
          if (f.pitch > 0) {
            livePitch[bi] = f.pitch;
            livePitchDrawn = true;
          }
        }
        ctx.save();
        ctx.shadowColor = 'rgba(53,212,240,0.55)';
        ctx.shadowBlur = 8;
        ctx.fillStyle = CYAN;
        for (let b = 0; b < GUIDE_BUCKETS; b++) {
          const h = livePeaks[b] * WAVE_HALF;
          if (h < 0.8) continue;
          const x = PAD_X + ((b + 0.5) / GUIDE_BUCKETS) * BAND_W;
          roundRect(ctx, x - barW * 0.3, WAVE_MID - h, barW * 0.6, h * 2, Math.min(3, barW * 0.3));
          ctx.fill();
        }
        ctx.restore();
        if (livePitchDrawn) {
          ctx.save();
          ctx.strokeStyle = CYAN;
          ctx.lineWidth = 2.5;
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';
          ctx.beginPath();
          let down = false;
          for (let b = 0; b < GUIDE_BUCKETS; b++) {
            const hz = livePitch[b];
            if (hz <= 0) {
              down = false;
              continue;
            }
            const x = PAD_X + (b + 0.5) * bw;
            const y = pitchToY(hz, g.pitchMin, g.pitchMax);
            if (!down) {
              ctx.moveTo(x, y);
              down = true;
            } else ctx.lineTo(x, y);
          }
          ctx.stroke();
          ctx.restore();
        }
      } else if (!recording && p.analyser && waveBufRef.current && !leadin) {
        // Idle: a small live oscilloscope line so you can see the mic hears you.
        const buf = waveBufRef.current;
        const n = buf.length;
        ctx.save();
        ctx.strokeStyle = 'rgba(53,212,240,0.55)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        const points = 140;
        for (let i = 0; i < points; i++) {
          const idx = Math.floor((i / points) * n);
          const x = PAD_X + (i / (points - 1)) * BAND_W;
          const y = WAVE_MID + clamp(buf[idx] * 2.2, -1, 1) * (WAVE_HALF * 0.55);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
        if (pitchHz > 0) {
          const x = BAND_RIGHT - 8;
          const y = pitchToY(pitchHz, g.pitchMin, g.pitchMax);
          ctx.fillStyle = CYAN;
          ctx.beginPath();
          ctx.arc(x, y, 4.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      drawMeter(ctx, meterRef.current, p.analyser != null, theme.line);
      drawPlayhead(ctx, leadin, recording, progress, dur);

      if (p.phase === 'idle' && !compact) {
        ctx.fillStyle = theme.soft;
        ctx.font = '600 10px Inter, system-ui, sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText('Hit 🎧 Listen & record to hear the original, then copy its shape.', BAND_RIGHT, PITCH_BOTTOM + 8);
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [progressRef, compact]);

  return (
    <div className="line-guide">
      <canvas ref={canvasRef} className="line-guide-canvas" role="img" aria-label="Original line waveform and pitch guide with live microphone waveform and level meter" />
    </div>
  );
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function drawMeter(ctx: CanvasRenderingContext2D, level: number, live: boolean, track: string) {
  ctx.fillStyle = track;
  roundRect(ctx, METER_X, WAVE_TOP, METER_W, PITCH_BOTTOM - WAVE_TOP, 7);
  ctx.fill();
  if (!live) return;
  const h = Math.max(0, Math.min(1, level)) * (PITCH_BOTTOM - WAVE_TOP - 2);
  if (h < 1) return;
  const grad = ctx.createLinearGradient(0, PITCH_BOTTOM, 0, WAVE_TOP);
  grad.addColorStop(0, '#4ade80');
  grad.addColorStop(0.62, '#4ade80');
  grad.addColorStop(0.82, YELLOW);
  grad.addColorStop(1, '#ff4d5a');
  ctx.fillStyle = grad;
  roundRect(ctx, METER_X + 1, PITCH_BOTTOM - h, METER_W - 2, h, 6);
  ctx.fill();
}

function drawPlayhead(ctx: CanvasRenderingContext2D, leadin: boolean, recording: boolean, progress: number, dur: number) {
  if (!leadin && !recording) return;
  ctx.save();
  let x = PAD_X;
  let color = YELLOW;
  if (recording && progress >= 0) {
    x = PAD_X + clamp(progress / dur, 0, 1) * BAND_W;
    color = '#ffffff';
  }
  ctx.strokeStyle = color;
  ctx.globalAlpha = 0.85;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x, 10);
  ctx.lineTo(x, PITCH_BOTTOM + 6);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, 8, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
