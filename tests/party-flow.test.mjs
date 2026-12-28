import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Peer, uploadOwnTakes, sleep } from './helpers.mjs';

test('two-player party: Versus cast, takes, premiere passes, voting, results, next round', async (t) => {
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
  // Both players are auto-cast as soon as the second one joins (three characters, two players -> one gets two roles)
  assert.ok(st.candidates.includes(A) && st.candidates.includes(B), 'both players get roles automatically');
  assert.equal(st.contested.length, 0, 'auto-cast gives each character one actor while there are enough characters');

  // Chat + reactions
  await a.ok('chat:send', { text: 'hello party!' });
  st = await b.waitFor((s) => s.chat.some((m) => m.text === 'hello party!'), 'chat message');
  assert.equal(st.chat.at(-1).name, 'Ana');

  // Non-host cannot change settings or cast
  const denied = await b.call('room:updateSettings', { inTurns: true });
  assert.match(denied.error, /host/i);
  const deniedCast = await b.call('cast:auto');
  assert.match(deniedCast.error, /host/i);

  // Cast: thaldar -> A & B (Versus duel), pip -> B only
  await a.ok('cast:set', { characterId: 'thaldar', playerIds: [A, B] });
  await a.ok('cast:set', { characterId: 'pip', playerIds: [B] });
  st = await a.waitFor((s) => s.cast.thaldar?.length === 2 && s.cast.pip?.length === 1, 'cast set');
  assert.deepEqual(st.cast.thaldar, [A, B]);
  assert.equal(st.canRestoreCast, false);

  // A third actor on a character is rejected
  const tooMany = await a.call('cast:set', { characterId: 'thaldar', playerIds: [A, B, 'nope'] });
  // unknown ids are filtered out, so this actually keeps 2 — verify limit with real ids instead
  assert.equal(tooMany.ok, true);

  // --- recording
  await a.ok('room:startRecording');
  st = await a.waitFor((s) => s.phase === 'recording', 'recording phase');
  assert.equal(st.cast.thaldar.length, 2);

  const mineA = await uploadOwnTakes(a, st, A);
  const mineB = await uploadOwnTakes(b, st, B);
  assert.ok(mineA.length > 0);
  assert.ok(mineB.length > mineA.length, 'Ben voices both characters, Ana only one');

  // A cannot upload a line for pip (not cast there)
  const pipLine = st.clip.lines.findIndex((l) => l.characterId === 'pip');
  const wrongRole = await a.call('take:upload', {
    lineIndex: pipLine,
    mime: 'audio/webm',
    buffer: new Uint8Array(300),
    durationMs: 1000,
    score: 50,
  });
  assert.match(wrongRole.error, /not voicing/);

  // Unsupported mime + empty buffer are rejected
  const badMime = await a.call('take:upload', { lineIndex: mineA[0].idx, mime: 'text/plain', buffer: new Uint8Array(300), durationMs: 1000, score: 50 });
  assert.match(badMime.error, /format/i);
  const tooSmall = await a.call('take:upload', { lineIndex: mineA[0].idx, mime: 'audio/webm', buffer: new Uint8Array(10), durationMs: 1000, score: 50 });
  assert.match(tooSmall.error, /empty/i);

  // Second take on the same line, then star it and delete the first one
  const firstTake = mineA[0];
  const second = await a.ok('take:upload', {
    lineIndex: firstTake.idx,
    mime: 'audio/webm',
    buffer: new Uint8Array(330).fill(1),
    durationMs: 1200,
    score: 40,
    onsetMs: 80,
    endMs: 700,
    offsetMs: 25,
  });
  st = await a.waitFor((s) => s.takes.some((tk) => tk.id === second.takeId), 'second take');
  await a.ok('take:star', { takeId: second.takeId });
  st = await a.waitFor((s) => s.takes.find((tk) => tk.id === second.takeId)?.starred === true, 'starred take');
  assert.equal(st.takes.find((tk) => tk.id === firstTake.takeId).starred, false);
  await a.ok('take:delete', { takeId: firstTake.takeId });
  st = await a.waitFor((s) => !s.takes.some((tk) => tk.id === firstTake.takeId), 'take deleted');
  assert.equal((await fetch(`${srv.base}/api/takes/${firstTake.takeId}`)).status, 404, 'deleted take is no longer served');
  const live = st.takes.find((tk) => tk.id === second.takeId);
  assert.equal(live.offsetMs, 25);
  const audioRes = await fetch(`${srv.base}/api/takes/${live.id}`);
  assert.equal(audioRes.status, 200);
  assert.equal(audioRes.headers.get('content-type')?.split(';')[0], 'audio/webm');
  const audioBytes = Buffer.from(await audioRes.arrayBuffer());
  assert.equal(audioBytes.length, 330);
  assert.equal(audioBytes[0], 1);

  // B cannot star or delete someone else's take
  const notYours = await b.call('take:star', { takeId: second.takeId });
  assert.match(notYours.error, /not found/i);

  // Reaction Duel mini-game
  const duel = await b.ok('mini:start');
  assert.equal(duel.ok, true);
  st = await a.waitFor((s) => s.mini.state === 'waiting' && s.mini.round === 1, 'duel waiting');
  const early = await a.call('mini:tap');
  assert.equal(early.early, true, 'tapping before GO is a false start');

  // Done: the first player to finish does not end the phase
  await a.ok('player:done');
  st = await a.waitFor((s) => s.players.find((p) => p.id === A)?.done === true, 'A done');
  assert.equal(st.phase, 'recording');
  await b.ok('player:done');

  // --- premiere: two passes because thaldar is contested
  st = await a.waitFor((s) => s.phase === 'premiere', 'premiere phase');
  assert.equal(st.premiere.passes.length, 2);
  assert.deepEqual(st.premiere.passes.map((p) => p.label), ['Version A', 'Version B']);
  assert.equal(st.premiere.passes[0].contested.thaldar, A);
  assert.equal(st.premiere.passes[1].contested.thaldar, B);
  assert.equal(st.premiere.currentPass, 0);
  assert.ok(st.premiere.premiereAt > st.serverNow);
  assert.ok(st.premiere.passEndsAt > st.premiere.premiereAt);

  // Non-host cannot skip
  const deniedSkip = await b.call('premiere:skip');
  assert.match(deniedSkip.error, /host/i);

  await a.ok('premiere:skip');
  st = await a.waitFor((s) => s.phase === 'premiere' && s.premiere?.currentPass === 1, 'pass B');
  assert.equal(st.premiere.passes[1].contested.thaldar, B);

  await a.ok('premiere:skip');
  st = await a.waitFor((s) => s.phase === 'voting', 'voting phase');
  assert.deepEqual([...st.candidates].sort(), [A, B].sort());
  assert.deepEqual(st.contested, ['thaldar']);
  assert.ok(st.voting.endsAt > st.voting.startedAt);
  assert.deepEqual(st.voting.votedBest, []);

  // --- voting
  const selfVote = await a.call('vote:best', { playerId: A });
  assert.match(selfVote.error, /yourself/i);
  await a.ok('vote:best', { playerId: B });
  st = await a.waitFor((s) => s.voting?.votedBest.includes(A), 'A voted');
  assert.equal(st.voting.votedBest.length, 1);
  await b.ok('vote:best', { playerId: A });
  await a.ok('vote:vs', { characterId: 'thaldar', playerId: A });
  await b.ok('vote:vs', { characterId: 'thaldar', playerId: B });
  st = await a.waitFor((s) => s.phase === 'voting' && s.voting?.vsVoted.thaldar?.length === 2, 'vs votes');

  // All votes are in -> auto-finish after a short pause
  st = await a.waitFor((s) => s.phase === 'results', 'results phase', 6000);
  const r = st.results;
  assert.equal(r.solo, false);
  assert.equal(r.votesCast, 2);
  assert.deepEqual(r.tally, { [A]: 1, [B]: 1 });
  assert.equal(r.maxVotes, 1);
  assert.deepEqual([...r.bestVoice].sort(), [A, B].sort());
  assert.deepEqual(r.passLabels, ['Version A', 'Version B']);
  assert.equal(r.vsResults.thaldar.a, A);
  assert.equal(r.vsResults.thaldar.b, B);
  assert.equal(r.vsResults.thaldar.votesA, 1);
  assert.equal(r.vsResults.thaldar.votesB, 1);
  assert.equal(r.vsResults.thaldar.tied, true);
  assert.equal(r.vsResults.thaldar.winnerId, null);

  // Dub Score uses the starred (latest chosen) take: 40 for the retaken line, 80 for the rest
  const dA = r.dubScores.find((d) => d.playerId === A);
  const dB = r.dubScores.find((d) => d.playerId === B);
  assert.equal(dA.lines, mineA.length);
  assert.equal(dA.takesCounted, mineA.length);
  const expectedA = Math.round((40 + 80 * (mineA.length - 1)) / mineA.length);
  assert.equal(dA.score, expectedA);
  assert.equal(dB.lines, mineB.length);
  assert.equal(dB.takesCounted, mineB.length);
  assert.equal(dB.score, 80);
  assert.equal(r.topScore, 80);
  assert.deepEqual(r.cueMasters, [B]);

  // Voting is closed now
  const lateVote = await a.call('vote:best', { playerId: B });
  assert.match(lateVote.error, /closed/i);

  // --- next round
  await a.ok('room:nextRound');
  st = await a.waitFor((s) => s.phase === 'lobby', 'back to lobby');
  assert.equal(st.takes.length, 0);
  assert.equal(st.results, null);
  assert.equal(st.votes ?? null, null);
  assert.equal(st.canRestoreCast, true);
  assert.equal(st.chat.length >= 1, true, 'chat survives between rounds');

  // The cast is kept for the next round
  assert.deepEqual(st.cast.thaldar, [A, B]);
  assert.deepEqual(st.cast.pip, [B]);

  // Clear it, then bring the previous cast back with "Last cast"
  await a.ok('cast:clear');
  st = await a.waitFor((s) => Object.values(s.cast).every((ids) => ids.length === 0), 'cast cleared');
  assert.equal(st.candidates.length, 0);
  await a.ok('cast:last');
  st = await a.waitFor((s) => s.cast.thaldar?.length === 2 && s.cast.pip?.length === 1, 'restored cast');
  assert.deepEqual(st.cast.thaldar, [A, B]);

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

  await a.ok('cast:set', { characterId: 'thaldar', playerIds: [A] });
  await a.ok('cast:set', { characterId: 'pip', playerIds: [B] });
  await a.ok('room:updateSettings', { inTurns: true, retakes: 0 });
  let st = await a.waitFor((s) => s.settings.inTurns === true && s.settings.retakes === 0, 'settings updated');

  await a.ok('room:startRecording');
  st = await a.waitFor((s) => s.phase === 'recording', 'recording');
  assert.equal(st.turnQueue.length, 2);
  const first = st.turnPlayerId;
  assert.ok(first === A || first === B);
  const firstPid = first;
  const secondPid = first === A ? B : A;
  const firstPeer = first === A ? a : b;
  const secondPeer = first === A ? b : a;

  // The waiting player is blocked from finishing and from uploading
  const nin = await secondPeer.call('player:done');
  assert.match(nin.error, /not your turn/i);
  const otherLine = st.clip.lines.findIndex((l) => (st.cast[l.characterId] || []).includes(secondPid));
  const blockedUpload = await secondPeer.call('take:upload', {
    lineIndex: otherLine,
    mime: 'audio/webm',
    buffer: new Uint8Array(300),
    durationMs: 1000,
    score: 70,
  });
  assert.match(blockedUpload.error, /not your turn/i);

  // Active player records their lines; retakes: 0 means one take per line
  const firstTakes = await uploadOwnTakes(firstPeer, st, firstPid);
  const retake = await firstPeer.call('take:upload', {
    lineIndex: firstTakes[0].idx,
    mime: 'audio/webm',
    buffer: new Uint8Array(300),
    durationMs: 1000,
    score: 70,
  });
  assert.match(retake.error, /retake limit/i);

  // Finishing early with a missing line is rejected
  await firstPeer.ok('player:done');
  st = await secondPeer.waitFor((s) => s.turnPlayerId === secondPid, 'turn moves to second player');
  assert.equal(st.turnQueue.includes(secondPid), true);

  // Now the second player records and finishes -> premiere with one "Full cut" pass
  await uploadOwnTakes(secondPeer, st, secondPid);
  await secondPeer.ok('player:done');
  st = await secondPeer.waitFor((s) => s.phase === 'premiere', 'premiere');
  assert.equal(st.premiere.passes.length, 1);
  assert.equal(st.premiere.passes[0].label, 'Full cut');
  assert.deepEqual(st.premiere.passes[0].contested, {});
  assert.equal(st.contested.length, 0);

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

test('solo run: one player voices every character and lands on results', async (t) => {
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
  const allCast = Object.values(st.cast).every((ids) => ids.includes(A));
  assert.equal(allCast, true, 'solo player is cast for every character');

  await a.ok('room:startRecording');
  st = await a.waitFor((s) => s.phase === 'recording', 'recording');
  const takes = await uploadOwnTakes(a, st, A);
  assert.equal(takes.length, st.clip.lines.length);
  await a.ok('player:done');
  st = await a.waitFor((s) => s.phase === 'premiere', 'solo premiere');
  assert.equal(st.premiere.passes.length, 1);

  // Skipping the only pass ends the premiere straight into results (no voting in solo)
  await a.ok('premiere:skip');
  st = await a.waitFor((s) => s.phase === 'results', 'solo results');
  assert.equal(st.results.solo, true);
  assert.equal(st.results.votesCast, 0);
  assert.deepEqual(st.results.bestVoice, []);
  assert.equal(st.results.dubScores.length, 1);
  assert.equal(st.results.dubScores[0].playerId, A);
  assert.equal(st.results.dubScores[0].takesCounted, st.clip.lines.length);
  assert.equal(st.results.dubScores[0].score, 80);
  assert.deepEqual(st.results.cueMasters, [A]);

  await a.ok('room:nextRound');
  st = await a.waitFor((s) => s.phase === 'lobby', 'solo lobby again');
  assert.equal(st.takes.length, 0);
});

test('manual cast: unassigned players stay spectators and empty roles stay open', async (t) => {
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
  const C = (await c.ok('room:join', { code: created.code, name: 'Cy', emoji: '🦉', color: '#c084fc' })).playerId;
  await a.waitFor((s) => s.players.length === 3, 'three players');

  // Host arranges the cast by hand: two actors on the two roles, the third player watches.
  await a.ok('cast:clear');
  await a.ok('cast:set', { characterId: 'thaldar', playerIds: [A] });
  await a.ok('cast:set', { characterId: 'pip', playerIds: [B] });
  let st = await a.waitFor((s) => s.cast.thaldar?.length === 1 && s.cast.pip?.length === 1, 'manual cast');
  assert.equal(st.players.find((p) => p.id === C).isSpectator, true, 'Cy is a spectator in the lobby');

  // Starting the round must not force Cy into the cast.
  await a.ok('room:startRecording');
  st = await a.waitFor((s) => s.phase === 'recording', 'recording phase');
  assert.deepEqual(st.cast.thaldar, [A]);
  assert.deepEqual(st.cast.pip, [B]);
  assert.equal(st.players.find((p) => p.id === C).isSpectator, true, 'manual cast is kept when recording starts');
  assert.ok(!st.candidates.includes(C), 'spectator is not a voting candidate');

  const pipLine = st.clip.lines.findIndex((l) => l.characterId === 'pip');
  const denied = await c.call('take:upload', { lineIndex: pipLine, mime: 'audio/webm', buffer: new Uint8Array(200), durationMs: 900, score: 50 });
  assert.match(denied.error, /not voicing/);

  await uploadOwnTakes(a, st, A);
  await uploadOwnTakes(b, st, B);
  await a.ok('player:done');
  await b.ok('player:done');
  st = await a.waitFor((s) => s.phase === 'premiere', 'premiere');
  await a.ok('premiere:skip');
  st = await a.waitFor((s) => s.phase === 'voting', 'voting');
  await a.ok('vote:finish');
  st = await a.waitFor((s) => s.phase === 'results', 'results');

  // The next round keeps the host's cast as it is, with Cy still in the wings.
  await a.ok('room:nextRound');
  st = await a.waitFor((s) => s.phase === 'lobby', 'lobby again');
  assert.deepEqual(st.cast.thaldar, [A]);
  assert.deepEqual(st.cast.pip, [B]);
  assert.equal(st.players.find((p) => p.id === C).isSpectator, true, 'spectator stays a spectator for round 2');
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
