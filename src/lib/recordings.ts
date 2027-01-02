import type { RoomState } from '../types';
import { renderDubWav } from './audio';
import { buildSchedule, partLabels, playerById } from './util';

/**
 * Saved dubs ("My recordings"), kept in IndexedDB in this browser only.
 * Each finished round saves the mixed WAV plus a small summary for the list.
 */

export type SavedDubLine = {
  label: string;
  playerId: string | null;
  playerName: string | null;
  isMe: boolean;
  hasTake: boolean;
  score: number | null;
};

export type SavedDub = {
  id: string;
  code: string;
  clipId: string;
  clipTitle: string;
  clipEmoji: string;
  finishedAt: number;
  savedAt: number;
  solo: boolean;
  durationSec: number;
  players: number;
  myScore: number | null;
  myLines: number;
  myTakes: number;
  winners: string[];
  receivedBestVoice: boolean;
  audio: Blob;
  schedule: SavedDubLine[];
};

const DB_NAME = 'dubparty-recordings';
const STORE = 'recordings';
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      let req: IDBOpenDBRequest;
      try {
        req = indexedDB.open(DB_NAME, 1);
      } catch {
        resolve(null);
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
  }
  return dbPromise;
}

function requestResult<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function recordingKey(room: RoomState, playerId: string): string {
  return `${room.code}:${room.results?.finishedAt ?? 0}:${playerId}`;
}

export async function listRecordings(): Promise<SavedDub[]> {
  const db = await openDb();
  if (!db) return [];
  try {
    const all = await requestResult(db.transaction(STORE, 'readonly').objectStore(STORE).getAll() as IDBRequest<SavedDub[]>);
    return [...all].sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    return [];
  }
}

export async function deleteRecording(id: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    await new Promise<void>((resolve) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    /* ignore */
  }
}

/**
 * Save the finished round for this player once. Returns 'exists' when this
 * round is already saved, and 'unavailable' for spectators or when the
 * browser cannot store the recording.
 */
export async function saveFinishedDub(room: RoomState, me: string): Promise<'saved' | 'exists' | 'unavailable'> {
  const res = room.results;
  if (!res) return 'unavailable';
  const mine = res.dubScores.find((d) => d.playerId === me);
  if (!mine) return 'unavailable';
  const db = await openDb();
  if (!db) return 'unavailable';
  const id = recordingKey(room, me);
  try {
    const existing = await requestResult(
      db.transaction(STORE, 'readonly').objectStore(STORE).get(id) as IDBRequest<SavedDub | undefined>,
    );
    if (existing) return 'exists';
  } catch {
    return 'unavailable';
  }

  let audio: Blob;
  try {
    audio = await renderDubWav(room);
  } catch {
    return 'unavailable';
  }

  const labels = partLabels(room);
  const schedule: SavedDubLine[] = buildSchedule(room).map((item, idx) => {
    const ownerId = room.parts?.[idx]?.ownerId ?? item.take?.playerId ?? null;
    const p = ownerId ? playerById(room, ownerId) : null;
    return {
      label: labels[idx] || `Line ${idx + 1}`,
      playerId: ownerId,
      playerName: p ? p.name : null,
      isMe: ownerId === me,
      hasTake: !!item.take,
      score: item.take ? item.take.score : null,
    };
  });
  const winners = res.bestVoice
    .map((pid) => playerById(room, pid)?.name)
    .filter((name): name is string => !!name);

  const record: SavedDub = {
    id,
    code: room.code,
    clipId: room.clip.id,
    clipTitle: room.clip.title,
    clipEmoji: room.clip.emoji || '🎬',
    finishedAt: res.finishedAt,
    savedAt: Date.now(),
    solo: res.solo,
    durationSec: Math.round((Number(room.clip.duration) || 0) * 10) / 10,
    players: res.dubScores.length,
    myScore: mine.takesCounted > 0 ? mine.score : null,
    myLines: mine.lines,
    myTakes: mine.takesCounted,
    winners,
    receivedBestVoice: !res.solo && res.bestVoice.includes(me),
    audio,
    schedule,
  };

  try {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(record);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    return 'saved';
  } catch {
    return 'unavailable';
  }
}
