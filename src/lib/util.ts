import type { MicPrefs, Profile, RoomState, Session, TakeMeta, Line } from '../types';

export const AVATAR_EMOJIS = [
  '🙂', '😎', '🤠', '👽', '🤖', '🐸', '🦊', '🐼', '🦄', '👻', '🐙', '🦖',
  '🐧', '🍕', '🎭', '🌟', '👑', '🥑', '🦝', '🐰', '🧙', '🕺', '👵', '🐦',
  '🦢', '🦈', '🐝', '🍩', '🐱', '🐶', '🎩',
];

export const AVATAR_COLORS = ['#ff6fb5', '#ffd23f', '#35d4f0', '#4ade80', '#c084fc', '#fb923c', '#f87171', '#60a5fa'];

export const REACTION_EMOJIS = ['😂', '😱', '🔥', '👏', '💀', '🎉', '❤️', '😎', '🤣', '👀'];

export const DEFAULT_PROFILE: Profile = { name: '', emoji: '🙂', color: '#ff6fb5' };
export const DEFAULT_MIC: MicPrefs = { deviceId: '', noise: 'standard', micOffsetMs: 0, playOriginal: false };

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

export type ThemeId = 'night' | 'daylight' | 'ocean' | 'ember' | 'cinema';

export type ThemeInfo = {
  id: ThemeId;
  label: string;
  hint: string;
  /** Swatch preview colours (kept in sync with styles.css). */
  bg: string;
  panel: string;
  ink: string;
  accent: string;
  second: string;
  themeColor: string;
};

export const THEMES: ThemeInfo[] = [
  { id: 'night', label: 'Studio Night', hint: 'Charcoal, signal red and warm gold.', bg: '#0b0c0f', panel: '#222633', ink: '#f2efe9', accent: '#ff5b45', second: '#f4c15a', themeColor: '#0b0c0f' },
  { id: 'daylight', label: 'Daylight', hint: 'Warm paper with deep ink.', bg: '#f5f2ec', panel: '#ffffff', ink: '#1f1c18', accent: '#d63c26', second: '#e8b043', themeColor: '#f5f2ec' },
  { id: 'ocean', label: 'Ocean', hint: 'Deep blue with aqua and sun yellow.', bg: '#071018', panel: '#183049', ink: '#e8f3fb', accent: '#3ec8e0', second: '#ffd166', themeColor: '#071018' },
  { id: 'ember', label: 'Ember', hint: 'Warm espresso with orange and rose.', bg: '#130d0b', panel: '#33231d', ink: '#f7efe7', accent: '#ff7a3d', second: '#ffcf6b', themeColor: '#130d0b' },
  { id: 'cinema', label: 'Cinema', hint: 'Black, cream and one red accent.', bg: '#0d0d0d', panel: '#282828', ink: '#f5f2ea', accent: '#e8342b', second: '#e8dcc0', themeColor: '#0d0d0d' },
];

export const DEFAULT_THEME: ThemeId = 'night';

function isThemeId(v: string | null): v is ThemeId {
  return !!v && THEMES.some((t) => t.id === v);
}

export function loadTheme(): ThemeId {
  try {
    const id = localStorage.getItem('dubparty.theme');
    return isThemeId(id) ? id : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export function applyTheme(id: ThemeId) {
  const theme = THEMES.find((t) => t.id === id) || THEMES[0];
  document.documentElement.setAttribute('data-theme', theme.id);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme.themeColor);
}

export function saveTheme(id: ThemeId) {
  try {
    localStorage.setItem('dubparty.theme', id);
  } catch {
    /* private mode: ignore */
  }
  applyTheme(id);
}

export const MOTION_EVENT = 'dubparty:motion';

export function loadReducedMotion(): boolean {
  try {
    return localStorage.getItem('dubparty.motion') === 'reduced';
  } catch {
    return false;
  }
}

export function applyReducedMotion(on: boolean) {
  document.documentElement.setAttribute('data-motion', on ? 'reduced' : 'full');
}

/** Saved switch or the OS preference: both mean the visitor asked for less motion. */
export function reducedMotionActive(): boolean {
  if (loadReducedMotion()) return true;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function saveReducedMotion(on: boolean) {
  try {
    localStorage.setItem('dubparty.motion', on ? 'reduced' : 'full');
  } catch {
    /* private mode: ignore */
  }
  applyReducedMotion(on);
  window.dispatchEvent(new Event(MOTION_EVENT));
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

export function playerById(room: RoomState, id: string | null | undefined) {
  return room.players.find((p) => p.id === id) || null;
}

/** Best take for a player's line: starred takes win, otherwise the newest. */
export function chosenTake(takes: TakeMeta[], playerId: string, lineIndex: number): TakeMeta | null {
  const mine = takes.filter((t) => t.playerId === playerId && t.lineIndex === lineIndex);
  if (!mine.length) return null;
  const starred = mine.filter((t) => t.starred).sort((a, b) => b.createdAt - a.createdAt);
  if (starred.length) return starred[0];
  return [...mine].sort((a, b) => b.createdAt - a.createdAt)[0];
}

/** The one take that plays for a line at the premiere (starred wins, otherwise the newest). */
export function chosenTakeForLine(takes: TakeMeta[], lineIndex: number): TakeMeta | null {
  const all = takes.filter((t) => t.lineIndex === lineIndex);
  if (!all.length) return null;
  const starred = all.filter((t) => t.starred).sort((a, b) => b.createdAt - a.createdAt);
  if (starred.length) return starred[0];
  return [...all].sort((a, b) => b.createdAt - a.createdAt)[0];
}

/**
 * Labels for every part of this round ("Line 2" or "Line 2 · part 1" when a line
 * is split between players). Falls back to the clip lines before the round starts.
 */
export function partLabels(room: RoomState): string[] {
  const parts = room.parts?.length
    ? room.parts
    : room.clip.lines.map((line, lineIndex) => ({ lineIndex, start: line.start, end: line.end, ownerId: '' }));
  const counts = new Map<number, number>();
  for (const p of parts) counts.set(p.lineIndex, (counts.get(p.lineIndex) || 0) + 1);
  const seen = new Map<number, number>();
  return parts.map((p) => {
    const n = (seen.get(p.lineIndex) || 0) + 1;
    seen.set(p.lineIndex, n);
    return (counts.get(p.lineIndex) || 1) > 1 ? `Line ${p.lineIndex + 1} · part ${n}` : `Line ${p.lineIndex + 1}`;
  });
}

export type ScheduledLine = {
  lineIndex: number;
  line: Line;
  take: TakeMeta | null;
};

/** Every part in order, with the take that should play at the premiere. */
export function buildSchedule(room: RoomState): ScheduledLine[] {
  const parts = room.parts?.length
    ? room.parts
    : room.clip.lines.map((line, lineIndex) => ({ lineIndex, start: line.start, end: line.end, ownerId: '' }));
  return parts.map((part, lineIndex) => ({
    lineIndex,
    line: { start: part.start, end: part.end },
    take: chosenTakeForLine(room.takes, lineIndex),
  }));
}

/** The parts this player records this round (empty for spectators). */
export function linesForPlayer(room: RoomState, playerId: string): Array<{ lineIndex: number; line: Line; label: string }> {
  const player = room.players.find((p) => p.id === playerId);
  if (!player || player.isSpectator || !room.parts?.length) return [];
  const labels = partLabels(room);
  const out: Array<{ lineIndex: number; line: Line; label: string }> = [];
  room.parts.forEach((part, idx) => {
    if (part.ownerId !== playerId) return;
    out.push({ lineIndex: idx, line: { start: part.start, end: part.end }, label: labels[idx] });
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
