import { useEffect, useRef, type MutableRefObject } from 'react';
import type { LineGuideData } from '../lib/guide';
import { analyzeWaveform, GUIDE_BUCKETS, loadClipAudio } from '../lib/guide';
import { clamp, cls } from '../lib/util';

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
  /** Saved take for this line; drawn as "Your take" over the original while idle. */
  takeUrl?: string | null;
  /** Mic offset in milliseconds, shown as the recording timing readout. */
  micOffsetMs?: number;
  /** Nudge the recording timing offset by a number of milliseconds (arrow buttons). */
  onNudgeOffset?: (deltaMs: number) => void;
  nudgeDisabled?: boolean;
  /** Changes when the active line changes; clears the live take trace. */
  lineKey?: string;
};

const W = 800;
const H = 150;
const PAD_X = 12;
const PLOT_TOP = 26;
const PLOT_BOTTOM = 142;
const PLOT_MID = (PLOT_TOP + PLOT_BOTTOM) / 2;
const PLOT_HALF = (PLOT_BOTTOM - PLOT_TOP) / 2 - 6;
const WINDOW_PAD = 1; // seconds shown before the line start and after the line end

const ORIGINAL = '#ff3fa8';
const ORIGINAL_FILL = 'rgba(255,63,168,0.40)';
const TAKE = '#6fe4ec';
const TAKE_FILL = 'rgba(63,216,224,0.34)';

type LiveFrame = { t: number; peak: number };

/** Scale the live microphone frames into GUIDE_BUCKETS buckets, relative to their own peak. */
function framesToPeaks(frames: LiveFrame[], dur: number): Float32Array | null {
  if (!frames.length) return null;
  const N = GUIDE_BUCKETS;
  const buckets = new Float32Array(N);
  let max = 0;
  for (const f of frames) {
    const bi = Math.min(N - 1, Math.max(0, Math.floor((f.t / dur) * N)));
    if (f.peak > buckets[bi]) buckets[bi] = f.peak;
  }
  for (let i = 0; i < N; i++) if (buckets[i] > max) max = buckets[i];
  if (max <= 1e-4) return null;
  for (let i = 0; i < N; i++) buckets[i] = clamp(buckets[i] / max, 0, 1);
  return buckets;
}

function formatClock(sec: number): string {
  const s = Math.max(0, sec);
  const whole = Math.floor(s);
  const tenth = Math.floor((s - whole) * 10);
  const mm = String(Math.floor(whole / 60)).padStart(2, '0');
  const ss = String(whole % 60).padStart(2, '0');
  return `${mm}:${ss}.${tenth}`;
}

/**
 * Choicer Voicer Studio-style overlap waveform: the original line in magenta
 * and your voice (live or saved take) in teal on the same timeline, each
 * scaled to its own peak. Both stay silent; copy the timing and shape.
 */
