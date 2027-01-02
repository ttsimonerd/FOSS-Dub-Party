import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, Peer, uploadOwnTakes, sleep } from './helpers.mjs';

test('two-player party: each player gets own lines, single premiere, voting, results, next round', async (t) => {
  const srv = await startServer();
  const a = new Peer(srv.base);
  const b = new Peer(srv.base);
  t.after(async () => {
    a.close();
    b.close();
    await srv.stop();
  });
  await Promise.all([a.ready(), b.ready()]);

  // --- lobby
  const created = await a.ok('room:create', { name: 'Ana', emoji: '🦊', color: '#ffd23f', clipId: 'dungeon-intern' });
  assert.match(created.code, /^[A-Z]{4}$/);
  assert.ok(created.token);
  assert.equal(created.state.phase, 'lobby');
  const A = created.playerId;

  const joined = await b.ok('room:join', { code: created.code, name: 'Ben', emoji: '🐸', color: '#35d4f0' });
  const B = joined.playerId;

  let st = await a.waitFor((s) => s.players.length === 2, 'two players');
  assert.equal(st.clip.id, 'dungeon-intern');
  assert.equal(st.hostId, A);
  assert.equal(st.isPublic, true);
  assert.deepEqual([...st.candidates].sort(), [A, B].sort(), 'all active players are candidates');
  assert.equal(st.players.every((p) => !p.isSpectator), true);
  assert.equal('cast' in st, false, 'rooms have no cast list');
  assert.equal('contested' in st, false, 'rooms have no contested roles');

  // Chat + reactions
  await a.ok('chat:send', { text: 'hello party!' });
  st = await b.waitFor((s) => s.chat.some((m) => m.text === 'hello party!'), 'chat message');
  assert.equal(st.chat.at(-1).name, 'Ana');

  // Non-host cannot change settings
  const denied = await b.call('room:updateSettings', { inTurns: true });
  assert.match(denied.error, /host/i);

  // --- recording
  await a.ok('room:startRecording');
  st = await a.waitFor((s) => s.phase === 'recording', 'recording phase');

  // Every player gets their own lines for the round.
  assert.ok(Array.isArray(st.parts) && st.parts.length === 5, 'five line parts assigned');
  const partsOf = (pid) => st.parts.map((p, i) => (p.ownerId === pid ? i : -1)).filter((i) => i >= 0);
  const aParts = partsOf(A);
  const bParts = partsOf(B);
  assert.ok(aParts.length >= 1 && bParts.length >= 1, 'both players get lines');
  assert.equal(aParts.length + bParts.length, 5, 'every line has one owner');
  assert.equal(aParts.some((i) => bParts.includes(i)), false, 'players never share a line');

  // Ana records all her lines.
  const mineA = await uploadOwnTakes(a, st, A);
  assert.equal(mineA.length, aParts.length);
  st = await a.waitFor((s) => s.takes.length === aParts.length, 'ana takes');
  assert.ok(mineA.every((t) => aParts.includes(t.idx)), 'Ana only records her own lines');
  const aFirst = st.takes.find((tk) => tk.lineIndex === aParts[0]);
  assert.equal(aFirst.starred, true, 'first take on a line is starred');

  // Ben cannot record one of Ana's lines.
  const stolen = await b.call('take:upload', {
    lineIndex: aParts[0],
    mime: 'audio/webm',
    buffer: new Uint8Array(320).fill(5),
    durationMs: 1500,
    score: 80,
    onsetMs: 100,
    endMs: 900,
    offsetMs: 0,
  });
  assert.match(stolen.error, /another player/i);

  // Ben records one of his lines, then cannot finish while his other lines are missing.
  const bLine0 = await b.ok('take:upload', {
    lineIndex: bParts[0],
    mime: 'audio/webm',
    buffer: new Uint8Array(320).fill(5),
    durationMs: 1500,
    score: 80,
    onsetMs: 100,
    endMs: 900,
    offsetMs: 0,
  });
  st = await b.waitFor((s) => s.takes.some((tk) => tk.id === bLine0.takeId), 'ben take');
  assert.equal(st.takes.find((tk) => tk.id === bLine0.takeId).starred, true, 'Ben take is starred on his own line');
  const earlyDone = await b.call('player:done');
  assert.match(earlyDone.error, /your lines/i);

  await uploadOwnTakes(b, st, B, { indices: bParts.slice(1) });
  st = await a.waitFor((s) => s.takes.length === 5, 'all parts covered');

  // Unsupported mime + empty buffer are rejected.
  const badMime = await a.call('take:upload', { lineIndex: aParts[0], mime: 'text/plain', buffer: new Uint8Array(300), durationMs: 1000, score: 50 });
  assert.match(badMime.error, /format/i);
  const tooSmall = await a.call('take:upload', { lineIndex: aParts[0], mime: 'audio/webm', buffer: new Uint8Array(10), durationMs: 1000, score: 50 });
  assert.match(tooSmall.error, /empty/i);

  // Ben cannot star Ana's take. Ana retakes her first line and stars the new take.
  const notYours = await b.call('take:star', { takeId: aFirst.id });
  assert.match(notYours.error, /not found/i);
  const second = await a.ok('take:upload', {
    lineIndex: aParts[0],
    mime: 'audio/webm',
    buffer: new Uint8Array(330).fill(1),
    durationMs: 1200,
    score: 40,
    onsetMs: 80,
    endMs: 700,
    offsetMs: 25,
  });
  st = await a.waitFor((s) => s.takes.some((tk) => tk.id === second.takeId), 'second take');
  assert.equal(st.takes.find((tk) => tk.id === second.takeId).starred, false);
  await a.ok('take:star', { takeId: second.takeId });
  st = await a.waitFor((s) => s.takes.find((tk) => tk.id === second.takeId)?.starred === true, 'second take starred');
  assert.equal(st.takes.find((tk) => tk.id === aFirst.id).starred, false);
  assert.equal(st.takes.find((tk) => tk.id === bLine0.takeId).starred, true, 'Ben take stays starred on his own line');

  await a.ok('take:delete', { takeId: aFirst.id });
  st = await a.waitFor((s) => !s.takes.some((tk) => tk.id === aFirst.id), 'first take deleted');
  assert.equal((await fetch(`${srv.base}/api/takes/${aFirst.id}`)).status, 404, 'deleted take is no longer served');
  const live = st.takes.find((tk) => tk.id === second.takeId);
  assert.equal(live.offsetMs, 25);
  const audioRes = await fetch(`${srv.base}/api/takes/${live.id}`);
  assert.equal(audioRes.status, 200);
  assert.equal(audioRes.headers.get('content-type')?.split(';')[0], 'audio/webm');
  const audioBytes = Buffer.from(await audioRes.arrayBuffer());
  assert.equal(audioBytes.length, 330);
  assert.equal(audioBytes[0], 1);

  // Deleting the starred take leaves that part empty; Ana records it again.
  await a.ok('take:delete', { takeId: second.takeId });
  st = await a.waitFor((s) => !s.takes.some((tk) => tk.id === second.takeId), 'second take deleted');
  assert.equal(st.takes.some((tk) => tk.id === aFirst.id), false, 'no take left on that part');
  await uploadOwnTakes(a, st, A, { indices: [aParts[0]] });
  st = await a.waitFor((s) => s.takes.length === 5, 'ana part restored');
  assert.equal(st.takes.find((tk) => tk.lineIndex === aParts[0]).starred, true, 'new take on the empty line is starred');

  // Reaction Duel mini-game
  const duel = await b.ok('mini:start');
  assert.equal(duel.ok, true);
  st = await a.waitFor((s) => s.mini.state === 'waiting' && s.mini.round === 1, 'duel waiting');
  const early = await a.call('mini:tap');
  assert.equal(early.early, true, 'tapping before GO is a false start');

  // Done: the first player to finish does not end the phase.
  await a.ok('player:done');
  st = await a.waitFor((s) => s.players.find((p) => p.id === A)?.done === true, 'A done');
  assert.equal(st.phase, 'recording');

  // Finished players cannot change their takes any more.
  const lockedStar = await a.call('take:star', { takeId: mineA[1].takeId });
  assert.match(lockedStar.error, /locked/i);
  const lockedDelete = await a.call('take:delete', { takeId: mineA[1].takeId });
  assert.match(lockedDelete.error, /locked/i);
  await b.ok('player:done');

  // --- premiere: single cut
  st = await a.waitFor((s) => s.phase === 'premiere', 'premiere phase');
  assert.equal('passes' in st.premiere, false, 'premiere has no passes');
  assert.equal('currentPass' in st.premiere, false);
  assert.ok(st.premiere.premiereAt > st.serverNow);
  assert.ok(st.premiere.endsAt > st.premiere.premiereAt);

  // Non-host cannot skip
  const deniedSkip = await b.call('premiere:skip');
  assert.match(deniedSkip.error, /host/i);

  await a.ok('premiere:skip');
  st = await a.waitFor((s) => s.phase === 'voting', 'voting phase');
  assert.deepEqual([...st.candidates].sort(), [A, B].sort());
  assert.equal('contested' in st, false);
  assert.ok(st.voting.endsAt > st.voting.startedAt);
  assert.deepEqual(st.voting.votedBest, []);

  // --- voting
  const selfVote = await a.call('vote:best', { playerId: A });
  assert.match(selfVote.error, /yourself/i);
  await a.ok('vote:best', { playerId: B });
  st = await a.waitFor((s) => s.voting?.votedBest.includes(A), 'A voted');
  assert.equal(st.voting.votedBest.length, 1);
  await b.ok('vote:best', { playerId: A });

  // All votes are in -> auto-finish after a short pause
  st = await a.waitFor((s) => s.phase === 'results', 'results phase', 6000);
  const r = st.results;
  assert.equal(r.solo, false);
  assert.equal(r.votesCast, 2);
  assert.deepEqual(r.tally, { [A]: 1, [B]: 1 });
  assert.equal(r.maxVotes, 1);
  assert.deepEqual([...r.bestVoice].sort(), [A, B].sort());
  assert.equal('passLabels' in r, false);
  assert.equal('vsResults' in r, false);

  // Dub Score covers each player's own lines; only lines assigned to them count.
  const dA = r.dubScores.find((d) => d.playerId === A);
  const dB = r.dubScores.find((d) => d.playerId === B);
  assert.equal(dA.lines, aParts.length);
  assert.equal(dA.takesCounted, aParts.length);
  assert.equal(dA.score, 80);
  assert.equal(dB.lines, bParts.length);
  assert.equal(dB.takesCounted, bParts.length);
  assert.equal(dB.score, 80);
  assert.equal(r.topScore, 80);
  assert.deepEqual([...r.cueMasters].sort(), [A, B].sort());

  // Voting is closed now, and takes are locked out of the recording phase.
  const lateVote = await a.call('vote:best', { playerId: B });
  assert.match(lateVote.error, /closed/i);
  const lateStar = await a.call('take:star', { takeId: mineA[1].takeId });
  assert.match(lateStar.error, /not active/i);
  const lateDelete = await a.call('take:delete', { takeId: mineA[1].takeId });
  assert.match(lateDelete.error, /not active/i);

  // --- next round
  await a.ok('room:nextRound');
  st = await a.waitFor((s) => s.phase === 'lobby', 'back to lobby');
  assert.equal(st.takes.length, 0);
  assert.equal(st.results, null);
  assert.equal(st.votes ?? null, null);
  assert.equal(st.chat.length >= 1, true, 'chat survives between rounds');
  assert.equal(st.players.every((p) => !p.isSpectator), true);

  // Rejoin with token works and marks the old socket as replaced
  const a2 = new Peer(srv.base);
  t.after(() => a2.close());
  await a2.ready();
  const rejoin = await a2.ok('room:join', { code: created.code, token: created.token, ...{ name: 'Ana', emoji: '🦊', color: '#ffd23f' } });
  assert.equal(rejoin.rejoined, true);
  assert.equal(rejoin.playerId, A);
  st = await a2.waitFor((s) => s.players.length === 2, 'rejoined state');
  assert.equal(st.players.find((p) => p.id === A).connected, true);
});

