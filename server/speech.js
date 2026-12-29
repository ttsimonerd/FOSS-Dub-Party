import { spawn } from 'node:child_process';
import fs from 'node:fs';

/**
 * Talk-part detection (no AI, no models).
 *
 * ffmpeg turns the video's audio into 16 kHz mono samples. We keep the
 * speech band (about 250–3400 Hz) with two simple filters, measure loudness
 * every 20 ms, and find loud parts between quiet gaps with a threshold that
 * adapts to the clip's own floor and peak. This finds when people talk; it
 * does not know who speaks or the words.
 */

export const MAX_SEGMENTS = 40;

const SAMPLE_RATE = 16000;
const FRAME_MS = 20;
const FRAME_SAMPLES = (SAMPLE_RATE * FRAME_MS) / 1000;
const MIN_SEGMENT = 0.4;
const MIN_GAP = 0.32;
const MAX_SEGMENT = 8;
const PAD_START = 0.08;
const PAD_END = 0.14;
const MAX_AUDIO_SECONDS = 155;

/** Simple second-order filter (RBJ cookbook). */
export function makeBiquad(type, freq, q, sr) {
  const w0 = (2 * Math.PI * freq) / sr;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  let b0;
  let b1;
  let b2;
  if (type === 'highpass') {
    b0 = (1 + cos) / 2;
    b1 = -(1 + cos);
    b2 = (1 + cos) / 2;
  } else {
    b0 = (1 - cos) / 2;
    b1 = 1 - cos;
    b2 = (1 - cos) / 2;
  }
  const a0 = 1 + alpha;
  const na1 = (-2 * cos) / a0;
  const na2 = (1 - alpha) / a0;
  b0 /= a0;
  b1 /= a0;
  b2 /= a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  return {
    step(x) {
      const y = b0 * x + b1 * x1 + b2 * x2 - na1 * y1 - na2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      return y;
    },
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round05(n) {
  return Math.round(n * 20) / 20;
}

function percentile(sorted, p) {
  if (!sorted.length) return -120;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[i];
}

function mergeTooMany(segments, max) {
  const out = segments.map((s) => ({ ...s }));
  while (out.length > max) {
    let bestIdx = 0;
    let bestGap = Infinity;
    for (let i = 0; i < out.length - 1; i++) {
      const gap = out[i + 1].start - out[i].end;
      if (gap < bestGap) {
        bestGap = gap;
        bestIdx = i;
      }
    }
    out[bestIdx] = { start: out[bestIdx].start, end: out[bestIdx + 1].end };
    out.splice(bestIdx + 1, 1);
  }
  return out;
}

function splitLong(segments, dbs, frameMs) {
  const out = [];
  const queue = segments.map((s) => ({ ...s }));
  while (queue.length) {
    const seg = queue.shift();
    if (seg.end - seg.start <= MAX_SEGMENT) {
      out.push(seg);
      continue;
    }
    const f0 = Math.max(0, Math.ceil((seg.start + 2) * 1000 / frameMs));
    const f1 = Math.min(dbs.length - 1, Math.floor((seg.end - 1.5) * 1000 / frameMs));
    let best = -1;
    let bestDb = Infinity;
    for (let f = f0; f <= f1; f++) {
      if (dbs[f] < bestDb) {
        bestDb = dbs[f];
        best = f;
      }
    }
    if (best < 0 || bestDb === Infinity) {
      // No room to split at a pause: cut in the middle.
      const mid = (seg.start + seg.end) / 2;
      queue.unshift({ start: mid, end: seg.end }, { start: seg.start, end: mid });
      if (seg.end - seg.start < 1) out.push(seg);
      continue;
    }
    const cut = (best * frameMs) / 1000;
    const left = { start: seg.start, end: Math.max(seg.start + 0.3, cut - 0.02) };
    const right = { start: Math.min(seg.end - 0.3, cut + 0.03), end: seg.end };
    if (right.end - right.start > 0.3) queue.unshift(right);
    if (left.end - left.start > 0.3) queue.unshift(left);
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Turn per-frame loudness (dB) into talk segments. Exported for tests. */
export function segmentsFromDbs(dbs, frameMs, totalDuration) {
  const n = dbs.length;
  const total = Math.max(0, totalDuration);
  if (n < 5 || total <= 0) return [];
  const sorted = Array.from(dbs).sort((a, b) => a - b);
  const floor = percentile(sorted, 0.1);
  const peak = percentile(sorted, 0.97);
  if (!Number.isFinite(peak) || peak < -55) return [];
  const range = peak - floor;
  // Too flat: steady music or constant noise. Ask the user to add lines.
  if (range < 6) return [];
  const high = Math.max(floor + range * 0.35, peak - 16);
  const low = Math.max(floor + range * 0.2, high - 5);
  const gapFrames = Math.max(1, Math.round(MIN_GAP * 1000 / frameMs));

  const raw = [];
  let active = false;
  let start = 0;
  let lastLoud = 0;
  let aboveCount = 0;
  let belowRun = 0;
  for (let f = 0; f < n; f++) {
    const db = dbs[f];
    if (!active) {
      if (db >= high) {
        aboveCount++;
        if (aboveCount >= 2) {
          active = true;
          start = f - aboveCount + 1;
          lastLoud = f;
          belowRun = 0;
        }
      } else {
        aboveCount = 0;
      }
    } else if (db >= low) {
      lastLoud = f;
      belowRun = 0;
    } else {
      belowRun++;
      if (belowRun >= gapFrames) {
        raw.push({ start: (start * frameMs) / 1000, end: ((lastLoud + 1) * frameMs) / 1000 });
        active = false;
        aboveCount = 0;
      }
    }
  }
  if (active) raw.push({ start: (start * frameMs) / 1000, end: ((lastLoud + 1) * frameMs) / 1000 });

  let segments = [];
  for (const seg of raw) {
    const s = Math.max(0, seg.start - PAD_START);
    const e = Math.min(total, seg.end + PAD_END);
    if (e - s < MIN_SEGMENT) continue;
    segments.push({ start: s, end: e });
  }
  segments = splitLong(segments, dbs, frameMs);
  segments = mergeTooMany(segments, MAX_SEGMENTS);
  return segments
    .map((s) => ({ start: round05(s.start), end: round05(Math.min(total, s.end)) }))
    .filter((s) => s.end - s.start >= 0.15 && s.end <= total + 0.01)
    .map((s) => ({ start: round2(s.start), end: round2(s.end) }));
}

/** Analyze mono float samples (any length); filters at the given sample rate. */
export function analyzeSamples(samples, sampleRate = SAMPLE_RATE, frameMs = FRAME_MS) {
  const hp = makeBiquad('highpass', 250, 0.7071, sampleRate);
  const lp = makeBiquad('lowpass', 3400, 0.7071, sampleRate);
  const frameN = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const frames = Math.floor(samples.length / frameN);
  const dbs = new Float32Array(frames);
  let idx = 0;
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let k = 0; k < frameN; k++, idx++) {
      const y = lp.step(hp.step(samples[idx]));
      sum += y * y;
    }
    dbs[f] = 10 * Math.log10(sum / frameN + 1e-12);
  }
  const totalDuration = samples.length / sampleRate;
  return { segments: segmentsFromDbs(dbs, frameMs, totalDuration), dbs, frameMs, duration: totalDuration };
}

/**
 * Run ffmpeg on a video/audio file and detect talk parts.
 * Returns { segments, duration } or { error, code }.
 */
export function detectSpeechFile(filePath, opts = {}) {
  const ffmpeg = opts.ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg';
  const timeoutMs = opts.timeoutMs || 90000;
  return new Promise((resolve) => {
    if (!fs.existsSync(filePath)) {
      resolve({ error: 'That video is not in the clips folder anymore.' });
      return;
    }
    const args = [
      '-nostdin',
      '-v',
      'error',
      '-i',
      filePath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      String(SAMPLE_RATE),
      '-t',
      String(MAX_AUDIO_SECONDS),
      '-f',
      's16le',
      '-',
    ];
    let child;
    try {
      child = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ error: 'Speech detection is not available on this server (ffmpeg is missing).', code: 'ffmpeg-missing' });
      return;
    }
    const hp = makeBiquad('highpass', 250, 0.7071, SAMPLE_RATE);
    const lp = makeBiquad('lowpass', 3400, 0.7071, SAMPLE_RATE);
    const dbs = [];
    let pending = Buffer.alloc(0);
    let sum = 0;
    let count = 0;
    let stderr = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      finish({ error: 'Speech detection took too long. Try a shorter clip.' });
    }, timeoutMs);
    timer.unref?.();

    child.on('error', (err) => {
      const missing = err && err.code === 'ENOENT';
      finish({
        error: missing
          ? 'Speech detection is not available on this server (ffmpeg is missing).'
          : 'Could not read the video audio.',
        code: missing ? 'ffmpeg-missing' : 'ffmpeg-failed',
      });
    });
    child.stdout.on('data', (chunk) => {
      const buf = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      const usable = buf.length - (buf.length % 2);
      pending = usable < buf.length ? buf.subarray(usable) : Buffer.alloc(0);
      for (let o = 0; o < usable; o += 2) {
        const x = buf.readInt16LE(o) / 32768;
        const y = lp.step(hp.step(x));
        sum += y * y;
        count++;
        if (count === FRAME_SAMPLES) {
          dbs.push(10 * Math.log10(sum / FRAME_SAMPLES + 1e-12));
          sum = 0;
          count = 0;
        }
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    child.on('close', (code) => {
      if (settled) return;
      if (dbs.length < 5) {
        finish({ segments: [], duration: 0, reason: 'no-audio' });
        return;
      }
      const duration = round2((dbs.length * FRAME_MS) / 1000);
      if (code !== 0 && !dbs.length) {
        finish({ error: 'Could not read the video audio.' });
        return;
      }
      void stderr;
      finish({ segments: segmentsFromDbs(dbs, FRAME_MS, duration), duration });
    });
  });
}
