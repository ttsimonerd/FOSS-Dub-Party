import express from 'express';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Server } from 'socket.io';
import { createClipStore } from './clips.js';
import { detectSpeechFile } from './speech.js';
import { buildDubVideo, cleanupDubVideo } from './video-export.js';
import { registerRealtime } from './realtime.js';
import { createDiscordAuth } from './discord.js';
import { startBot } from './bot.js';

const ROOT = path.join(import.meta.dirname, '..');
const DIST = path.join(ROOT, 'dist');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const MAX_UPLOAD_BYTES = 120 * 1024 * 1024;
const PUBLIC_URL = String(process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const HTTPS_KEY = process.env.HTTPS_KEY || '';
const HTTPS_CERT = process.env.HTTPS_CERT || '';
const USE_HTTPS = !!(HTTPS_KEY && HTTPS_CERT);
const SCHEME = USE_HTTPS ? 'https' : 'http';

fs.mkdirSync(DATA_DIR, { recursive: true });

const clipStore = createClipStore(DATA_DIR);
/** takeId -> { buffer, mime, roomCode } (shared with the realtime layer) */
const takes = new Map();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

let server;
if (USE_HTTPS) {
  let tls;
  try {
    tls = { key: fs.readFileSync(HTTPS_KEY), cert: fs.readFileSync(HTTPS_CERT) };
  } catch (err) {
    console.error('[server] could not read HTTPS_KEY / HTTPS_CERT:', err?.message || err);
    process.exit(1);
  }
  server = https.createServer(tls, app);
} else {
  server = http.createServer(app);
}
const io = new Server(server, {
  maxHttpBufferSize: 5 * 1024 * 1024,
  pingInterval: 20_000,
  pingTimeout: 25_000,
});

function getPublicBase(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  return `${proto}://${req.get('host')}`;
}

const discordAuth = createDiscordAuth({ app, getPublicBase });

// Attach the verified Discord profile (if logged in) to each socket.
io.use((socket, next) => {
  const user = discordAuth.userFromCookieHeader(socket.handshake.headers.cookie);
  if (user) {
    socket.data.discordUser = {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
    };
  }
  next();
});

const realtime = registerRealtime({ io, clipStore, takes });

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.get('/healthz', (_req, res) => {
  res.json({ ok: true, name: 'dub-party', time: new Date().toISOString() });
});

// ------------------------------------------------------------- clip library

app.get('/api/clips', (req, res) => {
  const { builtin, custom } = clipStore.list();
  const owner = ownerTokenFrom(req);
  res.json({
    builtin,
    custom: custom.map((c) => ({ ...clipStore.publicCustomClip(c), owned: !!owner && c.ownerToken === owner })),
  });
});

function ownerTokenFrom(req) {
  const token = String(req.get('x-owner-token') || '');
  return token.length >= 8 && token.length <= 120 ? token : null;
}

// Folder clips: list every video in the clips folder (with its script, if written yet).
app.get('/api/library', (_req, res) => {
  res.json({ videos: clipStore.listLibraryFiles() });
});

// Talk-part detection (no AI): reads the audio with ffmpeg and finds loud speech parts.
const segmentCache = new Map();
let analyzeQueue = Promise.resolve();

function queueAnalysis(task) {
  const run = analyzeQueue.then(task, task);
  analyzeQueue = run.catch(() => {});
  return run;
}

async function sendSegments(res, file) {
  let stat;
  try {
    stat = fs.statSync(file.full);
  } catch {
    return res.status(404).json({ error: 'Video not found.' });
  }
  const key = `${file.full}|${stat.mtimeMs}|${stat.size}`;
  const cached = segmentCache.get(key);
  if (cached) return res.json(cached);
  try {
    const result = await queueAnalysis(() => detectSpeechFile(file.full));
    if (result.error) {
      return res.status(result.code === 'ffmpeg-missing' ? 503 : 500).json({ error: result.error });
    }
    const payload = { segments: result.segments, duration: result.duration, reason: result.reason };
    if (segmentCache.size > 60) segmentCache.clear();
    segmentCache.set(key, payload);
    res.json(payload);
  } catch (err) {
    console.error('[segments]', err);
    res.status(500).json({ error: 'Could not find the talk parts. Add lines by hand.' });
  }
}

app.get('/api/library/:filename/segments', (req, res) => {
  const file = clipStore.resolveFolderVideo(String(req.params.filename || ''));
  if (!file) return res.status(404).json({ error: 'That video is not in the clips folder.' });
  void sendSegments(res, file);
});

app.get('/api/uploads/:filename/segments', (req, res) => {
  const file = clipStore.resolveUploadFile(String(req.params.filename || ''));
  if (!file) return res.status(404).json({ error: 'That uploaded video was not found. Upload it again.' });
  void sendSegments(res, file);
});

// Save the script (lines + timing) for a video in the clips folder.
app.put('/api/library/:filename', express.json({ limit: '256kb' }), (req, res) => {
  const result = clipStore.saveFolderScript(String(req.params.filename || ''), req.body);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json({ clip: result.clip });
});

app.post(
  '/api/uploads',
  express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }),
  (req, res) => {
    try {
      const ext = String(req.query.ext || '').toLowerCase();
      if (!['mp4', 'webm', 'm4v'].includes(ext)) {
        return res.status(400).json({ error: 'Unsupported video format. Use MP4 or WebM.' });
      }
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length < 1024) {
        return res.status(400).json({ error: 'Upload a video file (MP4 or WebM).' });
      }
      if (body.length > MAX_UPLOAD_BYTES) {
        return res.status(413).json({ error: 'Video is larger than 120 MB.' });
      }
      const name = `${crypto.randomBytes(12).toString('hex')}.${ext}`;
      fs.writeFileSync(path.join(clipStore.uploadsDir, name), body);
      res.json({ url: `/uploads/${name}`, size: body.length });
    } catch (err) {
      console.error('[upload]', err);
      res.status(500).json({ error: 'Upload failed. Try again.' });
    }
  },
);

