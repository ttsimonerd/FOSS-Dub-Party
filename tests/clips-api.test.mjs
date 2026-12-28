import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from './helpers.mjs';

const OWNER = 'test-owner-token-123456';

async function uploadVideo(base, ext = 'mp4') {
  return fetch(`${base}/api/uploads?ext=${ext}`, {
    method: 'POST',
    headers: { 'content-type': 'video/mp4' },
    body: Buffer.alloc(2048, 9),
  });
}

function validClip(videoUrl) {
  return {
    title: 'Test Clip',
    emoji: '🧪',
    tagline: 'A clip made by the API test',
    videoUrl,
    duration: 12,
    characters: [
      { name: 'Hero', emoji: '🦸', color: '#ffd23f', pitch: 1.1 },
      { name: 'Villain', emoji: '😈', color: '#ff4d94', pitch: 0.8 },
    ],
    lines: [
      { characterId: 'c2', text: 'Second line first', start: 5, end: 7 },
      { characterId: 'c1', text: 'First line!', start: 1, end: 3.5 },
    ],
  };
}

test('health, built-in clips and static hosting', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());

  const health = await (await fetch(`${srv.base}/healthz`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.name, 'dub-party');

  const clips = await (await fetch(`${srv.base}/api/clips`)).json();
  assert.equal(clips.builtin.length, 7);
  assert.deepEqual(clips.custom, []);
  for (const c of clips.builtin) {
    assert.ok(c.id && c.title && c.emoji);
    assert.ok(c.characters.length >= 2);
    assert.ok(c.lines.length >= 1);
    assert.equal(c.builtin, true);
  }

  // Built-in clips are playable scenes with valid timing
  for (const c of clips.builtin) {
    for (const line of c.lines) {
      assert.ok(line.start >= 0 && line.end > line.start && line.end <= c.duration + 0.5, `${c.id}: bad line timing`);
      assert.ok(c.characters.some((ch) => ch.id === line.characterId), `${c.id}: unknown character`);
    }
  }

  // SPA routes are served
  for (const route of ['/', '/maker', '/r/ABCD']) {
    const res = await fetch(`${srv.base}${route}`);
    assert.equal(res.status, 200, `${route} should respond 200`);
  }
  const missingApi = await fetch(`${srv.base}/api/nope`);
  assert.equal(missingApi.status, 404);
  assert.deepEqual(await missingApi.json(), { error: 'Not found' });
});

test('custom clip lifecycle: upload video, publish, list, permissions, delete', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());

  // --- uploads
  const badExt = await fetch(`${srv.base}/api/uploads?ext=exe`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: Buffer.alloc(2048) });
  assert.equal(badExt.status, 400);
  const tiny = await fetch(`${srv.base}/api/uploads?ext=mp4`, { method: 'POST', headers: { 'content-type': 'video/mp4' }, body: Buffer.alloc(10) });
  assert.equal(tiny.status, 400);

  const up = await uploadVideo(srv.base);
  assert.equal(up.status, 200);
  const upData = await up.json();
  assert.match(upData.url, /^\/uploads\/[a-f0-9]{24}\.mp4$/);
  assert.equal(upData.size, 2048);
  const video = await fetch(`${srv.base}${upData.url}`);
  assert.equal(video.status, 200);
  assert.equal((await video.arrayBuffer()).byteLength, 2048);

  // --- publish
  const noToken = await fetch(`${srv.base}/api/clips`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(validClip(upData.url)),
  });
  assert.equal(noToken.status, 401);

  const invalidUrl = await fetch(`${srv.base}/api/clips`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-owner-token': OWNER },
    body: JSON.stringify({ ...validClip(upData.url), videoUrl: '/uploads/../../etc/passwd' }),
  });
  assert.equal(invalidUrl.status, 400);

  const noLines = await fetch(`${srv.base}/api/clips`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-owner-token': OWNER },
    body: JSON.stringify({ ...validClip(upData.url), lines: [{ characterId: 'c1', text: '   ', start: 0, end: 1 }] }),
  });
  assert.equal(noLines.status, 400);

  const tooLong = await fetch(`${srv.base}/api/clips`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-owner-token': OWNER },
    body: JSON.stringify({ ...validClip(upData.url), duration: 151 }),
  });
  assert.equal(tooLong.status, 400);

  const created = await fetch(`${srv.base}/api/clips`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-owner-token': OWNER },
    body: JSON.stringify(validClip(upData.url)),
  });
  assert.equal(created.status, 201);
  const { clip } = await created.json();
  assert.match(clip.id, /^custom_[a-f0-9]{12}$/);
  assert.equal(clip.title, 'Test Clip');
  assert.equal(clip.builtin, false);
  assert.equal(clip.ownerToken, undefined, 'owner token must never leak to clients');
  assert.equal(clip.owned, undefined);
  assert.deepEqual(clip.characters.map((c) => c.id), ['c1', 'c2']);
  assert.deepEqual(clip.lines.map((l) => l.text), ['First line!', 'Second line first'], 'lines are sorted by start time');

  // --- listing: ownership flag only for the creator token
  const listAnon = await (await fetch(`${srv.base}/api/clips`)).json();
  assert.equal(listAnon.custom.length, 1);
  assert.equal(listAnon.custom[0].owned, false);
  assert.equal(listAnon.custom[0].ownerToken, undefined);

  const listMine = await (await fetch(`${srv.base}/api/clips`, { headers: { 'x-owner-token': OWNER } })).json();
  assert.equal(listMine.custom.length, 1);
  assert.equal(listMine.custom[0].owned, true);
  const listOther = await (await fetch(`${srv.base}/api/clips`, { headers: { 'x-owner-token': 'someone-else-token' } })).json();
  assert.equal(listOther.custom[0].owned, false);

  // --- persistence on disk
  const stored = JSON.parse(fs.readFileSync(path.join(srv.dir, 'clips.json'), 'utf8'));
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id, clip.id);
  assert.equal(stored[0].ownerToken, OWNER);

  // --- delete permissions
  const delNoToken = await fetch(`${srv.base}/api/clips/${clip.id}`, { method: 'DELETE' });
  assert.equal(delNoToken.status, 401);
  const delWrong = await fetch(`${srv.base}/api/clips/${clip.id}`, { method: 'DELETE', headers: { 'x-owner-token': 'wrong-token-1234' } });
  assert.equal(delWrong.status, 403);
  const delMissing = await fetch(`${srv.base}/api/clips/custom_doesnotexist`, { method: 'DELETE', headers: { 'x-owner-token': OWNER } });
  assert.equal(delMissing.status, 403);

  const delOk = await fetch(`${srv.base}/api/clips/${clip.id}`, { method: 'DELETE', headers: { 'x-owner-token': OWNER } });
  assert.equal(delOk.status, 200);
  assert.deepEqual(await delOk.json(), { ok: true });

  const listAfter = await (await fetch(`${srv.base}/api/clips`)).json();
  assert.equal(listAfter.custom.length, 0);
  assert.equal((await fetch(`${srv.base}${upData.url}`)).status, 404, 'video file removed with the clip');
  assert.equal(fs.existsSync(path.join(srv.dir, 'uploads', path.basename(upData.url))), false);
});
