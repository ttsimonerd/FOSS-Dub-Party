#!/usr/bin/env node
// Dub Party Clip Packer — turn a raw video into a ready-to-use clip package.
//
//   npm run pack                                   (wizard in a terminal)
//   npm run pack -- --wizard                      (wizard, any terminal)
//   npm run pack -- video.mp4 [--cut] [--clips clips] ...
//
// It extracts the audio, transcribes it with speaker separation (Deepgram or WhisperX),
// optionally asks an LLM to pick the best moment and write the clip metadata,
// then cuts a clean H.264/AAC MP4 and writes the script JSON next to it in a ZIP.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_TARGET,
  LIMITS,
  PALETTE,
  chooseCutFallback,
  clamp,
  createZip,
  cutFromIndices,
  limitLines,
  limitSpeakers,
  linesFromWords,
  renumberSpeakers,
  round2,
  round3,
  slugify,
  titleFromFilename,
  toTimedLines,
  wordsFromDeepgram,
  wordsFromWhisperX,
} from './pack-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ------------------------------------------------------------------ config

/** Read simple KEY=VALUE lines from the repo .env without overriding real env vars. */
function loadDotEnv() {
  try {
    const text = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (!m || line.trim().startsWith('#')) continue;
      let value = m[2];
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!(m[1] in process.env)) process.env[m[1]] = value;
    }
  } catch {
    /* no .env file: use the environment only */
  }
}

function usage() {
  return `🎬 Dub Party Clip Packer

Turn a raw video into a ready-to-use Dub Party clip package:
  <name>.mp4 (H.264 + AAC, loudness normalised) + <name>.json (script), zipped together.

Usage:
  npm run pack -- --wizard            (guided questions; also starts with no video in a terminal)
  npm run pack -- <video> [options]
  npm run pack -- --check              (show which AI backends are ready)

Options:
  --wizard, -w          Ask step by step: video, local/cloud AI, cut, folders. Then pack.
  --local               Use local AI: WhisperX for speech, local Ollama for the LLM
  --cut                 Let AI pick the best part, even if the video is under 2:30
  --length <seconds>    Target length for the picked part (10–150, default 90)
  --start <seconds>     Cut from this time (skips AI part picking)
  --end <seconds>       Cut until this time
  --out <dir>           Output folder for the package (default: ./packed)
  --clips <dir>         Also copy the MP4 + JSON into this clips folder
  --name <slug>         File name for the clip (default: from the title)
  --lang <code>         Spoken language for transcription (default: en)
  --stt <backend>       Speech-to-text backend: deepgram or whisperx
  --model <model>       Deepgram model (default: nova-3)
  --whisper-model <m>   Local WhisperX model (default: medium; large-v3 needs ~8 GB VRAM)
  --diarize             Force local speaker separation (needs HF_TOKEN)
  --no-diarize          Skip local speaker separation (all lines -> one character)
  --no-llm              Skip the LLM step (no AI title/names/best cut)
  --check               Check ffmpeg, Deepgram, WhisperX, HF token and the LLM endpoint
  -h, --help            Show this help

Environment (or .env in the repo root):
  Cloud:   DEEPGRAM_API_KEY, PACK_LLM_KEY (or OPENAI_API_KEY), PACK_LLM_URL, PACK_LLM_MODEL
  Local:   WHISPERX_PATH (default: whisperx), WHISPERX_MODEL (default: medium),
           WHISPERX_DEVICE (cuda/cpu), WHISPERX_COMPUTE_TYPE (e.g. float16),
           HF_TOKEN (needed for speaker separation with pyannote)
  Other:   PACK_STT (deepgram|whisperx), DEEPGRAM_BASE_URL, DEEPGRAM_MODEL,
           FFMPEG_PATH, FFPROBE_PATH
  With --local and no PACK_LLM_URL, the LLM defaults to Ollama at
  http://127.0.0.1:11434/v1/chat/completions with model qwen2.5:7b (no key needed).
`;
}

