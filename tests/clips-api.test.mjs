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
      { name: 'Hero', emoji: '🦸', color: '#ffd23f' },
      { name: 'Villain', emoji: '😈', color: '#ff4d94' },
    ],
    lines: [
      { characterId: 'c2', text: 'Second line first', start: 5, end: 7 },
      { characterId: 'c1', text: 'First line!', start: 1, end: 3.5 },
    ],
  };
}

test('health, folder clips and static hosting', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());

  const health = await (await fetch(`${srv.base}/healthz`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.name, 'dub-party');

  const clips = await (await fetch(`${srv.base}/api/clips`)).json();
  assert.equal(clips.builtin.length, 2, 'the two videos in the clips folder are picked up automatically');
  assert.deepEqual(clips.custom, []);
  assert.deepEqual(clips.builtin.map((c) => c.id).sort(), ['dungeon-intern', 'lunar-diner']);
  for (const c of clips.builtin) {
    assert.ok(c.id && c.title && c.emoji);
    assert.ok(c.characters.length >= 2);
    assert.ok(c.lines.length >= 1);
    assert.equal(c.builtin, true);
    assert.equal(c.videoUrl, `/clips/${c.id}.mp4`);
    assert.equal(c.characters.some((ch) => 'pitch' in ch), false, 'no pitch/cartoon voice data');
  }

  // Folder videos are served as static files (with range support for video playback).
  const videoRes = await fetch(`${srv.base}/clips/lunar-diner.mp4`, { headers: { range: 'bytes=0-15' } });
  assert.equal(videoRes.status, 206);
  assert.equal((await videoRes.arrayBuffer()).byteLength, 16);
  assert.equal((await fetch(`${srv.base}/clips/nope.mp4`)).status, 404);

  // Folder clips are playable scenes with valid timing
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

test('clips folder: drop-in videos, script editor API, validation', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());

  // The editor lists every video in the folder, with its script when one exists.
  let lib = await (await fetch(`${srv.base}/api/library`)).json();
  assert.equal('folder' in lib, false, 'the server folder path is not exposed');
  assert.equal(JSON.stringify(lib).includes(srv.clipsDir), false, 'no absolute clips path in the public library response');
  assert.equal(lib.videos.length, 2);
  const dung = lib.videos.find((v) => v.filename === 'dungeon-intern.mp4');
  assert.equal(dung.hasScript, true);
  assert.equal(dung.title, 'Dungeon Intern');
  assert.deepEqual(dung.script.characters.map((c) => c.id), ['thaldar', 'pip', 'moss']);
  assert.equal(dung.script.lines.length, 5);

  // Drop a new video into the folder: it shows up without a restart, first as a draft without script.
  fs.writeFileSync(path.join(srv.clipsDir, 'rooftop.webm'), Buffer.alloc(2048, 3));
  lib = await (await fetch(`${srv.base}/api/library`)).json();
  const roof = lib.videos.find((v) => v.filename === 'rooftop.webm');
  assert.ok(roof, 'new video appears in the library');
  assert.equal(roof.hasScript, false);
  assert.equal(roof.videoUrl, '/clips/rooftop.webm');
  let clips = await (await fetch(`${srv.base}/api/clips`)).json();
  assert.equal(clips.builtin.length, 2, 'drafts without a script are not playable yet');

  // Save a script for the new video (this is what the script/timing editor does).
  const script = {
    title: 'Rooftop Talk',
    emoji: '🏙️',
    tagline: 'Two pigeons, one pizza box',
    duration: 9,
    characters: [
      { id: 'gina', name: 'Gina', emoji: '🐦', color: '#ffd23f' },
      { id: 'gus', name: 'Gus', emoji: '🕊️', color: '#35d4f0' },
    ],
    lines: [
      { characterId: 'gus', text: 'Is that crust?', start: 4, end: 5.5 },
      { characterId: 'gina', text: 'Finders keepers.', start: 1, end: 3 },
    ],
  };

  // A backing audio track next to a video is attached to the clip for the premiere.
  fs.writeFileSync(path.join(srv.clipsDir, 'rooftop.backing.mp3'), Buffer.alloc(64, 1));
  const savedRes = await fetch(`${srv.base}/api/library/rooftop.webm`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(script),
  });
  assert.equal(savedRes.status, 200);
  const saved = (await savedRes.json()).clip;
  assert.equal(saved.id, 'rooftop');
  assert.equal(saved.builtin, true);
  assert.equal(saved.videoUrl, '/clips/rooftop.webm');
  assert.equal(saved.backingUrl, '/clips/rooftop.backing.mp3');
  assert.deepEqual(saved.characters.map((c) => c.id), ['gina', 'gus']);
  assert.deepEqual(saved.lines.map((l) => l.text), ['Finders keepers.', 'Is that crust?'], 'lines are sorted by start time');

  // Talk-part detection endpoint answers (with ffmpeg it returns audio segments; without it a clear error).
  lib = await (await fetch(`${srv.base}/api/library`)).json();
  assert.equal(lib.videos.find((v) => v.filename === 'rooftop.webm').backing, 'rooftop.backing.mp3');
  const segRes = await fetch(`${srv.base}/api/library/rooftop.webm/segments`);
  assert.ok([200, 500, 503].includes(segRes.status), `unexpected status ${segRes.status}`);
  const segData = await segRes.json();
  if (segRes.status === 200) assert.ok(Array.isArray(segData.segments));
  else assert.match(segData.error, /talk parts|ffmpeg/i);
  const segMissing = await fetch(`${srv.base}/api/library/nothere.mp4/segments`);
  assert.equal(segMissing.status, 404);
  const segUpload = await fetch(`${srv.base}/api/uploads/nothere.mp4/segments`);
  assert.equal(segUpload.status, 404);
  assert.equal((await fetch(`${srv.base}/api/uploads/..%2F..%2Fetc%2Fpasswd/segments`)).status, 404);

  // The sidecar JSON file is written next to the video.
  const sidecar = JSON.parse(fs.readFileSync(path.join(srv.clipsDir, 'rooftop.json'), 'utf8'));
  assert.equal(sidecar.title, 'Rooftop Talk');
  assert.equal(sidecar.lines.length, 2);
  clips = await (await fetch(`${srv.base}/api/clips`)).json();
  assert.equal(clips.builtin.length, 3);
  assert.ok(clips.builtin.some((c) => c.id === 'rooftop' && c.title === 'Rooftop Talk'));

  // Editing an existing folder clip keeps its character ids.
  const edited = await fetch(`${srv.base}/api/library/dungeon-intern.mp4`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...lib.videos.find((v) => v.filename === 'dungeon-intern.mp4').script, title: 'Dungeon Intern (Remix)' }),
  });
  assert.equal(edited.status, 200);
  clips = await (await fetch(`${srv.base}/api/clips`)).json();
  assert.equal(clips.builtin.find((c) => c.id === 'dungeon-intern').title, 'Dungeon Intern (Remix)');

  // Traversal / unknown files are rejected.
  for (const bad of ['..%2Fevil.mp4', 'missing.mp4', '.hidden.mp4', 'notes.txt']) {
    const res = await fetch(`${srv.base}/api/library/${bad}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(script),
    });
    assert.equal(res.status, 400, `${bad} must be rejected`);
  }
  assert.equal(fs.existsSync(path.join(srv.dir, 'evil.json')), false);

  // Bad payloads are rejected with a clear error.
  const badPayload = await fetch(`${srv.base}/api/library/rooftop.webm`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...script, lines: [] }),
  });
  assert.equal(badPayload.status, 400);
  assert.match((await badPayload.json()).error, /line/i);
  const badDuration = await fetch(`${srv.base}/api/library/rooftop.webm`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...script, duration: 999 }),
  });
  assert.equal(badDuration.status, 400);
});

test('Discord: auth config, bot token gate and reserved seats', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());

  const cfg = await (await fetch(`${srv.base}/api/auth/config`)).json();
  assert.deepEqual(cfg, { discord: false, bot: true, guildId: null });
  const me = await (await fetch(`${srv.base}/api/auth/me`)).json();
  assert.deepEqual(me, { user: null, discord: false });
  assert.equal((await fetch(`${srv.base}/api/auth/discord`)).status, 404, 'login is off without client id/secret');
  assert.equal((await fetch(`${srv.base}/api/auth/logout`, { method: 'POST' })).status, 200);

  const body = {
    guildId: '123',
    guildName: 'Test Guild',
    members: [
      { discordId: '111111111111111111', name: 'Ana', avatarUrl: 'https://cdn.discordapp.com/avatars/1/a.png' },
      { discordId: '222222222222222222', name: 'Ben', avatarUrl: 'https://evil.example/a.png' },
    ],
  };
  const noToken = await fetch(`${srv.base}/api/discord/room`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(noToken.status, 401);
  const hub = srv.base.replace('127.0.0.1', 'localhost');
  const wrongToken = await fetch(`${srv.base}/api/discord/room`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bot-token': 'nope' }, body: JSON.stringify(body) });
  assert.equal(wrongToken.status, 401);
  assert.equal(hub.length > 0, true);

  // The bot opens a room for voice-channel members.
  const created = await fetch(`${srv.base}/api/discord/room`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bot-token': 'test-bot-token' },
    body: JSON.stringify(body),
  });
  assert.equal(created.status, 200);
  const { code, url } = await created.json();
  assert.match(code, /^[A-Z]{4}$/);
  assert.equal(url, `${srv.base}/r/${code}`);

  const empty = await fetch(`${srv.base}/api/discord/room`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bot-token': 'test-bot-token' },
    body: JSON.stringify({ members: [] }),
  });
  assert.equal(empty.status, 400);

  // A normal visitor can join the bot's room with the code and sees the reserved Discord seats.
  const { io } = await import('socket.io-client');
  const sock = io(srv.base, { transports: ['websocket'], forceNew: true, reconnection: false });
  t.after(() => sock.close());
  await new Promise((resolve, reject) => {
    sock.once('connect', resolve);
    sock.once('connect_error', reject);
  });
  const joined = await new Promise((resolve) => sock.timeout(5000).emit('room:join', { code, name: 'Guest', emoji: '🙂', color: '#ffd23f' }, (err, res) => resolve(err ? {} : res || {})));
  assert.ok(joined.playerId, 'guest joins the Discord room');
  const state = joined.state;
  assert.equal(state.clip.builtin, true);
  const ana = state.players.find((p) => p.name === 'Ana');
  const ben = state.players.find((p) => p.name === 'Ben');
  assert.ok(ana && ben, 'reserved seats are kept');
  assert.equal(ana.avatarUrl, 'https://cdn.discordapp.com/avatars/1/a.png');
  assert.equal(ben.avatarUrl, null, 'non-Discord avatar URLs are dropped');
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

  const badTiming = await fetch(`${srv.base}/api/clips`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-owner-token': OWNER },
    body: JSON.stringify({ ...validClip(upData.url), lines: [{ characterId: 'c1', text: 'hi', start: 'soon', end: 'later' }] }),
  });
  assert.equal(badTiming.status, 400);

  // Text is optional: a line with only timing is valid. (Use its own upload, since deleting the clip removes its video.)
  const up2 = await (await uploadVideo(srv.base)).json();
  const untitled = await fetch(`${srv.base}/api/clips`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-owner-token': OWNER },
    body: JSON.stringify({ ...validClip(up2.url), title: 'No Text Clip', lines: [{ characterId: 'c1', text: '', start: 1, end: 3 }] }),
  });
  assert.equal(untitled.status, 201);
  const untitledClip = (await untitled.json()).clip;
  assert.deepEqual(untitledClip.lines.map((l) => l.text), ['']);
  // Remove it again so the rest of the test sees only the clip it creates.
  const delUntitled = await fetch(`${srv.base}/api/clips/${untitledClip.id}`, { method: 'DELETE', headers: { 'x-owner-token': OWNER } });
  assert.equal(delUntitled.status, 200);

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
