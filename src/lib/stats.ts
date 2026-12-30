import type { RoomState } from '../types';

/**
 * Local player stats, kept in localStorage (no account, no server storage).
 * Games played = every finished round the player took part in (party or solo).
 * Best Voice wins = rounds where the player was in the Best Voice winners.
 * Win streak = Best Voice wins in a row; solo runs neither add to nor break it.
 * Best Dub Score = the highest Dub Score the player has reached.
 */
export type PlayerStats = {
  games: number;
  bestVoiceWins: number;
  bestScore: number;
  winStreak: number;
};

type StoredStats = PlayerStats & { lastRound?: string };

export const STATS_KEY = 'dubparty.stats';

function toCount(value: unknown, max = 1_000_000): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(max, n);
}

function emptyStats(): PlayerStats {
  return { games: 0, bestVoiceWins: 0, bestScore: 0, winStreak: 0 };
}

function readStored(): StoredStats {
  try {
    const raw = localStorage.getItem(STATS_KEY);
    if (!raw) return { ...emptyStats() };
    const data = JSON.parse(raw) as Partial<StoredStats> | null;
    if (!data || typeof data !== 'object') return { ...emptyStats() };
    return {
      games: toCount(data.games),
      bestVoiceWins: toCount(data.bestVoiceWins),
      bestScore: toCount(data.bestScore, 100),
      winStreak: toCount(data.winStreak),
      lastRound: typeof data.lastRound === 'string' ? data.lastRound : undefined,
    };
  } catch {
    return { ...emptyStats() };
  }
}

function writeStored(stats: StoredStats) {
  try {
    localStorage.setItem(STATS_KEY, JSON.stringify(stats));
  } catch {
    /* private mode: ignore */
  }
}

export function loadStats(): PlayerStats {
  const stored = readStored();
  return {
    games: stored.games,
    bestVoiceWins: stored.bestVoiceWins,
    bestScore: stored.bestScore,
    winStreak: stored.winStreak,
  };
}

/**
 * Save one finished round for this player. Returns the new stats, or null when
 * the round was already counted or the player did not take part (spectator).
 */
export function recordRoundResult(room: RoomState, playerId: string): PlayerStats | null {
  const res = room?.results;
  if (!res) return null;
  const mine = res.dubScores.find((d) => d.playerId === playerId);
  if (!mine) return null; // spectators are not in dubScores

  const roundKey = `${room.code}:${res.finishedAt}`;
  const stored = readStored();
  if (stored.lastRound === roundKey) return null;

  const next: PlayerStats = {
    games: stored.games + 1,
    bestVoiceWins: stored.bestVoiceWins,
    bestScore: stored.bestScore,
    winStreak: stored.winStreak,
  };
  if (mine.takesCounted > 0) {
    next.bestScore = Math.max(next.bestScore, Math.min(100, Math.max(0, Math.round(mine.score))));
  }
  if (!res.solo) {
    if (res.bestVoice.includes(playerId)) {
      next.bestVoiceWins += 1;
      next.winStreak += 1;
    } else {
      next.winStreak = 0;
    }
  }
  writeStored({ ...next, lastRound: roundKey });
  return next;
}
