import type { MicPrefs, RoomState } from '../types';
import { buildSchedule, clamp, type ScheduledLine } from './util';
import { scoreLine } from './score';

// ------------------------------------------------------------------ audio context

let audioCtx: AudioContext | null = null;

export function getAudioCtx(): AudioContext {
  if (!audioCtx) audioCtx = new AudioContext();
  return audioCtx;
}

export function unlockAudio() {
  const ctx = getAudioCtx();
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
}

export function stopNodes(nodes: AudioScheduledSourceNode[]) {
  for (const n of nodes) {
    try {
      n.stop();
    } catch {
      /* already stopped */
    }
  }
  nodes.length = 0;
}

// ------------------------------------------------------------------ mic

export type MicSession = {
  recordStream: MediaStream;
  rawStream: MediaStream;
  analyser: AnalyserNode;
  stop(): void;
};

export async function listMics(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(( d) => d.kind === 'audioinput');
  } catch {
    return [];
  }
}

/** True when the page is not a secure context (plain HTTP on a LAN address, for example). Browsers hide the microphone there. */
export function isInsecureMicContext(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext === false;
}

export function micErrorMessage(err: unknown): string {
  const name = (err as { name?: string })?.name || '';
  if (isInsecureMicContext() || name === 'InsecureContextError') {
    return 'Your browser blocks the microphone on an insecure (HTTP) page. Open Dub Party with an https:// address to use your microphone.';
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Microphone access was blocked. Allow the mic in your browser settings and try again.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No microphone was found. Plug one in or pick another device in Settings.';
  }
  if (name === 'NotReadableError') {
    return 'Your microphone is busy in another app. Close it and try again.';
  }
  return 'Could not open your microphone. Check your browser permissions and devices.';
}

export async function acquireMic(prefs: MicPrefs): Promise<MicSession> {
  if (isInsecureMicContext()) {
    throw Object.assign(new Error('insecure context'), { name: 'InsecureContextError' });
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(new Error('unsupported'), { name: 'NotSupportedError' });
  }
  const ctx = getAudioCtx();
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  const base: MediaTrackConstraints = {
    echoCancellation: prefs.noise !== 'off',
    noiseSuppression: prefs.noise !== 'off',
    autoGainControl: prefs.noise === 'standard',
  };
  let rawStream: MediaStream;
  try {
    rawStream = await navigator.mediaDevices.getUserMedia({
      audio: prefs.deviceId ? { ...base, deviceId: { exact: prefs.deviceId } } : base,
    });
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (prefs.deviceId && ['OverconstrainedError', 'NotFoundError'].includes(name || '')) {
      rawStream = await navigator.mediaDevices.getUserMedia({ audio: base });
    } else {
      throw err;
    }
  }

  const source = ctx.createMediaStreamSource(rawStream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0.35;
  source.connect(analyser);
  // Keep the analyser graph pulled by the audio clock without making sound.
  const sink = ctx.createGain();
  sink.gain.value = 0;
  analyser.connect(sink);
  sink.connect(ctx.destination);

  let recordStream = rawStream;
  const extra: AudioNode[] = [];
  if (prefs.noise === 'strong') {
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 110;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 6500;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -26;
    comp.knee.value = 18;
    comp.ratio.value = 4;
    comp.attack.value = 0.004;
    comp.release.value = 0.18;
    const dest = ctx.createMediaStreamDestination();
    source.connect(hp);
    hp.connect(lp);
    lp.connect(comp);
    comp.connect(dest);
    recordStream = dest.stream;
    extra.push(hp, lp, comp, dest);
  }

  return {
    recordStream,
    rawStream,
    analyser,
    stop() {
      try {
        rawStream.getTracks().forEach((t) => t.stop());
      } catch {
        /* ignore */
      }
      try {
        source.disconnect();
        analyser.disconnect();
        sink.disconnect();
        extra.forEach((n) => n.disconnect());
      } catch {
        /* ignore */
      }
    },
  };
}

const rmsBuf = new Float32Array(2048);

export function readRms(analyser: AnalyserNode): number {
  analyser.getFloatTimeDomainData(rmsBuf);
  let sum = 0;
  for (let i = 0; i < rmsBuf.length; i++) sum += rmsBuf[i] * rmsBuf[i];
  return Math.sqrt(sum / rmsBuf.length);
}

// ------------------------------------------------------------- recording

export function pickRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const options = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  for (const mime of options) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      /* keep trying */
    }
  }
  return '';
}

