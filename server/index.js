import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Server } from 'socket.io';
import { createClipStore } from './clips.js';
import { registerRealtime } from './realtime.js';

const ROOT = path.join(import.meta.dirname, '..');
const DIST = path.join(ROOT, 'dist');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const MAX_UPLOAD_BYTES = 120 * 1024 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });

const clipStore = createClipStore(DATA_DIR);
/** takeId -> { buffer, mime, roomCode } (shared with the realtime layer) */
const takes = new Map();

const app = express();
app.disable('x-powered-by');

const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 5 * 1024 * 1024,
  pingInterval: 20_000,
  pingTimeout: 25_000,
});

registerRealtime({ io, clipStore, takes });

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

function ownerTokenFrom(req) {
  const token = String(req.get('x-owner-token') || '');
  return token.length >= 8 && token.length <= 120 ? token : null;
}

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

// Uploaded videos (supports range requests through express.static).
app.use(
  '/uploads',
  express.static(clipStore.uploadsDir, {
    index: false,
    fallthrough: false,
    setHeaders: (res) => res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'),
  }),
);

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
  console.log(`\n  🎙️  Dub Party server running at http://localhost:${PORT}`);
  console.log(`      Data directory: ${DATA_DIR}`);
  console.log(`      Built-in clips: ${clipStore.builtin.length} · Custom clips: ${clipStore.list().custom.length}\n`);
});

function shutdown() {
  io.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