test('In Turns mode: uploads and finishing are gated to the active player', async (t) => {
  const srv = await startServer();
  const a = new Peer(srv.base);
  const b = new Peer(srv.base);
  t.after(async () => {
    a.close();
    b.close();
    await srv.stop();
  });
  await Promise.all([a.ready(), b.ready()]);

  const created = await a.ok('room:create', { name: 'Ana', emoji: '🦊', color: '#ffd23f', clipId: 'dungeon-intern', isPublic: false });
  const A = created.playerId;
  const joined = await b.ok('room:join', { code: created.code, name: 'Ben', emoji: '🐸', color: '#35d4f0' });
  const B = joined.playerId;
  await a.waitFor((s) => s.players.length === 2, 'two players');

  // isPublic false from creation -> not listed publicly
  const pub = await a.call('rooms:public');
  assert.ok(Array.isArray(pub.rooms));
  assert.equal(pub.rooms.some((r) => r.code === created.code), false);

  await a.ok('room:updateSettings', { inTurns: true, retakes: 0 });
  let st = await a.waitFor((s) => s.settings.inTurns === true && s.settings.retakes === 0, 'settings updated');

  await a.ok('room:startRecording');
  st = await a.waitFor((s) => s.phase === 'recording', 'recording');
  assert.equal(st.turnQueue.length, 2);
  const firstPid = st.turnPlayerId;
  assert.ok(firstPid === A || firstPid === B);
  const secondPid = firstPid === A ? B : A;
  const firstPeer = firstPid === A ? a : b;
  const secondPeer = firstPid === A ? b : a;

  // The waiting player is blocked from finishing and from uploading.
  const nin = await secondPeer.call('player:done');
  assert.match(nin.error, /not your turn/i);
  const blockedUpload = await secondPeer.call('take:upload', {
    lineIndex: 0,
    mime: 'audio/webm',
    buffer: new Uint8Array(300),
    durationMs: 1000,
    score: 70,
  });
  assert.match(blockedUpload.error, /not your turn/i);

  const partsOfTurn = (pid) => st.parts.map((p, i) => (p.ownerId === pid ? i : -1)).filter((i) => i >= 0);
  const firstParts = partsOfTurn(firstPid);
  const secondParts = partsOfTurn(secondPid);
  assert.ok(firstParts.length >= 1 && secondParts.length >= 1, 'each player has own lines');

  // Active player records one line; retakes: 0 means one take per line.
  const firstTakes = await uploadOwnTakes(firstPeer, st, firstPid, { indices: [firstParts[0]] });
  assert.equal(firstTakes.length, 1);
  const retake = await firstPeer.call('take:upload', {
    lineIndex: firstParts[0],
    mime: 'audio/webm',
    buffer: new Uint8Array(300),
    durationMs: 1000,
    score: 70,
  });
  assert.match(retake.error, /retake limit/i);

  // In Turns mode a player must still cover all of their own lines before finishing.
  const earlyTurnDone = await firstPeer.call('player:done');
  assert.match(earlyTurnDone.error, /your lines/i);
  await uploadOwnTakes(firstPeer, st, firstPid, { indices: firstParts.slice(1) });
  await firstPeer.ok('player:done');
  st = await secondPeer.waitFor((s) => s.turnPlayerId === secondPid, 'turn moves to second player');
  assert.equal(st.turnQueue.includes(secondPid), true);

  // The second player records only their own lines; the first player's lines are blocked.
  const blockedOther = await secondPeer.call('take:upload', {
    lineIndex: firstParts[0],
    mime: 'audio/webm',
    buffer: new Uint8Array(300),
    durationMs: 1000,
    score: 70,
  });
  assert.match(blockedOther.error, /another player/i);
  await uploadOwnTakes(secondPeer, st, secondPid);
  st = await secondPeer.waitFor((s) => s.takes.length === st.clip.lines.length, 'second player takes');
  await secondPeer.ok('player:done');
  st = await secondPeer.waitFor((s) => s.phase === 'premiere', 'premiere');
  assert.equal('passes' in st.premiere, false);
  assert.ok(st.premiere.endsAt > st.premiere.premiereAt);

  // Host closes voting early after one vote each (force voting then finish)
  await firstPeer.ok('premiere:skip');
  st = await a.waitFor((s) => s.phase === 'voting', 'voting');
  const nonHostFinish = await secondPeer.call('vote:finish');
  assert.match(nonHostFinish.error, /host/i);
  await firstPeer.ok('vote:finish');
  st = await a.waitFor((s) => s.phase === 'results', 'results after host close');
  assert.equal(st.results.votesCast, 0);
  assert.deepEqual(st.results.bestVoice, []);
  assert.equal(st.results.solo, false);
  assert.equal(st.results.dubScores.length, 2);
});