export type CaptureResult = {
  cancelled: false;
  blob: Blob;
  mime: string;
  durationMs: number;
  onsetMs: number | null;
  endMs: number | null;
  score: number;
};

export type CaptureHandle = {
  promise: Promise<CaptureResult | null>;
  cancel(): void;
};

type CaptureArgs = {
  stream: MediaStream;
  analyser: AnalyserNode;
  lineDuration: number;
  leadSec?: number;
  tailSec?: number;
  play(leadSec: number): void;
  onFinishVisual?(): void;
};

/**
 * Plays lead-in + guide, starts the MediaRecorder exactly when the cue begins,
 * watches the mic level to find when the voice actually starts and stops, and
 * scores the take with the timing-only Dub Score.
 */
export function captureLine(args: CaptureArgs): CaptureHandle {
  const leadSec = args.leadSec ?? 0.45;
  const tailSec = args.tailSec ?? 0.45;
  let cancelled = false;
  let recorder: MediaRecorder | null = null;
  let sampler: number | null = null;
  let startPerf = 0;
  let maxRms = 0;
  const samples: Array<{ t: number; v: number }> = [];
  const timers: number[] = [];
  const chunks: BlobPart[] = [];

  const promise = new Promise<CaptureResult | null>((resolve) => {
    const mime = pickRecorderMime();
    let finished = false;
    const finish = (result: CaptureResult | null) => {
      if (finished) return;
      finished = true;
      if (sampler != null) window.clearInterval(sampler);
      for (const t of timers) window.clearTimeout(t);
      args.onFinishVisual?.();
      resolve(result);
    };

    const stopRecorder = () => {
      if (sampler != null) {
        window.clearInterval(sampler);
        sampler = null;
      }
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          finish(null);
        }
      }
    };

    try {
      recorder = mime ? new MediaRecorder(args.stream, { mimeType: mime }) : new MediaRecorder(args.stream);
    } catch {
      finish(null);
      return;
    }
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    recorder.onerror = () => finish(null);
    recorder.onstop = () => {
      if (cancelled) {
        finish(null);
        return;
      }
      const blob = new Blob(chunks, { type: recorder?.mimeType || mime || 'audio/webm' });
      const threshold = Math.max(0.015, maxRms * 0.2);
      let onset: number | null = null;
      let end: number | null = null;
      if (maxRms >= 0.02) {
        for (const s of samples) {
          if (s.v >= threshold) {
            onset = s.t;
            break;
          }
        }
        for (let i = samples.length - 1; i >= 0; i--) {
          if (samples[i].v >= threshold) {
            end = samples[i].t;
            break;
          }
        }
      }
      const onsetMs = onset == null ? null : Math.round(Math.max(0, onset));
      const endMs = end == null ? null : Math.round(Math.max(onsetMs ?? 0, end));
      const score = scoreLine(onsetMs == null ? null : onsetMs / 1000, endMs == null ? null : endMs / 1000, args.lineDuration);
      const baseMime = (recorder?.mimeType || mime || 'audio/webm').split(';')[0].trim().toLowerCase();
      finish({
        cancelled: false,
        blob,
        mime: baseMime,
        durationMs: Math.round(performance.now() - startPerf),
        onsetMs,
        endMs,
        score,
      });
    };

    args.play(leadSec);
    timers.push(
      window.setTimeout(() => {
        if (cancelled) return;
        try {
          // Sample the noise floor right before the cue so quiet rooms win.
          for (let i = 0; i < 6; i++) {
            const v = readRms(args.analyser);
            maxRms = Math.max(maxRms, v);
          }
          recorder!.start();
          startPerf = performance.now();
          sampler = window.setInterval(() => {
            const v = readRms(args.analyser);
            if (v > maxRms) maxRms = v;
            samples.push({ t: performance.now() - startPerf, v });
          }, 30);
        } catch {
          finish(null);
        }
      }, Math.round(leadSec * 1000)),
    );
    timers.push(
      window.setTimeout(
        () => stopRecorder(),
        Math.round((leadSec + args.lineDuration + tailSec) * 1000),
      ),
    );
  });

  return {
    promise,
    cancel() {
      cancelled = true;
      if (sampler != null) {
        window.clearInterval(sampler);
        sampler = null;
      }
      for (const t of timers) window.clearTimeout(t);
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          /* ignore */
        }
      }
    },
  };
}

// ------------------------------------------------------------- takeaways

