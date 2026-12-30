import { getAudioCtx } from './audio';
import { clamp } from './util';

/**
 * Visual guide data for the recording screen: the original line's loudness
 * waveform and pitch contour, so players can copy the shape of the line.
 */

export type LineGuideData = {
  peaks: Float32Array; // 0..1 loudness per bucket across the line
  pitch: Float32Array; // Hz per bucket (0 = no clear pitch)
  pitchMin: number;
  pitchMax: number;
  hasPitch: boolean;
};

export const GUIDE_BUCKETS = 96;
const PITCH_FLOOR = 65;
const PITCH_CEIL = 800;
const PITCH_MIN_VOICED = 0.42;

const bufferCache = new Map<string, Promise<AudioBuffer | null>>();

/** Fetch and decode the audio track of a clip video. Cached; resolves to null if it cannot be decoded. */
export function loadClipAudio(url: string | undefined): Promise<AudioBuffer | null> {
  if (!url) return Promise.resolve(null);
  let pending = bufferCache.get(url);
  if (!pending) {
    pending = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const data = await res.arrayBuffer();
        return await getAudioCtx().decodeAudioData(data);
      } catch {
        return null;
      }
    })();
    bufferCache.set(url, pending);
    void pending.then((buf) => {
      if (!buf) bufferCache.delete(url);
    });
  }
  return pending;
}

/** Estimate the fundamental frequency (Hz) of a mono window. Returns 0 if the window is quiet or unpitched. */
export function estimatePitch(samples: ArrayLike<number>, sampleRate: number): number {
  const n = samples.length;
  let energy = 0;
  for (let i = 0; i < n; i++) energy += samples[i] * samples[i];
  const rms = Math.sqrt(energy / Math.max(1, n));
  if (rms < 0.012) return 0;

  const step = sampleRate > 32000 ? 2 : 1;
  const sr = sampleRate / step;
  const len = Math.floor(n / step);
  const minLag = Math.max(2, Math.floor(sr / PITCH_CEIL));
  const maxLag = Math.min(len - 2, Math.floor(sr / PITCH_FLOOR));
  if (maxLag <= minLag + 2) return 0;

  let best = 0;
  let bestLag = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    let e1 = 0;
    let e2 = 0;
    for (let i = 0; i + lag < len; i++) {
      const a = samples[i * step];
      const b = samples[(i + lag) * step];
      corr += a * b;
      e1 += a * a;
      e2 += b * b;
    }
    const norm = corr / Math.sqrt(e1 * e2 + 1e-12);
    if (norm > best) {
      best = norm;
      bestLag = lag;
    }
  }
  if (best < PITCH_MIN_VOICED || !bestLag) return 0;
  const hz = sr / bestLag;
  return hz >= PITCH_FLOOR && hz <= PITCH_CEIL ? hz : 0;
}

function readMono(buffer: AudioBuffer, start: number, length: number, out: Float32Array) {
  const sr = buffer.sampleRate;
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const n = buffer.length;
  for (let i = 0; i < length; i++) {
    const idx = start + i;
    if (idx < 0 || idx >= n) {
      out[i] = 0;
      continue;
    }
    out[i] = ch1 ? (ch0[idx] + ch1[idx]) * 0.5 : ch0[idx];
  }
}

/** Analyse one line: loudness peaks + pitch contour across [start, end]. */
export function analyzeLine(buffer: AudioBuffer, start: number, end: number): LineGuideData {
  const sr = buffer.sampleRate;
  const dur = Math.max(0.2, end - start);
  const N = GUIDE_BUCKETS;
  const peaks = new Float32Array(N);
  const pitch = new Float32Array(N);
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const total = buffer.length;
  let maxPeak = 0;

  for (let b = 0; b < N; b++) {
    const t0 = start + (b / N) * dur;
    const t1 = start + ((b + 1) / N) * dur;
    const i0 = clamp(Math.floor(t0 * sr), 0, total);
    const i1 = clamp(Math.ceil(t1 * sr), 0, total);
    let peak = 0;
    for (let i = i0; i < i1; i++) {
      const v = Math.abs((ch0[i] || 0) + (ch1?.[i] || 0)) * (ch1 ? 0.5 : 1);
      if (v > peak) peak = v;
    }
    peaks[b] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }
  const norm = maxPeak > 1e-5 ? 1 / maxPeak : 0;
  for (let b = 0; b < N; b++) peaks[b] *= norm;

  const winLen = 2048;
  const win = new Float32Array(winLen);
  let pMin = Infinity;
  let pMax = -Infinity;
  for (let b = 0; b < N; b++) {
    const center = Math.floor((start + ((b + 0.5) / N) * dur) * sr);
    readMono(buffer, center - winLen / 2, winLen, win);
    const hz = estimatePitch(win, sr);
    pitch[b] = hz;
    if (hz > 0) {
      if (hz < pMin) pMin = hz;
      if (hz > pMax) pMax = hz;
    }
  }
  const hasPitch = Number.isFinite(pMin) && Number.isFinite(pMax);
  if (!hasPitch) {
    pMin = 110;
    pMax = 330;
  } else {
    const pad = Math.max(12, (pMax - pMin) * 0.18);
    pMin = Math.max(PITCH_FLOOR, pMin - pad);
    pMax = Math.min(PITCH_CEIL, pMax + pad);
    if (pMax - pMin < 40) {
      pMin = Math.max(PITCH_FLOOR, pMin - 20);
      pMax = Math.min(PITCH_CEIL, pMax + 20);
    }
  }
  return { peaks, pitch, pitchMin: pMin, pitchMax: pMax, hasPitch };
}
