// Pure helpers for tools/pack-clip.mjs. No network or file I/O here, so these are easy to test.
import { deflateRawSync } from 'node:zlib';

export const LIMITS = {
  maxDuration: 150,
  maxLines: 40,
  maxCharacters: 8,
  maxTitle: 60,
  maxTagline: 90,
  maxName: 24,
  maxLineText: 180,
  maxBytes: 120 * 1024 * 1024,
};

/** Same palette the Clip Maker offers. */
export const PALETTE = ['#ffd23f', '#ff6fb5', '#35d4f0', '#4ade80', '#c084fc', '#fb923c', '#f87171', '#60a5fa'];

export const DEFAULT_TARGET = 90;

export function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

export function round2(n) {
  return Math.round(n * 100) / 100;
}

export function round3(n) {
  return Math.round(n * 1000) / 1000;
}

/** File-name friendly, ASCII slug. */
export function slugify(raw, fallback = 'clip') {
  const base = String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return base || fallback;
}

/** "my_funny-clip.mp4" -> "My Funny Clip" */
export function titleFromFilename(file) {
  const base = String(file || '')
    .split(/[\\/]/)
    .pop()
    .replace(/\.[^.]+$/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) return 'Packed Clip';
  return base
    .replace(/\b\p{L}/gu, (c) => c.toUpperCase())
    .slice(0, LIMITS.maxTitle)
    .trim();
}

/** Normalise words from Deepgram (or plain test words) into {text,start,end,speaker}. */
export function normalizeWords(rawWords) {
  const out = [];
  if (!Array.isArray(rawWords)) return out;
  for (const [i, w] of rawWords.entries()) {
    if (!w) continue;
    const text = String(w.punctuated_word ?? w.word ?? w.text ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    const start = Number(w.start);
    const end = Number(w.end);
    if (!text || !Number.isFinite(start) || !Number.isFinite(end)) continue;
    const sp = Number(w.speaker);
    out.push({
      text,
      start: Math.max(0, start),
      end: Math.max(start, end),
      speaker: Number.isFinite(sp) ? sp : 0,
      order: i,
    });
  }
  out.sort((a, b) => a.start - b.start || a.order - b.order);
  return out;
}

/** Pull speech words (with speakers) out of a Deepgram /listen response. */
export function wordsFromDeepgram(data) {
  const alt = data?.results?.channels?.[0]?.alternatives?.[0];
  let words = normalizeWords(alt?.words);
  if (words.length) return words;

  // Fallback: utterances (some responses may omit channel words).
  const utts = Array.isArray(data?.results?.utterances) ? data.results.utterances : [];
  for (const u of utts) {
    const uWords = normalizeWords(u?.words);
    if (uWords.length) {
      words.push(...uWords.map((w) => ({ ...w, order: words.length })));
      continue;
    }
    const start = Number(u?.start);
    const end = Number(u?.end);
    const text = String(u?.transcript ?? u?.text ?? '').trim();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || !text) continue;
    const parts = text.split(/\s+/).filter(Boolean);
    const step = (end - start) / parts.length;
    const speaker = Number.isFinite(Number(u?.speaker)) ? Number(u.speaker) : 0;
    parts.forEach((p, idx) => {
      words.push({ text: p, start: start + idx * step, end: start + (idx + 1) * step, speaker, order: words.length });
    });
  }
  words.sort((a, b) => a.start - b.start || a.order - b.order);
  return words;
}

