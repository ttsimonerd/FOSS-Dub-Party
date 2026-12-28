import type { MicPrefs, Profile, RoomState, Session, TakeMeta, Character, Line } from '../types';

export const AVATAR_EMOJIS = [
  '🙂', '😎', '🤠', '👽', '🤖', '🐸', '🦊', '🐼', '🦄', '👻', '🐙', '🦖',
  '🐧', '🍕', '🎭', '🌟', '👑', '🥑', '🦝', '🐰', '🧙', '🕺', '👵', '🐦',
  '🦢', '🦈', '🐝', '🍩', '🐱', '🐶', '🎩', '🦖',
];

export const AVATAR_COLORS = ['#ff6fb5', '#ffd23f', '#35d4f0', '#4ade80', '#c084fc', '#fb923c', '#f87171', '#60a5fa'];

export const REACTION_EMOJIS = ['😂', '😱', '🔥', '👏', '💀', '🎉', '❤️', '😎', '🤣', '👀'];

export const DEFAULT_PROFILE: Profile = { name: '', emoji: '🙂', color: '#ff6fb5' };
export const DEFAULT_MIC: MicPrefs = { deviceId: '', noise: 'standard', micOffsetMs: 0 };

export function cls(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function readJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return { ...fallback, ...JSON.parse(raw) };
  } catch {
    return fallback;
  }
}

function writeJSON(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode: ignore */
  }
}

export function loadProfile(): Profile {
  return readJSON<Profile>('dubparty.profile', DEFAULT_PROFILE);
}

export function saveProfile(p: Profile) {
  writeJSON('dubparty.profile', p);
}

export function loadMicPrefs(): MicPrefs {
  return readJSON<MicPrefs>('dubparty.mic', DEFAULT_MIC);
}

export function saveMicPrefs(p: MicPrefs) {
  writeJSON('dubparty.mic', p);
}

export function loadSession(): Session | null {
  try {
    const raw = sessionStorage.getItem('dubparty.session');
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (s && typeof s.code === 'string' && typeof s.playerId === 'string' && typeof s.token === 'string') return s;
    return null;
  } catch {
    return null;
  }
}

export function saveSession(s: Session | null) {
  try {
    if (s) sessionStorage.setItem('dubparty.session', JSON.stringify(s));
    else sessionStorage.removeItem('dubparty.session');
  } catch {
    /* ignore */
  }
}

export function getOwnerToken(): string {
  let token = '';
  try {
    token = localStorage.getItem('dubparty.owner') || '';
  } catch {
    /* ignore */
  }
  if (token.length < 16) {
    token = `own_${crypto.randomUUID()}${crypto.randomUUID()}`.slice(0, 64);
    try {
      localStorage.setItem('dubparty.owner', token);
    } catch {
      /* ignore */
    }
  }
  return token;
}

export function localName(): string {
  const p = loadProfile();
  return p.name || '';
}

export function playerById(room: RoomState, id: string | null | undefined) {
  return room.players.find((p) => p.id === id) || null;
}

export function castLabel(room: RoomState, playerId: string): string {
  return playerById(room, playerId)?.name || 'Someone';
}

/** Best take for a player's line: starred takes win, otherwise the newest. */
export function chosenTake(takes: TakeMeta[], playerId: string, lineIndex: number): TakeMeta | null {
  const mine = takes.filter((t) => t.playerId === playerId && t.lineIndex === lineIndex);
  if (!mine.length) return null;
  const starred = mine.filter((t) => t.starred).sort((a, b) => b.createdAt - a.createdAt);
  if (starred.length) return starred[0];
  return [...mine].sort((a, b) => b.createdAt - a.createdAt)[0];
}

/** Who speaks each character in a given premiere pass (Versus swaps contested roles on pass B). */
export function passCast(room: RoomState, passIndex: number): Record<string, string> {
  const pass = room.premiere?.passes?.[passIndex];
  const out: Record<string, string> = {};
  for (const c of room.clip.characters) {
    if (pass?.contested && pass.contested[c.id]) out[c.id] = pass.contested[c.id];
    else if ((room.cast[c.id] || []).length) out[c.id] = room.cast[c.id][0];
  }
  return out;
}

export type ScheduledLine = {
  lineIndex: number;
  line: Line;
  character: Character;
  playerId: string;
  take: TakeMeta | null;
};

/** Everything that should sound during one premiere pass, in order. */
export function buildSchedule(room: RoomState, passIndex: number): ScheduledLine[] {
  const mapping = passCast(room, passIndex);
  const chars = new Map(room.clip.characters.map((c) => [c.id, c]));
  const out: ScheduledLine[] = [];
  room.clip.lines.forEach((line, lineIndex) => {
    const playerId = mapping[line.characterId];
    const character = chars.get(line.characterId);
    if (!playerId || !character) return;
    out.push({ lineIndex, line, character, playerId, take: chosenTake(room.takes, playerId, lineIndex) });
  });
  return out;
}

export function linesForPlayer(room: RoomState, playerId: string): Array<{ lineIndex: number; line: Line; character: Character }> {
  const chars = new Map(room.clip.characters.map((c) => [c.id, c]));
  const out: Array<{ lineIndex: number; line: Line; character: Character }> = [];
  room.clip.lines.forEach((line, lineIndex) => {
    if (!(room.cast[line.characterId] || []).includes(playerId)) return;
    const character = chars.get(line.characterId);
    if (character) out.push({ lineIndex, line, character });
  });
  return out;
}

export function scoreLabel(score: number): string {
  if (score >= 90) return 'Cue Master';
  if (score >= 75) return 'Sharp';
  if (score >= 55) return 'Solid';
  if (score >= 35) return 'Rough';
  return 'Off the rails';
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

export function roomLink(code: string): string {
  return `${location.origin}/r/${code}`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return n === 1 ? one : many;
}