test('In Turns mode: the active player who leaves passes the turn at once', async (t) => {
  const srv = await startServer();
  const a = new Peer(srv.base);
  const b = new Peer(srv.base);
  t.after(async () => {
    a.close();
    b.close();
    await srv.stop();
  });
  await Promise.all([a.ready(), b.ready()]);

  const created = await a.ok('room:create', { name: 'Ana', emoji: '🦊', color: '#ffd23f', clipId: 'dungeon-intern', isPublic: false });
  const A = created.playerId;
  const joined = await b.ok('room:join', { code: created.code, name: 'Ben', emoji: '🐸', color: '#35d4f0' });
  const B = joined.playerId;
  await a.waitFor((s) => s.players.length === 2, 'two players');
  await a.ok('room:updateSettings', { inTurns: true });
  await a.waitFor((s) => s.settings.inTurns === true, 'in turns set');
  await a.ok('room:startRecording');
  let st = await a.waitFor((s) => s.phase === 'recording', 'recording');

  const firstPid = st.turnPlayerId;
  const secondPid = firstPid === A ? B : A;
  const firstPeer = firstPid === A ? a : b;
  const secondPeer = firstPid === A ? b : a;

  await firstPeer.ok('room:leave');
  st = await secondPeer.waitFor(
    (s) => s.turnPlayerId === secondPid && s.players.find((p) => p.id === firstPid)?.connected === false,
    'turn moves to the other player at once',
  );
  assert.equal(st.phase, 'recording');

  await uploadOwnTakes(secondPeer, st, secondPid);
  await secondPeer.ok('player:done');
  st = await secondPeer.waitFor((s) => s.phase === 'premiere', 'premiere starts when no turns remain');
  assert.equal('passes' in st.premiere, false);
});

