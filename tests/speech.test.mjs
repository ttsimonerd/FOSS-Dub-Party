import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { analyzeSamples, detectSpeechFile } from '../server/speech.js';

const SR = 16000;

/** Build 16 kHz mono samples: sine bursts (speech-like) on top of optional noise. */
function buildSamples(totalSeconds, bursts, { noise = 0 } = {}) {
  const out = new Float32Array(Math.floor(totalSeconds * SR));
  if (noise > 0) {
    let seed = 12345;
    for (let i = 0; i < out.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      out[i] = ((seed / 0x7fffffff) * 2 - 1) * noise;
    }
  }
  for (const b of bursts) {
    const i0 = Math.floor(b.start * SR);
    const i1 = Math.min(out.length, Math.floor(b.end * SR));
    for (let i = i0; i < i1; i++) {
      const t = i / SR;
      // Syllable-like wobble so it looks more like speech than a steady tone.
      out[i] += b.amp * Math.sin(2 * Math.PI * 440 * t) * (0.65 + 0.35 * Math.sin(2 * Math.PI * 4 * t));
    }
  }
  return out;
}

function wavFromFloat(samples, sampleRate = SR) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    data.writeInt16LE(Math.round(s * 32767), i * 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVE', 8);
  head.write('fmt ', 12);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(sampleRate, 24);
  head.writeUInt32LE(sampleRate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

test('talk detection finds two separate speech parts', () => {
  const samples = buildSamples(6, [
    { start: 1, end: 2.2, amp: 0.25 },
    { start: 3.2, end: 4.6, amp: 0.25 },
  ]);
  const { segments } = analyzeSamples(samples);
  assert.equal(segments.length, 2, `got ${JSON.stringify(segments)}`);
  const [a, b] = segments;
  assert.ok(a.start > 0.85 && a.start < 1.1, `first start ${a.start}`);
  assert.ok(a.end > 2.2 && a.end < 2.5, `first end ${a.end}`);
  assert.ok(b.start > 3.05 && b.start < 3.3, `second start ${b.start}`);
  assert.ok(b.end > 4.6 && b.end < 4.9, `second end ${b.end}`);
});

test('talk detection ignores a silent track', () => {
  const silent = new Float32Array(5 * SR);
  const { segments } = analyzeSamples(silent);
  assert.deepEqual(segments, []);
});

test('talk detection works with a quiet noise floor', () => {
  const samples = buildSamples(
    7,
    [
      { start: 0.8, end: 2.0, amp: 0.3 },
      { start: 4.0, end: 5.4, amp: 0.3 },
    ],
    { noise: 0.01 },
  );
  const { segments } = analyzeSamples(samples);
  assert.equal(segments.length, 2, `got ${JSON.stringify(segments)}`);
  assert.ok(segments[0].start < 0.9 && segments[0].end > 2.0);
  assert.ok(segments[1].start < 4.1 && segments[1].end > 5.4);
});

test('talk detection splits very long speech into shorter lines', () => {
  const samples = buildSamples(12, [{ start: 1, end: 11, amp: 0.25 }]);
  const { segments } = analyzeSamples(samples);
  assert.ok(segments.length >= 2, `expected a split, got ${JSON.stringify(segments)}`);
  for (const s of segments) {
    assert.ok(s.end - s.start <= 8.2, `segment too long: ${JSON.stringify(s)}`);
  }
  for (let i = 0; i < segments.length - 1; i++) {
    assert.ok(segments[i + 1].start >= segments[i].end - 0.02, 'segments must not overlap');
  }
});

test('detectSpeechFile reads audio with ffmpeg', async (t) => {
  const probe = spawnSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-version']);
  if (probe.error || probe.status !== 0) {
    t.skip('ffmpeg is not available on this machine');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dubparty-speech-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'talk.wav');
  const samples = buildSamples(6, [
    { start: 1, end: 2.2, amp: 0.25 },
    { start: 3.2, end: 4.6, amp: 0.25 },
  ]);
  fs.writeFileSync(file, wavFromFloat(samples));
  const result = await detectSpeechFile(file);
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.segments.length, 2, `got ${JSON.stringify(result.segments)}`);
  assert.ok(Math.abs(result.duration - 6) < 0.2, `duration ${result.duration}`);
  assert.ok(result.segments[0].start < 1.15 && result.segments[0].end > 2.15);
  assert.ok(result.segments[1].start < 3.35 && result.segments[1].end > 4.55);

  // A file without any audio stream is not an error: it just has no talk parts.
  const noAudio = path.join(dir, 'silent.wav');
  fs.writeFileSync(noAudio, Buffer.alloc(0));
  const empty = await detectSpeechFile(noAudio);
  assert.equal(empty.error, undefined);
  assert.deepEqual(empty.segments, []);
  assert.equal(empty.reason, 'no-audio');
});
