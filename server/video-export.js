import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Server-side MP4 export for a finished dub.
 *
 * ffmpeg mixes the clip's own audio (ducked under recorded lines) or the clip's
 * backing track with every chosen take, and encodes one H.264/AAC MP4.
 * Takes are auto-levelled like the premiere's Web Audio mix when autoLevel is on.
 */

const MIME_EXT = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
};

const EXPORT_TIMEOUT_MS = 180_000;

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function runFfmpeg(ffmpeg, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    let stderr = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    try {
      child = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (err) {
      finish({ code: -1, stderr: '', missing: err?.code === 'ENOENT' });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      finish({ code: -1, stderr, timedOut: true });
    }, timeoutMs);
    timer.unref?.();
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.on('error', (err) => finish({ code: -1, stderr, missing: err?.code === 'ENOENT' }));
    child.on('close', (code) => finish({ code, stderr }));
  });
}

/** Read the peak level (dBFS) of an audio file with ffmpeg's volumedetect. */
async function measureMaxDb(ffmpeg, file) {
  const res = await runFfmpeg(
    ffmpeg,
    ['-nostdin', '-hide_banner', '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-'],
    15_000,
  );
  const match = /max_volume:\s*(-?(?:\d+(?:\.\d+)?|inf))\s*dB/.exec(res.stderr || '');
  if (!match) return null;
  const db = Number(match[1]);
  return Number.isFinite(db) ? db : null;
}

/** Same normalisation rule as peakGain() in src/lib/audio.ts. */
function takeGain(db) {
  if (db == null) return 1;
  const peak = Math.pow(10, db / 20);
  return clamp(0.9 / Math.max(peak, 0.02), 0.4, 3.5);
}

/**
 * Build one MP4 for a room's dub.
 * Returns { file, dir } (call cleanupDubVideo after sending it) or { error, code }.
 */
export async function buildDubVideo({ videoFile, backingFile, clip, takes, autoLevel = true, ffmpegPath }) {
  const ffmpeg = ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dubparty-dub-'));
  const fail = (result) => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    return result;
  };

  try {
    if (!videoFile || !fs.existsSync(videoFile)) return fail({ error: 'The clip video file is missing.', code: 'missing-video' });
    const duration = Math.max(0.5, Number(clip.duration) || 1);
    const ffmpegMissing = { error: 'Video download needs ffmpeg on this server.', code: 'ffmpeg-missing' };

    // Write each chosen take to a temp file that ffmpeg can decode.
    const takeFiles = [];
    for (let i = 0; i < takes.length; i++) {
      const entry = takes[i];
      const mime = String(entry.mime || 'audio/webm').split(';')[0].trim().toLowerCase();
      const ext = MIME_EXT[mime] || 'webm';
      const file = path.join(dir, `take-${i}.${ext}`);
      fs.writeFileSync(file, entry.buffer);
      let gain = 1;
      if (autoLevel) gain = takeGain(await measureMaxDb(ffmpeg, file));
      takeFiles.push({ ...entry, file, gain });
    }

    // Audio bed: the clip's backing track, or the clip's own audio (or silence for a silent clip).
    let baseInput = null;
    let baseIsBacking = false;
    if (backingFile && fs.existsSync(backingFile)) {
      baseInput = backingFile;
      baseIsBacking = true;
    } else {
      const baseWav = path.join(dir, 'base.wav');
      const extracted = await runFfmpeg(
        ffmpeg,
        ['-nostdin', '-v', 'error', '-y', '-i', videoFile, '-vn', '-ac', '2', '-ar', '48000', '-t', String(duration), '-c:a', 'pcm_s16le', baseWav],
        60_000,
      );
      if (extracted.missing) return fail(ffmpegMissing);
      let ok = extracted.code === 0 && fs.existsSync(baseWav);
      if (ok) {
        try {
          ok = fs.statSync(baseWav).size > 44;
        } catch {
          ok = false;
        }
      }
      if (!ok) {
        const silent = await runFfmpeg(
          ffmpeg,
          ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000', '-t', String(duration), '-c:a', 'pcm_s16le', baseWav],
          30_000,
        );
        if (silent.missing) return fail(ffmpegMissing);
        if (silent.code !== 0) return fail({ error: 'Could not read the clip audio for the download.', code: 'ffmpeg-failed' });
      }
      baseInput = baseWav;
    }

    const args = ['-nostdin', '-v', 'error', '-y', '-i', videoFile, '-i', baseInput];
    const filter = ['[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p[v]'];

    // Clip audio is ducked during lines that have a take, like the premiere. A backing track plays on its own.
    if (baseIsBacking) {
      filter.push('[1:a]aformat=sample_rates=48000:channel_layouts=stereo,apad[bed]');
    } else {
      const ducks = takeFiles
        .filter((t) => t.line && Number.isFinite(Number(t.line.start)) && Number.isFinite(Number(t.line.end)))
        .map((t) => `between(t,${Number(t.line.start).toFixed(2)},${Number(t.line.end).toFixed(2)})`)
        .join('+');
      let chain = '[1:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=0.95';
      if (ducks) chain += `,volume=0.2105:enable='${ducks}'`;
      chain += ',apad[bed]';
      filter.push(chain);
    }

    const mixInputs = ['[bed]'];
    takeFiles.forEach((entry, i) => {
      args.push('-i', entry.file);
      const inputIndex = 2 + i;
      const offsetMs = clamp(Number(entry.take?.offsetMs) || 0, -500, 500);
      const delayMs = Math.max(0, Math.round((Number(entry.line.start) + offsetMs / 1000) * 1000));
      let chain = `[${inputIndex}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=${entry.gain.toFixed(3)}`;
      if (delayMs > 0) chain += `,adelay=${delayMs}:all=1`;
      filter.push(`${chain}[t${i}]`);
      mixInputs.push(`[t${i}]`);
    });
    if (takeFiles.length) {
      filter.push(
        `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95:level=disabled[a]`,
      );
    } else {
      filter.push('[bed]anull[a]');
    }

    const outFile = path.join(dir, 'dub.mp4');
    args.push(
      '-filter_complex',
      filter.join(';'),
      '-map',
      '[v]',
      '-map',
      '[a]',
      '-t',
      String(duration),
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '160k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-movflags',
      '+faststart',
      outFile,
    );

    const rendered = await runFfmpeg(ffmpeg, args, EXPORT_TIMEOUT_MS);
    if (rendered.missing) return fail(ffmpegMissing);
    if (rendered.timedOut) return fail({ error: 'Making the video took too long. Try a shorter clip.', code: 'ffmpeg-timeout' });
    let size = 0;
    try {
      size = fs.statSync(outFile).size;
    } catch {
      size = 0;
    }
    if (rendered.code !== 0 || size < 500) {
      console.error('[dub-export] ffmpeg failed:', (rendered.stderr || '').slice(-1000));
      return fail({ error: 'Could not mix the video. Try the WAV download instead.', code: 'ffmpeg-failed' });
    }
    return { file: outFile, dir };
  } catch (err) {
    console.error('[dub-export]', err);
    return fail({ error: 'Could not build the video. Try the WAV download instead.', code: 'export-failed' });
  }
}

/** Remove the temp folder made for an export. */
export function cleanupDubVideo(result) {
  if (!result?.dir) return;
  try {
    fs.rmSync(result.dir, { recursive: true, force: true });
  } catch {
    /* ignore cleanup errors */
  }
}
