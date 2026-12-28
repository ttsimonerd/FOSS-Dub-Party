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
const PREMIERE_PREROLL_NEXT_MS = 2800;
const EMPTY_ROOM_TTL_MS = 5 * 60_000;
const DISCONNECT_REMOVE_LOBBY_MS = 45_000;
const HOST_MIGRATE_MS = 20_000;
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
          broadcast(room);
        }
      },
      HOST_MIGRATE_MS,
    );
  }

  function scheduleEmptyRoomCleanup(room) {
    const anyConnected = [...room.players.values()].some((p) => p.connected);
    if (!anyConnected) maintTimer(room, () => destroyRoom(room, 'everyone left'), EMPTY_ROOM_TTL_MS);
  }

  function candidateIds(room) {
    const set = new Set();
    for (const ids of Object.values(room.cast)) for (const pid of ids) if (room.players.has(pid)) set.add(pid);
    return [...set];
  }

  function isSpectator(room, playerId) {
    return !Object.values(room.cast).some((ids) => ids.includes(playerId));
  }

  function contestedIds(room) {
    if (room.isSolo) return [];
    const out = [];
    for (const c of room.clip?.characters || []) {
      const ids = (room.cast[c.id] || []).filter((pid) => room.players.has(pid));
      const hasLine = room.clip.lines.some((l) => l.characterId === c.id);
      if (hasLine && ids.length === 2) out.push(c.id);
    }
    return out;
  }

  function turnQueue(room) {
    const q = [];
    for (const line of room.clip.lines) {
      for (const pid of room.cast[line.characterId] || []) {
        if (room.players.has(pid) && !q.includes(pid)) q.push(pid);
      }
    }
    return q;
  }

  function sanitizeCast(room) {
    const valid = new Map((room.clip?.characters || []).map((c) => [c.id, c]));
    const next = {};
    for (const c of room.clip?.characters || []) next[c.id] = [];
    for (const [cid, ids] of Object.entries(room.cast || {})) {
      if (!valid.has(cid) || !Array.isArray(ids)) continue;
      for (const pid of ids) {
        if (room.players.has(pid) && !next[cid].includes(pid) && next[cid].length < 2) next[cid].push(pid);
      }
    }
    room.cast = next;
  }

  function autoCast(room, { shuffle = false } = {}) {
    const players = [...room.players.values()].filter((p) => p.connected !== false).map((p) => p.id);
    if (shuffle) {
      for (let i = players.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        [players[i], players[j]] = [players[j], players[i]];
      }
    }
    const chars = (room.clip?.characters || []).filter((c) => room.clip.lines.some((l) => l.characterId === c.id));
    room.cast = {};
    for (const c of room.clip?.characters || []) room.cast[c.id] = [];
    if (!players.length || !chars.length) return;
    chars.forEach((c, i) => {
      const first = players[i % players.length];
      room.cast[c.id] = [first];
    });
    // More players than characters: wrap around as head-to-head duels (up to 2 per character).
    if (players.length > chars.length) {
      chars.forEach((c, i) => {
        const second = players[(i + chars.length) % players.length];
        if (second && !room.cast[c.id].includes(second) && room.cast[c.id].length < 2) room.cast[c.id].push(second);
      });
    }
  }

  /** Give characters that lost their actor to any connected player who has no role yet. */
  function fillMissingCast(room) {
    const chars = (room.clip?.characters || []).filter((c) => room.clip.lines.some((l) => l.characterId === c.id));
    if (!chars.length || !room.cast) return;
    for (const c of room.clip?.characters || []) if (!room.cast[c.id]) room.cast[c.id] = [];
    const assigned = new Set(Object.values(room.cast).flat());
    const free = [...room.players.values()].filter((p) => p.connected !== false && !assigned.has(p.id)).map((p) => p.id);
    for (const c of chars) {
      if ((room.cast[c.id] || []).length > 0 || !free.length) continue;
      room.cast[c.id] = [free.shift()];
    }
  }

  function applyLastRoles(room) {
    const last = room.lastRoles;
    if (!last) return false;
    room.cast = {};
    let any = false;
    for (const c of room.clip?.characters || []) {
      const ids = (last[c.id] || []).filter((pid) => room.players.has(pid)).slice(0, 2);
      room.cast[c.id] = ids;
      if (ids.length) any = true;
    }
    return any;
  }

  function clearRound(room, { keepCast = true } = {}) {
    clearGameTimers(room);
    for (const takeId of room.takes.keys()) takes.delete(takeId);
    room.takes.clear();
    room.takeBytes = 0;
    room.votes = new Map();
    room.vsVotes = {};
    room.results = null;
    room.premiere = null;
    room.mini = { round: 0, state: 'idle', goAt: null, taps: {}, startedBy: null };
    room.turnQueue = [];
    room.turnPlayerId = null;
    room.votingFinishing = false;
    room.votingEndsAt = 0;
    room.recordingStartedAt = 0;
    for (const p of room.players.values()) p.done = false;
    if (!keepCast) room.cast = {};
  }

  function serializeRoom(room) {
    const contested = contestedIds(room);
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
      cast: room.cast,
      clip: publicClip(room.clip),
      takes: [...room.takes.values()].map((t) => ({
        id: t.id,
        playerId: t.playerId,
        characterId: t.characterId,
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
      contested,
      canRestoreCast: !!room.lastRoles,
      chat: room.chat,
      mini: room.mini,
      premiere: room.premiere
        ? {
            passes: room.premiere.passes,
            currentPass: room.premiere.currentPass,
            premiereAt: room.premiere.premiereAt,
            passEndsAt: room.premiere.passEndsAt,
          }
        : null,
      voting: inVoting
        ? {
            startedAt: room.votingStartedAt,
            endsAt: room.votingEndsAt,
            votedBest: [...room.votes.keys()],
            vsVoted: Object.fromEntries(contested.map((cid) => [cid, Object.keys(room.vsVotes[cid] || {})])),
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
      cast: {},
      castManual: false,
      clip,
      takes: new Map(),
      takeBytes: 0,
      lastRoles: null,
      chat: [],
      votes: new Map(),
      vsVotes: {},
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
    autoCast(room);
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

    if (room.phase === 'lobby' && room.players.size >= (room.isSolo ? 1 : MAX_PLAYERS)) {
      return { error: room.isSolo ? 'That is a solo run, not a party.' : 'This party is full (8 players max).' };
    }
    if (room.players.size >= MAX_TOTAL) return { error: 'This party is full right now. Try again later.' };

    const player = {
      id: newId(8),
      token: newId(16),
      ...identity(socket, payload),
      joinedAt: Date.now(),
      connected: true,
      done: false,
    };
    room.players.set(player.id, player);
    // Late joiners in a running party watch as spectators. New lobby joiners are auto-cast
    // unless the host has arranged the cast by hand.
    if (room.phase === 'lobby' && !room.isSolo && !room.castManual) autoCast(room);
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
      cast: {},
      castManual: false,
      clip,
      takes: new Map(),
      takeBytes: 0,
      lastRoles: null,
      chat: [],
      votes: new Map(),
      vsVotes: {},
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
    sanitizeCast(room);
    // Automatic casting is re-rolled for the round. A manual cast is kept exactly:
    // empty roles stay open (silent lines) and unassigned players stay spectators.
    if (!room.castManual && !room.isSolo) autoCast(room);
    for (const cid of Object.keys(room.cast)) {
      room.cast[cid] = (room.cast[cid] || []).filter((pid) => room.players.get(pid)?.connected);
    }
    if (candidateIds(room).length === 0) {
      return { error: 'Assign at least one connected player to a character before recording.' };
    }
    clearRound(room, { keepCast: true });
    room.phase = 'recording';
    room.recordingStartedAt = Date.now();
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

  function beginPremiere(room) {
    clearGameTimers(room);
    const contested = contestedIds(room);
    const passCount = contested.length > 0 ? 2 : 1;
    const passes = [];
    for (let i = 0; i < passCount; i++) {
      passes.push({
        index: i,
        label: passCount > 1 ? (i === 0 ? 'Version A' : 'Version B') : 'Full cut',
        contested: Object.fromEntries(contested.map((cid) => [cid, room.cast[cid][i]])),
      });
    }
    room.phase = 'premiere';
    room.turnPlayerId = null;
    room.premiere = {
      passes,
      currentPass: 0,
      premiereAt: 0,
      passEndsAt: 0,
      duration: room.clip.duration,
    };
    schedulePass(room, 0);
  }

  function schedulePass(room, idx) {
    clearGameTimers(room);
    const pre = idx === 0 ? PREMIERE_PREROLL_MS : PREMIERE_PREROLL_NEXT_MS;
    room.premiere.currentPass = idx;
    room.premiere.premiereAt = Date.now() + pre;
    room.premiere.passEndsAt = room.premiere.premiereAt + Math.ceil((room.clip.duration + 0.9) * 1000);
    broadcast(room);
    gameTimer(
      room,
      () => {
        if (room.phase !== 'premiere' || room.premiere?.currentPass !== idx) return;
        if (idx + 1 < room.premiere.passes.length) schedulePass(room, idx + 1);
        else endPremiere(room);
      },
      room.premiere.passEndsAt - Date.now(),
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
    room.vsVotes = {};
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
    const contested = contestedIds(room);
    for (const voter of eligible) {
      const target = room.votes.get(voter);
      if (!target) {
        // A sole candidate cannot vote for someone else: that voter is not required.
        const others = candidates.filter((c) => c !== voter);
        if (others.length === 0) continue;
        return false;
      }
      for (const cid of contested) {
        const vs = room.vsVotes[cid]?.[voter];
        if (!vs || !(room.cast[cid] || []).includes(vs)) return false;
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

  function computeResults(room) {
    const clip = room.clip;
    const candidates = candidateIds(room);
    const contested = contestedIds(room);
    const lineCounts = new Map(candidates.map((pid) => [pid, 0]));
    for (const line of clip.lines) {
      for (const pid of room.cast[line.characterId] || []) {
        if (lineCounts.has(pid)) lineCounts.set(pid, lineCounts.get(pid) + 1);
      }
    }

    // Best Voice tally
    const tally = Object.fromEntries(candidates.map((pid) => [pid, 0]));
    for (const target of room.votes.values()) if (target in tally) tally[target]++;
    const maxVotes = Math.max(0, ...Object.values(tally));
    const bestVoice = maxVotes > 0 ? candidates.filter((pid) => tally[pid] === maxVotes) : [];

    // Versus tallies
    const vsResults = {};
    for (const cid of contested) {
      const [a, b] = room.cast[cid];
      let votesA = 0;
      let votesB = 0;
      for (const target of Object.values(room.vsVotes[cid] || {})) {
        if (target === a) votesA++;
        else if (target === b) votesB++;
      }
      vsResults[cid] = {
        a,
        b,
        votesA,
        votesB,
        winnerId: votesA === votesB ? null : votesA > votesB ? a : b,
        tied: votesA === votesB,
      };
    }

    // Dub Score: average timing score of each player's chosen takes. Timing only.
    const chosen = chosenTakes(room);
    const dubScores = [];
    for (const pid of candidates) {
      let sum = 0;
      let n = 0;
      for (const [idx, line] of clip.lines.entries()) {
        if (!(room.cast[line.characterId] || []).includes(pid)) continue;
        const take = chosen.get(`${pid}:${idx}`);
        if (take) {
          sum += take.score;
          n++;
        }
      }
      const lines = lineCounts.get(pid) || 0;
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

    room.lastRoles = Object.fromEntries(Object.entries(room.cast).map(([cid, ids]) => [cid, [...ids]]));
    room.results = {
      finishedAt: Date.now(),
      bestVoice,
      tally,
      maxVotes,
      votesCast: room.votes.size,
      vsResults,
      dubScores,
      cueMasters,
      topScore,
      passLabels: (room.premiere?.passes || [{ label: 'Full cut' }]).map((p) => p.label),
      passContested: (room.premiere?.passes || []).map((p) => p.contested || {}),
      solo: room.isSolo,
    };
  }

  function nextRound(room) {
    if (!['results', 'lobby'].includes(room.phase)) return { error: 'Finish this round first.' };
    clearGameTimers(room);
    const lastRoles = room.lastRoles || Object.fromEntries(Object.entries(room.cast).map(([cid, ids]) => [cid, [...ids]]));
    // Drop players that left or timed out while the round was running.
    for (const [pid, p] of [...room.players.entries()]) {
      if (!p.connected) {
        room.players.delete(pid);
        for (const [sid, meta] of socketMeta) {
          if (meta.code === room.code && meta.playerId === pid) socketMeta.delete(sid);
        }
      }
    }
    clearRound(room, { keepCast: false });
    room.lastRoles = lastRoles;
    room.phase = 'lobby';
    // Bring the previous cast back, minus players who left.
    room.cast = {};
    for (const [cid, ids] of Object.entries(lastRoles)) {
      room.cast[cid] = ids.filter((pid) => room.players.has(pid) && room.players.get(pid).connected);
    }
    sanitizeCast(room);
    // Only top up holes automatically when the cast was not arranged by hand.
    if (!room.castManual) fillMissingCast(room);
    if (candidateIds(room).length === 0) autoCast(room);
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
    sanitizeCast(room);
    if (candidateIds(room).length === 0) autoCast(room);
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

    socket.on('cast:set', (payload = {}, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.hostId !== player.id) return fail(cb, 'Only the host can cast roles.');
      if (room.phase !== 'lobby') return fail(cb, 'Casting is locked once recording starts.');
      const cid = String(payload.characterId || '');
      if (!room.clip.characters.some((c) => c.id === cid)) return fail(cb, 'Unknown character.');
      const ids = Array.isArray(payload.playerIds) ? payload.playerIds : [];
      const unique = [...new Set(ids)].filter((pid) => room.players.has(pid));
      if (unique.length > 2) return fail(cb, 'A character can have at most 2 voice actors (that makes a Versus duel).');
      room.cast[cid] = unique;
      room.castManual = true;
      ack(cb, { ok: true });
      broadcast(room);
    });

    socket.on('cast:auto', (_payload, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.hostId !== player.id) return fail(cb, 'Only the host can cast roles.');
      if (room.phase !== 'lobby') return fail(cb, 'Casting is locked once recording starts.');
      room.castManual = false;
      autoCast(room);
      ack(cb, { ok: true });
      broadcast(room);
    });

    socket.on('cast:shuffle', (_payload, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.hostId !== player.id) return fail(cb, 'Only the host can cast roles.');
      if (room.phase !== 'lobby') return fail(cb, 'Casting is locked once recording starts.');
      room.castManual = false;
      autoCast(room, { shuffle: true });
      ack(cb, { ok: true });
      broadcast(room);
    });

    socket.on('cast:clear', (_payload, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.hostId !== player.id) return fail(cb, 'Only the host can cast roles.');
      if (room.phase !== 'lobby') return fail(cb, 'Casting is locked once recording starts.');
      for (const c of room.clip.characters) room.cast[c.id] = [];
      room.castManual = true;
      ack(cb, { ok: true });
      broadcast(room);
    });

    socket.on('cast:last', (_payload, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.hostId !== player.id) return fail(cb, 'Only the host can cast roles.');
      if (room.phase !== 'lobby') return fail(cb, 'Casting is locked once recording starts.');
      if (!applyLastRoles(room)) return fail(cb, 'No earlier cast to bring back yet.');
      room.castManual = true;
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
        if (player.done) return fail(cb, 'You already finished your takes.');
        if (room.settings.inTurns && room.turnPlayerId !== player.id) {
          return fail(cb, "It's not your turn yet. Wait for your cue in the green room.");
        }
        const lineIndex = Number(payload.lineIndex);
        const lines = room.clip.lines;
        if (!Number.isInteger(lineIndex) || lineIndex < 0 || lineIndex >= lines.length) return fail(cb, 'Unknown line.');
        const line = lines[lineIndex];
        if (!(room.cast[line.characterId] || []).includes(player.id)) {
          return fail(cb, 'That line belongs to a character you are not voicing.');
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
          characterId: line.characterId,
          lineIndex,
          mime,
          size: buffer.length,
          durationMs: clampInt(payload.durationMs, 100, 60_000, 2000),
          score: clampInt(payload.score, 0, 100, 0),
          onsetMs: payload.onsetMs == null ? null : clampInt(payload.onsetMs, 0, 60_000, 0),
          endMs: payload.endMs == null ? null : clampInt(payload.endMs, 0, 60_000, 0),
          offsetMs: clampInt(payload.offsetMs, -500, 500, 0),
          starred: existing.length === 0,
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
      const target = room.takes.get(payload.takeId);
      if (!target || target.playerId !== player.id) return fail(cb, 'Take not found.');
      for (const t of room.takes.values()) {
        if (t.playerId === player.id && t.lineIndex === target.lineIndex) t.starred = t.id === target.id;
      }
      ack(cb, { ok: true });
      broadcast(room);
    });

    socket.on('take:delete', (payload = {}, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      const target = room.takes.get(payload.takeId);
      if (!target || target.playerId !== player.id) return fail(cb, 'Take not found.');
      room.takes.delete(target.id);
      room.takeBytes = Math.max(0, room.takeBytes - target.size);
      takes.delete(target.id);
      if (target.starred) {
        const rest = [...room.takes.values()]
          .filter((t) => t.playerId === player.id && t.lineIndex === target.lineIndex)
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
        // Every line assigned to this player needs at least one take.
        const missing = [];
        room.clip.lines.forEach((line, idx) => {
          if (!(room.cast[line.characterId] || []).includes(player.id)) return;
          if (![...room.takes.values()].some((t) => t.playerId === player.id && t.lineIndex === idx)) missing.push(idx);
        });
        if (missing.length) return fail(cb, `Record at least one take for all your lines first (${missing.length} left).`);
        player.done = true;
        let allDone;
        if (room.settings.inTurns) {
          allDone = advanceTurn(room);
        } else {
          const required = requiredPlayers(room);
          allDone = required.length > 0 && required.every((p) => p.done);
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
      const idx = room.premiere.currentPass;
      ack(cb, { ok: true });
      if (idx + 1 < room.premiere.passes.length) schedulePass(room, idx + 1);
      else endPremiere(room);
    });

    socket.on('vote:best', (payload = {}, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.phase !== 'voting') return fail(cb, 'Voting is closed.');
      const target = String(payload.playerId || '');
      const candidates = candidateIds(room);
      if (!candidates.includes(target)) return fail(cb, 'That player has no role to vote for.');
      if (target === player.id && candidates.some((c) => c !== player.id)) {
        return fail(cb, 'You cannot vote for yourself. Pick a friend!');
      }
      room.votes.set(player.id, target);
      ack(cb, { ok: true });
      broadcast(room);
      maybeFinishVoting(room);
    });

    socket.on('vote:vs', (payload = {}, cb) => {
      const { room, player } = getCtx(socket);
      if (!room) return fail(cb, 'You are not in a party.');
      if (room.phase !== 'voting') return fail(cb, 'Voting is closed.');
      const cid = String(payload.characterId || '');
      const target = String(payload.playerId || '');
      if (!contestedIds(room).includes(cid)) return fail(cb, 'That role is not a Versus duel.');
      if (!(room.cast[cid] || []).includes(target)) return fail(cb, 'Pick one of the two contenders.');
      if (!room.vsVotes[cid]) room.vsVotes[cid] = {};
      room.vsVotes[cid][player.id] = target;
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
      if (room.phase === 'recording' && room.settings.inTurns && room.turnPlayerId === player.id) {
        maintTimer(
          room,
          () => {
            if (room.phase !== 'recording' || room.turnPlayerId !== player.id || player.connected) return;
            player.done = true;
            if (advanceTurn(room)) beginPremiere(room);
            else broadcast(room);
          },
          10_000,
        );
      }
      scheduleEmptyRoomCleanup(room);
      broadcast(room);
    });
  });

  // ------------------------------------------------------- leaving / cleanup

  function removePlayer(room, playerId) {
    const p = room.players.get(playerId);
    if (!p) return;
    room.players.delete(playerId);
    for (const [cid, ids] of Object.entries(room.cast)) {
      room.cast[cid] = ids.filter((id) => id !== playerId);
    }
    if (room.phase === 'lobby' && !room.isSolo && !room.castManual && room.players.size > 0) autoCast(room);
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
    // Outside the lobby (or without an explicit leave) the seat stays so cast,
    // takes and results remain intact; the player can rejoin with their token.
    const stillConnected = [...socketMeta.values()].some((m) => m.code === room.code && m.playerId === player.id);
    if (!stillConnected) {
      player.connected = false;
      player.disconnectedAt = Date.now();
      if (room.hostId === player.id) scheduleHostMigration(room, player);
      scheduleEmptyRoomCleanup(room);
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

  return { rooms, publicRooms, createDiscordRoom };
}
