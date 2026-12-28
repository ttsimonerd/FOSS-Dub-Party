import type { Clip } from '../types';

export const STAGE_W = 960;
export const STAGE_H = 540;
const TAU = Math.PI * 2;

/** Deterministic random generator so scenes look the same every frame. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STARS = (() => {
  const r = seeded(1337);
  return Array.from({ length: 64 }, () => ({ x: r(), y: r() * 0.72, s: 0.7 + r() * 1.7, p: r() * TAU }));
})();

const RAIN = (() => {
  const r = seeded(99);
  return Array.from({ length: 70 }, () => ({ x: r(), y: r(), l: 10 + r() * 16, s: 480 + r() * 420 }));
})();

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function ellipse(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, fill: string) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fillStyle = fill;
  ctx.fill();
}

function vGradient(ctx: CanvasRenderingContext2D, w: number, h: number, stops: Array<[number, string]>) {
  const g = ctx.createLinearGradient(0, 0, 0, h);
  for (const [at, color] of stops) g.addColorStop(at, color);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function drawStars(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, maxY = 0.72) {
  for (const s of STARS) {
    if (s.y > maxY) continue;
    const a = 0.35 + 0.55 * (0.5 + 0.5 * Math.sin(t * 1.8 + s.p));
    ctx.globalAlpha = a;
    ellipse(ctx, s.x * w, s.y * h, s.s, s.s, '#ffffff');
  }
  ctx.globalAlpha = 1;
}

function glow(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, alpha = 0.5) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function sign(ctx: CanvasRenderingContext2D, x: number, y: number, text: string, color: string, size = 24, align: CanvasTextAlign = 'left') {
  ctx.save();
  ctx.font = `800 ${size}px Anton, "Arial Narrow", Impact, sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.shadowColor = color;
  ctx.shadowBlur = 18;
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#ffffff';
  ctx.globalAlpha = 0.35;
  ctx.fillText(text, x, y);
  ctx.restore();
}

// ------------------------------------------------------------- backgrounds

function bgSpace(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  vGradient(ctx, w, h, [
    [0, '#100a36'],
    [0.55, '#2c1158'],
    [1, '#571b78'],
  ]);
  drawStars(ctx, w, h, t, 0.78);
  // ringed planet
  ctx.save();
  ctx.translate(w * 0.82, h * 0.2);
  ctx.rotate(-0.35);
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.ellipse(0, 0, 122, 30, 0, 0, TAU);
  ctx.stroke();
  ctx.restore();
  ellipse(ctx, w * 0.82, h * 0.2, 66, 66, '#ff8a4c');
  ellipse(ctx, w * 0.82 - 18, h * 0.2 - 16, 40, 40, '#ffb072');
  ctx.globalAlpha = 0.25;
  ellipse(ctx, w * 0.82 + 22, h * 0.2 + 20, 18, 12, '#c2410c');
  ellipse(ctx, w * 0.82 - 8, h * 0.2 + 30, 24, 9, '#c2410c');
  ctx.globalAlpha = 1;
  // small moon
  ellipse(ctx, w * 0.12, h * 0.17, 26, 26, '#f4e8c8');
  ellipse(ctx, w * 0.12 - 8, h * 0.17 - 5, 7, 7, '#d8c79a');
  ellipse(ctx, w * 0.12 + 9, h * 0.17 + 8, 5, 5, '#d8c79a');
  // planet horizon
  ctx.beginPath();
  ctx.arc(w / 2, h * 1.38, h * 0.95, Math.PI, TAU);
  ctx.closePath();
  ctx.fillStyle = '#1c0f4a';
  ctx.fill();
  ctx.strokeStyle = '#35d4f0';
  ctx.lineWidth = 3;
  ctx.globalAlpha = 0.7;
  ctx.stroke();
  ctx.globalAlpha = 1;
  // diner counter
  rr(ctx, 46, h * 0.84, w - 92, 120, 18);
  ctx.fillStyle = '#1b1148';
  ctx.fill();
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.fillStyle = '#35d4f0';
  ctx.globalAlpha = 0.5;
  for (let i = 0; i < 9; i++) ctx.fillRect(80 + i * 94, h * 0.84 + 14, 46, 4);
  ctx.globalAlpha = 1;
  sign(ctx, 70, 52, 'LUNAR DINER', '#ff6fb5', 34);
  sign(ctx, w - 70, 52, 'OPEN 24/7 × ∞', '#35d4f0', 18, 'right');
}

function bgStudio(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  vGradient(ctx, w, h, [
    [0, '#240a30'],
    [0.6, '#451041'],
    [1, '#1a0b2b'],
  ]);
  // curtains
  for (const side of [0, 1]) {
    ctx.save();
    if (side === 1) {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    for (let i = 0; i < 6; i++) {
      const x = i * 30;
      ctx.fillStyle = i % 2 === 0 ? '#8a1745' : '#6d1238';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.quadraticCurveTo(x + 22 + Math.sin(t * 0.6 + i) * 3, h * 0.45, x + 6, h);
      ctx.lineTo(x + 40, h);
      ctx.quadraticCurveTo(x + 48, h * 0.45, x + 32, 0);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
  // spotlights
  for (let k = 0; k < 3; k++) {
    const angle = Math.sin(t * 0.5 + k * 2.1) * 0.42;
    const floorX = w * 0.5 + Math.sin(angle) * w * 0.7;
    ctx.save();
    ctx.globalAlpha = 0.13;
    const g = ctx.createLinearGradient(w / 2, 0, floorX, h);
    g.addColorStop(0, '#ffe9a8');
    g.addColorStop(1, 'rgba(255,233,168,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(w * 0.5 - 20, -10);
    ctx.lineTo(w * 0.5 + 20, -10);
    ctx.lineTo(floorX + 170, h * 0.86);
    ctx.lineTo(floorX - 170, h * 0.86);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ellipse(ctx, floorX, h * 0.86, 120, 18, 'rgba(255,233,168,0.10)');
  }
  // stage floor
  ctx.fillStyle = '#170a27';
  ctx.fillRect(0, h * 0.85, w, h * 0.15);
  ctx.fillStyle = '#ffd23f';
  ctx.globalAlpha = 0.5;
  ctx.fillRect(0, h * 0.85, w, 3);
  ctx.globalAlpha = 1;
  // ON AIR sign
  rr(ctx, w - 150, 34, 108, 38, 10);
  ctx.fillStyle = '#ff3b6b';
  ctx.fill();
  ellipse(ctx, w - 132, 53, 5, 5, Math.sin(t * 5) > 0 ? '#ffffff' : '#ffd23f');
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 19px Anton, Impact, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ON AIR', w - 85, 54);
  sign(ctx, 64, 54, 'MIDNIGHT CHANNEL', '#ffd23f', 24);
}

function bgDungeon(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  ctx.fillStyle = '#221d3b';
  ctx.fillRect(0, 0, w, h);
  // brick wall
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#352e55';
  for (let row = 0; row < 10; row++) {
    for (let col = -1; col < 13; col++) {
      const bw = 88;
      const bh = 46;
      const x = col * bw + (row % 2 ? bw / 2 : 0);
      const y = row * bh + 8;
      ctx.fillStyle = (row + col) % 3 === 0 ? '#282248' : '#251f41';
      rr(ctx, x, y, bw - 4, bh - 4, 5);
      ctx.fill();
      ctx.stroke();
    }
  }
  // arch door
  ctx.save();
  ctx.fillStyle = '#110e24';
  ctx.beginPath();
  ctx.moveTo(w / 2 - 92, h * 0.84);
  ctx.lineTo(w / 2 - 92, 250);
  ctx.arc(w / 2, 250, 92, Math.PI, TAU);
  ctx.lineTo(w / 2 + 92, h * 0.84);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#4b4272';
  ctx.lineWidth = 10;
  ctx.stroke();
  // glowing eyes in the dark
  const blink = Math.sin(t * 1.3) > -0.85 ? 1 : 0.2;
  ctx.globalAlpha = 0.75 * blink;
  ellipse(ctx, w / 2 - 26, 262, 9, 6, '#ffd23f');
  ellipse(ctx, w / 2 + 26, 262, 9, 6, '#ffd23f');
  ctx.restore();
  // torches
  for (const side of [-1, 1]) {
    const x = w / 2 + side * w * 0.36;
    const y = 168;
    const flick = 0.82 + 0.18 * Math.sin(t * 11 + side);
    glow(ctx, x, y, 120 * flick, '#ff9a3c', 0.5);
    ctx.fillStyle = '#5b3b2a';
    rr(ctx, x - 6, y, 12, 44, 4);
    ctx.fill();
    ctx.fillStyle = '#ffb02e';
    ctx.beginPath();
    ctx.ellipse(x, y - 12, 11 * flick, 22 * flick, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#ffe28a';
    ctx.beginPath();
    ctx.ellipse(x, y - 8, 5 * flick, 12 * flick, 0, 0, TAU);
    ctx.fill();
  }
  // floor
  ctx.fillStyle = '#181430';
  ctx.fillRect(0, h * 0.84, w, h * 0.16);
  ctx.strokeStyle = '#2e2850';
  ctx.lineWidth = 2;
  for (let i = 0; i < 8; i++) {
    ctx.beginPath();
    ctx.moveTo(i * 130 - 20, h * 0.84);
    ctx.lineTo(i * 150 - 60, h);
    ctx.stroke();
  }
  ctx.fillStyle = '#ffd23f';
  ctx.globalAlpha = 0.45;
  ctx.fillRect(0, h * 0.84, w, 3);
  ctx.globalAlpha = 1;
}

function bgApartment(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  vGradient(ctx, w, h, [
    [0, '#3a3466'],
    [0.84, '#2e2954'],
    [0.84, '#221c3e'],
    [1, '#1b1633'],
  ]);
  // subtle wall stripes
  ctx.globalAlpha = 0.06;
  ctx.fillStyle = '#ffffff';
  for (let x = 0; x < w; x += 56) ctx.fillRect(x, 0, 22, h * 0.84);
  ctx.globalAlpha = 1;
  // window
  const wx = w * 0.66;
  const wy = 58;
  const ww = 220;
  const wh = 186;
  rr(ctx, wx - 8, wy - 8, ww + 16, wh + 16, 10);
  ctx.fillStyle = '#efe7ff';
  ctx.fill();
  const night = ctx.createLinearGradient(0, wy, 0, wy + wh);
  night.addColorStop(0, '#0c1238');
  night.addColorStop(1, '#25306e');
  rr(ctx, wx, wy, ww, wh, 4);
  ctx.fillStyle = night;
  ctx.fill();
  ctx.save();
  rr(ctx, wx, wy, ww, wh, 4);
  ctx.clip();
  ellipse(ctx, wx + ww - 48, wy + 44, 22, 22, '#ffe9a8');
  for (const s of STARS.slice(0, 16)) ellipse(ctx, wx + s.x * ww, wy + s.y * wh * 0.7, 1.4, 1.4, '#ffffff');
  // skyline
  const r = seeded(7);
  let bx = wx - 10;
  while (bx < wx + ww + 10) {
    const bw = 22 + r() * 26;
    const bh = 34 + r() * 66;
    ctx.fillStyle = '#0b0d2b';
    ctx.fillRect(bx, wy + wh - bh, bw, bh);
    ctx.fillStyle = '#ffd23f';
    for (let k = 0; k < 4; k++) if (r() > 0.55) ctx.fillRect(bx + 5 + (k % 2) * 9, wy + wh - bh + 8 + Math.floor(k / 2) * 12, 4, 5);
    bx += bw + 2;
  }
  ctx.restore();
  ctx.strokeStyle = '#efe7ff';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(wx + ww / 2, wy);
  ctx.lineTo(wx + ww / 2, wy + wh);
  ctx.moveTo(wx, wy + wh / 2);
  ctx.lineTo(wx + ww, wy + wh / 2);
  ctx.stroke();
  // curtains
  ctx.fillStyle = '#ff6fb5';
  for (const side of [0, 1]) {
    ctx.beginPath();
    const cx = side === 0 ? wx - 26 : wx + ww + 26;
    ctx.moveTo(cx, wy - 16);
    ctx.quadraticCurveTo(cx + (side === 0 ? -24 : 24), wy + wh / 2, cx + (side === 0 ? -2 : 2), wy + wh + 26);
    ctx.lineTo(cx + (side === 0 ? 14 : -14), wy + wh + 26);
    ctx.quadraticCurveTo(cx + (side === 0 ? 22 : -22), wy + wh / 2, cx + (side === 0 ? 20 : -20), wy - 16);
    ctx.closePath();
    ctx.fill();
  }
  // couch
  rr(ctx, 34, 356, 268, 104, 20);
  ctx.fillStyle = '#5a3ea8';
  ctx.fill();
  rr(ctx, 24, 396, 288, 66, 18);
  ctx.fillStyle = '#6d4dc4';
  ctx.fill();
  rr(ctx, 50, 372, 110, 44, 12);
  ctx.fillStyle = '#ffd23f';
  ctx.fill();
  // lamp
  ctx.fillStyle = '#c9c2ea';
  ctx.fillRect(300, 240, 6, 190);
  ctx.beginPath();
  ctx.moveTo(266, 240);
  ctx.lineTo(340, 240);
  ctx.lineTo(362, 182);
  ctx.lineTo(244, 182);
  ctx.closePath();
  ctx.fillStyle = '#ff6fb5';
  ctx.fill();
  glow(ctx, 303, 228, 96, '#ffd23f', 0.3 + 0.04 * Math.sin(t * 2));
  // picture frames
  rr(ctx, w * 0.1, 80, 74, 58, 6);
  ctx.fillStyle = '#ffd23f';
  ctx.fill();
  rr(ctx, w * 0.1 + 8, 88, 58, 42, 3);
  ctx.fillStyle = '#35d4f0';
  ctx.fill();
  rr(ctx, w * 0.1 + 98, 100, 52, 68, 6);
  ctx.fillStyle = '#ff6fb5';
  ctx.fill();
  rr(ctx, w * 0.1 + 106, 108, 36, 52, 3);
  ctx.fillStyle = '#221c3e';
  ctx.fill();
  // floor line
  ctx.fillStyle = '#ffd23f';
  ctx.globalAlpha = 0.4;
  ctx.fillRect(0, h * 0.84, w, 3);
  ctx.globalAlpha = 1;
}

function bgSuburb(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  vGradient(ctx, w, h, [
    [0, '#0c103c'],
    [0.5, '#3a2a6b'],
    [0.78, '#7a3a7a'],
    [0.78, '#13402e'],
    [1, '#0c2a20'],
  ]);
  drawStars(ctx, w, h, t, 0.55);
  ellipse(ctx, w * 0.16, h * 0.14, 34, 34, '#ffe9a8');
  ellipse(ctx, w * 0.16 + 12, h * 0.14 - 6, 30, 30, '#1b1a55');
  // houses
  const houses = [
    { x: 54, w: 172, h: 130, color: '#231c4d', roof: '#3b2a6b' },
    { x: w * 0.5 + 110, w: 190, h: 150, color: '#2a2059', roof: '#4b2f7a' },
  ];
  const baseY = h * 0.775;
  houses.forEach((hs, i) => {
    ctx.fillStyle = hs.color;
    ctx.fillRect(hs.x, baseY - hs.h, hs.w, hs.h);
    ctx.beginPath();
    ctx.moveTo(hs.x - 16, baseY - hs.h);
    ctx.lineTo(hs.x + hs.w / 2, baseY - hs.h - 62);
    ctx.lineTo(hs.x + hs.w + 16, baseY - hs.h);
    ctx.closePath();
    ctx.fillStyle = hs.roof;
    ctx.fill();
    for (let k = 0; k < 2; k++) {
      const lit = (i === 0 ? k === 1 : k === 0) || Math.sin(t * 0.7 + i + k) > 0.93;
      rr(ctx, hs.x + 26 + k * 74, baseY - hs.h + 34, 42, 40, 4);
      ctx.fillStyle = lit ? '#ffd23f' : '#151238';
      ctx.fill();
      ctx.strokeStyle = '#0d0b2a';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(hs.x + 47 + k * 74, baseY - hs.h + 34);
      ctx.lineTo(hs.x + 47 + k * 74, baseY - hs.h + 74);
      ctx.moveTo(hs.x + 26 + k * 74, baseY - hs.h + 54);
      ctx.lineTo(hs.x + 68 + k * 74, baseY - hs.h + 54);
      ctx.stroke();
    }
    rr(ctx, hs.x + hs.w / 2 - 16, baseY - 52, 32, 52, 5);
    ctx.fillStyle = '#3b1d3f';
    ctx.fill();
  });
  // street lamp
  const lx = w * 0.36;
  ctx.fillStyle = '#b9b3dd';
  ctx.fillRect(lx - 4, 196, 8, baseY - 196);
  rr(ctx, lx - 16, 184, 32, 20, 8);
  ctx.fillStyle = '#ffd23f';
  ctx.fill();
  glow(ctx, lx, 210, 150, '#ffd23f', 0.34);
  // fence
  ctx.fillStyle = '#e8e2ff';
  ctx.globalAlpha = 0.55;
  for (let x = 0; x < w; x += 34) {
    ctx.beginPath();
    ctx.moveTo(x, h * 0.775);
    ctx.lineTo(x + 8, h * 0.775 - 24);
    ctx.lineTo(x + 16, h * 0.775);
    ctx.closePath();
    ctx.fill();
  }
  ctx.fillRect(0, h * 0.775 - 10, w, 4);
  ctx.globalAlpha = 1;
  // hover saucer
  const ux = w * 0.84;
  const uy = 128 + Math.sin(t * 1.6) * 7;
  glow(ctx, ux, uy + 34, 110, '#35d4f0', 0.28);
  ctx.save();
  ctx.globalAlpha = 0.22;
  ctx.fillStyle = '#35d4f0';
  ctx.beginPath();
  ctx.moveTo(ux - 30, uy + 12);
  ctx.lineTo(ux + 30, uy + 12);
  ctx.lineTo(ux + 72, baseY);
  ctx.lineTo(ux - 72, baseY);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ellipse(ctx, ux, uy + 8, 58, 14, '#9aa7c7');
  ctx.beginPath();
  ctx.arc(ux, uy + 2, 24, Math.PI, TAU);
  ctx.fillStyle = '#35d4f0';
  ctx.fill();
  ellipse(ctx, ux, uy + 6, 66, 6, '#6e7ba3');
  ellipse(ctx, ux - 36, uy + 12, 4, 4, Math.sin(t * 8) > 0 ? '#ffd23f' : '#ff6fb5');
  ellipse(ctx, ux, uy + 14, 4, 4, Math.sin(t * 8 + 2) > 0 ? '#ffd23f' : '#ff6fb5');
  ellipse(ctx, ux + 36, uy + 12, 4, 4, Math.sin(t * 8 + 4) > 0 ? '#ffd23f' : '#ff6fb5');
}

function bgCityNight(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  vGradient(ctx, w, h, [
    [0, '#080a2a'],
    [0.5, '#1a1350'],
    [0.84, '#3a1a55'],
    [0.84, '#0c0a24'],
    [1, '#080718'],
  ]);
  drawStars(ctx, w, h, t, 0.4);
  // buildings
  const r = seeded(23);
  let x = -12;
  let bi = 0;
  while (x < w + 20) {
    const bw = 78 + r() * 70;
    const bh = 190 + r() * 190;
    const top = h * 0.84 - bh;
    ctx.fillStyle = bi % 2 ? '#101033' : '#14133d';
    ctx.fillRect(x, top, bw - 4, bh);
    rr(ctx, x + 10, top - 10, bw - 24, 12, 3);
    ctx.fillStyle = '#191844';
    ctx.fill();
    const cols = Math.floor((bw - 22) / 20);
    const rows = Math.floor((bh - 24) / 26);
    for (let cy = 0; cy < rows; cy++) {
      for (let cx = 0; cx < cols; cx++) {
        const on = r() > 0.55;
        if (!on) continue;
        const col = ['#ffd23f', '#35d4f0', '#ff6fb5'][Math.floor(r() * 3)];
        ctx.globalAlpha = 0.55 + 0.35 * Math.sin(t * 0.8 + cx + cy * 2 + bi);
        ctx.fillStyle = col;
        ctx.fillRect(x + 12 + cx * 20, top + 16 + cy * 26, 10, 13);
        ctx.globalAlpha = 1;
      }
    }
    // neon sign on some buildings
    if (bi === 2 || bi === 4 || bi === 6) {
      const sc = ['#ff6fb5', '#35d4f0', '#ffd23f'][bi % 3];
      const sx = x + bw / 2;
      const sy = top + 40;
      glow(ctx, sx, sy, 52, sc, 0.4 + 0.15 * Math.sin(t * 3 + bi));
      ctx.strokeStyle = sc;
      ctx.lineWidth = 3;
      rr(ctx, sx - 26, sy - 16, 52, 32, 6);
      ctx.stroke();
      ctx.fillStyle = sc;
      ctx.font = '800 15px Anton, Impact, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(bi === 2 ? 'BAR' : bi === 4 ? '24H' : 'PIER', sx, sy + 1);
    }
    x += bw;
    bi++;
  }
  // wet street reflections
  const g = ctx.createLinearGradient(0, h * 0.84, 0, h);
  g.addColorStop(0, 'rgba(255,111,181,0.22)');
  g.addColorStop(0.5, 'rgba(53,212,240,0.10)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, h * 0.84, w, h * 0.16);
  // street lamp
  const lx = w * 0.2;
  ctx.fillStyle = '#6b6aa0';
  ctx.fillRect(lx - 4, 170, 8, h * 0.84 - 170);
  ctx.fillRect(lx - 4, 170, 46, 7);
  rr(ctx, lx + 24, 174, 28, 14, 7);
  ctx.fillStyle = '#ffe9a8';
  ctx.fill();
  glow(ctx, lx + 38, 196, 130, '#ffd23f', 0.35);
  // rain
  ctx.strokeStyle = 'rgba(160,200,255,0.28)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  for (const d of RAIN) {
    const px = (((d.x * w + d.y * 40) % w) + w) % w;
    const py = ((d.y * (h + 60) + t * d.s) % (h + 60)) - 30;
    ctx.moveTo(px, py);
    ctx.lineTo(px - 5, py + d.l);
  }
  ctx.stroke();
  sign(ctx, w - 54, 46, 'PIER 9', '#35d4f0', 30, 'right');
}

function bgMuseum(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  vGradient(ctx, w, h, [
    [0, '#15263f'],
    [0.84, '#0f1b30'],
    [0.84, '#0a1322'],
    [1, '#070e1a'],
  ]);
  // columns
  for (const fx of [0.05, 0.27, 0.73, 0.95]) {
    const x = fx * w;
    ctx.fillStyle = '#3f5878';
    ctx.fillRect(x - 26, 0, 52, h * 0.84);
    ctx.fillStyle = '#4e6a8e';
    ctx.fillRect(x - 34, 0, 68, 26);
    ctx.fillRect(x - 34, h * 0.84 - 26, 68, 26);
    ctx.strokeStyle = '#2a3e58';
    ctx.lineWidth = 3;
    for (let k = -1; k <= 1; k++) {
      ctx.beginPath();
      ctx.moveTo(x + k * 14, 28);
      ctx.lineTo(x + k * 14, h * 0.84 - 28);
      ctx.stroke();
    }
  }
  // spotlight from above
  ctx.save();
  ctx.globalAlpha = 0.2;
  const sg = ctx.createLinearGradient(w / 2, 0, w / 2, h * 0.84);
  sg.addColorStop(0, '#9be8ff');
  sg.addColorStop(1, 'rgba(155,232,255,0)');
  ctx.fillStyle = sg;
  ctx.beginPath();
  ctx.moveTo(w / 2 - 30, -10);
  ctx.lineTo(w / 2 + 30, -10);
  ctx.lineTo(w / 2 + 190, h * 0.84);
  ctx.lineTo(w / 2 - 190, h * 0.84);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  // pedestal
  rr(ctx, w / 2 - 82, 300, 164, 156, 10);
  ctx.fillStyle = '#c9d4e8';
  ctx.fill();
  rr(ctx, w / 2 - 94, 288, 188, 22, 8);
  ctx.fillStyle = '#e6edf9';
  ctx.fill();
  ctx.fillStyle = '#8496b5';
  ctx.fillRect(w / 2 - 82, 380, 164, 10);
  // glass dome + diamond
  const dy = 256 + Math.sin(t * 2) * 4;
  glow(ctx, w / 2, 274, 110, '#35d4f0', 0.4 + 0.1 * Math.sin(t * 2.4));
  ctx.font = '64px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('💎', w / 2, dy);
  ctx.strokeStyle = 'rgba(155,232,255,0.55)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(w / 2, 296, 78, Math.PI, TAU);
  ctx.stroke();
  // floor checker
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 2; j++) {
      ctx.fillStyle = (i + j) % 2 ? '#1c2c47' : '#16243b';
      ctx.fillRect(i * 80, h * 0.84 + j * 36, 80, 36);
    }
  }
  sign(ctx, 40, 44, 'NATURAL HISTORY MUSEUM', '#ffd23f', 20);
}

function drawBackground(ctx: CanvasRenderingContext2D, w: number, h: number, theme: string, t: number) {
  switch (theme) {
    case 'space':
      return bgSpace(ctx, w, h, t);
    case 'studio':
      return bgStudio(ctx, w, h, t);
    case 'dungeon':
      return bgDungeon(ctx, w, h, t);
    case 'apartment':
      return bgApartment(ctx, w, h, t);
    case 'suburb':
      return bgSuburb(ctx, w, h, t);
    case 'citynight':
      return bgCityNight(ctx, w, h, t);
    case 'museum':
      return bgMuseum(ctx, w, h, t);
    default:
      vGradient(ctx, w, h, [
        [0, '#150c3d'],
        [1, '#4a1a72'],
      ]);
      drawStars(ctx, w, h, t, 0.8);
  }
}

// ------------------------------------------------------------- characters

function positions(n: number): number[] {
  if (n <= 1) return [0.5];
  if (n === 2) return [0.3, 0.7];
  if (n === 3) return [0.2, 0.5, 0.8];
  if (n === 4) return [0.14, 0.38, 0.62, 0.86];
  return Array.from({ length: n }, (_, i) => 0.08 + (i * 0.84) / (n - 1));
}

const EMOJI_FONT = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji","Twemoji Mozilla",sans-serif';

/**
 * Draw one frame of a clip scene into the canvas (logical size 960x540).
 * `activeIds` are the characters speaking right now.
 */
