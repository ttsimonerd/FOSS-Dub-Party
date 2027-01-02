import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClipStore } from '../server/clips.js';
import { sleep, startServer } from './helpers.mjs';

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
    // Kept in the payload on purpose: older clients sent caption text and the server must ignore it.
    lines: [
      { text: 'Second line first', start: 5, end: 7 },
      { text: 'First line!', start: 1, end: 3.5 },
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
    assert.equal('characters' in c, false, 'clips have no characters');
    assert.ok(c.lines.length >= 1);
    assert.equal(c.builtin, true);
    assert.equal(c.videoUrl, `/clips/${c.id}.mp4`);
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
      assert.equal('characterId' in line, false, `${c.id}: line has no character`);
      assert.equal('speaker' in line, false, `${c.id}: line has no speaker`);
      assert.equal('text' in line, false, `${c.id}: legacy caption text is dropped`);
      assert.deepEqual(Object.keys(line).sort(), ['end', 'start'], `${c.id}: a line carries timing only`);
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
  assert.equal('characters' in dung.script, false);
  assert.equal(dung.script.lines.length, 5);
  for (const l of dung.script.lines) assert.deepEqual(Object.keys(l).sort(), ['end', 'start'], 'legacy caption text is dropped from folder scripts');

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
    lines: [
      { text: 'Is that crust?', start: 4, end: 5.5 },
      { text: 'Finders keepers.', start: 1, end: 3 },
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
  assert.equal('characters' in saved, false);
  assert.deepEqual(saved.lines, [{ start: 1, end: 3 }, { start: 4, end: 5.5 }], 'lines are sorted by start time and carry timing only');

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
  assert.equal('characters' in sidecar, false);
  assert.equal(sidecar.lines.length, 2);
  assert.deepEqual(Object.keys(sidecar.lines[0]).sort(), ['end', 'start'], 'saved scripts have no captions');
  clips = await (await fetch(`${srv.base}/api/clips`)).json();
  assert.equal(clips.builtin.length, 3);
  assert.ok(clips.builtin.some((c) => c.id === 'rooftop' && c.title === 'Rooftop Talk'));

  // Editing an existing folder clip keeps its lines.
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
    body: JSON.stringify({ ...validClip(upData.url), lines: [{ text: 'hi', start: 'soon', end: 'later' }] }),
  });
  assert.equal(badTiming.status, 400);

  // Old clients may still send caption text: it is accepted and dropped, so the line keeps only its timing. (Use its own upload, since deleting the clip removes its video.)
  const up2 = await (await uploadVideo(srv.base)).json();
  const untitled = await fetch(`${srv.base}/api/clips`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-owner-token': OWNER },
    body: JSON.stringify({ ...validClip(up2.url), title: 'Legacy Text Clip', lines: [{ text: 'old caption', start: 1, end: 3 }] }),
  });
  assert.equal(untitled.status, 201);
  const untitledClip = (await untitled.json()).clip;
  assert.deepEqual(untitledClip.lines, [{ start: 1, end: 3 }]);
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
  assert.equal('characters' in clip, false);
  assert.deepEqual(clip.lines, [{ start: 1, end: 3.5 }, { start: 5, end: 7 }], 'lines are sorted by start time and carry timing only');
  assert.deepEqual(Object.keys(clip.lines[0]).sort(), ['end', 'start']);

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

test('legacy community clips with captions and characters still load', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dubparty-legacy-clips-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clipsDir = path.join(dir, 'clips');
  fs.mkdirSync(clipsDir, { recursive: true });
  const legacy = [
    {
      id: 'custom_legacy001',
      builtin: false,
      title: 'Old Caption Clip',
      tagline: 'Made before captions were removed',
      emoji: '🎬',
      videoUrl: '/uploads/0123456789abcdef01234567.mp4',
      duration: 12,
      createdAt: 1700000000000,
      ownerToken: 'legacy-owner-token',
      characters: [{ id: 'c1', name: 'Hero', emoji: '🦸', color: '#ffd23f' }],
      lines: [
        { characterId: 'c1', text: 'Second line caption', start: 4, end: 6 },
        { characterId: 'c1', text: 'First line caption', start: 1, end: 3 },
      ],
    },
  ];
  fs.writeFileSync(path.join(dir, 'clips.json'), JSON.stringify(legacy));
  const store = createClipStore(dir, { clipsDir });
  const listed = store.list().custom;
  assert.equal(listed.length, 1, 'old custom clip is kept');
  const clip = listed[0];
  assert.equal(clip.id, 'custom_legacy001');
  assert.equal(clip.title, 'Old Caption Clip');
  assert.equal(clip.tagline, 'Made before captions were removed');
  assert.equal(clip.emoji, '🎬');
  assert.equal(clip.videoUrl, '/uploads/0123456789abcdef01234567.mp4');
  assert.equal(clip.duration, 12);
  assert.equal(clip.createdAt, 1700000000000);
  assert.deepEqual(clip.lines, [{ start: 1, end: 3 }, { start: 4, end: 6 }], 'captions and character ids are dropped, timings kept in order');
  assert.equal('characters' in clip, false);
  for (const l of clip.lines) assert.deepEqual(Object.keys(l).sort(), ['end', 'start']);
  assert.equal(clip.ownerToken, 'legacy-owner-token', 'creator token stays so the owner can delete it');
  const pub = store.publicCustomClip(clip);
  assert.equal('ownerToken' in pub, false, 'owner token never leaks');
  assert.equal(store.resolveClipRef({ customId: 'custom_legacy001' }).title, 'Old Caption Clip');
  assert.equal(store.findCustom('custom_legacy001').lines.length, 2);
  store.refresh();
  assert.deepEqual(store.list().custom[0].lines, [{ start: 1, end: 3 }, { start: 4, end: 6 }]);
});

