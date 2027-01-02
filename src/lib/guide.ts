import { getAudioCtx } from './audio';
import { clamp } from './util';

/**
 * Waveform guide data for the recording screen: the original line's loudness
 * peaks, drawn as the reference "Original" trace in the overlap waveform.
 */

export type LineGuideData = {
  peaks: Float32Array; // 0..1 loudness per bucket across the line, scaled to its own peak
};

export const GUIDE_BUCKETS = 96;

const bufferCache = new Map<string, Promise<AudioBuffer | null>>();

/** Fetch and decode the audio track of a clip video (or a take URL). Cached; resolves to null if it cannot be decoded. */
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

/** Peak loudness per bucket across [start, end], scaled to its own peak (0..1). */
export function analyzeWaveform(buffer: AudioBuffer, start: number, end: number): Float32Array {
  const sr = buffer.sampleRate;
  const dur = Math.max(0.2, end - start);
  const N = GUIDE_BUCKETS;
  const peaks = new Float32Array(N);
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
  return peaks;
}

/** Analyse one line: loudness peaks across [start, end]. */
export function analyzeLine(buffer: AudioBuffer, start: number, end: number): LineGuideData {
  return { peaks: analyzeWaveform(buffer, start, end) };
}
