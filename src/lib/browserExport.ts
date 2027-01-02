import type { RoomState } from '../types';
import { getAudioCtx, preparePass, schedulePrepared } from './audio';
import { loadClipAudio } from './guide';
import { clamp } from './util';

/**
 * Browser-side video export: plays the clip on a canvas with the chosen takes
 * mixed in Web Audio, and records the result with MediaRecorder. Needs no
 * server and no ffmpeg. Recent Chrome and Safari can record MP4 (H.264/AAC);
 * other browsers fall back to WebM.
 */

export type BrowserVideoExport = { blob: Blob; extension: 'mp4' | 'webm'; mime: string };
type PickedMime = { mime: string; extension: 'mp4' | 'webm' };

const MP4_TYPES = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1', 'video/mp4'];
const WEBM_TYPES = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];

function supported(mime: string): boolean {
  try {
    return typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime);
  } catch {
    return false;
  }
}

export function pickBrowserVideoMime(): PickedMime | null {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const mime of MP4_TYPES) if (supported(mime)) return { mime, extension: 'mp4' };
  for (const mime of WEBM_TYPES) if (supported(mime)) return { mime, extension: 'webm' };
  return null;
}

/** True when this browser can record an MP4 without a server. */
export function canExportMp4InBrowser(): boolean {
  return pickBrowserVideoMime()?.extension === 'mp4';
}

/** True when this browser can record a video at all (MP4 or WebM). */
export function canExportVideoInBrowser(): boolean {
  return !!pickBrowserVideoMime();
}

function loadVideo(url: string | undefined): Promise<HTMLVideoElement | null> {
  if (!url) return Promise.resolve(null);
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.preload = 'auto';
    v.muted = true;
    v.playsInline = true;
    v.crossOrigin = 'anonymous';
    v.src = url;
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      resolve(ok ? v : null);
    };
    const timer = window.setTimeout(() => finish(false), 8000);
    v.addEventListener('loadeddata', () => finish(true), { once: true });
    v.addEventListener('error', () => finish(false), { once: true });
    v.load();
  });
}

function drawTitleCard(ctx: CanvasRenderingContext2D, w: number, h: number, emoji: string, title: string) {
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#0b1015');
  g.addColorStop(1, '#1b2330');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f2efe9';
  ctx.font = `600 ${Math.round(h * 0.12)}px sans-serif`;
  ctx.fillText(emoji || '🎬', w / 2, h * 0.4);
  ctx.font = `700 ${Math.round(h * 0.07)}px sans-serif`;
  ctx.fillText(title || 'Dub Party', w / 2, h * 0.58);
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.font = `600 ${Math.round(h * 0.035)}px sans-serif`;
  ctx.fillText('DUB PARTY', w / 2, h * 0.7);
}