export function parseArgs(argv) {
  const opts = {
    input: undefined,
    out: 'packed',
    clips: undefined,
    name: undefined,
    start: undefined,
    end: undefined,
    length: undefined,
    cut: false,
    noLlm: false,
    local: false,
    stt: undefined,
    whisperModel: undefined,
    diarize: false,
    noDiarize: false,
    check: false,
    wizard: false,
    lang: 'en',
    model: undefined,
    help: false,
  };
  const takeValue = (flag, i) => {
    if (i + 1 >= argv.length || argv[i + 1].startsWith('-') && argv[i + 1] !== '-') {
      throw new Error(`${flag} needs a value.`);
    }
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let inline = null;
    if (arg.startsWith('--') && arg.includes('=')) {
      const k = arg.indexOf('=');
      inline = arg.slice(k + 1);
      arg = arg.slice(0, k);
    }
    const val = () => {
      if (inline !== null) return inline;
      const v = takeValue(arg, i);
      i++;
      return v;
    };
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--cut') opts.cut = true;
    else if (arg === '--no-llm') opts.noLlm = true;
    else if (arg === '--local') opts.local = true;
    else if (arg === '--diarize') opts.diarize = true;
    else if (arg === '--no-diarize') opts.noDiarize = true;
    else if (arg === '--check') opts.check = true;
    else if (arg === '--wizard' || arg === '-w') opts.wizard = true;
    else if (arg === '--out') opts.out = val();
    else if (arg === '--clips') opts.clips = val();
    else if (arg === '--name') opts.name = val();
    else if (arg === '--lang') opts.lang = val();
    else if (arg === '--stt') opts.stt = val().toLowerCase();
    else if (arg === '--model') opts.model = val();
    else if (arg === '--whisper-model') opts.whisperModel = val();
    else if (arg === '--start' || arg === '--end' || arg === '--length') {
      const n = Number(val());
      if (!Number.isFinite(n) || n < 0) throw new Error(`${arg} needs a number of seconds.`);
      opts[arg.slice(2)] = n;
    } else if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`);
    else if (!opts.input) opts.input = arg;
    else throw new Error(`Unexpected argument: ${arg}`);
  }
  if (opts.length !== undefined && (opts.length < 10 || opts.length > LIMITS.maxDuration)) {
    throw new Error(`--length must be between 10 and ${LIMITS.maxDuration} seconds.`);
  }
  if (opts.start !== undefined && opts.end !== undefined && opts.end <= opts.start) {
    throw new Error('--end must be greater than --start.');
  }
  if (opts.out !== undefined && !String(opts.out).trim()) throw new Error('--out needs a folder.');
  if (opts.clips !== undefined && !String(opts.clips).trim()) throw new Error('--clips needs a folder.');
  if (opts.stt && !['deepgram', 'whisperx'].includes(opts.stt)) {
    throw new Error('--stt must be deepgram or whisperx.');
  }
  if (opts.diarize && opts.noDiarize) throw new Error('Use either --diarize or --no-diarize, not both.');
  return opts;
}

/**
 * Decide which speech-to-text backend and LLM to use from CLI options + env vars.
 * `--local` picks WhisperX and a local Ollama LLM by default; explicit env vars win.
 */
export function resolveConfig(opts = {}, env = process.env) {
  const ffmpeg = env.FFMPEG_PATH || 'ffmpeg';
  const ffprobe = env.FFPROBE_PATH || 'ffprobe';
  const wantLocal = Boolean(opts.local);
  const explicitStt = opts.stt || env.PACK_STT || '';
  const stt = (explicitStt || (wantLocal ? 'whisperx' : env.DEEPGRAM_API_KEY ? 'deepgram' : 'whisperx')).toLowerCase();
  if (!['deepgram', 'whisperx'].includes(stt)) {
    throw new Error(`Unknown speech-to-text backend "${stt}". Use deepgram or whisperx.`);
  }

  const deepgram = {
    key: env.DEEPGRAM_API_KEY || '',
    base: (env.DEEPGRAM_BASE_URL || 'https://api.deepgram.com').replace(/\/+$/, ''),
    model: opts.model || env.DEEPGRAM_MODEL || 'nova-3',
  };

  const hfToken = env.HF_TOKEN || env.HUGGINGFACE_TOKEN || env.HUGGING_FACE_HUB_TOKEN || '';
  const wantSpeakers = !opts.noDiarize;
  const whisperx = {
    path: env.WHISPERX_PATH || 'whisperx',
    model: opts.whisperModel || env.WHISPERX_MODEL || 'medium',
    device: env.WHISPERX_DEVICE || '',
    computeType: env.WHISPERX_COMPUTE_TYPE || '',
    hfToken,
    wantSpeakers,
    diarize: wantSpeakers && (Boolean(hfToken) || Boolean(opts.diarize)),
  };

  const isLocalUrl = (u) => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?=[:/]|$)/i.test(u || '');
  const url = env.PACK_LLM_URL || '';
  const key = env.PACK_LLM_KEY || env.OPENAI_API_KEY || '';
  let llm = null;
  if (!opts.noLlm) {
    if (url) {
      llm = {
        url,
        key,
        model: env.PACK_LLM_MODEL || (wantLocal || isLocalUrl(url) ? 'qwen2.5:7b' : 'gpt-4o-mini'),
        local: isLocalUrl(url),
      };
    } else if (wantLocal) {
      llm = {
        url: 'http://127.0.0.1:11434/v1/chat/completions',
        key,
        model: env.PACK_LLM_MODEL || 'qwen2.5:7b',
        local: true,
      };
    } else if (key) {
      llm = {
        url: 'https://api.openai.com/v1/chat/completions',
        key,
        model: env.PACK_LLM_MODEL || 'gpt-4o-mini',
        local: false,
      };
    }
  }

  return { ffmpeg, ffprobe, stt, deepgram, whisperx, llm, lang: opts.lang || 'en' };
}

// ------------------------------------------------------------------ ffmpeg helpers

function formatTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = (s - m * 60).toFixed(1).padStart(4, '0');
  return `${m}:${rem}`;
}

function formatBytes(n) {
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function probeVideo(file, ffprobe) {
  const res = spawnSync(
    ffprobe,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (res.error) {
    if (res.error.code === 'ENOENT') {
      throw new Error('ffprobe was not found. Install ffmpeg (it includes ffprobe) or set FFPROBE_PATH.');
    }
    throw res.error;
  }
  if (res.status !== 0) {
    throw new Error(`ffprobe could not read ${path.basename(file)}: ${(res.stderr || '').trim().slice(0, 300)}`);
  }
  let info;
  try {
    info = JSON.parse(res.stdout);
  } catch {
    throw new Error('ffprobe returned invalid JSON.');
  }
  const streams = Array.isArray(info.streams) ? info.streams : [];
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.find((s) => s.codec_type === 'audio');
  const duration = Number(info.format?.duration) || Number(video?.duration) || 0;
  if (!video) throw new Error('This file has no video stream.');
  if (!(duration > 0)) throw new Error('Could not read the video length.');
  return {
    duration,
    hasAudio: Boolean(audio),
    width: Number(video.width) || 0,
    height: Number(video.height) || 0,
  };
}

/** Extract small mono 16 kHz audio for speech-to-text. Cloud gets MP3, WhisperX gets WAV. */
function extractAudio(input, tmpDir, ffmpeg, { preferWav = false } = {}) {
  const run = (args) =>
    spawnSync(ffmpeg, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const checkError = (res) => {
    if (res.error) {
      if (res.error.code === 'ENOENT') {
        throw new Error('ffmpeg was not found. Install ffmpeg or set FFMPEG_PATH.');
      }
      throw res.error;
    }
  };
  const mp3 = path.join(tmpDir, 'audio.mp3');
  const wav = path.join(tmpDir, 'audio.wav');
  const runMp3 = () =>
    run([
      '-v', 'error', '-y', '-i', input, '-vn', '-ac', '1', '-ar', '16000',
      '-c:a', 'libmp3lame', '-b:a', '48k', mp3,
    ]);
  const runWav = () =>
    run([
      '-v', 'error', '-y', '-i', input, '-vn', '-ac', '1', '-ar', '16000',
      '-c:a', 'pcm_s16le', wav,
    ]);
  const has = (file) => fs.existsSync(file) && fs.statSync(file).size > 0;

  if (preferWav) {
    let res = runWav();
    checkError(res);
    if (res.status === 0 && has(wav)) return { file: wav, mime: 'audio/wav', size: fs.statSync(wav).size };
  }

  let res = runMp3();
  checkError(res);
  if (res.status === 0 && has(mp3)) {
    return { file: mp3, mime: 'audio/mpeg', size: fs.statSync(mp3).size };
  }

  res = runWav();
  if (res.status !== 0 || !has(wav)) {
    throw new Error(
      `ffmpeg could not read audio from the video: ${(res.stderr || '').trim().slice(0, 300) || 'unknown error'}`,
    );
  }
  return { file: wav, mime: 'audio/wav', size: fs.statSync(wav).size };
}

function tailError(res) {
  return (res?.stderr || res?.stdout || '')
    .trim()
    .split(/\r?\n/)
    .slice(-3)
    .join(' | ')
    .slice(0, 320);
}

function whisperxMissingError() {
  return new Error(
    'WhisperX was not found (local speech-to-text). Install it with pip (see README › Clip Packer › Local AI) or set WHISPERX_PATH. Set DEEPGRAM_API_KEY to use the cloud service instead.',
  );
}

/** Transcribe locally with WhisperX (word timestamps + optional pyannote speaker separation). */
function runWhisperx(audio, tmpDir, cfg, log) {
  const wx = cfg.whisperx;
  const outDir = path.join(tmpDir, 'whisperx');
  fs.mkdirSync(outDir, { recursive: true });
  const env = { ...process.env };
  if (wx.hfToken) env.HF_TOKEN = wx.hfToken;

  if (!wx.wantSpeakers) log('   Speaker separation is off — all lines go to one character.');
  else if (!wx.diarize) {
    log('   No HF_TOKEN (or --diarize): speakers are not separated — all lines go to one character.');
  }

  const baseArgs = [audio.file, '--model', wx.model, '--output_format', 'json', '--output_dir', outDir];
  if (cfg.lang) baseArgs.push('--language', cfg.lang);
  if (wx.device) baseArgs.push('--device', wx.device);
  if (wx.computeType) baseArgs.push('--compute_type', wx.computeType);

  const run = (withDiarize) =>
    spawnSync(wx.path, withDiarize ? [...baseArgs, '--diarize'] : baseArgs, {
      encoding: 'utf8',
      env,
      maxBuffer: 64 * 1024 * 1024,
    });

  let res = null;
  if (wx.diarize) {
    res = run(true);
    if (res.error?.code === 'ENOENT') throw whisperxMissingError();
    if (res.error) throw res.error;
    if (res.status !== 0) {
      log(`   Speaker separation failed; retrying without it. WhisperX said: ${tailError(res) || 'unknown error'}`);
      // Clear any partial output from the failed run before the retry.
      fs.rmSync(outDir, { recursive: true, force: true });
      fs.mkdirSync(outDir, { recursive: true });
      res = null;
    }
  }
  if (!res) {
    res = run(false);
    if (res.error?.code === 'ENOENT') throw whisperxMissingError();
    if (res.error) throw res.error;
  }
  if (res.status !== 0) {
    throw new Error(`WhisperX failed: ${tailError(res) || 'unknown error'}`);
  }

  const expected = path.join(outDir, `${path.basename(audio.file, path.extname(audio.file))}.json`);
  let jsonPath = fs.existsSync(expected) ? expected : '';
  if (!jsonPath) {
    const found = fs.readdirSync(outDir).find((f) => f.endsWith('.json'));
    if (found) jsonPath = path.join(outDir, found);
  }
  if (!jsonPath) throw new Error('WhisperX finished but wrote no JSON result.');
  const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const words = wordsFromWhisperX(data);
  if (!words.length) throw new Error('WhisperX found no speech in this video. Check that the voices are audible.');
  return words;
}

/** Cut + re-encode the chosen window into a clean game-ready MP4. */
function transcode({ input, output, start, duration, ffmpeg, crf = 22 }) {
  const filter =
    "scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2";
  const args = [
    '-v', 'error', '-y',
    '-ss', String(round3(start)),
    '-i', input,
    '-t', String(round3(duration)),
    '-map', '0:v:0',
    '-map', '0:a:0?',
    '-vf', filter,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf),
    '-pix_fmt', 'yuv420p', '-profile:v', 'high',
    '-movflags', '+faststart',
    '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2',
    '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11',
    output,
  ];
  const res = spawnSync(ffmpeg, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (res.error) {
    if (res.error.code === 'ENOENT') {
      throw new Error('ffmpeg was not found. Install ffmpeg or set FFMPEG_PATH.');
    }
    throw res.error;
  }
  if (res.status !== 0 || !fs.existsSync(output) || fs.statSync(output).size === 0) {
    throw new Error(
      `ffmpeg could not make the clip: ${(res.stderr || '').trim().slice(0, 500) || 'unknown error'}`,
    );
  }
}

// ------------------------------------------------------------------ AI calls

function apiErrorText(text) {
  try {
    const data = JSON.parse(text);
    return (
      data?.error?.message ||
      data?.error ||
      data?.err_msg ||
      data?.message ||
      String(text || '')
    );
  } catch {
    return String(text || '');
  }
}

function shortError(err) {
  return String(err?.message || err || 'unknown error').replace(/\s+/g, ' ').slice(0, 160);
}

/** Send the audio to Deepgram and get words with speaker labels. */
async function transcribeAudio({ audio, opts, key, base }) {
  const params = new URLSearchParams({
    model: opts.model,
    diarize: 'true',
    smart_format: 'true',
    punctuate: 'true',
    utterances: 'true',
  });
  if (opts.lang) params.set('language', opts.lang);

  let res;
  try {
    res = await fetch(`${base}/v1/listen?${params}`, {
      method: 'POST',
      headers: { authorization: `Token ${key}`, 'content-type': audio.mime },
      body: fs.readFileSync(audio.file),
      signal: AbortSignal.timeout(600000),
    });
  } catch (err) {
    throw new Error(`Could not reach Deepgram: ${shortError(err)}`);
  }
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* keep raw text for the error message */
  }
  if (!res.ok) {
    const detail = apiErrorText(text).slice(0, 300);
    if (res.status === 401) {
      throw new Error('Deepgram rejected the API key. Check DEEPGRAM_API_KEY.');
    }
    if (res.status === 402 || res.status === 403) {
      throw new Error(`Deepgram refused the request (${res.status}): ${detail || 'check your plan / credit.'}`);
    }
    if (res.status === 429) {
      throw new Error('Deepgram rate limit reached. Wait a minute and try again.');
    }
    throw new Error(`Deepgram request failed (${res.status}): ${detail || 'unknown error'}`);
  }
  if (data?.error || data?.err_msg) {
    throw new Error(`Deepgram error: ${apiErrorText(text).slice(0, 300)}`);
  }
  return wordsFromDeepgram(data);
}

/** Report which tools and AI backends are ready, without packing anything. */
export async function checkSetup(opts = {}) {
  const cfg = resolveConfig(opts, process.env);
  const out = [];

  const checkBinary = (bin, args, label, hint) => {
    const res = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (res.error?.code === 'ENOENT') return out.push(`❌ ${label}: not found (${hint})`);
    if (res.error) return out.push(`❌ ${label}: ${res.error.message}`);
    if (res.status !== 0) return out.push(`❌ ${label}: failed (${(res.stderr || '').trim().slice(0, 160) || 'unknown error'})`);
    const first = String(res.stdout || '').split(/\r?\n/)[0].trim();
    out.push(`✅ ${label}: ${first ? first.slice(0, 64) + ' · ' : ''}${bin}`);
  };
  checkBinary(cfg.ffmpeg, ['-version'], 'ffmpeg', 'install ffmpeg or set FFMPEG_PATH');
  checkBinary(cfg.ffprobe, ['-version'], 'ffprobe', 'install ffmpeg/ffprobe or set FFPROBE_PATH');

  out.push(
    cfg.deepgram.key
      ? `✅ Deepgram: key set · model ${cfg.deepgram.model}`
      : '⚪ Deepgram: no DEEPGRAM_API_KEY (cloud transcription off)',
  );

  const wxRes = spawnSync(cfg.whisperx.path, ['--help'], {
    encoding: 'utf8',
    env: { ...process.env, ...(cfg.whisperx.hfToken ? { HF_TOKEN: cfg.whisperx.hfToken } : {}) },
    maxBuffer: 16 * 1024 * 1024,
  });
  const wxMissing = wxRes.error?.code === 'ENOENT';
  if (wxMissing) {
    out.push('⚪ WhisperX: not found (local transcription off; install whisperx or set WHISPERX_PATH)');
  } else if (wxRes.status === 0) {
    out.push(`✅ WhisperX: found (${cfg.whisperx.path}) · model ${cfg.whisperx.model}`);
  } else {
    out.push(`⚠️ WhisperX: found but \`--help\` failed (${tailError(wxRes) || 'unknown error'})`);
  }

  if (!cfg.whisperx.wantSpeakers) {
    out.push('⚪ Local speakers: off (--no-diarize)');
  } else if (cfg.whisperx.hfToken) {
    out.push('✅ Local speakers: HF_TOKEN set (pyannote speaker separation on)');
  } else {
    out.push('⚪ Local speakers: no HF_TOKEN — all lines go to one character (optional; see README › Local AI)');
  }

  if (!cfg.llm) {
    out.push(
      opts.noLlm
        ? '⚪ LLM: off (--no-llm)'
        : '⚪ LLM: no key or URL (set PACK_LLM_KEY / OPENAI_API_KEY, or use --local for Ollama)',
    );
  } else {
    out.push(
      `✅ LLM: ${cfg.llm.url} · model ${cfg.llm.model} · ${cfg.llm.key ? 'key set' : 'no key'}${cfg.llm.local ? ' (local)' : ''}`,
    );
    if (cfg.llm.local) {
      const modelsUrl = cfg.llm.url.replace(/\/chat\/completions\/?$/, '/models');
      try {
        const res = await fetch(modelsUrl, {
          headers: cfg.llm.key ? { authorization: `Bearer ${cfg.llm.key}` } : {},
          signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) {
          out.push(`   ⚠️ Local LLM endpoint answered HTTP ${res.status}`);
        } else {
          const data = await res.json().catch(() => ({}));
          const ids = Array.isArray(data?.data) ? data.data.map((m) => String(m?.id || '')) : [];
          const wanted = cfg.llm.model;
          const found = ids.some(
            (id) => id === wanted || id.replace(/:latest$/, '') === wanted || id === `${wanted}:latest`,
          );
          out.push(
            found
              ? `   ✅ Local LLM is reachable and "${wanted}" is installed.`
              : `   ⚠️ Local LLM is reachable, but "${wanted}" is not installed. Run: ollama pull ${wanted}`,
          );
        }
      } catch {
        out.push(`   ⚠️ Local LLM is not reachable. Start Ollama (\`ollama serve\`) and run: ollama pull ${cfg.llm.model}`);
      }
    }
  }

  out.push('');
  const notes = [];
  if (cfg.stt === 'deepgram' && !cfg.deepgram.key) notes.push('DEEPGRAM_API_KEY is missing');
  if (cfg.stt === 'whisperx' && wxMissing) notes.push('WhisperX is missing');
  out.push(`Transcription backend: ${cfg.stt}${notes.length ? ` (${notes.join('; ')})` : ''}`);
  out.push('Use --local (WhisperX + Ollama) or set DEEPGRAM_API_KEY (cloud) before packing.');
  return `Clip Packer setup check\n\n${out.join('\n')}`;
}