test('solo run: one player voices every line and lands on results', async (t) => {
  const srv = await startServer();
  const a = new Peer(srv.base);
  t.after(async () => {
    a.close();
    await srv.stop();
  });
  await a.ready();

  const created = await a.ok('room:create', { name: 'Solo', emoji: '🎬', color: '#c084fc', solo: true, clipId: 'detective-goose' });
  const A = created.playerId;
  let st = await a.waitFor((s) => s.phase === 'lobby' && s.isSolo === true, 'solo lobby');
  assert.equal(st.settings.isPublic, false);
  assert.equal(st.maxPlayers, 1);
  assert.equal(st.players[0].isSpectator, false, 'the solo player records every line');
  assert.deepEqual(st.candidates, [A]);

  await a.ok('room:startRecording');
  st = await a.waitFor((s) => s.phase === 'recording', 'recording');
  const takes = await uploadOwnTakes(a, st, A);
  assert.equal(takes.length, st.clip.lines.length);
  await a.ok('player:done');
  st = await a.waitFor((s) => s.phase === 'premiere', 'solo premiere');
  assert.equal('passes' in st.premiere, false);

  // Skipping the premiere ends it straight into results (no voting in solo)
  await a.ok('premiere:skip');
  st = await a.waitFor((s) => s.phase === 'results', 'solo results');
  assert.equal(st.results.solo, true);
  assert.equal(st.results.votesCast, 0);
  assert.deepEqual(st.results.bestVoice, []);
  assert.equal(st.results.dubScores.length, 1);
  assert.equal(st.results.dubScores[0].playerId, A);
  assert.equal(st.results.dubScores[0].lines, st.clip.lines.length);
  assert.equal(st.results.dubScores[0].takesCounted, st.clip.lines.length);
  assert.equal(st.results.dubScores[0].score, 80);
  assert.deepEqual(st.results.cueMasters, [A]);

  await a.ok('room:nextRound');
  st = await a.waitFor((s) => s.phase === 'lobby', 'solo lobby again');
  assert.equal(st.takes.length, 0);
});