export async function renderDubVideoInBrowser(
  room: RoomState,
  opts: { onProgress?: (ratio: number) => void } = {},
): Promise<BrowserVideoExport> {
  const picked = pickBrowserVideoMime();
  if (!picked) throw new Error('This browser cannot record video.');
  const clip = room.clip;
  const duration = Math.max(0.5, Number(clip.duration) || 1);
  const isBacking = !!clip.backingUrl;

  const [pass, video, bedBuffer] = await Promise.all([
    preparePass(room).catch(() => ({ prepared: [], missing: 0 })),
    loadVideo(clip.videoUrl),
    loadClipAudio(clip.backingUrl || clip.videoUrl).catch(() => null),
  ]);
  const prepared = pass.prepared;

  const vw = video?.videoWidth || 1280;
  const vh = video?.videoHeight || 720;
  const scale = Math.min(1, 1280 / Math.max(vw, vh));
  const W = Math.max(2, Math.round((vw * scale) / 2) * 2);
  const H = Math.max(2, Math.round((vh * scale) / 2) * 2);

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const c2d = canvas.getContext('2d');
  if (!c2d) throw new Error('This browser cannot draw video frames.');

  const draw = () => {
    if (video && video.readyState >= 2) {
      try {
        c2d.drawImage(video, 0, 0, W, H);
        return;
      } catch {
        /* fall through to the title card */
      }
    }
    drawTitleCard(c2d, W, H, clip.emoji || '🎬', clip.title || 'Dub Party');
  };
  draw();

  const ctx = getAudioCtx();
  if (ctx.state === 'suspended') await ctx.resume().catch(() => undefined);
  const dest = ctx.createMediaStreamDestination();
  const bus = ctx.createDynamicsCompressor();
  bus.threshold.value = -1.5;
  bus.knee.value = 0;
  bus.ratio.value = 20;
  bus.attack.value = 0.003;
  bus.release.value = 0.15;
  bus.connect(dest);

  const leadMs = 350;
  const startAt = ctx.currentTime + leadMs / 1000;
  const startPerf = performance.now() + leadMs;
  const nodes: AudioScheduledSourceNode[] = [];

  if (bedBuffer) {
    const base = ctx.createBufferSource();
    base.buffer = bedBuffer;
    const gain = ctx.createGain();
    base.connect(gain);
    gain.connect(bus);
    if (isBacking) {
      gain.gain.value = 1;
    } else {
      // Duck the clip audio under the lines that have a take, like the premiere.
      gain.gain.value = 0.95;
      const withTake = new Set(prepared.map((p) => p.item.lineIndex));
      const parts = room.parts?.length ? room.parts : clip.lines;
      parts.forEach((part, idx) => {
        if (!withTake.has(idx)) return;
        const t0 = Math.max(0, part.start);
        const t1 = Math.max(t0 + 0.02, part.end);
        gain.gain.setValueAtTime(0.95, startAt + t0);
        gain.gain.linearRampToValueAtTime(0.2, startAt + t0 + 0.04);
        gain.gain.setValueAtTime(0.2, startAt + Math.max(t0 + 0.04, t1 - 0.04));
        gain.gain.linearRampToValueAtTime(0.95, startAt + t1 + 0.04);
      });
    }
    base.start(startAt);
    nodes.push(base);
  }
  nodes.push(...schedulePrepared(ctx, prepared, startAt, { autoLevel: room.settings.autoLevel, dest: bus }));

  const canvasStream = canvas.captureStream(30);
  const stream = new MediaStream([...canvasStream.getVideoTracks(), ...dest.stream.getAudioTracks()]);
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, { mimeType: picked.mime, videoBitsPerSecond: 6_000_000, audioBitsPerSecond: 160_000 });
  } catch {
    recorder = new MediaRecorder(stream, { mimeType: picked.mime });
  }
  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  let raf = 0;
  const cleanup = () => {
    cancelAnimationFrame(raf);
    for (const n of nodes) {
      try {
        n.stop();
      } catch {
        /* already stopped */
      }
    }
    try {
      canvasStream.getTracks().forEach((t) => t.stop());
      dest.stream.getTracks().forEach((t) => t.stop());
      bus.disconnect();
      dest.disconnect();
    } catch {
      /* ignore */
    }
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
  };

  try {
    const stopped = new Promise<void>((resolve, reject) => {
      recorder.onstop = () => resolve();
      recorder.onerror = () => reject(new Error('The browser could not finish the video.'));
    });

    // Start video and recorder when the scheduled audio begins.
    await new Promise((r) => window.setTimeout(r, leadMs));
    draw();
    recorder.start(200);
    if (video) {
      try {
        video.currentTime = 0;
      } catch {
        /* ignore */
      }
      void video.play().catch(() => undefined);
    }
    const loop = () => {
      draw();
      const elapsed = Math.max(0, (performance.now() - startPerf) / 1000);
      opts.onProgress?.(clamp(elapsed / duration, 0, 1));
      if (elapsed >= duration + 0.18) {
        if (recorder.state !== 'inactive') recorder.stop();
        return;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    await stopped;
    const fallbackType = picked.extension === 'mp4' ? 'video/mp4' : 'video/webm';
    const blob = new Blob(chunks, { type: recorder.mimeType || fallbackType });
    if (!blob.size) throw new Error('The browser recorded an empty video.');
    return { blob, extension: picked.extension, mime: recorder.mimeType || picked.mime };
  } finally {
    cleanup();
  }
}