export function LineGuide({
  guide,
  loading,
  failed,
  analyser,
  phase,
  progressRef,
  lineDuration,
  takeUrl,
  micOffsetMs = 0,
  onNudgeOffset,
  nudgeDisabled,
  lineKey,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef({ guide, loading, failed, analyser, phase, lineDuration });
  propsRef.current = { guide, loading, failed, analyser, phase, lineDuration };

  const liveRef = useRef<LiveFrame[]>([]);
  const decodedRef = useRef<Float32Array | null>(null);
  const phaseSeenRef = useRef<GuidePhase>('idle');
  const waveBufRef = useRef<Float32Array<ArrayBuffer> | null>(null);
  const meterRef = useRef(0);
  const timeRef = useRef<HTMLSpanElement | null>(null);
  const meterFillRef = useRef<HTMLElement | null>(null);

  // Another line was selected: drop the previous line's live and saved take traces.
  useEffect(() => {
    liveRef.current = [];
    decodedRef.current = null;
  }, [lineKey]);

  // Decode the saved take for this line so it draws over the original.
  useEffect(() => {
    let alive = true;
    if (!takeUrl) {
      decodedRef.current = null;
      return;
    }
    void (async () => {
      const buffer = await loadClipAudio(takeUrl);
      if (!alive) return;
      if (!buffer) {
        decodedRef.current = null;
        return;
      }
      try {
        decodedRef.current = analyzeWaveform(buffer, 0, buffer.duration);
      } catch {
        decodedRef.current = null;
      }
    })();
    return () => {
      alive = false;
    };
  }, [takeUrl]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const p = propsRef.current;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      // A new take starts: clear the live trace.
      if (p.phase !== phaseSeenRef.current) {
        if (p.phase === 'leadin') liveRef.current = [];
        phaseSeenRef.current = p.phase;
      }
      const recording = p.phase === 'recording';
      const leadin = p.phase === 'leadin';
      const progress = progressRef.current;
      const dur = Math.max(0.2, p.lineDuration);
      const windowDur = dur + 2 * WINDOW_PAD;
      const span = W - PAD_X * 2;
      const xOf = (t: number) => PAD_X + ((t + WINDOW_PAD) / windowDur) * span;
      const x0 = xOf(0);
      const x1 = xOf(dur);

      // ---------------------------------------------------- read microphone
      let peak = 0;
      let rms = 0;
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
      }
      const meter = p.analyser ? clamp((20 * Math.log10(Math.max(rms, 1e-6)) + 60) / 60, 0, 1) : 0;
      meterRef.current = meter > meterRef.current ? meter : meterRef.current * 0.9;

      if (recording && progress >= 0 && progress <= dur && peak > 0) {
        const frames = liveRef.current;
        const t = Math.min(dur, progress);
        if (!frames.length || t - frames[frames.length - 1].t > 0.012) {
          frames.push({ t, peak });
          if (frames.length > 4000) frames.splice(0, frames.length - 4000);
        }
      }

      // ---------------------------------------------------- plot box
      ctx.fillStyle = '#05080b';
      roundRect(ctx, 0.5, 0.5, W - 1, H - 1, 9);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // faint grid
      ctx.strokeStyle = 'rgba(255,255,255,0.035)';
      ctx.beginPath();
      for (let t = -WINDOW_PAD; t <= dur + WINDOW_PAD + 1e-6; t += 0.5) {
        const x = Math.round(xOf(t)) + 0.5;
        ctx.moveTo(x, PLOT_TOP);
        ctx.lineTo(x, PLOT_BOTTOM);
      }
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.beginPath();
      for (const y of [PLOT_TOP, PLOT_MID, PLOT_BOTTOM]) {
        ctx.moveTo(PAD_X, Math.round(y) + 0.5);
        ctx.lineTo(W - PAD_X, Math.round(y) + 0.5);
      }
      ctx.stroke();

      // the line window: faint magenta bed with dashed start and end guides
      ctx.fillStyle = 'rgba(255,63,168,0.05)';
      ctx.fillRect(x0, PLOT_TOP, x1 - x0, PLOT_BOTTOM - PLOT_TOP);
      ctx.save();
      ctx.strokeStyle = 'rgba(255,90,180,0.52)';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x0) + 0.5, PLOT_TOP);
      ctx.lineTo(Math.round(x0) + 0.5, PLOT_BOTTOM);
      ctx.moveTo(Math.round(x1) + 0.5, PLOT_TOP);
      ctx.lineTo(Math.round(x1) + 0.5, PLOT_BOTTOM);
      ctx.stroke();
      ctx.restore();

      // axis labels: -1.0  0.0  line end  +1.0
      ctx.font = '700 10px ui-monospace, Menlo, Consolas, monospace';
      ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.textAlign = 'left';
      ctx.fillText('-1.0', PAD_X + 2, 8);
      ctx.textAlign = 'right';
      ctx.fillText('+1.0', W - PAD_X - 2, 8);
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(255,255,255,0.78)';
      ctx.fillText('0.0', x0, 8);
      ctx.fillText(dur.toFixed(1), x1, 8);

      const g = p.guide;
      if (!g) {
        ctx.fillStyle = 'rgba(120,200,212,0.82)';
        ctx.font = '700 12px ui-monospace, Menlo, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const title = p.failed ? 'NO SIGNAL — COULD NOT READ ORIGINAL AUDIO' : p.loading ? 'LOADING ORIGINAL WAVEFORM…' : 'WAITING FOR THE LINE…';
        ctx.fillText(title, W / 2, PLOT_MID - 6);
        if (p.failed) {
          ctx.fillStyle = 'rgba(255,255,255,0.42)';
          ctx.font = '600 10px ui-monospace, Menlo, Consolas, monospace';
          ctx.fillText('YOU CAN STILL RECORD', W / 2, PLOT_MID + 14);
        }
        updateReadouts(timeRef.current, meterFillRef.current, recording || leadin ? clamp(progress, 0, dur) : 0, meterRef.current, p.analyser != null);
        drawPlayhead(ctx, leadin, recording, progress, dur, xOf);
        return;
      }

      // ---------------------------------------------------- original waveform (magenta)
      drawWave(ctx, g.peaks, x0, x1, ORIGINAL_FILL, ORIGINAL, 'rgba(255,63,168,0.55)');

      // ---------------------------------------------------- your take (teal)
      let takePeaks: Float32Array | null = null;
      if (recording) {
        takePeaks = framesToPeaks(liveRef.current, dur);
      } else if (decodedRef.current) {
        takePeaks = decodedRef.current;
      } else if (liveRef.current.length) {
        takePeaks = framesToPeaks(liveRef.current, dur);
      }
      if (takePeaks) drawWave(ctx, takePeaks, x0, x1, TAKE_FILL, TAKE, 'rgba(63,216,224,0.55)');

      updateReadouts(timeRef.current, meterFillRef.current, recording || leadin ? clamp(progress, 0, dur) : 0, meterRef.current, p.analyser != null);
      drawPlayhead(ctx, leadin, recording, progress, dur, xOf);
      void now;
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [progressRef]);

  const windowSec = (Math.max(0.2, lineDuration) + 2 * WINDOW_PAD).toFixed(1);
  const offsetText = micOffsetMs === 0 ? '0 ms' : `${micOffsetMs > 0 ? '+' : ''}${micOffsetMs} ms`;

  return (
    <div className="cv-wave">
      <div className="cv-wave-head">
        <span className="cv-wave-title">Overlap waveform</span>
        <span className="cv-legend is-original">
          <i className="cv-swatch" aria-hidden="true" />
          Original
        </span>
        <span className="cv-legend is-take">
          <i className="cv-swatch" aria-hidden="true" />
          Your take
        </span>
        <span className="cv-wave-window">
          <b>{windowSec}s</b> window
        </span>
      </div>
      <div className="line-guide">
        <canvas
          ref={canvasRef}
          className="line-guide-canvas"
          role="img"
          aria-label={`Overlap waveform: original line and your take over a ${windowSec} second window, with a microphone level meter`}
        />
      </div>
      <div className="cv-wave-foot">
        <span className="cv-wave-live">
          <i className={cls('cv-led', phase === 'recording' && 'is-live', phase === 'leadin' && 'is-leadin')} aria-hidden="true" />
          <span ref={timeRef} className="cv-wave-time">
            00:00.0
          </span>
        </span>
        <span className="cv-wave-meter" aria-hidden="true">
          <i ref={meterFillRef} />
        </span>
        <span className="cv-wave-offset">
          <span>Recording timing</span>
          {onNudgeOffset && (
            <button
              type="button"
              className="cv-nudge"
              onClick={() => onNudgeOffset(-25)}
              disabled={nudgeDisabled || micOffsetMs <= -300}
              aria-label="Move recording timing 25 milliseconds earlier"
              title="Earlier by 25 ms"
            >
              ◀
            </button>
          )}
          <b>{offsetText}</b>
          {onNudgeOffset && (
            <button
              type="button"
              className="cv-nudge"
              onClick={() => onNudgeOffset(25)}
              disabled={nudgeDisabled || micOffsetMs >= 300}
              aria-label="Move recording timing 25 milliseconds later"
              title="Later by 25 ms"
            >
              ▶
            </button>
          )}
        </span>
      </div>
    </div>
  );
}