/** Pull words with speaker labels out of WhisperX JSON (local speech-to-text). */
export function wordsFromWhisperX(data) {
  const speakerMap = new Map();
  const speakerId = (raw) => {
    const key = raw === undefined || raw === null ? '' : String(raw);
    if (!speakerMap.has(key)) speakerMap.set(key, speakerMap.size);
    return speakerMap.get(key);
  };
  const words = [];
  const push = (w, fallbackSpeaker) => {
    const text = String(w?.word ?? w?.text ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    const start = Number(w?.start);
    const end = Number(w?.end);
    if (!text || !Number.isFinite(start) || !Number.isFinite(end)) return;
    const label = w?.speaker ?? fallbackSpeaker;
    words.push({
      text,
      start: Math.max(0, start),
      end: Math.max(start, end),
      speaker: speakerId(label),
      order: words.length,
    });
  };
  const segs = Array.isArray(data?.segments) ? data.segments : [];
  for (const seg of segs) {
    if (Array.isArray(seg?.words) && seg.words.length) {
      for (const w of seg.words) push(w, seg?.speaker);
    } else {
      push({ word: seg?.text, start: seg?.start, end: seg?.end }, seg?.speaker);
    }
  }
  if (!words.length && Array.isArray(data?.word_segments)) {
    for (const w of data.word_segments) push(w, w?.speaker);
  }
  words.sort((a, b) => a.start - b.start || a.order - b.order);
  return words.map(({ text, start, end, speaker }) => ({ text, start, end, speaker }));
}

/** Join word tokens and fix spaces before punctuation ("Hello ," -> "Hello,"). */
export function joinTokens(words) {
  return words
    .map((w) => (typeof w === 'string' ? w : w.text))
    .join(' ')
    .replace(/\s+([,.!?;:%)}\]]+)/g, '$1')
    .replace(/([(\[{])\s+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Group words into natural lines: a new line starts on a speaker change, a pause,
 * the end of a sentence, or when the line gets too long for a dubbing cue.
 */
export function linesFromWords(rawWords, opts = {}) {
  const maxLineDuration = opts.maxLineDuration ?? 8;
  const maxWords = opts.maxWords ?? 14;
  const maxChars = opts.maxChars ?? 160;
  const pauseSplit = opts.pauseSplit ?? 0.55;
  const words = normalizeWords(rawWords);
  const lines = [];
  let cur = null;

  const close = () => {
    if (!cur) return;
    const text = joinTokens(cur.words);
    if (/[\p{L}\p{N}]/u.test(text)) {
      lines.push({ speaker: cur.speaker, start: cur.start, end: cur.end, text });
    }
    cur = null;
  };

  for (const w of words) {
    if (!cur) {
      cur = { speaker: w.speaker, start: w.start, end: w.end, words: [w] };
      continue;
    }
    const gap = w.start - cur.end;
    const last = cur.words[cur.words.length - 1].text;
    const sentenceEnd = /[.!?…]["'”’)\]]*$/.test(last);
    const nextText = joinTokens([...cur.words, w]);
    const tooLong =
      w.end - cur.start > maxLineDuration || cur.words.length >= maxWords || nextText.length > maxChars;
    if (w.speaker !== cur.speaker || gap > pauseSplit || (sentenceEnd && cur.words.length >= 3 && gap > 0.12) || tooLong) {
      close();
      cur = { speaker: w.speaker, start: w.start, end: w.end, words: [w] };
    } else {
      cur.words.push(w);
      cur.end = Math.max(cur.end, w.end);
    }
  }
  close();
  return lines;
}

/**
 * Shift lines to the chosen cut window, pad them a little, and make sure two lines
 * never overlap (the gap lets the background sound play between lines).
 */
export function toTimedLines(lines, cutStart, cutEnd, opts = {}) {
  const minDur = opts.minDuration ?? 0.35;
  const padStart = opts.padStart ?? 0.08;
  const padEnd = opts.padEnd ?? 0.12;
  const gap = opts.gap ?? 0.04;
  const duration = cutEnd - cutStart;
  if (!(duration > 0)) return [];
  const out = [];

  for (const l of lines) {
    if (!l || !Number.isFinite(l.start) || !Number.isFinite(l.end)) continue;
    if (l.end <= cutStart || l.start >= cutEnd) continue;
    let s = clamp(l.start - cutStart - padStart, 0, Math.max(0, duration - 0.3));
    let e = clamp(l.end - cutStart + padEnd, 0, duration);
    if (e - s < minDur) {
      e = Math.min(duration, s + minDur);
      if (e - s < minDur) s = Math.max(0, e - minDur);
    }
    if (e - s < 0.25) continue;
    const text = String(l.text || '').trim().slice(0, LIMITS.maxLineText);
    if (!text) continue;
    out.push({
      speaker: Number.isFinite(l.speaker) ? l.speaker : 0,
      text,
      start: round2(s),
      end: round2(e),
    });
  }
  out.sort((a, b) => a.start - b.start || a.end - b.end);

  for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1];
    const cur = out[i];
    if (cur.start >= prev.end + gap) continue;
    const newPrevEnd = round2(cur.start - gap);
    if (newPrevEnd - prev.start >= 0.3) {
      prev.end = newPrevEnd;
    } else {
      cur.start = round2(Math.min(duration - 0.3, prev.end + gap));
      if (cur.end - cur.start < 0.3) cur.end = round2(Math.min(duration, cur.start + 0.3));
    }
  }
  return out.filter((l) => l.end > l.start + 0.05 && l.start < duration);
}

function joinText(a, b) {
  return `${a} ${b}`.replace(/\s+/g, ' ').trim();
}

/** Merge the closest same-speaker neighbours until the line count fits the game limit. */
export function limitLines(rawLines, max = LIMITS.maxLines) {
  let lines = rawLines.map((l) => ({ ...l }));
  while (lines.length > max) {
    let best = 0;
    let bestScore = Infinity;
    for (let i = 0; i < lines.length - 1; i++) {
      const a = lines[i];
      const b = lines[i + 1];
      const same = a.speaker === b.speaker;
      const text = joinText(a.text, b.text);
      const tooLong = text.length > LIMITS.maxLineText;
      const score = (same ? 0 : 1000) + (tooLong ? 500 : 0) + (b.end - a.end);
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    const a = lines[best];
    const b = lines[best + 1];
    const merged = {
      speaker: a.speaker,
      start: a.start,
      end: Math.max(a.end, b.end),
      text: joinText(a.text, b.text).slice(0, LIMITS.maxLineText).trim(),
    };
    lines = [...lines.slice(0, best), merged, ...lines.slice(best + 2)];
  }
  return lines;
}

/**
 * Keep at most `max` speakers (the ones with the most speaking time) and renumber
 * them 1..K in order of first appearance. Lines from dropped speakers are merged
 * into the nearest kept speaker so the dialogue stays local.
 */
export function limitSpeakers(lines, max = LIMITS.maxCharacters) {
  const totals = new Map();
  for (const l of lines) {
    totals.set(l.speaker, (totals.get(l.speaker) || 0) + Math.max(0.1, l.end - l.start));
  }
  let kept = [...totals.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, max)
    .map(([s]) => s);
  const first = new Map();
  lines.forEach((l, i) => {
    if (kept.includes(l.speaker) && !first.has(l.speaker)) first.set(l.speaker, i);
  });
  kept.sort((a, b) => first.get(a) - first.get(b));
  const map = new Map(kept.map((s, i) => [s, i + 1]));
  if (map.size === 0) return lines.map((l) => ({ ...l, speaker: 1 }));

  return lines.map((l, i) => {
    let s = map.get(l.speaker);
    if (s === undefined) {
      for (let d = 1; d < lines.length && s === undefined; d++) {
        for (const j of [i - d, i + d]) {
          const near = lines[j];
          if (near && map.has(near.speaker)) {
            s = map.get(near.speaker);
            break;
          }
        }
      }
      s = s ?? 1;
    }
    return { ...l, speaker: s };
  });
}

/** Renumber speakers 1..K in order of first appearance (no speaker is dropped). */
export function renumberSpeakers(lines) {
  const map = new Map();
  const out = lines.map((l) => {
    if (!map.has(l.speaker)) map.set(l.speaker, map.size + 1);
    return { ...l, speaker: map.get(l.speaker) };
  });
  return { lines: out, speakerCount: map.size };
}

/**
 * No-LLM cut choice: slide a window of about `target` seconds over the lines and
 * keep the window with the most speech. Used when the video is too long (> 2:30)
 * or the user passed --cut without an LLM key.
 */
export function chooseCutFallback(lines, sourceDuration, target = DEFAULT_TARGET, maxDuration = LIMITS.maxDuration) {
  const lead = 0.35;
  const tail = 0.5;
  const span = clamp(target, 5, maxDuration);
  if (!lines.length) return { start: 0, end: Math.min(sourceDuration, Math.max(1, span)) };

  let best = { i: 0, j: 0, score: -Infinity };
  for (let i = 0; i < lines.length; i++) {
    const winStart = Math.max(0, lines[i].start - lead);
    let j = i;
    let score = 0;
    while (j < lines.length) {
      const candEnd = lines[j].end + tail;
      if (j > i && (candEnd - winStart > span || lines[j].start >= winStart + span)) break;
      score += lines[j].text.length + 4;
      j++;
    }
    if (score > best.score) best = { i, j: j - 1, score };
  }

  const start = Math.max(0, lines[best.i].start - lead);
  let end = Math.min(sourceDuration, lines[best.j].end + tail);
  end = Math.min(end, start + span);
  if (end - start < Math.min(1, sourceDuration)) end = Math.min(sourceDuration, start + Math.min(1, sourceDuration));
  return { start: round3(start), end: round3(end) };
}

/** Validate an AI-chosen (start_index, end_index) window against the game limits. */
export function cutFromIndices(lines, startIndex, endIndex, sourceDuration, maxDuration = LIMITS.maxDuration) {
  const i = Number(startIndex);
  const j = Number(endIndex);
  if (!Number.isInteger(i) || !Number.isInteger(j) || i < 0 || j < i || j >= lines.length) return null;
  const lead = 0.35;
  const tail = 0.5;
  const start = Math.max(0, lines[i].start - lead);
  const end = Math.min(sourceDuration, lines[j].end + tail);
  if (end - start < 1) return null;
  if (lines[j].end - lines[i].start + lead + tail > maxDuration + 0.01) return null;
  return { start: round3(start), end: round3(end) };
}

// ------------------------------------------------------------------ ZIP writer

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Build a small ZIP archive (deflate) from [{name, data}]. Root entries only. */
export function createZip(files) {
  const now = new Date();
  const time = ((now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2)) & 0xffff;
  const date = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
  const parts = [];
  const central = [];
  let offset = 0;

  for (const f of files) {
    const name = Buffer.from(String(f.name), 'utf8');
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data);
    const comp = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);

    offset += local.length + name.length + comp.length;
  }

  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...parts, ...central, eocd]);
}