test('Discord bot: /dub moves everyone into a temporary voice channel and deletes it when empty', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const { EventEmitter } = await import('node:events');
  const { attachDubBot } = await import('../server/bot.js');

  const client = new EventEmitter();
  const channels = new Map();
  const created = [];
  const guild = {
    id: 'g1',
    name: 'Test Guild',
    channels: {
      cache: channels,
      async create(opts) {
        created.push(opts);
        return makeChannel('temp1', opts.name, opts.parentId);
      },
      async fetch(id) {
        return channels.get(id) ?? null;
      },
    },
    voiceStates: { cache: new Map() },
  };
  const makeChannel = (id, name, parentId = 'cat1') => {
    const channel = {
      id,
      name,
      parentId,
      members: new Map(),
      deleted: false,
      async delete(reason) {
        this.deleted = true;
        this.deleteReason = reason;
        channels.delete(id);
        client.emit('channelDelete', this);
      },
    };
    channels.set(id, channel);
    return channel;
  };
  const ANA_ID = '111111111111111111';
  const BEN_ID = '222222222222222222';
  const BOT_ID = '333333333333333333';
  const makeMember = (id, username, isBot = false) => {
    const member = {
      id,
      nickname: null,
      user: { bot: isBot, username, globalName: username },
      displayAvatarURL: () => `https://cdn.discordapp.com/avatars/${id}/a.png`,
      voice: {
        channelId: null,
        async setChannel(target) {
          const oldId = member.voice.channelId;
          const oldChannel = channels.get(oldId);
          oldChannel?.members.delete(id);
          if (!target) {
            member.voice.channelId = null;
            guild.voiceStates.cache.delete(id);
            client.emit('voiceStateUpdate', { channelId: oldId, guild, channel: oldChannel }, { channelId: null, guild, channel: null });
            return;
          }
          member.voice.channelId = target.id;
          target.members.set(id, member);
          guild.voiceStates.cache.set(id, { id, channelId: target.id, guild });
          client.emit('voiceStateUpdate', { channelId: oldId, guild, channel: oldChannel }, { channelId: target.id, guild, channel: target });
        },
      },
    };
    return member;
  };

  const source = makeChannel('src1', 'Voice Room', 'cat1');
  const ana = makeMember(ANA_ID, 'Ana');
  const ben = makeMember(BEN_ID, 'Ben');
  const botMember = makeMember(BOT_ID, 'DubBot', true);
  for (const m of [ana, ben, botMember]) {
    m.voice.channelId = source.id;
    source.members.set(m.id, m);
    guild.voiceStates.cache.set(m.id, { id: m.id, channelId: source.id, guild });
  }
  const allMembers = new Map([[ANA_ID, ana], [BEN_ID, ben], [BOT_ID, botMember]]);
  guild.members = {
    cache: allMembers,
    async fetch({ user }) {
      return new Map(user.filter((id) => allMembers.has(id)).map((id) => [id, allMembers.get(id)]));
    },
  };
  client.guilds = { cache: new Map([[guild.id, guild]]) };

  const replies = [];
  const interaction = {
    isChatInputCommand: () => true,
    commandName: 'dub',
    guild,
    member: { voice: { channel: source } },
    user: { id: ANA_ID, username: 'Ana' },
    deferred: false,
    replied: false,
    async deferReply() {
      this.deferred = true;
    },
    async editReply(payload) {
      replies.push(payload);
      return payload;
    },
  };
  const logs = [];
  attachDubBot(client, {
    token: 'test-bot-token',
    internalUrl: srv.base,
    publicUrl: 'http://localhost:3000',
    graceMs: 20,
    log: (m) => logs.push(m),
  });

  const onInteraction = client.listeners('interactionCreate')[0];
  await onInteraction(interaction);

  assert.equal(replies.length, 1);
  const content = typeof replies[0] === 'string' ? replies[0] : replies[0].content;
  const code = /room \*\*([A-Z]{4})\*\*/.exec(content)?.[1];
  assert.match(code || '', /^[A-Z]{4}$/);
  assert.match(content, /temporary voice channel <#temp1>/);
  assert.equal(created.length, 1);
  assert.equal(created[0].name, `dub-party-${code}`);
  assert.equal(created[0].type, 2, 'creates a voice channel');
  assert.equal(created[0].parent, 'cat1');
  const temp = channels.get('temp1');
  assert.ok(temp, 'temporary channel exists');
  assert.deepEqual([...temp.members.keys()].sort(), [ANA_ID, BEN_ID], 'both humans moved to the temporary channel');
  assert.equal(botMember.voice.channelId, 'src1', 'bots stay where they were');
  assert.deepEqual([...source.members.keys()], [BOT_ID]);

  await ana.voice.setChannel(null);
  await sleep(60);
  assert.equal(temp.deleted, false, 'channel stays while one person is still there');
  await ben.voice.setChannel(null);
  await sleep(90);
  assert.equal(temp.deleted, true, 'channel is deleted after the last person leaves');
  assert.equal(channels.has('temp1'), false);
  assert.match(logs.join('\n'), /deleted temporary voice channel/);
});