function updateReadouts(
  timeEl: HTMLSpanElement | null,
  meterEl: HTMLElement | null,
  seconds: number,
  meter: number,
  live: boolean,
) {
  if (timeEl) timeEl.textContent = formatClock(seconds);
  if (meterEl) meterEl.style.width = live ? `${Math.round(clamp(meter, 0, 1) * 100)}%` : '0%';
}

function drawWave(
  ctx: CanvasRenderingContext2D,
  peaks: Float32Array,
  x0: number,
  x1: number,
  fill: string,
  stroke: string,
  glow: string,
) {
  const N = peaks.length;
  if (!N || x1 <= x0) return;
  const span = x1 - x0;
  const top: [number, number][] = [];
  for (let b = 0; b < N; b++) {
    const v = clamp(peaks[b], 0, 1);
    top.push([x0 + ((b + 0.5) / N) * span, v * PLOT_HALF]);
  }
  ctx.save();
  ctx.shadowColor = glow;
  ctx.shadowBlur = 7;
  ctx.beginPath();
  ctx.moveTo(x0, PLOT_MID - top[0][1]);
  for (const [x, h] of top) ctx.lineTo(x, PLOT_MID - h);
  ctx.lineTo(x1, PLOT_MID - top[N - 1][1]);
  ctx.lineTo(x1, PLOT_MID + top[N - 1][1]);
  for (let i = N - 1; i >= 0; i--) ctx.lineTo(top[i][0], PLOT_MID + top[i][1]);
  ctx.lineTo(x0, PLOT_MID + top[0][1]);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.4;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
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

function drawPlayhead(
  ctx: CanvasRenderingContext2D,
  leadin: boolean,
  recording: boolean,
  progress: number,
  dur: number,
  xOf: (t: number) => number,
) {
  if (!leadin && !recording) return;
  let x = xOf(0);
  let color = '#ffb23f';
  if (recording && progress >= 0) {
    x = xOf(clamp(progress, 0, dur));
    color = '#ffffff';
  }
  ctx.save();
  ctx.strokeStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 6;
  ctx.globalAlpha = 0.85;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(x, PLOT_TOP - 2);
  ctx.lineTo(x, PLOT_BOTTOM + 2);
  ctx.stroke();
  ctx.restore();
}