export function drawScene(ctx: CanvasRenderingContext2D, clip: Clip, time: number, activeIds: string[]) {
  const w = STAGE_W;
  const h = STAGE_H;
  ctx.save();
  ctx.clearRect(0, 0, w, h);
  drawBackground(ctx, w, h, clip.theme || 'studio', time);

  const chars = clip.characters;
  const xs = positions(chars.length);
  const floorY = h * 0.84;

  chars.forEach((char, i) => {
    const x = xs[i] * w;
    const active = activeIds.includes(char.id);
    const bob = Math.sin(time * 1.9 + i * 1.7) * 5;
    const jump = active ? Math.abs(Math.sin(time * 7 + i)) * 20 : 0;
    const y = 322 + bob - jump;
    const size = chars.length > 3 ? 118 : 138;

    // colored floor spotlight
    glow(ctx, x, floorY - 10, 150, char.color, active ? 0.4 : 0.2);
    ellipse(ctx, x, floorY - 4, 74, 15, 'rgba(0,0,0,0.35)');
    ellipse(ctx, x, floorY - 6, 62, 12, active ? char.color : 'rgba(255,255,255,0.14)');
    ctx.globalAlpha = 0.35;
    ellipse(ctx, x, floorY - 6, 96, 20, char.color);
    ctx.globalAlpha = 1;

    if (active) glow(ctx, x, y, 120, char.color, 0.35);

    // character emoji
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(active ? Math.sin(time * 9 + i) * 0.05 : Math.sin(time * 1.3 + i) * 0.02);
    ctx.font = `${size}px ${EMOJI_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#000000';
    ctx.globalAlpha = 0.3;
    ctx.fillText(char.emoji, 4, 8);
    ctx.globalAlpha = 1;
    ctx.fillText(char.emoji, 0, 0);
    ctx.restore();

    // name pill
    ctx.font = '800 17px Inter, "Segoe UI", system-ui, sans-serif';
    const label = char.name.toUpperCase();
    const tw = ctx.measureText(label).width;
    const pw = tw + 30;
    rr(ctx, x - pw / 2, floorY + 18, pw, 30, 15);
    ctx.fillStyle = char.color;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.25)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#160f2e';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, floorY + 34);

    // speech bubble with bouncing dots
    if (active) {
      const bw = 92;
      const bh = 50;
      const bx = x - bw / 2;
      const by = y - size * 0.5 - 72;
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.35)';
      ctx.shadowBlur = 14;
      ctx.shadowOffsetY = 5;
      rr(ctx, bx, by, bw, bh, 20);
      ctx.fillStyle = '#fffaf0';
      ctx.fill();
      ctx.restore();
      ctx.beginPath();
      ctx.moveTo(x - 10, by + bh - 2);
      ctx.lineTo(x, by + bh + 14);
      ctx.lineTo(x + 10, by + bh - 2);
      ctx.closePath();
      ctx.fillStyle = '#fffaf0';
      ctx.fill();
      for (let k = 0; k < 3; k++) {
        const a = 0.32 + 0.68 * Math.max(0, Math.sin(time * 9 - k * 0.95));
        ctx.globalAlpha = a;
        ellipse(ctx, x - 22 + k * 22, by + bh / 2, 7, 7, '#1a1238');
      }
      ctx.globalAlpha = 1;
    }
  });

  // vignette
  const vg = ctx.createRadialGradient(w / 2, h / 2, h * 0.35, w / 2, h / 2, h * 0.95);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(5,2,20,0.45)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}
