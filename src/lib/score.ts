/**
 * Dub Score measures timing only: when your voice starts after the cue and
 * whether it ends near the end of the original line. It never judges acting,
 * accent, pitch or how funny you are.
 */
export function scoreLine(onsetSec: number | null, endSec: number | null, lineDur: number): number {
  if (onsetSec == null || endSec == null) return 0;
  if (lineDur <= 0) return 0;
  const onsetPenalty = Math.min(1, Math.max(0, onsetSec - 0.3) / 0.8);
  const endPenalty = Math.min(1, Math.max(0, Math.abs(endSec - lineDur) - 0.4) / 1.0);
  const voiced = Math.max(0, endSec - onsetSec);
  const coverPenalty = Math.min(1, Math.max(0, 0.35 - voiced / lineDur) / 0.35);
  const raw = 0.5 * (1 - onsetPenalty) + 0.4 * (1 - endPenalty) + 0.1 * (1 - coverPenalty);
  return Math.round(Math.max(0, Math.min(1, raw)) * 100);
}

export const SCORE_HINT =
  'Dub Score only measures timing — did your voice start on cue and end near the end of the line. Acting quality is for the room to vote on.';
