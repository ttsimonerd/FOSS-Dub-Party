import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { io } from 'socket.io-client';

export const ROOT = path.join(import.meta.dirname, '..');

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Scripts for the two test videos placed in the temporary clips folder. */
export const FIXTURE_CLIPS = {
  'dungeon-intern': {
    title: 'Dungeon Intern',
    emoji: '🗡️',
    tagline: 'Probationary goblin, full-time vibes',
    duration: 16,
    characters: [
      { id: 'thaldar', name: 'Thaldar', emoji: '🧙', color: '#ffd23f' },
      { id: 'pip', name: 'Pip', emoji: '🐸', color: '#35d4f0' },
      { id: 'moss', name: 'Moss', emoji: '🪨', color: '#4ade80' },
    ],
    lines: [
      { characterId: 'thaldar', text: 'You turned her against me!', start: 1, end: 3.5 },
      { characterId: 'pip', text: 'I just showed her the snack drawer.', start: 4, end: 6.5 },
      { characterId: 'moss', text: 'The dungeon has a snack drawer?', start: 7, end: 9.2 },
      { characterId: 'thaldar', text: 'Focus, people!', start: 9.8, end: 11.6 },
      { characterId: 'pip', text: 'Sorry, boss.', start: 12, end: 13.5 },
    ],
  },
  'lunar-diner': {
    title: 'Lunar Diner',
    emoji: '🌙',
    tagline: 'Last order at the edge of the moon',
    duration: 12,
    characters: [
      { id: 'wren', name: 'Wren', emoji: '👩‍🚀', color: '#ff6fb5' },
      { id: 'clem', name: 'Clem', emoji: '🤖', color: '#35d4f0' },
    ],
    lines: [
      { characterId: 'wren', text: 'One meteor burger, hold the dust.', start: 0.8, end: 3.2 },
      { characterId: 'clem', text: 'Beep. That will be three moon rocks.', start: 3.8, end: 6.6 },
      { characterId: 'wren', text: 'Put it on my tab... again.', start: 7.2, end: 9.4 },
      { characterId: 'clem', text: 'Tab: declined.', start: 10, end: 11.4 },
    ],
  },
};

/** Write the tiny placeholder videos + script files used by the tests. */
export function writeFixtureClips(clipsDir) {
  fs.mkdirSync(clipsDir, { recursive: true });
  const bytes = Buffer.concat([Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]), Buffer.alloc(4096)]);
  for (const [base, script] of Object.entries(FIXTURE_CLIPS)) {
    fs.writeFileSync(path.join(clipsDir, `${base}.mp4`), bytes);
    fs.writeFileSync(path.join(clipsDir, `${base}.json`), JSON.stringify(script, null, 2));
  }
}

/** Spawn a real server process on a free port with an isolated data dir and clips folder. */
export async function startServer() {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dubparty-test-'));
  const clipsDir = path.join(dir, 'clips');
  writeFixtureClips(clipsDir);
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dir,
      CLIPS_DIR: clipsDir,
      PUBLIC_URL: `http://127.0.0.1:${port}`,
      SESSION_SECRET: 'test-session-secret',
      DISCORD_BOT_TOKEN: 'test-bot-token',
      DISCORD_BOT_DISABLED: '1',
      DISCORD_CLIENT_ID: '',
      DISCORD_CLIENT_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (d) => (logs += d));
  child.stderr.on('data', (d) => (logs += d));

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 10_000;
  for (;;) {
    if (child.exitCode != null) throw new Error(`Server exited early:\n${logs}`);
    try {
      const res = await fetch(`${base}/healthz`);
      if (res.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`Server did not start in time:\n${logs}`);
    }
    await sleep(80);
  }

  return {
    port,
    base,
    dir,
    clipsDir,
    child,
    logs: () => logs,
    stop: async () => {
      if (child.exitCode != null) return;
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 2000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

/** A thin socket.io test client that tracks the latest room:state. */
export class Peer {
  constructor(base) {
    this.sock = io(base, { transports: ['websocket'], forceNew: true, reconnection: false });
    this.latest = null;
    this.closed = false;
    this.waiters = new Set();
    this.sock.on('room:state', (state) => {
      this.latest = state;
      this.notify();
    });
    this.sock.on('room:closed', () => {
      this.closed = true;
      this.notify();
    });
    this.sock.on('room:replaced', () => {
      this.replaced = true;
    });
    this.sock.on('room:kicked', ({ code } = {}) => {
      this.kicked = { code };
      this.notify();
    });
  }

  notify() {
    for (const fn of [...this.waiters]) fn();
  }

  ready() {
    return new Promise((resolve, reject) => {
      if (this.sock.connected) return resolve();
      this.sock.once('connect', resolve);
      this.sock.once('connect_error', reject);
    });
  }

  call(event, payload = {}) {
    return new Promise((resolve, reject) => {
      this.sock.timeout(6000).emit(event, payload, (err, res) => {
        if (err) return reject(new Error(`${event} timed out`));
        resolve(res || {});
      });
    });
  }

  async ok(event, payload = {}) {
    const res = await this.call(event, payload);
    if (res.error) throw new Error(`${event} failed: ${res.error}`);
    return res;
  }

  waitFor(pred, label = 'state', timeout = 8000) {
    return new Promise((resolve, reject) => {
      const check = () => {
        if (this.latest && pred(this.latest)) {
          cleanup();
          resolve(this.latest);
        }
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for ${label}. Last phase: ${this.latest?.phase}`));
      }, timeout);
      const cleanup = () => {
        clearTimeout(timer);
        this.waiters.delete(check);
      };
      this.waiters.add(check);
      check();
    });
  }

  close() {
    try {
      this.sock.close();
    } catch {
      /* ignore */
    }
  }
}

/** Upload one fake take for every line assigned to `playerId`. */
export async function uploadOwnTakes(peer, state, playerId, size = 320) {
  const uploaded = [];
  for (const [idx, line] of state.clip.lines.entries()) {
    if (!(state.cast[line.characterId] || []).includes(playerId)) continue;
    const res = await peer.ok('take:upload', {
      lineIndex: idx,
      mime: 'audio/webm',
      buffer: new Uint8Array(size).fill(7),
      durationMs: 1500,
      score: 80,
      onsetMs: 100,
      endMs: 900,
      offsetMs: 0,
    });
    uploaded.push({ idx, takeId: res.takeId });
  }
  return uploaded;
}