// Uploaded videos that were never published are removed after a day.
clipStore.pruneUploads(24);
setInterval(() => clipStore.pruneUploads(24), 6 * 3600 * 1000).unref();

app.post('/api/clips', express.json({ limit: '256kb' }), (req, res) => {
  const ownerToken = ownerTokenFrom(req);
  if (!ownerToken) return res.status(401).json({ error: 'Missing creator token. Reload the page and try again.' });
  const result = clipStore.addCustomClip(req.body, ownerToken);
  if (result.error) return res.status(400).json({ error: result.error });
  res.status(201).json({ clip: clipStore.publicCustomClip(result.clip) });
});

app.delete('/api/clips/:id', (req, res) => {
  const ownerToken = ownerTokenFrom(req);
  if (!ownerToken) return res.status(401).json({ error: 'Missing creator token.' });
  const result = clipStore.deleteCustomClip(String(req.params.id || ''), ownerToken);
  if (result.error) return res.status(403).json({ error: result.error });
  res.json({ ok: true });
});

// Uploaded videos and folder videos (express.static supports range requests).
app.use(
  '/uploads',
  express.static(clipStore.uploadsDir, {
    index: false,
    fallthrough: false,
    setHeaders: (res) => res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'),
  }),
);
app.use(
  '/clips',
  express.static(clipStore.folderDir, {
    index: false,
    fallthrough: false,
    setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
  }),
);

// ------------------------------------------------------------- discord bot API

app.post('/api/discord/room', express.json({ limit: '64kb' }), (req, res) => {
  const expected = discordAuth.botToken;
  if (!expected) {
    return res.status(404).json({ error: 'The Discord bot is not configured on this server.' });
  }
  const got = String(req.get('x-bot-token') || '');
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: 'Bad bot token.' });
  }
  const result = realtime.createDiscordRoom(req.body || {});
  if (result.error) return res.status(400).json({ error: result.error });
  const base = PUBLIC_URL || safePublicUrl(req.body?.publicUrl) || getPublicBase(req);
  res.json({ code: result.code, url: `${base}/r/${result.code}` });
});

function safePublicUrl(raw) {
  const s = String(raw || '').replace(/\/+$/, '');
  return /^https?:\/\/[^\s/]+$/i.test(s) ? s : '';
}

// ------------------------------------------------------------- takes + rooms

app.get('/api/takes/:id', (req, res) => {
  const id = String(req.params.id || '');
  const take = /^[a-f0-9]{24}$/.test(id) ? takes.get(id) : null;
  if (!take) return res.status(404).json({ error: 'Take not found. It may have expired.' });
  res.setHeader('Content-Type', take.mime);
  res.setHeader('Content-Length', take.buffer.length);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.end(take.buffer);
});

