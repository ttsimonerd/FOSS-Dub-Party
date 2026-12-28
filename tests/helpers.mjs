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

/** Spawn a real server process on a free port with an isolated data dir. */
export async function startServer() {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dubparty-test-'));
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir },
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