test('late joiner watches the current round, then joins the next round', async (t) => {
  const srv = await startServer();
  const a = new Peer(srv.base);
  const b = new Peer(srv.base);
  const c = new Peer(srv.base);
  t.after(async () => {
    a.close();
    b.close();
    c.close();
    await srv.stop();
  });
  await Promise.all([a.ready(), b.ready(), c.ready()]);

  const created = await a.ok('room:create', { name: 'Ana', emoji: '🦊', color: '#ffd23f', clipId: 'dungeon-intern' });
  const A = created.playerId;
  const B = (await b.ok('room:join', { code: created.code, name: 'Ben', emoji: '🐸', color: '#35d4f0' })).playerId;
  await a.waitFor((s) => s.players.length === 2, 'two players');

  await a.ok('room:startRecording');
  let st = await a.waitFor((s) => s.phase === 'recording', 'recording phase');

  // Cy joins after the round started and watches.
  const C = (await c.ok('room:join', { code: created.code, name: 'Cy', emoji: '🦉', color: '#c084fc' })).playerId;
  st = await a.waitFor((s) => s.players.length === 3, 'three players');
  assert.equal(st.players.find((p) => p.id === C).isSpectator, true, 'late joiner is a spectator');
  assert.ok(!st.candidates.includes(C), 'spectator is not a voting candidate');

  const denied = await c.call('take:upload', { lineIndex: 0, mime: 'audio/webm', buffer: new Uint8Array(200), durationMs: 900, score: 50 });
  assert.match(denied.error, /watching this round/i);
  const deniedDone = await c.call('player:done');
  assert.match(deniedDone.error, /watching this round/i);

  await uploadOwnTakes(a, st, A);
  await uploadOwnTakes(b, st, B);
  await a.ok('player:done');
  await b.ok('player:done');
  st = await a.waitFor((s) => s.phase === 'premiere', 'premiere');
  await a.ok('premiere:skip');
  st = await a.waitFor((s) => s.phase === 'voting', 'voting');
  await a.ok('vote:finish');
  st = await a.waitFor((s) => s.phase === 'results', 'results');
  assert.equal(st.results.dubScores.length, 2, 'spectator has no dub score');

  // The next round resets everyone to active.
  await a.ok('room:nextRound');
  st = await a.waitFor((s) => s.phase === 'lobby', 'lobby again');
  assert.equal(st.players.find((p) => p.id === C).isSpectator, false, 'spectator can record in round 2');
  assert.ok(st.candidates.includes(C));
});

test('host kick: removed player is told, others are not', async (t) => {
  const srv = await startServer();
  const a = new Peer(srv.base);
  const b = new Peer(srv.base);
  t.after(async () => {
    a.close();
    b.close();
    await srv.stop();
  });
  await Promise.all([a.ready(), b.ready()]);

  const created = await a.ok('room:create', { name: 'Ana', emoji: '🦊', color: '#ffd23f', clipId: 'dungeon-intern' });
  const B = (await b.ok('room:join', { code: created.code, name: 'Ben', emoji: '🐸', color: '#35d4f0' })).playerId;
  await a.waitFor((s) => s.players.length === 2, 'two players');

  const notYours = await b.call('room:kick', { playerId: created.playerId });
  assert.match(notYours.error, /host/i);

  await a.ok('room:kick', { playerId: B });
  const deadline = Date.now() + 3000;
  while (!b.kicked && Date.now() < deadline) await sleep(30);
  assert.equal(b.kicked?.code, created.code, 'kicked player receives room:kicked');
  assert.equal(a.kicked, undefined, 'host is not told they were kicked');
  const st = await a.waitFor((s) => s.players.length === 1, 'ben removed from the lobby');
  assert.equal(st.players[0].id, created.playerId);
  const gone = await b.call('chat:send', { text: 'still here?' });
  assert.match(gone.error, /not in a party/i);
});

test('solo run: a second person cannot join, even after recording starts', async (t) => {
  const srv = await startServer();
  const a = new Peer(srv.base);
  const b = new Peer(srv.base);
  t.after(async () => {
    a.close();
    b.close();
    await srv.stop();
  });
  await Promise.all([a.ready(), b.ready()]);

  const created = await a.ok('room:create', { name: 'Solo', emoji: '🎬', color: '#c084fc', solo: true, clipId: 'dungeon-intern' });
  const lobbyJoin = await b.call('room:join', { code: created.code, name: 'Ben', emoji: '🐸', color: '#35d4f0' });
  assert.match(lobbyJoin.error, /solo run/i);

  await a.ok('room:startRecording');
  let st = await a.waitFor((s) => s.phase === 'recording', 'solo recording');
  const lateJoin = await b.call('room:join', { code: created.code, name: 'Ben', emoji: '🐸', color: '#35d4f0' });
  assert.match(lateJoin.error, /solo run/i);
  await sleep(80);
  st = a.latest;
  assert.equal(st.players.length, 1, 'nobody else is seated in a solo run');
  assert.equal(st.phase, 'recording');
});