// Mix the chosen takes into the clip with ffmpeg and download one MP4.
let exportQueue = Promise.resolve();
function queueExport(task) {
  const run = exportQueue.then(task, task);
  exportQueue = run.catch(() => {});
  return run;
}

app.get('/api/rooms/:code/dub.mp4', async (req, res) => {
  try {
    const code = String(req.params.code || '').toUpperCase();
    const room = /^[A-Z]{4}$/.test(code) ? realtime.rooms.get(code) : null;
    if (!room) return res.status(404).json({ error: 'That party has closed.' });
    if (!['premiere', 'voting', 'results'].includes(room.phase)) {
      return res.status(409).json({ error: 'The dub is not ready yet. Finish the recording first.' });
    }
    const chosen = realtime.premiereTakes(room);
    if (!chosen.length) return res.status(409).json({ error: 'No takes have been recorded for this round yet.' });
    const videoFile = clipStore.resolveFileByUrl(room.clip.videoUrl);
    if (!videoFile) return res.status(404).json({ error: 'The clip video file is missing.' });
    const backingFile = room.clip.backingUrl ? clipStore.resolveFileByUrl(room.clip.backingUrl) : null;
    const result = await queueExport(() =>
      buildDubVideo({ videoFile, backingFile, clip: room.clip, takes: chosen, autoLevel: room.settings.autoLevel }),
    );
    if (result.error) {
      return res.status(result.code === 'ffmpeg-missing' ? 503 : 500).json({ error: result.error });
    }
    const safeName = `dub-party-${String(room.clip.id || room.code).replace(/[^a-z0-9-_]+/gi, '-').slice(0, 40) || room.code}.mp4`;
    res.setHeader('Cache-Control', 'no-store');
    res.download(result.file, safeName, (err) => {
      cleanupDubVideo(result);
      if (err && !res.headersSent) res.status(500).json({ error: 'Could not send the video.' });
      else if (err) console.error('[dub-export] send failed:', err.message);
    });
  } catch (err) {
    console.error('[dub-export]', err);
    if (!res.headersSent) res.status(500).json({ error: 'Could not build the video.' });
  }
});

// ------------------------------------------------------------- static client

if (fs.existsSync(DIST)) {
  app.use(express.static(DIST, { index: false, maxAge: '1h' }));
}

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// SPA fallback for client-side routes (/r/CODE, /maker, /how).
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const indexFile = path.join(DIST, 'index.html');
  if (!fs.existsSync(indexFile)) {
    return res
      .status(200)
      .type('text/plain')
      .send('Dub Party API is running. Build the client with "npm run build", then restart the server.');
  }
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(indexFile);
});

// Error handler (including express.static 404s and oversized uploads).
app.use((err, _req, res, _next) => {
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'That file is too large.' });
  if (err?.status === 404) return res.status(404).json({ error: 'Not found' });
  if (err) {
    console.error('[server]', err);
    if (!res.headersSent) res.status(500).json({ error: 'Server error.' });
  }
});

server.listen(PORT, HOST, () => {
  const { builtin, custom } = clipStore.list();
  console.log(`\n  🎙️  Dub Party server running at ${SCHEME}://localhost:${PORT}`);
  console.log(`      Data directory: ${DATA_DIR}`);
  console.log(`      Clips folder: ${clipStore.folderDir} (${builtin.length} ready) · Community clips: ${custom.length}`);
  console.log(`      Discord login: ${discordAuth.enabled ? 'on' : 'off (set DISCORD_CLIENT_ID + DISCORD_CLIENT_SECRET)'} · Bot: ${discordAuth.botToken ? 'on' : 'off'}\n`);
  if (discordAuth.botToken && process.env.DISCORD_BOT_DISABLED !== '1') {
    void startBot({
      token: discordAuth.botToken,
      clientId: process.env.DISCORD_CLIENT_ID || '',
      guildId: process.env.DISCORD_GUILD_ID || '',
      internalUrl: process.env.INTERNAL_URL || `${SCHEME}://127.0.0.1:${PORT}`,
      publicUrl: PUBLIC_URL || `${SCHEME}://localhost:${PORT}`,
      allowSelfSignedInternal: USE_HTTPS && !process.env.INTERNAL_URL,
    });
  }
});

function shutdown() {
  io.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