/** A take's time zero is the cue start; shift playback by the user's mic delay offset. */
export function takeStartTime(lineStart: number, offsetMs: number): number {
  return Math.max(0, lineStart + clamp(offsetMs, -500, 500) / 1000);
}

const decodeCache = new Map<string, Promise<AudioBuffer>>();
const bufferCache = new Map<string, AudioBuffer>();

export function decodeTake(takeId: string): Promise<AudioBuffer> {
  const cached = bufferCache.get(takeId);
  if (cached) return Promise.resolve(cached);
  let pending = decodeCache.get(takeId);
  if (!pending) {
    pending = (async () => {
      const res = await fetch(`/api/takes/${takeId}`);
      if (!res.ok) throw new Error('Take audio not found. It may have expired.');
      const data = await res.arrayBuffer();
      const buffer = await getAudioCtx().decodeAudioData(data);
      bufferCache.set(takeId, buffer);
      return buffer;
    })();
    decodeCache.set(takeId, pending);
    // Do not cache failures: a later retry may succeed after a short network or decode error.
    void pending.catch(() => {
      if (decodeCache.get(takeId) === pending) decodeCache.delete(takeId);
    });
  }
  return pending;
}

export function peakGain(buffer: AudioBuffer, autoLevel: boolean): number {
  if (!autoLevel) return 1;
  let peak = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const v = Math.abs(data[i]);
      if (v > peak) peak = v;
    }
  }
  return clamp(0.9 / Math.max(peak, 0.02), 0.4, 3.5);
}

export type PreparedTake = { item: ScheduledLine; buffer: AudioBuffer };

/** Decode every chosen take that plays. Missing/broken takes are skipped. */
export async function preparePass(room: RoomState): Promise<{ prepared: PreparedTake[]; missing: number }> {
  const schedule = buildSchedule(room);
  const prepared: PreparedTake[] = [];
  let missing = 0;
  for (const item of schedule) {
    if (!item.take) {
      missing++;
      continue;
    }
    try {
      const buffer = await decodeTake(item.take.id);
      prepared.push({ item, buffer });
    } catch {
      missing++;
    }
  }
  return { prepared, missing };
}

/** Schedule prepared takes into a (realtime or offline) context. Returns the source nodes. */
export function schedulePrepared(
  ctx: BaseAudioContext,
  prepared: PreparedTake[],
  startAt: number,
  opts: { autoLevel: boolean; dest?: AudioNode; offsetAdjust?: (takeId: string) => number },
): AudioBufferSourceNode[] {
  const dest = opts.dest ?? ctx.destination;
  const nodes: AudioBufferSourceNode[] = [];
  for (const { item, buffer } of prepared) {
    if (!item.take) continue;
    const offset = item.take.offsetMs ?? 0;
    const when = startAt + takeStartTime(item.line.start, offset);
    if (when < 0) continue;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    const g = peakGain(buffer, opts.autoLevel) * (opts.offsetAdjust ? opts.offsetAdjust(item.take.id) : 1);
    gain.gain.value = g;
    src.connect(gain);
    gain.connect(dest);
    src.start(Math.max(0, when));
    nodes.push(src);
  }
  return nodes;
}

// ------------------------------------------------------------- WAV export

function encodeWav(buffer: AudioBuffer): Blob {
  const numCh = 1;
  const length = buffer.length;
  const bytesPerSample = 2;
  const dataSize = length * numCh * bytesPerSample;
  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numCh, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * numCh * bytesPerSample, true);
  view.setUint16(32, numCh * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) channels.push(buffer.getChannelData(ch));
  let offset = 44;
  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (const ch of channels) sum += ch[i] || 0;
    const s = clamp(sum / channels.length, -1, 1);
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return new Blob([out], { type: 'audio/wav' });
}

/** Offline-render the final dub and return a 16-bit mono WAV. */
export async function renderDubWav(room: RoomState): Promise<Blob> {
  const { prepared } = await preparePass(room);
  const sampleRate = getAudioCtx().sampleRate;
  const duration = Math.max(0.5, room.clip.duration + 0.4);
  const offline = new OfflineAudioContext(1, Math.ceil(duration * sampleRate), sampleRate);
  schedulePrepared(offline, prepared, 0, { autoLevel: room.settings.autoLevel });
  const rendered = await offline.startRendering();
  return encodeWav(rendered);
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function safeFilePart(s: string): string {
  return s.replace(/[^a-z0-9-_]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 40) || 'clip';
}