test('an empty room survives when someone rejoins before the cleanup time', async (t) => {
  const srv = await startServer({ EMPTY_ROOM_TTL_MS: '400' });
  const a = new Peer(srv.base);
  const b = new Peer(srv.base);
  const b2 = new Peer(srv.base);
  t.after(async () => {
    a.close();
    b.close();
    b2.close();
    await srv.stop();
  });
  await Promise.all([a.ready(), b.ready()]);
  await b2.ready();

  const created = await a.ok('room:create', { name: 'Ana', emoji: '🦊', color: '#ffd23f', clipId: 'dungeon-intern' });
  const joined = await b.ok('room:join', { code: created.code, name: 'Ben', emoji: '🐸', color: '#35d4f0' });
  await a.waitFor((s) => s.players.length === 2, 'two players');
  await a.ok('room:startRecording');
  await a.waitFor((s) => s.phase === 'recording', 'recording');

  // Everyone leaves during the round, so the seats stay and the empty-room timer starts.
  await a.ok('room:leave');
  await b.ok('room:leave');
  // Ben comes back with his saved token before the timer fires.
  const back = await b2.ok('room:join', { code: created.code, token: joined.token, name: 'Ben', emoji: '🐸', color: '#35d4f0' });
  assert.equal(back.rejoined, true);
  assert.equal(back.state.phase, 'recording');

  await sleep(800);
  assert.equal(b2.closed, false, 'the room is still open after the old cleanup timer fires');
  await b2.ok('chat:send', { text: 'still here' });
  const st = await b2.waitFor((s) => s.chat.some((m) => m.text === 'still here'), 'room still accepts messages');
  assert.equal(st.code, created.code);
});

test('lobby host migration removes the offline former host', async (t) => {
  const srv = await startServer({ HOST_MIGRATE_MS: '150' });
  const a = new Peer(srv.base);
  const b = new Peer(srv.base);
  t.after(async () => {
    a.close();
    b.close();
    await srv.stop();
  });
  await Promise.all([a.ready(), b.ready()]);

  const created = await a.ok('room:create', { name: 'Ana', emoji: '🦊', color: '#ffd23f', clipId: 'dungeon-intern' });
  const B = (await b.ok('room:join', { code: created.code, name: 'Ben', emoji: '🐸', color: '#35d4f0' })).playerId;
  await a.waitFor((s) => s.players.length === 2, 'two players');

  a.close();
  const st = await b.waitFor((s) => s.hostId === B && s.players.length === 1, 'host moved and offline host removed', 4000);
  assert.equal(st.players[0].id, B);
  assert.equal(st.players[0].isHost, true);
});

test('free-for-all: the premiere starts when the last unfinished player leaves', async (t) => {
  const srv = await startServer();
  const a = new Peer(srv.base);
  const b = new Peer(srv.base);
  t.after(async () => {
    a.close();
    b.close();
    await srv.stop();
  });
  await Promise.all([a.ready(), b.ready()]);

  const created = await a.ok('room:create', { name: 'Ana', emoji: '🦊', color: '#ffd23f', clipId: 'dungeon-intern' });
  const A = created.playerId;
  await b.ok('room:join', { code: created.code, name: 'Ben', emoji: '🐸', color: '#35d4f0' });
  await a.waitFor((s) => s.players.length === 2, 'two players');
  await a.ok('room:startRecording');
  let st = await a.waitFor((s) => s.phase === 'recording', 'recording');
  await uploadOwnTakes(a, st, A);
  await a.ok('player:done');
  st = await a.waitFor((s) => s.players.find((p) => p.id === A)?.done === true, 'A done');
  assert.equal(st.phase, 'recording');

  await b.ok('room:leave');
  st = await a.waitFor((s) => s.phase === 'premiere', 'premiere after B leaves');
  assert.ok(st.premiere.endsAt > st.premiere.premiereAt);
});

test('free-for-all: a dropped player gets a short grace, then the premiere starts', async (t) => {
  const srv = await startServer({ RECORDING_LEAVE_GRACE_MS: '150' });
  const a = new Peer(srv.base);
  const b = new Peer(srv.base);
  t.after(async () => {
    a.close();
    b.close();
    await srv.stop();
  });
  await Promise.all([a.ready(), b.ready()]);

  const created = await a.ok('room:create', { name: 'Ana', emoji: '🦊', color: '#ffd23f', clipId: 'dungeon-intern' });
  const A = created.playerId;
  await b.ok('room:join', { code: created.code, name: 'Ben', emoji: '🐸', color: '#35d4f0' });
  await a.waitFor((s) => s.players.length === 2, 'two players');
  await a.ok('room:startRecording');
  let st = await a.waitFor((s) => s.phase === 'recording', 'recording');
  await uploadOwnTakes(a, st, A);
  await a.ok('player:done');
  st = await a.waitFor((s) => s.players.find((p) => p.id === A)?.done === true, 'A done');
  assert.equal(st.phase, 'recording');

  b.close();
  st = await a.waitFor((s) => s.phase === 'premiere', 'premiere after the disconnect grace', 4000);
  assert.ok(st.premiere.endsAt > st.premiere.premiereAt);
});