function parseJsonObject(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) s = s.slice(a, b + 1);
  return JSON.parse(s);
}

/** Ask an OpenAI-compatible chat model for a JSON object. */
async function chatJson(llm, system, user) {
  const call = async (withJsonFormat) => {
    const body = {
      model: llm.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0.6,
    };
    if (withJsonFormat) body.response_format = { type: 'json_object' };
    const headers = { 'content-type': 'application/json' };
    if (llm.key) headers.authorization = `Bearer ${llm.key}`;
    let res;
    try {
      res = await fetch(llm.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(llm.local ? 180000 : 90000),
      });
    } catch (err) {
      if (llm.local) {
        throw new Error(
          `could not reach the local LLM at ${llm.url} (${shortError(err)}). Is Ollama running? Start it and run: ollama pull ${llm.model}`,
        );
      }
      throw new Error(`Could not reach the LLM: ${shortError(err)}`);
    }
    const text = await res.text();
    return { res, text };
  };

  let { res, text } = await call(true);
  if (!res.ok && res.status === 400 && /response_format|json_object/i.test(text)) {
    ({ res, text } = await call(false));
  }
  if (!res.ok) {
    if (res.status === 401) throw new Error('The LLM rejected the API key. Check PACK_LLM_KEY.');
    throw new Error(`LLM request failed (${res.status}): ${apiErrorText(text).slice(0, 200)}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('The LLM returned invalid JSON.');
  }
  const content = data?.choices?.[0]?.message?.content;
  const raw = Array.isArray(content)
    ? content.map((c) => c?.text || '').join('')
    : String(content || '');
  return parseJsonObject(raw);
}

const CUT_SYSTEM =
  'You are a sharp video editor who cuts short funny clips for a party dubbing game. You pick the most entertaining, self-contained exchange. Reply with JSON only, no markdown.';

function buildCutPrompt(lines, target) {
  const rows = lines
    .map((l, i) => `[${i}] ${formatTime(l.start)}-${formatTime(l.end)} Speaker ${l.speaker}: ${l.text}`)
    .join('\n');
  return `Choose the best continuous part of this transcript for a dubbing party clip.

Rules:
- From the start of the first chosen line to the end of the last chosen line, the clip should be 10 to ${target} seconds long.
- Pick a complete exchange or joke that makes sense on its own, with a setup and a payoff.
- Funny, dramatic or surprising dialogue wins. Avoid long boring setup when you can.
- Use only the line numbers shown. Start at the first line of the moment and end at the last line.

Transcript (timestamps from the start of the source video):
${rows}

Reply with exactly: {"start_index": <number>, "end_index": <number>}`;
}

const META_SYSTEM =
  'You write short, punchy packaging for a party dubbing game: titles, taglines, character names, emojis and clean subtitles. Keep the language of the transcript. Reply with JSON only, no markdown.';

function buildMetaPrompt({ lines, duration, speakerCount, filename }) {
  const rows = lines.map((l, i) => `${i}. [Speaker ${l.speaker}] ${l.text}`).join('\n');
  return `Write package metadata for this dubbing clip. It is ${round2(duration)} seconds long and has ${speakerCount} speaker(s).

Lines (index. [speaker] subtitle):
${rows}

Return exactly this JSON shape:
{
  "title": "short, funny, specific title, max ${LIMITS.maxTitle} characters, no surrounding quotes",
  "tagline": "one short teaser line, max ${LIMITS.maxTagline} characters",
  "emoji": "one emoji that fits the clip",
  "characters": [{"speaker": 1, "name": "short character name, max ${LIMITS.maxName} characters", "emoji": "one emoji", "color": "#rrggbb"}],
  "lines": [{"i": 0, "text": "clean subtitle text, max 120 characters"}]
}

Rules:
- Include one character for every speaker number 1 to ${speakerCount}.
- Use these colors, one per character: ${PALETTE.join(', ')}.
- Keep every line index "i" exactly as listed. Do not merge, split, reorder or drop lines.
- In "lines", fix obvious transcription errors and drop filler words only when the meaning stays the same.
- Source file name (for context only): ${filename}`;
}

function cleanText(value, max) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max).trim() : '';
}

function cleanLabel(value, max) {
  return cleanText(value, max)
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .trim()
    .slice(0, max)
    .trim();
}

function cleanEmoji(value, fallback) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s) return fallback;
  const em = [...s].slice(0, 4).join('');
  return em || fallback;
}

function speakerNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const m = /\d+/.exec(String(value ?? ''));
  return m ? Number(m[0]) : NaN;
}

/** Merge the model's metadata with safe fallbacks and the game's limits. */
function applyMetadata(meta, { speakerCount, lines, fallbackTitle }) {
  const m = meta && typeof meta === 'object' ? meta : {};
  const title = cleanLabel(m.title, LIMITS.maxTitle) || fallbackTitle;
  const tagline = cleanLabel(m.tagline, LIMITS.maxTagline);
  const emoji = cleanEmoji(m.emoji, '🎬');

  const rawChars = Array.isArray(m.characters) ? m.characters : [];
  const characters = [];
  for (let n = 1; n <= speakerCount; n++) {
    const found = rawChars.find((c) => speakerNumber(c?.speaker) === n);
    const name =
      cleanLabel(found?.name, LIMITS.maxName) || (speakerCount > 1 ? `Speaker ${n}` : 'Character 1');
    const color = /^#[0-9a-f]{6}$/i.test(found?.color || '')
      ? String(found.color).toLowerCase()
      : PALETTE[(n - 1) % PALETTE.length];
    characters.push({
      id: `c${n}`,
      name,
      emoji: cleanEmoji(found?.emoji, speakerCount > 1 ? '🗣️' : '🙂'),
      color,
    });
  }

  // Optional cleaned subtitles from the model, keyed by line index.
  const textByIndex = new Map();
  if (Array.isArray(m.lines)) {
    for (const entry of m.lines) {
      const idx = Number(entry?.i ?? entry?.index);
      const text = cleanText(entry?.text, LIMITS.maxLineText);
      if (Number.isInteger(idx) && idx >= 0 && idx < lines.length && text) textByIndex.set(idx, text);
    }
  } else if (m.lines && typeof m.lines === 'object') {
    for (const [key, value] of Object.entries(m.lines)) {
      const idx = Number(key);
      const text = cleanText(value, LIMITS.maxLineText);
      if (Number.isInteger(idx) && idx >= 0 && idx < lines.length && text) textByIndex.set(idx, text);
    }
  }

  return {
    title,
    tagline,
    emoji,
    characters,
    lines: lines.map((l, i) => ({ ...l, text: textByIndex.get(i) || l.text })),
  };
}

// ------------------------------------------------------------------ packaging

function clampScriptLines(lines, duration) {
  const out = [];
  for (const l of lines) {
    if (l.start >= duration - 0.05) continue;
    const start = round2(Math.min(l.start, Math.max(0, duration - 0.3)));
    let end = round2(Math.min(l.end, duration));
    if (end - start < 0.3) end = round2(Math.min(duration, start + 0.3));
    if (end - start < 0.2) continue;
    out.push({ ...l, start, end });
  }
  return out;
}

/** Drop characters that no longer have a line, and renumber 1..K again. */
function compactCharacters(characters, lines) {
  const used = [];
  for (const l of lines) if (!used.includes(l.speaker)) used.push(l.speaker);
  const map = new Map(used.map((s, i) => [s, i + 1]));
  return {
    characters: used.map((s) => {
      const src = characters[s - 1] || { name: `Speaker ${s}`, emoji: '🙂', color: PALETTE[(s - 1) % PALETTE.length] };
      return { id: `c${map.get(s)}`, name: src.name, emoji: src.emoji, color: src.color };
    }),
    lines: lines.map((l) => ({ ...l, speaker: map.get(l.speaker) })),
  };
}

function makeSlug(opts, title, inputPath) {
  if (opts.name) return slugify(opts.name, 'clip');
  return (
    slugify(title, '') ||
    slugify(path.basename(inputPath).replace(/\.[^.]+$/, ''), 'clip')
  );
}

/** Choose the cut window (manual, AI, or fallback) and return {start,end,label}. */
async function chooseWindow({ opts, lines, sourceDuration, llm }) {
  const lead = 0.35;
  const tail = 0.5;

  if (opts.start !== undefined || opts.end !== undefined) {
    let start = opts.start ?? null;
    let end = opts.end ?? null;
    if (start !== null && start >= sourceDuration) {
      throw new Error(`--start ${start}s is past the end of the video (${formatTime(sourceDuration)}).`);
    }
    if (start !== null && end === null) end = Math.min(sourceDuration, start + LIMITS.maxDuration);
    if (end !== null && start === null) start = Math.max(0, end - LIMITS.maxDuration);
    start = Math.max(0, start);
    end = Math.min(sourceDuration, end);
    if (!(end - start >= 1)) throw new Error('The cut must be at least 1 second long.');
    if (end - start > LIMITS.maxDuration + 0.05) {
      throw new Error(
        `That cut is ${formatTime(end - start)} long; the game limit is ${formatTime(LIMITS.maxDuration)}. Shorten it with --start/--end.`,
      );
    }
    return { start: round3(start), end: round3(end), label: 'manual cut' };
  }

  const needsCut = opts.cut || sourceDuration > LIMITS.maxDuration + 0.05;
  if (!needsCut) return { start: 0, end: round3(sourceDuration), label: 'kept whole video' };

  const target = clamp(opts.length ?? DEFAULT_TARGET, 10, LIMITS.maxDuration);
  let chosen = null;
  let label = 'busiest speech window';
  if (llm) {
    try {
      console.log(llm.local ? '   Asking the local AI model which part to keep…' : '   Asking the AI which part to keep…');
      const answer = await chatJson(llm, CUT_SYSTEM, buildCutPrompt(lines, target));
      chosen = cutFromIndices(lines, answer?.start_index, answer?.end_index, sourceDuration);
      if (chosen) label = 'AI pick';
      else console.log('   AI cut was outside the limits; using the busiest speech window instead.');
    } catch (err) {
      console.log(`   AI cut failed (${shortError(err)}); using the busiest speech window instead.`);
    }
  }
  if (!chosen) chosen = chooseCutFallback(lines, sourceDuration, target);
  // Never exceed the game limit, even if the source is barely over 2:30.
  const end = Math.min(chosen.end, sourceDuration, chosen.start + LIMITS.maxDuration);
  const start = Math.max(0, Math.min(chosen.start, end - Math.min(1, end)));
  return { start: round3(start), end: round3(end), label: `${label} (${formatTime(end - start)} of ${formatTime(sourceDuration)})` };
}

/**
 * Run the whole packing pipeline.
 * @param {ReturnType<typeof parseArgs>} opts
 */
export async function packClip(opts) {
  const cfg = resolveConfig(opts, process.env);
  const { ffmpeg, ffprobe, llm, stt } = cfg;
  const input = path.resolve(opts.input);
  if (!fs.existsSync(input)) throw new Error(`Video not found: ${input}`);
  if (fs.statSync(input).isDirectory()) throw new Error(`That is a folder, not a video: ${input}`);

  if (stt === 'deepgram' && !cfg.deepgram.key) {
    throw new Error(
      'DEEPGRAM_API_KEY is missing. Create a key at https://console.deepgram.com/ and add DEEPGRAM_API_KEY=... to .env, or run with --local to use WhisperX on your GPU and Ollama for the LLM (see README › Clip Packer › Local AI).',
    );
  }

  console.log('🎬 Dub Party Clip Packer');
  console.log(`   Input: ${input}`);
  console.log(
    stt === 'whisperx'
      ? `   AI: local WhisperX (${cfg.whisperx.model})${llm ? ` + ${llm.local ? 'Ollama' : 'LLM'} (${llm.model})` : ' · no LLM'}`
      : `   AI: Deepgram (${cfg.deepgram.model})${llm ? ` + LLM (${llm.model})` : ' · no LLM'}`,
  );

  const info = probeVideo(input, ffprobe);
  console.log(
    `   Source: ${formatTime(info.duration)} · ${info.width}x${info.height}${info.hasAudio ? '' : ' · no audio'}`,
  );
  if (!info.hasAudio) {
    throw new Error('This video has no audio track, so there is nothing to transcribe. Add a clip with voices.');
  }
  if (!llm && !opts.noLlm) {
    console.log(
      '   No LLM key or URL found (PACK_LLM_KEY / OPENAI_API_KEY / PACK_LLM_URL). Using simple defaults for title, names and cut.',
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dubparty-pack-'));
  try {
    // 1. Audio for speech-to-text.
    console.log('1/5 Reading the audio…');
    const audio = extractAudio(input, tmpDir, ffmpeg, { preferWav: stt === 'whisperx' });
    console.log(`   Extracted ${formatTime(info.duration)} of audio (${formatBytes(audio.size)}).`);

    // 2. Transcription with speaker separation.
    let words;
    if (stt === 'deepgram') {
      console.log('2/5 Transcribing and separating speakers (Deepgram)…');
      words = await transcribeAudio({
        audio,
        opts: { model: cfg.deepgram.model, lang: cfg.lang },
        key: cfg.deepgram.key,
        base: cfg.deepgram.base,
      });
    } else {
      console.log(
        `2/5 Transcribing locally with WhisperX (${cfg.whisperx.model})… first run downloads the model, this can take a minute.`,
      );
      words = runWhisperx(audio, tmpDir, cfg, (msg) => console.log(msg));
    }
    if (!words.length) {
      throw new Error('No speech was found in this video. Check that the voices are audible.');
    }
    let lines = linesFromWords(words);
    if (!lines.length) throw new Error('No speech was found in this video.');
    lines = renumberSpeakers(limitSpeakers(lines, LIMITS.maxCharacters)).lines;

    // 3. Pick the part of the video to keep.
    console.log(
      opts.cut || info.duration > LIMITS.maxDuration + 0.05 || opts.start !== undefined || opts.end !== undefined
        ? '3/5 Choosing the best part…'
        : '3/5 Using the whole video…',
    );
    const win = await chooseWindow({ opts, lines, sourceDuration: info.duration, llm });
    console.log(`   Window: ${formatTime(win.start)} → ${formatTime(win.end)} · ${win.label}`);

    let timed = toTimedLines(lines, win.start, win.end);
    if (!timed.length) {
      throw new Error('No speech was found in the selected part. Choose another window with --start/--end.');
    }
    timed = limitLines(timed, LIMITS.maxLines);
    const numbered = renumberSpeakers(timed);
    timed = numbered.lines;
    const speakerCount = numbered.speakerCount;
    console.log(
      `   ${timed.length} line(s) · ${speakerCount} speaker(s) · ${words.length} words`,
    );

    // 4. Title, tagline, character names and cleaned subtitles.
    const fallbackTitle = titleFromFilename(input);
    let meta = null;
    if (llm) {
      console.log(
        llm.local
          ? '4/5 Asking the local AI for a title, tagline, character names and clean subtitles…'
          : '4/5 Asking AI for a title, tagline, character names and clean subtitles…',
      );
      try {
        meta = await chatJson(
          llm,
          META_SYSTEM,
          buildMetaPrompt({
            lines: timed,
            duration: win.end - win.start,
            speakerCount,
            filename: path.basename(input),
          }),
        );
      } catch (err) {
        meta = null;
        console.log(`   AI metadata failed (${shortError(err)}); using simple defaults.`);
      }
    } else {
      console.log('4/5 Building the script…');
    }
    const applied = applyMetadata(meta, { speakerCount, lines: timed, fallbackTitle });
    const slug = makeSlug(opts, applied.title, input);

    // 5. Transcode and package.
    console.log('5/5 Cutting, cleaning audio and packing the video…');
    const outDir = path.resolve(opts.out || 'packed');
    const stageDir = path.join(outDir, slug);
    fs.mkdirSync(stageDir, { recursive: true });
    const videoName = `${slug}.mp4`;
    const jsonName = `${slug}.json`;
    const videoPath = path.join(stageDir, videoName);
    const jsonPath = path.join(stageDir, jsonName);
    const zipPath = path.join(outDir, `${slug}.zip`);

    transcode({ input, output: videoPath, start: win.start, duration: win.end - win.start, ffmpeg });
    if (fs.statSync(videoPath).size > LIMITS.maxBytes) {
      console.log('   File is larger than 120 MB, encoding a little smaller…');
      transcode({ input, output: videoPath, start: win.start, duration: win.end - win.start, ffmpeg, crf: 28 });
    }
    if (fs.statSync(videoPath).size > LIMITS.maxBytes) {
      throw new Error(
        `The video is still ${formatBytes(fs.statSync(videoPath).size)} after compression; the game limit is 120 MB. Shorten the cut.`,
      );
    }

    const outInfo = probeVideo(videoPath, ffprobe);
    const outDuration = outInfo.duration || win.end - win.start;
    const clamped = clampScriptLines(applied.lines, outDuration);
    if (!clamped.length) throw new Error('The cut removed every line. Choose another window with --start/--end.');
    const compact = compactCharacters(applied.characters, clamped);

    const script = {
      title: applied.title,
      emoji: applied.emoji,
      tagline: applied.tagline,
      duration: round2(outDuration),
      characters: compact.characters,
      lines: compact.lines.map((l) => ({
        characterId: `c${l.speaker}`,
        text: l.text,
        start: l.start,
        end: l.end,
      })),
    };
    const jsonText = `${JSON.stringify(script, null, 2)}\n`;
    fs.writeFileSync(jsonPath, jsonText);

    fs.writeFileSync(
      zipPath,
      createZip([
        { name: videoName, data: fs.readFileSync(videoPath) },
        { name: jsonName, data: Buffer.from(jsonText, 'utf8') },
      ]),
    );

    let clipsPaths = null;
    if (opts.clips) {
      const clipsDir = path.resolve(opts.clips);
      fs.mkdirSync(clipsDir, { recursive: true });
      clipsPaths = {
        videoPath: path.join(clipsDir, videoName),
        jsonPath: path.join(clipsDir, jsonName),
      };
      fs.copyFileSync(videoPath, clipsPaths.videoPath);
      fs.copyFileSync(jsonPath, clipsPaths.jsonPath);
    }

    return {
      title: applied.title,
      slug,
      duration: round2(outDuration),
      lineCount: script.lines.length,
      characterCount: script.characters.length,
      videoSize: fs.statSync(videoPath).size,
      window: { start: win.start, end: win.end, label: win.label },
      stageDir,
      videoPath,
      jsonPath,
      zipPath,
      clipsPaths,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------ wizard

class WizardAbort extends Error {}

/** Line prompter that works in a terminal and with piped answers. */
function createPrompter(input = process.stdin, output = process.stdout) {
  let buffer = '';
  let ended = false;
  const lines = [];
  const waiters = [];
  const onData = (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      if (waiters.length) waiters.shift().resolve(line);
      else lines.push(line);
    }
  };
  const onEnd = () => {
    ended = true;
    if (buffer.length) {
      const line = buffer;
      buffer = '';
      if (waiters.length) waiters.shift().resolve(line);
      else lines.push(line);
    }
    while (waiters.length) waiters.shift().reject(new WizardAbort('No more input.'));
  };
  input.setEncoding?.('utf8');
  input.on('data', onData);
  input.on('end', onEnd);

  const write = (text) => output.write(text);
  const log = (text = '') => write(`${text}\n`);
  const nextLine = () => {
    if (lines.length) return Promise.resolve(lines.shift());
    if (ended) return Promise.reject(new WizardAbort('No more input.'));
    return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
  };
  const ask = async (question, def = '') => {
    write(`${question}${def !== '' ? ` [${def}]` : ''} `);
    const line = (await nextLine()).trim();
    return line === '' ? def : line;
  };
  const askYesNo = async (question, def = true) => {
    for (;;) {
      const raw = (await ask(question, def ? 'Y' : 'n')).toLowerCase();
      if (raw === 'y' || raw === 'yes') return true;
      if (raw === 'n' || raw === 'no') return false;
      log('Please answer y or n.');
    }
  };
  const askChoice = async (question, count, def) => {
    for (;;) {
      const raw = await ask(question, String(def));
      const n = Number(raw);
      if (Number.isInteger(n) && n >= 1 && n <= count) return n;
      log(`Please enter a number from 1 to ${count}.`);
    }
  };
  const askNumber = async (question, { def, min = -Infinity, max = Infinity } = {}) => {
    for (;;) {
      const raw = await ask(question, def === undefined ? '' : String(def));
      const n = Number(raw);
      if (raw !== '' && Number.isFinite(n) && n >= min && n <= max) return n;
      if (Number.isFinite(min) && Number.isFinite(max)) log(`Please enter a number from ${min} to ${max}.`);
      else if (Number.isFinite(min)) log(`Please enter a number of at least ${min}.`);
      else log('Please enter a number.');
    }
  };
  const close = () => {
    input.removeListener('data', onData);
    input.removeListener('end', onEnd);
    input.pause?.();
  };
  return { write, log, ask, askYesNo, askChoice, askNumber, close };
}

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mkv', '.mov', '.webm', '.m4v', '.avi']);

/** List video files in the given folders (not recursive), sorted by path. */
export function findVideoChoices(dirs = [process.cwd(), 'clips']) {
  const found = [];
  for (const dir of dirs) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !VIDEO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      const full = path.resolve(dir, entry.name);
      if (!found.includes(full)) found.push(full);
    }
  }
  return found.sort((a, b) => a.localeCompare(b));
}

function cleanPathInput(raw) {
  return String(raw || '').trim().replace(/^["']|["']$/g, '');
}

/**
 * Interactive step-by-step setup. `--wizard` runs it; in a terminal it also
 * starts when no video is given. Answers become the same options as the flags.
 */
export async function runWizard(initialOpts = {}) {
  const p = createPrompter();
  const onSigint = () => {
    p.log('\nWizard cancelled.');
    p.close();
    process.exit(130);
  };
  process.once('SIGINT', onSigint);
  let finalOpts;
  try {
    p.log('🎬 Dub Party Clip Packer — wizard');
    p.log('Press Enter to accept [defaults]. Ctrl+C quits.');
    p.log('');

    // 1. Video
    let input = initialOpts.input ? path.resolve(cleanPathInput(initialOpts.input)) : '';
    const clipsDefault = initialOpts.clips || 'clips';
    if (!input) {
      const videos = findVideoChoices([process.cwd(), path.resolve(clipsDefault)]);
      if (videos.length) {
        p.log('Videos found:');
        videos.forEach((file, i) => {
          const rel = path.relative(process.cwd(), file) || file;
          p.log(`  ${i + 1}) ${rel}`);
        });
        const answer = cleanPathInput(await p.ask('Pick a video (number or path)', '1'));
        const num = Number(answer);
        if (Number.isInteger(num) && num >= 1 && num <= videos.length) input = videos[num - 1];
        else input = path.resolve(answer);
      } else {
        p.log('No video files found here or in ./clips.');
        input = path.resolve(cleanPathInput(await p.ask('Path to the video', '')));
      }
    }
    while (!input || !fs.existsSync(input) || fs.statSync(input).isDirectory()) {
      p.log(`Video not found: ${input || '(empty)'}`);
      input = path.resolve(cleanPathInput(await p.ask('Path to the video', '')));
    }

    // 2. Local or cloud AI
    p.log('');
    p.log('AI setup:');
    p.log('  1) Local AI — WhisperX speech-to-text + Ollama chat model (no cloud keys)');
    p.log('  2) Cloud — Deepgram speech-to-text + optional OpenAI-compatible chat model');
    const cloudKey = process.env.DEEPGRAM_API_KEY || '';
    let modeDefault = 1;
    if (initialOpts.local || initialOpts.stt === 'whisperx') modeDefault = 1;
    else if (initialOpts.stt === 'deepgram') modeDefault = 2;
    else if (cloudKey) modeDefault = 2;
    let mode = await p.askChoice('Choose 1 or 2', 2, modeDefault);
    if (mode === 2 && !cloudKey) {
      p.log('  DEEPGRAM_API_KEY is not set. Add it to .env (https://console.deepgram.com/) or use local AI.');
      mode = await p.askChoice('Choose 1 or 2', 2, 1);
      if (mode === 2) {
        throw new Error('DEEPGRAM_API_KEY is missing. Add it to .env, or run the wizard again and choose Local AI.');
      }
    }
    const local = mode === 1;

    // 3. Speech model and chat model
    let noLlm = Boolean(initialOpts.noLlm);
    let whisperModel = initialOpts.whisperModel || process.env.WHISPERX_MODEL || 'medium';
    if (local) {
      whisperModel = (await p.ask('Whisper model (tiny, base, small, medium, large-v3)', whisperModel)).trim() || 'medium';
      if (!noLlm) {
        const ollamaModel = process.env.PACK_LLM_MODEL || 'qwen2.5:7b';
        noLlm = !(await p.askYesNo(`Use Ollama (${ollamaModel}) for the title, names and cut pick?`, true));
      }
      p.log(
        process.env.HF_TOKEN || process.env.HUGGINGFACE_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN
          ? '  Speaker separation: on (HF_TOKEN found).'
          : '  Speaker separation: off — no HF_TOKEN, so all lines go to one character. See README › Clip Packer › Local AI.',
      );
    } else if (!noLlm) {
      const hasLlm = Boolean(process.env.PACK_LLM_KEY || process.env.OPENAI_API_KEY || process.env.PACK_LLM_URL);
      if (hasLlm) {
        noLlm = !(await p.askYesNo('Use the AI chat model for the title, names and cut pick?', true));
      } else {
        p.log('No LLM key found (PACK_LLM_KEY / OPENAI_API_KEY): simple defaults will be used for title, names and cut.');
      }
    }

    // 4. Which part
    p.log('');
    p.log('Which part of the video?');
    p.log('  1) Whole clip (videos over 2:30 still keep their best 2:30)');
    p.log('  2) Let AI pick the best part');
    p.log('  3) I choose start and end times');
    const partDefault = initialOpts.cut ? 2 : initialOpts.start !== undefined || initialOpts.end !== undefined ? 3 : 1;
    const part = await p.askChoice('Choose 1, 2 or 3', 3, partDefault);
    let cut = false;
    let length = initialOpts.length;
    let start = initialOpts.start;
    let end = initialOpts.end;
    if (part === 2) {
      cut = true;
      length = await p.askNumber(`Target length in seconds (10–${LIMITS.maxDuration})`, {
        def: initialOpts.length ?? DEFAULT_TARGET,
        min: 10,
        max: LIMITS.maxDuration,
      });
    } else if (part === 3) {
      let duration = null;
      try {
        duration = probeVideo(input, process.env.FFPROBE_PATH || 'ffprobe').duration;
      } catch {
        /* duration is optional for the questions */
      }
      const whole = duration ? Math.floor(duration) : null;
      start = await p.askNumber('Start time in seconds', {
        def: initialOpts.start ?? 0,
        min: 0,
        max: whole ?? 100000,
      });
      end = await p.askNumber(whole ? `End time in seconds (up to ${whole})` : 'End time in seconds', {
        def: initialOpts.end ?? (whole ?? Math.ceil(start) + 30),
        min: start + 0.5,
        max: 100000,
      });
      if (end > LIMITS.maxDuration) {
        p.log(`  Note: the game limit is ${LIMITS.maxDuration} seconds; the clip will be shortened.`);
      }
    }

    // 5. Output folders
    p.log('');
    const defaultOut = initialOpts.out || 'packed';
    const out = (await p.ask('Output folder (MP4, JSON and ZIP)', defaultOut)).trim() || defaultOut;
    let clips = initialOpts.clips;
    if (await p.askYesNo(`Copy the finished clip into the clips folder (${clipsDefault})?`, true)) {
      clips = (await p.ask('Clips folder', clipsDefault)).trim() || clipsDefault;
    }

    // 6. Summary and confirm
    const preview = resolveConfig(
      { ...initialOpts, local, stt: local ? 'whisperx' : 'deepgram', noLlm, cut, length, start, end, whisperModel },
      process.env,
    );
    p.log('');
    p.log('Ready to pack:');
    p.log(`  Video:      ${input}`);
    p.log(
      `  Speech:     ${local ? `local WhisperX (${preview.whisperx.model})` : `cloud Deepgram (${preview.deepgram.model})`}`,
    );
    if (local) {
      p.log(
        `  Speakers:   ${preview.whisperx.diarize ? 'on (HF_TOKEN set)' : preview.whisperx.wantSpeakers ? 'off (no HF_TOKEN)' : 'off (--no-diarize)'}`,
      );
    }
    p.log(`  Chat model: ${preview.llm ? `${preview.llm.local ? 'Ollama' : 'LLM'} (${preview.llm.model})` : 'off — simple defaults'}`);
    p.log(
      `  Part:       ${cut ? `AI picks about ${length} seconds` : start !== undefined || end !== undefined ? `${start}s to ${end}s` : 'whole clip (auto best part if over 2:30)'}`,
    );
    p.log(`  Output:     ${out}`);
    p.log(`  Clips:      ${clips || 'not copied'}`);
    p.log('');
    if (!(await p.askYesNo('Start packing?', true))) {
      p.log('Cancelled.');
      return undefined;
    }

    finalOpts = {
      ...initialOpts,
      input,
      out,
      clips,
      local,
      stt: local ? 'whisperx' : 'deepgram',
      noLlm,
      cut,
      length,
      start,
      end,
      whisperModel,
    };
  } catch (err) {
    if (err instanceof WizardAbort) {
      p.log('\nWizard cancelled.');
      return undefined;
    }
    throw err;
  } finally {
    process.removeListener('SIGINT', onSigint);
    p.close();
  }
  return packClip(finalOpts);
}

// ------------------------------------------------------------------ CLI

function printResult(res) {
  console.log('');
  console.log(
    `✅ Done! "${res.title}" — ${res.lineCount} line(s), ${res.characterCount} character(s), ${formatTime(res.duration)}, ${formatBytes(res.videoSize)}`,
  );
  console.log(`   Folder:  ${res.stageDir}`);
  console.log(`   Package: ${res.zipPath}`);
  if (res.clipsPaths) {
    console.log(`   Copied into the clips folder: ${res.clipsPaths.videoPath}`);
  } else {
    console.log(`   To use it now: unzip ${res.zipPath} into your clips/ folder (or copy the files from the folder).`);
  }
}

async function main(argv) {
  loadDotEnv();
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`Error: ${err.message}\n`);
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (opts.help) {
    console.log(usage());
    return;
  }
  if (opts.check) {
    console.log('Checking tools (WhisperX may take a few seconds to start)…');
    console.log('');
    console.log(await checkSetup(opts));
    return;
  }
  if (opts.wizard || (!opts.input && process.stdin.isTTY && process.stdout.isTTY)) {
    try {
      const res = await runWizard(opts);
      if (res) printResult(res);
    } catch (err) {
      console.error(`\nError: ${err?.message || err}`);
      process.exitCode = 1;
    }
    return;
  }
  if (!opts.input) {
    console.error('Error: give a video file, or run `npm run pack -- --wizard` for step-by-step questions.\n');
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  try {
    const res = await packClip(opts);
    printResult(res);
  } catch (err) {
    console.error(`\nError: ${err?.message || err}`);
    process.exitCode = 1;
  }
}

const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) void main(process.argv.slice(2));
