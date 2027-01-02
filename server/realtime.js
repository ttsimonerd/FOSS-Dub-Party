import crypto from 'node:crypto';

/**
 * Dub Party realtime server.
 *
 * One authoritative in-memory room state machine per party:
 *   lobby -> recording -> premiere -> voting -> results -> lobby (next round)
 *
 * Audio takes are uploaded over Socket.IO as binary and stored in the
 * shared `takes` Map so the HTTP layer can stream them back.
 */

export const MAX_PLAYERS = 8;
const MAX_TOTAL = 12;
const MAX_ROOMS = 500;
const MAX_TAKE_BYTES = 4 * 1024 * 1024;
const MAX_ROOM_TAKE_BYTES = 120 * 1024 * 1024;
const CHAT_MAX = 80;
const CHAT_MAX_LEN = 200;
const VOTING_MS = 90_000;
const PREMIERE_PREROLL_MS = 3500;
/** Optional environment override (tests use it to shorten waits). */
function envMs(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const EMPTY_ROOM_TTL_MS = envMs('EMPTY_ROOM_TTL_MS', 5 * 60_000);
const DISCONNECT_REMOVE_LOBBY_MS = 45_000;
const HOST_MIGRATE_MS = envMs('HOST_MIGRATE_MS', 20_000);
const RECORDING_LEAVE_GRACE_MS = envMs('RECORDING_LEAVE_GRACE_MS', 10_000);
const TAKE_MIMES = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/x-m4a'];
const REACTION_EMOJIS = ['😂', '😱', '🔥', '👏', '💀', '🎉', '❤️', '😎', '🤣', '👀'];

const DEFAULT_SETTINGS = {
  inTurns: false,
  autoLevel: true,
  noPreview: false,
  retakes: 2,
  isPublic: true,
};

function newId(bytes = 10) {
  return crypto.randomBytes(bytes).toString('hex');
}

function cleanName(raw) {
  const s = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.slice(0, 16) || 'Player';
}

function cleanEmoji(raw, fallback = '🙂') {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  return [...trimmed].slice(0, 4).join('');
}

function cleanColor(raw) {
  return /^#[0-9a-f]{6}$/i.test(String(raw || '')) ? String(raw) : '#ff6fb5';
}

function cleanAvatarUrl(raw) {
  const s = String(raw || '');
  return s.startsWith('https://cdn.discordapp.com/') && s.length <= 300 ? s : null;
}

function cleanDiscordId(raw) {
  const s = String(raw || '');
  return /^\d{5,25}$/.test(s) ? s : null;
}

function cleanChat(raw) {
  return String(raw ?? '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, CHAT_MAX_LEN);
}

function clampInt(n, lo, hi, fallback) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return fallback;
  return Math.min(hi, Math.max(lo, v));
}

export function registerRealtime({ io, clipStore, takes }) {
  /** room code -> room state */
  const rooms = new Map();
  /** socket.id -> { code, playerId } */
  const socketMeta = new Map();

  // ---------------------------------------------------------------- helpers

  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

  function makeCode() {
    for (let attempt = 0; attempt < 200; attempt++) {
      let code = '';
      for (let i = 0; i < 4; i++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
      if (!rooms.has(code)) return code;
    }
    return newId(3).toUpperCase();
  }

  function defaultClip() {
    const { builtin, custom } = clipStore.list();
    return builtin[0] || custom[0] || null;
  }

  /** Name, avatar and Discord id for a new player. A logged-in Discord user always uses their server profile. */
  function identity(socket, payload) {
    const du = socket?.data?.discordUser;
    return {
      name: cleanName(du ? du.displayName : payload?.name),
      emoji: cleanEmoji(payload?.emoji),
      color: cleanColor(payload?.color),
      avatarUrl: du ? cleanAvatarUrl(du.avatarUrl) : null,
      discordId: du ? cleanDiscordId(du.id) : null,
    };
  }

  /** If the host is not connected (for example a reserved Discord seat), move host to the first connected player. */
  function ensureConnectedHost(room) {
    const host = room.players.get(room.hostId);
    if (host?.connected) return;
    const next = [...room.players.values()].filter((p) => p.connected).sort((a, b) => a.joinedAt - b.joinedAt)[0];
    if (next) room.hostId = next.id;
  }

  function clearGameTimers(room) {
    for (const t of room.gameTimers) clearTimeout(t);
    room.gameTimers.clear();
    for (const t of room.miniTimers) clearTimeout(t);
    room.miniTimers.clear();
  }

  function gameTimer(room, fn, ms) {
    const t = setTimeout(() => {
      room.gameTimers.delete(t);
      try {
        fn();
      } catch (err) {
        console.error('[gameTimer]', err);
      }
    }, Math.max(0, ms));
    room.gameTimers.add(t);
  }

  function clearMaintTimers(room) {
    for (const t of room.maintTimers) clearTimeout(t);
    room.maintTimers.clear();
  }

  function maintTimer(room, fn, ms) {
    const t = setTimeout(() => {
      room.maintTimers.delete(t);
      try {
        if (rooms.get(room.code) === room) fn();
      } catch (err) {
        console.error('[maintTimer]', err);
      }
    }, ms);
    room.maintTimers.add(t);
  }

  function destroyRoom(room, reason = 'closed') {
    if (rooms.get(room.code) !== room) return;
    clearGameTimers(room);
    clearMaintTimers(room);
    for (const takeId of room.takes.keys()) takes.delete(takeId);
    rooms.delete(room.code);
    io.to(room.code).emit('room:closed', { reason });
    io.in(room.code).socketsLeave(room.code);
    console.log(`[room ${room.code}] closed (${reason})`);
  }

  function broadcast(room) {
    io.to(room.code).emit('room:state', serializeRoom(room));
  }

  function scheduleHostMigration(room, player) {
    maintTimer(
      room,
      () => {
        if (room.players.get(player.id)?.connected) return;
        const next = [...room.players.values()]
          .filter((p) => p.connected)
          .sort((a, b) => a.joinedAt - b.joinedAt)[0];
        if (next) {
          room.hostId = next.id;
          // In the lobby an offline former host is a regular player now: free the seat.
          if (room.phase === 'lobby') removePlayer(room, player.id);
          broadcast(room);
        }
      },
      HOST_MIGRATE_MS,
    );
  }

  function scheduleEmptyRoomCleanup(room) {
    const anyConnected = [...room.players.values()].some((p) => p.connected);
    if (!anyConnected) {
      maintTimer(
        room,
        () => {
          // Someone may have rejoined while the timer was waiting.
          if ([...room.players.values()].some((p) => p.connected)) return;
          destroyRoom(room, 'everyone left');
        },
        EMPTY_ROOM_TTL_MS,
      );
    }
  }

  /** Players who act in this round: everyone who was in the lobby at round start. */
  function candidateIds(room) {
    return [...room.players.values()].filter((p) => !isSpectator(room, p.id)).map((p) => p.id);
  }

  function isSpectator(room, playerId) {
    const p = room.players.get(playerId);
    if (!p) return true;
    if (p.spectating) return true;
    // A player who missed the round start has no lines: they watch this round and join the next one.
    if (room.parts.length > 0 && ['recording', 'premiere', 'voting', 'results'].includes(room.phase)) {
      return !room.parts.some((part) => part.ownerId === playerId);
    }
    return false;
  }

  /**
   * Give every connected player their own part of the clip. Lines go round-robin
   * in random player order. If there are more players than lines, split the
   * longest lines in half until every player has a part.
   */
  function assignParts(room) {
    const players = [...room.players.values()].filter((p) => p.connected && !p.spectating);
    for (let i = players.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [players[i], players[j]] = [players[j], players[i]];
    }
    const pieces = room.clip.lines.map((line, lineIndex) => ({ lineIndex, start: line.start, end: line.end }));
    while (players.length > 0 && pieces.length < players.length) {
      let longest = 0;
      for (let i = 1; i < pieces.length; i++) {
        if (pieces[i].end - pieces[i].start > pieces[longest].end - pieces[longest].start) longest = i;
      }
      const part = pieces[longest];
      if (!part || part.end - part.start < 0.5) break;
      const mid = Math.round(((part.start + part.end) / 2) * 100) / 100;
      pieces.splice(longest, 1, { ...part, end: mid }, { ...part, start: mid });
    }
    pieces.sort((a, b) => a.start - b.start || a.end - b.end);
    room.parts = pieces.map((piece, i) => ({
      lineIndex: piece.lineIndex,
      start: piece.start,
      end: piece.end,
      ownerId: players.length ? players[i % players.length].id : null,
    }));
    return room.parts;
  }

  function turnQueue(room) {
    return [...room.players.values()]
      .filter((p) => p.connected && !p.spectating)
      .sort((a, b) => a.joinedAt - b.joinedAt)
      .map((p) => p.id);
  }

  function clearRound(room) {
    clearGameTimers(room);
    for (const takeId of room.takes.keys()) takes.delete(takeId);
    room.takes.clear();
    room.takeBytes = 0;
    room.votes = new Map();
    room.results = null;
    room.premiere = null;
    room.mini = { round: 0, state: 'idle', goAt: null, taps: {}, startedBy: null };
    room.parts = [];
    room.turnQueue = [];
    room.turnPlayerId = null;
    room.votingFinishing = false;
    room.votingEndsAt = 0;
    room.recordingStartedAt = 0;
    for (const p of room.players.values()) p.done = false;
  }

  function serializeRoom(room) {
    const inVoting = room.phase === 'voting';
    const candidates = candidateIds(room);
    return {
      code: room.code,
      phase: room.phase,
      hostId: room.hostId,
      isPublic: room.isPublic,
      isSolo: room.isSolo,
      settings: room.settings,
      maxPlayers: room.isSolo ? 1 : MAX_PLAYERS,
      players: [...room.players.values()]
        .sort((a, b) => a.joinedAt - b.joinedAt)
        .map((p) => ({
          id: p.id,
          name: p.name,
          emoji: p.emoji,
          color: p.color,
          avatarUrl: p.avatarUrl || null,
          connected: p.connected,
          done: !!p.done,
          joinedAt: p.joinedAt,
          isHost: p.id === room.hostId,
          isSpectator: isSpectator(room, p.id),
        })),
      clip: publicClip(room.clip),
      parts: (room.parts || []).map((part) => ({ lineIndex: part.lineIndex, start: part.start, end: part.end, ownerId: part.ownerId })),
      takes: [...room.takes.values()].map((t) => ({
        id: t.id,
        playerId: t.playerId,
        lineIndex: t.lineIndex,
        score: t.score,
        durationMs: t.durationMs,
        offsetMs: t.offsetMs ?? 0,
        starred: t.starred,
        createdAt: t.createdAt,
      })),
      turnPlayerId: room.turnPlayerId,
      turnQueue: room.settings.inTurns ? room.turnQueue : [],
      candidates,
      chat: room.chat,
      mini: room.mini,
      premiere: room.premiere
        ? {
            premiereAt: room.premiere.premiereAt,
            endsAt: room.premiere.endsAt,
          }
        : null,
      voting: inVoting
        ? {
            startedAt: room.votingStartedAt,
            endsAt: room.votingEndsAt,
            votedBest: [...room.votes.keys()],
          }
        : null,
      results: room.results,
      serverNow: Date.now(),
    };
  }

  function publicClip(clip) {
    return clipStore.publicClip(clip);
  }

  function getCtx(socket) {
    const meta = socketMeta.get(socket.id);
    if (!meta) return {};
    const room = rooms.get(meta.code);
    if (!room) return {};
    const player = room.players.get(meta.playerId);
    if (!player) return {};
    return { room, player };
  }

  function bind(socket, room, player) {
    socket.join(room.code);
    socketMeta.set(socket.id, { code: room.code, playerId: player.id });
    room.lastActivity = Date.now();
  }

  function addToChat(room, entry) {
    room.chat.push(entry);
    if (room.chat.length > CHAT_MAX) room.chat.splice(0, room.chat.length - CHAT_MAX);
  }

  // ------------------------------------------------------------ room factory

  function createRoom(socket, payload) {
    const { isPublic = true, solo = false, clipId = null } = payload;
    if (rooms.size >= MAX_ROOMS) return { error: 'The server is hosting too many parties right now. Try again in a moment.' };
    let clip = defaultClip();
    if (clipId) {
      const { builtin } = clipStore.list();
      const found = builtin.find((c) => c.id === clipId) || clipStore.findCustom(String(clipId));
      if (found) clip = found;
    }
    if (!clip) {
      return { error: 'No clips are available yet. Add a video to the clips folder or upload one in Clip Maker.' };
    }
    const code = makeCode();
    const token = newId(16);
    const player = {
      id: newId(8),
      token,
      ...identity(socket, payload),
      joinedAt: Date.now(),
      connected: true,
      done: false,
      spectating: false,
    };
    const room = {
      code,
      createdAt: Date.now(),
      lastActivity: Date.now(),
      hostId: player.id,
      isPublic: solo ? false : !!isPublic,
      isSolo: !!solo,
      phase: 'lobby',
      settings: { ...DEFAULT_SETTINGS, isPublic: solo ? false : !!isPublic },
      players: new Map([[player.id, player]]),
      clip,
      parts: [],
      takes: new Map(),
      takeBytes: 0,
      chat: [],
      votes: new Map(),
      results: null,
      premiere: null,
      mini: { round: 0, state: 'idle', goAt: null, taps: {}, startedBy: null },
      turnQueue: [],
      turnPlayerId: null,
      gameTimers: new Set(),
      miniTimers: new Set(),
      maintTimers: new Set(),
      votingFinishing: false,
      votingStartedAt: 0,
      votingEndsAt: 0,
    };
    rooms.set(code, room);
    bind(socket, room, player);
    console.log(`[room ${code}] created by ${player.name}${solo ? ' (solo)' : ''}`);
    return { room, player, token, code };
  }

  /** Bind a player to a socket, dropping any earlier socket on the same seat. */
  function takeSeat(socket, room, p, du) {
    for (const [sid, meta] of socketMeta) {
      if (meta.code === room.code && meta.playerId === p.id && sid !== socket.id) {
        const old = io.sockets.sockets.get(sid);
        if (old) {
          old.leave(room.code);
          socketMeta.delete(sid);
          old.emit('room:replaced');
        }
      }
    }
    if (du) {
      p.name = cleanName(du.displayName);
      p.avatarUrl = cleanAvatarUrl(du.avatarUrl);
      p.discordId = cleanDiscordId(du.id);
    }
    p.connected = true;
    p.disconnectedAt = 0;
    bind(socket, room, p);
    ensureConnectedHost(room);
  }

  function joinRoom(socket, payload) {
    const { code, token } = payload;
    const du = socket?.data?.discordUser;
    const cleanCode = String(code || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    const room = rooms.get(cleanCode);
    if (!room) return { error: 'No party found with that code. Check the code and try again.' };

    // Reconnect with a saved token?
    if (token) {
      for (const p of room.players.values()) {
        if (p.token === token && p.id) {
          takeSeat(socket, room, p, du);
          return { room, player: p, token: p.token, code: room.code, rejoined: true };
        }
      }
    }

    // A Discord user claims their reserved seat (from the /dub bot or an earlier login).
    const duId = du ? cleanDiscordId(du.id) : null;
    if (duId) {
      for (const p of room.players.values()) {
        if (p.discordId === duId) {
          takeSeat(socket, room, p, du);
          return { room, player: p, token: p.token, code: room.code, rejoined: true };
        }
      }
    }

    // A solo run is one person only: no new seats, even as a spectator.
    if (room.isSolo) return { error: 'That is a solo run, not a party.' };
    if (room.phase === 'lobby' && room.players.size >= MAX_PLAYERS) {
      return { error: 'This party is full (8 players max).' };
    }
    if (room.players.size >= MAX_TOTAL) return { error: 'This party is full right now. Try again later.' };

    const player = {
      id: newId(8),
      token: newId(16),
      ...identity(socket, payload),
      joinedAt: Date.now(),
      connected: true,
      done: false,
      // Late joiners watch this round and join the next one.
      spectating: room.phase !== 'lobby' || room.isSolo,
    };
    room.players.set(player.id, player);
    bind(socket, room, player);
    console.log(`[room ${room.code}] ${player.name} joined during ${room.phase}`);
    return { room, player, token: player.token, code: room.code };
  }

  /** Room created by the Discord bot: seats are reserved for voice-channel members with their server names and avatars. */
  function createDiscordRoom(input = {}) {
    if (rooms.size >= MAX_ROOMS) return { error: 'The server is hosting too many parties right now. Try again in a moment.' };
    const rawMembers = Array.isArray(input.members) ? input.members : [];
    const members = [];
    const seen = new Set();
    for (const raw of rawMembers) {
      const discordId = cleanDiscordId(raw?.discordId);
      if (!discordId || seen.has(discordId)) continue;
      seen.add(discordId);
      members.push({
        discordId,
        name: cleanName(raw?.name),
        avatarUrl: cleanAvatarUrl(raw?.avatarUrl),
      });
      if (members.length >= MAX_PLAYERS) break;
    }
    if (!members.length) return { error: 'No Discord members to seat.' };
    let clip = defaultClip();
    if (input.clipId) {
      const { builtin } = clipStore.list();
      clip = builtin.find((c) => c.id === input.clipId) || clipStore.findCustom(String(input.clipId)) || clip;
    }
    if (!clip) return { error: 'No clips are available yet. Add a video to the clips folder or upload one in Clip Maker.' };

    const code = makeCode();
    const now = Date.now();
    const players = new Map();
    let hostId = null;
    members.forEach((m, i) => {
      const id = newId(8);
      if (i === 0) hostId = id;
      players.set(id, {
        id,
        token: newId(16),
        name: m.name,
        emoji: '🙂',
        color: '#ff6fb5',
        avatarUrl: m.avatarUrl,
        discordId: m.discordId,
        joinedAt: now + i,
        connected: false,
        done: false,
        spectating: false,
      });
    });
    const room = {
      code,
      createdAt: now,
      lastActivity: now,
      hostId,
      isPublic: false,
      isSolo: false,
      phase: 'lobby',
      settings: { ...DEFAULT_SETTINGS, isPublic: false },
      players,
      clip,
      parts: [],
      takes: new Map(),
      takeBytes: 0,
      chat: [],
      votes: new Map(),
      results: null,
      premiere: null,
      mini: { round: 0, state: 'idle', goAt: null, taps: {}, startedBy: null },
      turnQueue: [],
      turnPlayerId: null,
      gameTimers: new Set(),
      miniTimers: new Set(),
      maintTimers: new Set(),
      votingFinishing: false,
      votingStartedAt: 0,
      votingEndsAt: 0,
    };
    rooms.set(code, room);
    scheduleEmptyRoomCleanup(room);
    console.log(`[room ${code}] created by Discord bot for ${members.length} voice member(s)${input.guildName ? ` in ${input.guildName}` : ''}`);
    return { room, code };
  }

  // ------------------------------------------------------------- game phases

  function startRecording(room) {
    if (room.phase !== 'lobby') return { error: 'The party is not in the lobby.' };
    if (candidateIds(room).filter((pid) => room.players.get(pid)?.connected).length === 0) {
      return { error: 'At least one connected player is needed before recording.' };
    }
    clearRound(room);
    room.phase = 'recording';
    room.recordingStartedAt = Date.now();
    assignParts(room);
    room.turnQueue = room.settings.inTurns ? turnQueue(room) : [];
    room.turnPlayerId = room.settings.inTurns ? room.turnQueue[0] || null : null;
    return { ok: true };
  }

  function advanceTurn(room) {
    if (!room.settings.inTurns) return false;
    const next = room.turnQueue.find((pid) => {
      const p = room.players.get(pid);
      return p && p.connected && !p.done;
    });
    room.turnPlayerId = next || null;
    return !next;
  }

  function requiredPlayers(room) {
    return candidateIds(room)
      .map((pid) => room.players.get(pid))
      .filter((p) => p && p.connected);
  }

  /** True when every connected candidate has finished their takes. */
  function allRequiredDone(room) {
    const required = requiredPlayers(room);
    return required.length > 0 && required.every((p) => p.done);
  }

  function beginPremiere(room) {
    clearGameTimers(room);
    room.phase = 'premiere';
    room.turnPlayerId = null;
    const premiereAt = Date.now() + PREMIERE_PREROLL_MS;
    const endsAt = premiereAt + Math.ceil((room.clip.duration + 0.9) * 1000);
    room.premiere = { premiereAt, endsAt };
    broadcast(room);
    gameTimer(
      room,
      () => {
        if (room.phase === 'premiere') endPremiere(room);
      },
      endsAt - Date.now(),
    );
  }

  function endPremiere(room) {
    clearGameTimers(room);
    if (room.isSolo) {
      computeResults(room);
      room.phase = 'results';
      broadcast(room);
      return;
    }
    room.votes = new Map();
    room.votingFinishing = false;
    room.votingStartedAt = Date.now();
    room.votingEndsAt = room.votingStartedAt + VOTING_MS;
    room.phase = 'voting';
    broadcast(room);
    gameTimer(room, () => finishVoting(room), VOTING_MS);
  }

  function votingComplete(room) {
    const eligible = [...room.players.values()].filter((p) => p.connected).map((p) => p.id);
    if (!eligible.length) return false;
    const candidates = candidateIds(room);
    for (const voter of eligible) {
      const target = room.votes.get(voter);
      if (!target) {
        // A sole candidate cannot vote for someone else: that voter is not required.
        const others = candidates.filter((c) => c !== voter);
        if (others.length === 0) continue;
        return false;
      }
    }
    return true;
  }

  function maybeFinishVoting(room, delay = 650) {
    if (room.phase !== 'voting' || room.votingFinishing) return;
    if (!votingComplete(room)) return;
    room.votingFinishing = true;
    clearGameTimers(room);
    gameTimer(room, () => finishVoting(room), delay);
  }

  function finishVoting(room) {
    if (room.phase !== 'voting') return;
    clearGameTimers(room);
    computeResults(room);
    room.phase = 'results';
    broadcast(room);
  }

  function chosenTakes(room) {
    const chosen = new Map();
    for (const t of room.takes.values()) {
      const key = `${t.playerId}:${t.lineIndex}`;
      const prev = chosen.get(key);
      if (!prev) chosen.set(key, t);
      else if (t.starred && !prev.starred) chosen.set(key, t);
      else if (t.starred === prev.starred && t.createdAt >= prev.createdAt) chosen.set(key, t);
    }
    return chosen;
  }

  /** The take that plays for each part at the premiere (starred wins, otherwise the newest). */
  function premiereTakes(room) {
    const chosen = [];
    const parts = room.parts && room.parts.length
      ? room.parts
      : room.clip.lines.map((line, lineIndex) => ({ lineIndex, start: line.start, end: line.end, ownerId: null }));
    for (let idx = 0; idx < parts.length; idx++) {
      const all = [...room.takes.values()].filter((t) => t.lineIndex === idx);
      if (!all.length) continue;
      const starred = all.filter((t) => t.starred).sort((a, b) => b.createdAt - a.createdAt);
      const take = starred[0] || [...all].sort((a, b) => b.createdAt - a.createdAt)[0];
      const stored = takes.get(take.id);
      if (!stored) continue;
      chosen.push({
        lineIndex: idx,
        line: { start: parts[idx].start, end: parts[idx].end },
        take,
        buffer: stored.buffer,
        mime: stored.mime,
      });
    }
    return chosen;
  }

  function computeResults(room) {
    const clip = room.clip;
    const candidates = candidateIds(room);

    // Best Voice tally
    const tally = Object.fromEntries(candidates.map((pid) => [pid, 0]));
    for (const target of room.votes.values()) if (target in tally) tally[target]++;
    const maxVotes = Math.max(0, ...Object.values(tally));
    const bestVoice = maxVotes > 0 ? candidates.filter((pid) => tally[pid] === maxVotes) : [];

    // Dub Score: average timing score of each player's chosen takes. Timing only.
    const chosen = chosenTakes(room);
    const parts = room.parts && room.parts.length
      ? room.parts
      : room.clip.lines.map((line, lineIndex) => ({ lineIndex, start: line.start, end: line.end, ownerId: null }));
    const dubScores = [];
    for (const pid of candidates) {
      let sum = 0;
      let n = 0;
      let lines = 0;
      parts.forEach((part, idx) => {
        if (part.ownerId !== pid) return;
        lines++;
        const take = chosen.get(`${pid}:${idx}`);
        if (take) {
          sum += take.score;
          n++;
        }
      });
      dubScores.push({
        playerId: pid,
        score: n > 0 ? Math.round(sum / n) : 0,
        takesCounted: n,
        lines,
      });
    }
    const scored = dubScores.filter((d) => d.takesCounted > 0);
    const topScore = Math.max(0, ...scored.map((d) => d.score));
    const cueMasters = topScore > 0 ? scored.filter((d) => d.score === topScore).map((d) => d.playerId) : [];

    room.results = {
      finishedAt: Date.now(),
      bestVoice,
      tally,
      maxVotes,
      votesCast: room.votes.size,
      dubScores,
      cueMasters,
      topScore,
      solo: room.isSolo,
    };
  }

  function nextRound(room) {
    if (!['results', 'lobby'].includes(room.phase)) return { error: 'Finish this round first.' };
    clearGameTimers(room);
    // Drop players that left or timed out while the round was running.
    for (const [pid, p] of [...room.players.entries()]) {
      if (!p.connected) {
        room.players.delete(pid);
        for (const [sid, meta] of socketMeta) {
          if (meta.code === room.code && meta.playerId === pid) socketMeta.delete(sid);
        }
      }
    }
    clearRound(room);
    room.phase = 'lobby';
    for (const p of room.players.values()) p.spectating = false;
    return { ok: true };
  }

  function updateSettings(room, raw) {
    if (!raw || typeof raw !== 'object') return { error: 'Invalid settings.' };
    const s = room.settings;
    if (typeof raw.inTurns === 'boolean') s.inTurns = raw.inTurns;
    if (typeof raw.autoLevel === 'boolean') s.autoLevel = raw.autoLevel;
    if (typeof raw.noPreview === 'boolean') s.noPreview = raw.noPreview;
    if (raw.retakes !== undefined) s.retakes = clampInt(raw.retakes, -1, 10, s.retakes);
    if (typeof raw.isPublic === 'boolean' && !room.isSolo) {
      room.isPublic = raw.isPublic;
      s.isPublic = raw.isPublic;
    }
    return { ok: true };
  }

  function selectClip(room, payload) {
    if (room.phase !== 'lobby') return { error: 'Pick the clip in the lobby before the round starts.' };
    const clip = clipStore.resolveClipRef(payload);
    if (!clip) return { error: 'That clip does not exist anymore.' };
    room.clip = clip;
    return { ok: true };
  }

  // ------------------------------------------------------------- mini-game

  function finishMini(room) {
    if (!room.mini || room.mini.state === 'idle' || room.mini.state === 'done') return;
    room.mini.state = 'done';
    broadcast(room);
  }

  function startMini(room, player) {
    clearMiniTimers(room);
    const round = (room.mini?.round || 0) + 1;
    room.mini = { round, state: 'waiting', goAt: null, taps: {}, startedBy: player.id };
    broadcast(room);
    const delay = 1400 + crypto.randomInt(2800);
    const t = setTimeout(() => {
      room.miniTimers.delete(t);
      if (room.phase !== 'recording' || room.mini.round !== round || room.mini.state !== 'waiting') return;
      room.mini.state = 'go';
      room.mini.goAt = Date.now();
      broadcast(room);
      const t2 = setTimeout(() => {
        room.miniTimers.delete(t2);
        if (room.mini.round === round) finishMini(room);
      }, 4500);
      room.miniTimers.add(t2);
    }, delay);
    room.miniTimers.add(t);
  }

  function clearMiniTimers(room) {
    for (const t of room.miniTimers) clearTimeout(t);
    room.miniTimers.clear();
  }

  // ----------------------------------------------------------------- events

  io.on('connection', (socket) => {
    const ack = (cb, payload) => {
      if (typeof cb === 'function') cb(payload);
    };
    const fail = (cb, error) => ack(cb, { error });

    socket.on('room:create', (payload = {}, cb) => {
      try {
        const { room: existing } = getCtx(socket);
        if (existing) leaveRoom(socket, true);
        const res = createRoom(socket, payload || {});
        if (res.error) return fail(cb, res.error);
        ack(cb, { ok: true, code: res.code, playerId: res.player.id, token: res.token, state: serializeRoom(res.room) });
        broadcast(res.room);
      } catch (err) {
        console.error(err);
        fail(cb, 'Could not create the party.');
      }
    });

    socket.on('room:join', (payload = {}, cb) => {
      try {
        const { room: existing } = getCtx(socket);
        if (existing) leaveRoom(socket, true);
        const res = joinRoom(socket, payload || {});
        if (res.error) return fail(cb, res.error);
        ack(cb, {
          ok: true,
          code: res.code,
          playerId: res.player.id,
          token: res.token,
          rejoined: !!res.rejoined,
          state: serializeRoom(res.room),
        });
        broadcast(res.room);
      } catch (err) {
        console.error(err);
        fail(cb, 'Could not join the party.');
      }
    });

    socket.on('room:leave', (_payload, cb) => {
      const { room } = getCtx(socket);
      if (room) leaveRoom(socket, true);
      ack(cb, { ok: true });
    });

    socket.on('rooms:public', (_payload, cb) => {
      ack(cb, { rooms: publicRooms() });
    });

    socket.on('room:quickMatch', (payload = {}, cb) => {
      try {
        const { room: existing } = getCtx(socket);
        if (existing) leaveRoom(socket, true);
        const open = publicRooms();
        if (open.length) {
          const pick = open.sort((a, b) => b.playerCount - a.playerCount || a.createdAt - b.createdAt)[0];
          const res = joinRoom(socket, { ...payload, code: pick.code });
          if (!res.error) {
            ack(cb, {
              ok: true,
              code: res.code,
              playerId: res.player.id,
              token: res.token,
              created: false,
              state: serializeRoom(res.room),
            });
            broadcast(res.room);
            return;
          }
        }
        const res = createRoom(socket, { ...payload, isPublic: true });
        if (res.error) return fail(cb, res.error);
        ack(cb, {
          ok: true,
          code: res.code,
          playerId: res.player.id,
          token: res.token,
          created: true,
          state: serializeRoom(res.room),
        });
        broadcast(res.room);
      } catch (err) {
        console.error(err);
        fail(cb, 'Quick match failed. Try again.');
      }
    });

    socket.on('room:updateSettings', (payload, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.hostId !== player.id) return fail(cb, 'Only the host can change settings.');
      if (room.phase !== 'lobby') return fail(cb, 'Settings are locked once recording starts.');
      const res = updateSettings(room, payload);
      if (res.error) return fail(cb, res.error);
      ack(cb, { ok: true });
      broadcast(room);
    });

    socket.on('room:selectClip', (payload, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.hostId !== player.id) return fail(cb, 'Only the host picks the clip.');
      const res = selectClip(room, payload);
      if (res.error) return fail(cb, res.error);
      ack(cb, { ok: true });
      broadcast(room);
    });

    socket.on('room:kick', (payload = {}, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.hostId !== player.id) return fail(cb, 'Only the host can remove players.');
      if (room.phase !== 'lobby') return fail(cb, 'You can only remove players in the lobby.');
      const target = room.players.get(payload.playerId);
      if (!target || target.id === player.id) return fail(cb, 'You cannot remove that player.');
      // Tell the removed player before their sockets leave the room.
      for (const [sid, meta] of socketMeta) {
        if (meta.code === room.code && meta.playerId === target.id) {
          io.sockets.sockets.get(sid)?.emit('room:kicked', { code: room.code });
        }
      }
      removePlayer(room, target.id);
      ack(cb, { ok: true });
      broadcast(room);
    });

    socket.on('room:startRecording', (_payload, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.hostId !== player.id) return fail(cb, 'Only the host can start the recording.');
      const res = startRecording(room);
      if (res.error) return fail(cb, res.error);
      ack(cb, { ok: true });
      broadcast(room);
    });

    socket.on('take:upload', (payload = {}, cb) => {
      try {
        const { room, player } = getCtx(socket);
        if (!room) return fail(cb, 'You are not in a party.');
        if (room.phase !== 'recording') return fail(cb, 'Recording is not active.');
        if (player.spectating || isSpectator(room, player.id)) return fail(cb, 'You are watching this round. Join the next round to record.');
        if (player.done) return fail(cb, 'You already finished your takes.');
        if (room.settings.inTurns && room.turnPlayerId !== player.id) {
          return fail(cb, "It's not your turn yet. Wait for your cue in the green room.");
        }
        const lineIndex = Number(payload.lineIndex);
        const parts = room.parts || [];
        if (!Number.isInteger(lineIndex) || lineIndex < 0 || lineIndex >= parts.length) return fail(cb, 'Unknown line.');
        if (parts[lineIndex].ownerId !== player.id) {
          return fail(cb, 'That part belongs to another player this round. Record your own lines.');
        }
        let buffer;
        if (Buffer.isBuffer(payload.buffer)) buffer = payload.buffer;
        else if (payload.buffer instanceof ArrayBuffer) buffer = Buffer.from(payload.buffer);
        else if (ArrayBuffer.isView(payload.buffer)) buffer = Buffer.from(payload.buffer.buffer, payload.buffer.byteOffset, payload.buffer.byteLength);
        else return fail(cb, 'Missing audio data.');
        if (buffer.length < 64) return fail(cb, 'That take was empty. Try recording again.');
        if (buffer.length > MAX_TAKE_BYTES) return fail(cb, 'That take is too large (4 MB max).');
        if (room.takeBytes + buffer.length > MAX_ROOM_TAKE_BYTES) return fail(cb, 'This party reached its take storage limit for the round.');

        const maxTakes = room.settings.retakes < 0 ? 50 : 1 + room.settings.retakes;
        const existing = [...room.takes.values()].filter((t) => t.playerId === player.id && t.lineIndex === lineIndex);
        if (existing.length >= maxTakes) {
          return fail(cb, `Retake limit reached (${maxTakes} takes per line). Delete a take to record another.`);
        }

        let mime = String(payload.mime || 'audio/webm').split(';')[0].trim().toLowerCase();
        if (!TAKE_MIMES.includes(mime)) return fail(cb, 'Unsupported audio format.');

        const id = newId(12);
        const take = {
          id,
          playerId: player.id,
          lineIndex,
          mime,
          size: buffer.length,
          durationMs: clampInt(payload.durationMs, 100, 60_000, 2000),
          score: clampInt(payload.score, 0, 100, 0),
          onsetMs: payload.onsetMs == null ? null : clampInt(payload.onsetMs, 0, 60_000, 0),
          endMs: payload.endMs == null ? null : clampInt(payload.endMs, 0, 60_000, 0),
          offsetMs: clampInt(payload.offsetMs, -500, 500, 0),
          starred: ![...room.takes.values()].some((t) => t.lineIndex === lineIndex),
          createdAt: Date.now(),
        };
        room.takes.set(id, take);
        room.takeBytes += buffer.length;
        takes.set(id, { buffer, mime, roomCode: room.code });
        ack(cb, { ok: true, takeId: id });
        broadcast(room);
      } catch (err) {
        console.error(err);
        fail(cb, 'Could not save that take.');
      }
    });

    socket.on('take:star', (payload = {}, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.phase !== 'recording') return fail(cb, 'Recording is not active.');
      if (player.done) return fail(cb, 'Your takes are locked in.');
      const target = room.takes.get(payload.takeId);
      if (!target || target.playerId !== player.id) return fail(cb, 'Take not found.');
      for (const t of room.takes.values()) {
        if (t.lineIndex === target.lineIndex) t.starred = t.id === target.id;
      }
      ack(cb, { ok: true });
      broadcast(room);
    });

    socket.on('take:delete', (payload = {}, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.phase !== 'recording') return fail(cb, 'Recording is not active.');
      if (player.done) return fail(cb, 'Your takes are locked in.');
      const target = room.takes.get(payload.takeId);
      if (!target || target.playerId !== player.id) return fail(cb, 'Take not found.');
      room.takes.delete(target.id);
      room.takeBytes = Math.max(0, room.takeBytes - target.size);
      takes.delete(target.id);
      if (target.starred) {
        const rest = [...room.takes.values()]
          .filter((t) => t.lineIndex === target.lineIndex)
          .sort((a, b) => b.createdAt - a.createdAt);
        if (rest[0]) rest[0].starred = true;
      }
      ack(cb, { ok: true });
      broadcast(room);
    });

    socket.on('player:done', (payload = {}, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.phase !== 'recording') return fail(cb, 'Recording is not active.');
      const wantDone = payload.done !== false;
      if (wantDone) {
        if (room.settings.inTurns && room.turnPlayerId !== player.id) {
          return fail(cb, "It's not your turn yet.");
        }
        if (player.spectating || isSpectator(room, player.id)) return fail(cb, 'You are watching this round. Join the next round to record.');
        const myParts = [];
        (room.parts || []).forEach((part, idx) => {
          if (part.ownerId === player.id) myParts.push(idx);
        });
        const myTakes = [...room.takes.values()].filter((t) => t.playerId === player.id);
        const missing = myParts.filter((idx) => !myTakes.some((t) => t.lineIndex === idx)).length;
        if (missing > 0) {
          return fail(cb, `Record a take for each of your lines first (${missing} left).`);
        }
        player.done = true;
        let allDone;
        if (room.settings.inTurns) {
          allDone = advanceTurn(room);
        } else {
          allDone = allRequiredDone(room);
        }
        ack(cb, { ok: true });
        if (allDone) {
          beginPremiere(room);
        } else {
          broadcast(room);
        }
      } else {
        if (room.settings.inTurns && room.turnPlayerId && room.turnPlayerId !== player.id) {
          return fail(cb, "It's someone else's turn right now.");
        }
        player.done = false;
        if (room.settings.inTurns && !room.turnPlayerId) room.turnPlayerId = player.id;
        ack(cb, { ok: true });
        broadcast(room);
      }
    });

    socket.on('premiere:force', (_payload, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.hostId !== player.id) return fail(cb, 'Only the host can skip ahead.');
      if (room.phase !== 'recording') return fail(cb, 'Nothing to skip right now.');
      ack(cb, { ok: true });
      beginPremiere(room);
    });

    socket.on('premiere:skip', (_payload, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.hostId !== player.id) return fail(cb, 'Only the host can skip ahead.');
      if (room.phase !== 'premiere') return fail(cb, 'The premiere is not playing.');
      ack(cb, { ok: true });
      endPremiere(room);
    });

    socket.on('vote:best', (payload = {}, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.phase !== 'voting') return fail(cb, 'Voting is closed.');
      const target = String(payload.playerId || '');
      const candidates = candidateIds(room);
      if (!candidates.includes(target)) return fail(cb, 'Pick a player from this round.');
      if (target === player.id && candidates.some((c) => c !== player.id)) {
        return fail(cb, 'You cannot vote for yourself. Pick a friend!');
      }
      room.votes.set(player.id, target);
      ack(cb, { ok: true });
      broadcast(room);
      maybeFinishVoting(room);
    });

    socket.on('vote:finish', (_payload, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.hostId !== player.id) return fail(cb, 'Only the host can close voting early.');
      if (room.phase !== 'voting') return fail(cb, 'Voting is not open.');
      ack(cb, { ok: true });
      finishVoting(room);
    });

    socket.on('room:nextRound', (_payload, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.hostId !== player.id) return fail(cb, 'Only the host can start the next round.');
      const res = nextRound(room);
      if (res.error) return fail(cb, res.error);
      ack(cb, { ok: true });
      broadcast(room);
    });

    socket.on('chat:send', (payload = {}, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      const text = cleanChat(payload.text);
      if (!text) return fail(cb, 'Write something first.');
      const now = Date.now();
      room.chatTimes = (room.chatTimes || []).filter((t) => now - t < 4000);
      if (room.chatTimes.length >= 8) return fail(cb, 'Slow down a little!');
      room.chatTimes.push(now);
      addToChat(room, {
        id: newId(5),
        playerId: player.id,
        name: player.name,
        emoji: player.emoji,
        color: player.color,
        avatarUrl: player.avatarUrl || null,
        text,
        ts: now,
      });
      ack(cb, { ok: true });
      broadcast(room);
    });

    socket.on('reaction:send', (payload = {}, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      const emoji = String(payload.emoji || '');
      if (!REACTION_EMOJIS.includes(emoji)) return fail(cb, 'Unknown reaction.');
      const now = Date.now();
      room.reactionTimes = (room.reactionTimes || []).filter((t) => now - t < 1000);
      if (room.reactionTimes.length >= 5) return ack(cb, { ok: false });
      room.reactionTimes.push(now);
      io.to(room.code).emit('room:reaction', {
        id: newId(5),
        emoji,
        playerId: player.id,
        name: player.name,
        ts: now,
      });
      ack(cb, { ok: true });
    });

    socket.on('mini:start', (_payload, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.phase !== 'recording') return fail(cb, 'The duel is only for the green room break.');
      if (room.mini.state === 'waiting' || room.mini.state === 'go') return fail(cb, 'A duel is already running.');
      startMini(room, player);
      ack(cb, { ok: true });
    });

    socket.on('mini:tap', (_payload, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.phase !== 'recording') return fail(cb, 'The duel is over.');
      const mini = room.mini;
      if (mini.state === 'waiting') {
        if (mini.taps[player.id] === undefined) {
          mini.taps[player.id] = -1; // false start
          ack(cb, { ok: true, early: true });
          broadcast(room);
        } else ack(cb, { ok: false });
        return;
      }
      if (mini.state !== 'go') return ack(cb, { ok: false });
      if (mini.taps[player.id] !== undefined) return ack(cb, { ok: false });
      mini.taps[player.id] = Date.now() - mini.goAt;
      ack(cb, { ok: true, ms: mini.taps[player.id] });
      broadcast(room);
      const connected = [...room.players.values()].filter((p) => p.connected);
      if (connected.every((p) => mini.taps[p.id] !== undefined)) {
        gameTimer(room, () => finishMini(room), 350);
      }
    });

    socket.on('disconnect', () => {
      const { room, player } = getCtx(socket);
      socketMeta.delete(socket.id);
      if (!room || !player) return;
      // Only mark offline if no other live socket is still bound to this player.
      for (const meta of socketMeta.values()) {
        if (meta.code === room.code && meta.playerId === player.id) return;
      }
      player.connected = false;
      player.disconnectedAt = Date.now();
      room.lastActivity = Date.now();

      if (room.phase === 'lobby' && room.hostId !== player.id) {
        // Lobby players that close the tab get cleaned up shortly.
        maintTimer(
          room,
          () => {
            if (room.phase === 'lobby' && !player.connected) {
              removePlayer(room, player.id);
              broadcast(room);
            }
          },
          DISCONNECT_REMOVE_LOBBY_MS,
        );
      }
      if (room.hostId === player.id) scheduleHostMigration(room, player);
      scheduleDisconnectGrace(room, player);
      scheduleEmptyRoomCleanup(room);
      broadcast(room);
    });
  });

  // ------------------------------------------------------- leaving / cleanup

  function removePlayer(room, playerId) {
    const p = room.players.get(playerId);
    if (!p) return;
    room.players.delete(playerId);
    for (const [sid, meta] of socketMeta) {
      if (meta.code === room.code && meta.playerId === playerId) {
        const s = io.sockets.sockets.get(sid);
        if (s) s.leave(room.code);
        socketMeta.delete(sid);
      }
    }
    if (room.hostId === playerId) {
      const next = [...room.players.values()]
        .filter((x) => x.connected)
        .sort((a, b) => a.joinedAt - b.joinedAt)[0];
      room.hostId = next?.id || null;
    }
    if (!room.players.size) destroyRoom(room, 'empty');
  }

  /** In Turns mode: a player who gives up their turn passes it on at once (or starts the premiere). */
  function yieldTurnOnLeave(room, player) {
    if (room.phase !== 'recording' || !room.settings.inTurns || room.turnPlayerId !== player.id) return false;
    player.done = true;
    if (advanceTurn(room)) beginPremiere(room);
    else broadcast(room);
    return true;
  }

  /** A player left the recording for good: pass their turn, or start the premiere when everyone else is done. */
  function advanceOnLeave(room, player) {
    if (room.phase !== 'recording') return false;
    if (room.settings.inTurns) return yieldTurnOnLeave(room, player);
    if (!allRequiredDone(room)) return false;
    beginPremiere(room);
    return true;
  }

  /** A closed tab may be a short disconnect: wait a short grace, then move the round on if the player stays away. */
  function scheduleDisconnectGrace(room, player) {
    if (room.phase !== 'recording') return;
    if (room.settings.inTurns) {
      if (room.turnPlayerId !== player.id) return;
      maintTimer(
        room,
        () => {
          if (room.phase !== 'recording' || room.turnPlayerId !== player.id || player.connected) return;
          yieldTurnOnLeave(room, player);
        },
        RECORDING_LEAVE_GRACE_MS,
      );
      return;
    }
    maintTimer(
      room,
      () => {
        if (room.phase !== 'recording' || room.settings.inTurns || player.connected) return;
        if (!player.done && allRequiredDone(room)) beginPremiere(room);
      },
      RECORDING_LEAVE_GRACE_MS,
    );
  }

  function leaveRoom(socket, explicit) {
    const meta = socketMeta.get(socket.id);
    if (!meta) return;
    const { room, player } = getCtx(socket);
    socketMeta.delete(socket.id);
    if (!room || !player) return;
    socket.leave(room.code);

    if (explicit && room.phase === 'lobby') {
      removePlayer(room, player.id);
      if (rooms.has(room.code)) broadcast(room);
      return;
    }
    // Outside the lobby (or without an explicit leave) the seat stays so takes
    // and results remain intact; the player can rejoin with their token.
    const stillConnected = [...socketMeta.values()].some((m) => m.code === room.code && m.playerId === player.id);
    if (!stillConnected) {
      player.connected = false;
      player.disconnectedAt = Date.now();
      if (room.hostId === player.id) scheduleHostMigration(room, player);
      scheduleEmptyRoomCleanup(room);
      if (explicit && advanceOnLeave(room, player)) return;
    }
    if (rooms.has(room.code)) broadcast(room);
  }

  // ------------------------------------------------ public room discovery

  function publicRooms() {
    const now = Date.now();
    const out = [];
    for (const room of rooms.values()) {
      if (!room.isPublic || room.isSolo || room.phase !== 'lobby') continue;
      const connected = [...room.players.values()].filter((p) => p.connected);
      if (room.players.size >= MAX_PLAYERS) continue;
      out.push({
        code: room.code,
        hostName: connected.find((p) => p.id === room.hostId)?.name || 'Host',
        playerCount: connected.length,
        maxPlayers: MAX_PLAYERS,
        clipTitle: room.clip?.title || '',
        clipEmoji: room.clip?.emoji || '🎬',
        createdAt: room.createdAt,
        ageMs: now - room.createdAt,
      });
    }
    return out;
  }

  // Periodic housekeeping for stale rooms with no activity.
  const sweeper = setInterval(() => {
    const cutoff = Date.now() - 6 * 60 * 60_000;
    for (const room of [...rooms.values()]) {
      if (room.lastActivity < cutoff) destroyRoom(room, 'expired');
    }
  }, 10 * 60_000);
  sweeper.unref?.();

  return { rooms, publicRooms, createDiscordRoom, premiereTakes };
}