/** A small mono 16 kHz WAV sine tone: a real take that ffmpeg can decode. */
test('more players than lines: long lines split so every player records a different part', async (t) => {
  const srv = await startServer();
  const peers = [new Peer(srv.base), new Peer(srv.base), new Peer(srv.base), new Peer(srv.base), new Peer(srv.base)];
  t.after(async () => {
    for (const p of peers) p.close();
    await srv.stop();
  });
  await Promise.all(peers.map((p) => p.ready()));
  const names = ['Ana', 'Ben', 'Cy', 'Dee', 'Eli'];
  const created = await peers[0].ok('room:create', { name: names[0], emoji: '🦊', color: '#ffd23f', clipId: 'lunar-diner', isPublic: false });
  const ids = [created.playerId];
  for (let i = 1; i < peers.length; i++) {
    const joined = await peers[i].ok('room:join', { code: created.code, name: names[i], emoji: '🐸', color: '#35d4f0' });
    ids.push(joined.playerId);
  }
  let st = await peers[0].waitFor((s) => s.players.length === 5, 'five players');
  await peers[0].ok('room:startRecording');
  st = await peers[0].waitFor((s) => s.phase === 'recording', 'recording');
  assert.equal(st.parts.length, 5, 'four lines are split into five parts');
  assert.deepEqual([...new Set(st.parts.map((p) => p.ownerId))].sort(), [...ids].sort(), 'each player owns exactly one part');
  const owned = st.parts.map((p, idx) => ({ ...p, idx }));
  for (const p of owned) {
    const line = st.clip.lines[p.lineIndex];
    assert.ok(p.start < p.end, 'part has a positive length');
    assert.ok(p.start >= line.start - 1e-6 && p.end <= line.end + 1e-6, 'part stays inside its line');
  }
  const split = owned.find((p) => st.clip.lines[p.lineIndex].start !== p.start || st.clip.lines[p.lineIndex].end !== p.end);
  assert.ok(split, 'one line is split into two smaller parts');
  const splitParts = owned.filter((p) => p.lineIndex === split.lineIndex).sort((a, b) => a.start - b.start);
  const splitLine = st.clip.lines[split.lineIndex];
  assert.equal(splitParts.length, 2, 'the split line has two parts');
  assert.ok(Math.abs(splitParts[0].start - splitLine.start) < 1e-6, 'split starts at the line start');
  assert.ok(Math.abs(splitParts[1].end - splitLine.end) < 1e-6, 'split ends at the line end');
  assert.ok(Math.abs(splitParts[0].end - splitParts[1].start) < 1e-6, 'split halves meet in the middle');
  assert.ok(splitParts[0].end - splitParts[0].start >= 0.5 - 1e-6, 'each half is at least 0.5s');
  for (let i = 0; i < peers.length; i++) {
    const part = owned.find((p) => p.ownerId === ids[i]);
    await peers[i].ok('take:upload', {
      lineIndex: part.idx,
      mime: 'audio/webm',
      buffer: new Uint8Array(300),
      durationMs: 900,
      score: 75,
      onsetMs: 60,
      endMs: 700,
      offsetMs: 0,
    });
    await peers[i].ok('player:done');
  }
  st = await peers[0].waitFor((s) => s.phase === 'premiere', 'premiere after all five parts');
  await peers[0].ok('premiere:skip');
  st = await peers[0].waitFor((s) => s.phase === 'voting', 'voting');
  await peers[0].ok('vote:finish');
  st = await peers[0].waitFor((s) => s.phase === 'results', 'results');
  assert.equal(st.results.dubScores.length, 5);
  for (const d of st.results.dubScores) {
    assert.equal(d.lines, 1, 'each player had one part');
    assert.equal(d.takesCounted, 1);
    assert.equal(d.score, 75);
  }
});

