import type { RoomState } from '../types';
import { playerById, plural } from './util';

/** A 1200×630 results card: clip title, Best Voice and Dub Score winners. */
export const SHARE_CARD_WIDTH = 1200;
export const SHARE_CARD_HEIGHT = 630;

const COLORS = {
  bgTop: '#151925',
  bgBottom: '#0a0b0f',
  panel: 'rgba(255,255,255,0.055)',
  line: 'rgba(255,255,255,0.15)',
  ink: '#f2efe9',
  muted: '#aaa7a1',
  gold: '#f4c15a',
  sky: '#7ad4c9',
  signal: '#ff5b45',
};

const DISPLAY = '"Anton", "Arial Narrow", Impact, sans-serif';
const BODY = '"Inter", system-ui, -apple-system, "Segoe UI", sans-serif';

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Wrap text into at most maxLines; sets truncated when words did not fit. */
function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): { lines: string[]; truncated: boolean } {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return { lines: [], truncated: false };
  const lines: string[] = [];
  let cur = '';
  let overflow = false;
  for (const word of words) {
    const candidate = cur ? `${cur} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth || !cur) {
      cur = candidate;
    } else if (lines.length < maxLines - 1) {
      lines.push(cur);
      cur = word;
    } else {
      overflow = true;
      break;
    }
  }
  if (cur) {
    if (lines.length < maxLines) lines.push(cur);
    else overflow = true;
  }
  if (overflow) {
    let last = lines[lines.length - 1] || '';
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1).trimEnd();
    lines[lines.length - 1] = `${last}…`;
  }
  return { lines, truncated: overflow };
}

/** Pick the largest font size that fits the text in maxLines without cutting words. */
function fitDisplay(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
  sizes: number[],
): { size: number; lines: string[] } {
  let pick = { size: sizes[sizes.length - 1], lines: [] as string[] };
  for (const size of sizes) {
    ctx.font = `400 ${size}px ${DISPLAY}`;
    const fitted = wrapText(ctx, text, maxWidth, maxLines);
    pick = { size, lines: fitted.lines };
    if (!fitted.truncated) break;
  }
  return pick;
}

function namesFor(room: RoomState, ids: string[]): string[] {
  return ids.map((id) => playerById(room, id)?.name).filter((n): n is string => !!n);
}

function drawWinnerCard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  accent: string,
  names: string[],
  sub: string,
) {
  roundRect(ctx, x, y, w, h, 26);
  ctx.fillStyle = COLORS.panel;
  ctx.fill();
  ctx.save();
  ctx.strokeStyle = accent;
  ctx.globalAlpha = 0.5;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();

  const pad = 30;
  ctx.font = `800 21px ${BODY}`;
  ctx.fillStyle = accent;
  ctx.fillText(label, x + pad, y + 50);

  const maxTextW = w - pad * 2;
  const namesText = names.join(' & ') || '—';
  const font = fitDisplay(ctx, namesText, maxTextW, 2, [46, 40, 34, 28, 24]);
  const lineH = Math.round(font.size * 1.1);
  const areaTop = y + 70;
  const areaBottom = y + h - 62;
  const blockTop = areaTop + Math.max(0, (areaBottom - areaTop - font.lines.length * lineH) / 2);
  ctx.font = `400 ${font.size}px ${DISPLAY}`;
  ctx.fillStyle = COLORS.ink;
  font.lines.forEach((line, i) => {
    ctx.fillText(line, x + pad, blockTop + font.size * 0.86 + i * lineH, maxTextW);
  });

  ctx.font = `600 19px ${BODY}`;
  ctx.fillStyle = COLORS.muted;
  ctx.fillText(sub, x + pad, y + h - 24, maxTextW);
}

export async function renderShareCard(room: RoomState, me: string): Promise<Blob> {
  const res = room.results;
  if (!res) throw new Error('No results to share.');
  try {
    await Promise.all([
      document.fonts?.load(`400 64px "Anton"`),
      document.fonts?.load(`800 24px "Inter"`),
      document.fonts?.ready,
    ]);
  } catch {
    /* draw with fallback fonts */
  }

  const canvas = document.createElement('canvas');
  canvas.width = SHARE_CARD_WIDTH;
  canvas.height = SHARE_CARD_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is not supported in this browser.');

  const W = SHARE_CARD_WIDTH;
  const H = SHARE_CARD_HEIGHT;
  const clip = room.clip;

  // Background with soft brand glows.
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, COLORS.bgTop);
  bg.addColorStop(1, COLORS.bgBottom);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  const glow = (cx: number, cy: number, r: number, color: string) => {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  };
  glow(1060, 40, 430, 'rgba(255,91,69,0.22)');
  glow(110, 610, 430, 'rgba(122,212,201,0.16)');
  glow(600, 300, 520, 'rgba(244,193,90,0.06)');

  roundRect(ctx, 26, 26, W - 52, H - 52, 30);
  ctx.strokeStyle = COLORS.line;
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.font = `800 24px ${BODY}`;
  ctx.fillStyle = COLORS.ink;
  ctx.fillText('🎙️ DUB PARTY', 72, 86);

  const pillW = 156;
  const pillH = 44;
  const pillX = W - 72 - pillW;
  const pillY = 54;
  roundRect(ctx, pillX, pillY, pillW, pillH, 22);
  ctx.fillStyle = COLORS.gold;
  ctx.fill();
  ctx.font = `800 19px ${BODY}`;
  ctx.fillStyle = '#211704';
  ctx.textAlign = 'center';
  ctx.fillText('RESULTS', pillX + pillW / 2, pillY + 29);
  ctx.textAlign = 'left';

  // Clip emoji + title.
  const emoji = (clip.emoji || '🎬').trim();
  ctx.font = `64px ${BODY}`;
  ctx.fillStyle = COLORS.ink;
  const titleX = emoji ? 152 : 72;
  if (emoji) ctx.fillText(emoji, 72, 188);
  const titleMaxW = W - titleX - 72;
  const title = fitDisplay(ctx, clip.title, titleMaxW, 2, [60, 52, 44]);
  ctx.font = `400 ${title.size}px ${DISPLAY}`;
  ctx.fillStyle = COLORS.ink;
  const titleLineH = Math.round(title.size * 1.1);
  title.lines.forEach((line, i) => {
    ctx.fillText(line, titleX, 190 + i * titleLineH, titleMaxW);
  });

  // Winner cards.
  const side = 72;
  const gap = 24;
  const cardW = (W - side * 2 - gap) / 2;
  const cardTop = 322;
  const cardH = 214;

  const scores = [...res.dubScores].sort((a, b) => b.score - a.score || b.takesCounted - a.takesCounted);
  const bestNames = namesFor(room, res.bestVoice);
  const mine = res.dubScores.find((d) => d.playerId === me);

  let leftLabel: string;
  let leftNames: string[];
  let leftSub: string;
  if (res.solo) {
    leftLabel = '🎤 SOLO RUN';
    leftNames = [playerById(room, me)?.name || 'Solo player'];
    const lines = mine?.takesCounted ?? 0;
    leftSub = `Solo run · ${lines} of ${clip.lines.length} ${plural(clip.lines.length, 'line')} recorded`;
  } else {
    leftLabel = '🏆 BEST VOICE';
    leftNames = bestNames.length ? bestNames : ['No votes'];
    leftSub = bestNames.length
      ? bestNames.length > 1
        ? `Tie · ${res.maxVotes} ${plural(res.maxVotes, 'vote')} each`
        : `${res.maxVotes} ${plural(res.maxVotes, 'vote')}`
      : 'Nobody voted this round';
  }

  const masterNames = res.topScore > 0 ? namesFor(room, res.cueMasters) : [];
  const rightLabel = '🎯 DUB SCORE';
  const rightNames = masterNames.length ? masterNames : ['—'];
  const rightSub =
    res.topScore > 0
      ? `${res.topScore} / 100 · ${masterNames.length > 1 ? 'Cue Masters' : 'Cue Master'}`
      : scores.some((d) => d.takesCounted > 0)
        ? 'No timing points this round'
        : 'No scored takes';

  drawWinnerCard(ctx, side, cardTop, cardW, cardH, leftLabel, COLORS.gold, leftNames, leftSub);
  drawWinnerCard(ctx, side + cardW + gap, cardTop, cardW, cardH, rightLabel, COLORS.sky, rightNames, rightSub);

  // Footer.
  ctx.strokeStyle = COLORS.line;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(side, 552);
  ctx.lineTo(W - side, 552);
  ctx.stroke();

  const players = res.dubScores.length;
  ctx.font = `600 19px ${BODY}`;
  ctx.fillStyle = COLORS.muted;
  const footerLeft = res.solo
    ? `${clip.lines.length} ${plural(clip.lines.length, 'line')} · Solo run`
    : `${clip.lines.length} ${plural(clip.lines.length, 'line')} · ${players} ${plural(players, 'player')}`;
  ctx.fillText(footerLeft, side, 586);
  ctx.textAlign = 'right';
  ctx.fillText('Free browser dubbing party', W - side, 586);
  ctx.textAlign = 'left';

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Could not draw the share card.'));
    }, 'image/png');
  });
}