function wavTone({ seconds = 0.7, freq = 880, rate = 16000, volume = 0.35 } = {}) {
  const samples = Math.round(seconds * rate);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const fade = Math.min(1, i / 80, (samples - 1 - i) / 80);
    const value = Math.sin((2 * Math.PI * freq * i) / rate) * volume * fade;
    data.writeInt16LE(Math.round(value * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

test('dub MP4 download: mixes the chosen takes into a real clip with ffmpeg', async (t) => {
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
  if (spawnSync(ffmpeg, ['-version']).status !== 0) {
    t.skip('ffmpeg is not available on this machine');
    return;
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dubparty-export-test-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));

  // A real clip with a silent audio track: any sound in the export must come from the takes.
  const clipFile = path.join(work, 'silent-scene.mp4');
  const made = spawnSync(
    ffmpeg,
    [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=navy:s=160x90:d=2:r=10',
      '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
      '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
      clipFile,
    ],
    { encoding: 'utf8' },
  );
  if (made.status !== 0) {
    t.skip(`ffmpeg cannot build the test clip here: ${made.stderr}`);
    return;
  }

  const srv = await startServer();
  const a = new Peer(srv.base);
  const b = new Peer(srv.base);
  t.after(async () => {
    a.close();
    b.close();
    await srv.stop();
  });
  await Promise.all([a.ready(), b.ready()]);

  // Publish the real clip as a community clip (the fixture videos are placeholders).
  const upload = await fetch(`${srv.base}/api/uploads?ext=mp4`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: fs.readFileSync(clipFile),
  });
  assert.equal(upload.status, 200);
  const { url } = await upload.json();
  const published = await fetch(`${srv.base}/api/clips`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-owner-token': 'export-test-owner-token' },
    body: JSON.stringify({
      title: 'Silent Export Scene',
      emoji: '🎬',
      videoUrl: url,
      duration: 2,
      lines: [
        { text: 'First line', start: 0.2, end: 0.9 },
        { text: 'Second line', start: 1.1, end: 1.8 },
      ],
    }),
  });
  assert.equal(published.status, 201);
  const clip = (await published.json()).clip;

  const created = await a.ok('room:create', { name: 'Ana', emoji: '🦊', color: '#ffd23f', clipId: clip.id });
  const code = created.code;
  const A = created.playerId;

  const missingRoom = await fetch(`${srv.base}/api/rooms/ZZZZ/dub.mp4`);
  assert.equal(missingRoom.status, 404, 'unknown party is a 404');
  const tooEarly = await fetch(`${srv.base}/api/rooms/${code}/dub.mp4`);
  assert.equal(tooEarly.status, 409, 'no MP4 before the dub is finished');
  assert.match((await tooEarly.json()).error, /not ready/i);

  const joined = await b.ok('room:join', { code, name: 'Ben', emoji: '🐸', color: '#35d4f0' });
  const B = joined.playerId;
  await a.waitFor((s) => s.players.length === 2, 'two players');
  await a.ok('room:startRecording');
  let st = await a.waitFor((s) => s.phase === 'recording', 'recording');

  const wavUpload = (peer, lineIndex, freq, offsetMs = 0) =>
    peer.ok('take:upload', {
      lineIndex,
      mime: 'audio/wav',
      buffer: wavTone({ freq }),
      durationMs: 700,
      score: 85,
      onsetMs: 40,
      endMs: 650,
      offsetMs,
    });
  const partA = st.parts.findIndex((p) => p.ownerId === A);
  const partB = st.parts.findIndex((p) => p.ownerId === B);
  assert.ok(partA >= 0 && partB >= 0 && partA !== partB, 'each player owns one part');
  await wavUpload(a, partA, 330);
  const benLine0 = await wavUpload(b, partB, 880, 40);
  st = await a.waitFor((s) => s.takes.length === 2, 'two real takes');
  assert.equal(st.takes.find((tk) => tk.id === benLine0.takeId)?.starred, true, 'Ben take is starred for his part');

  await a.ok('player:done');
  await b.ok('player:done');
  st = await a.waitFor((s) => s.phase === 'premiere', 'premiere');
  await a.ok('premiere:skip');
  st = await a.waitFor((s) => s.phase === 'voting', 'voting');
  await a.ok('vote:best', { playerId: B });
  await b.ok('vote:best', { playerId: A });
  st = await a.waitFor((s) => s.phase === 'results', 'results', 6000);
  assert.ok(st.results);

  const res = await fetch(`${srv.base}/api/rooms/${code}/dub.mp4`);
  const body = Buffer.from(await res.arrayBuffer());
  assert.equal(res.status, 200, `MP4 export failed: ${res.status} ${body.toString('utf8').slice(0, 200)}`);
  assert.match(res.headers.get('content-type') || '', /video\/mp4/i);
  assert.match(res.headers.get('content-disposition') || '', /attachment;.*dub-party-.*\.mp4/i);
  assert.ok(body.length > 1000, 'MP4 is too small');
  assert.equal(body.subarray(4, 8).toString('latin1'), 'ftyp', 'MP4 has a valid header');

  const outFile = path.join(work, 'export.mp4');
  fs.writeFileSync(outFile, body);
  const probe = spawnSync(ffmpeg, ['-hide_banner', '-i', outFile, '-vn', '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
  const info = probe.stderr || '';
  assert.match(info, /Video: h264/, 'export has an H.264 video stream');
  assert.match(info, /Audio: aac/, 'export has an AAC audio stream');
  const maxDb = Number((/max_volume:\s*(-?[\d.]+)\s*dB/.exec(info) || [])[1]);
  assert.ok(Number.isFinite(maxDb) && maxDb > -40, `the silent clip export should carry the takes (max_volume ${maxDb} dB)`);
});
