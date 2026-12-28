import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MAX_CUSTOM_CLIPS = 500;
const MAX_LINES = 40;
const MAX_CHARACTERS = 8;

/**
 * Persistent store for the clip library: built-in clips come from
 * shared/clips.json, custom clips live in <DATA_DIR>/clips.json with
 * uploaded videos under <DATA_DIR>/uploads.
 */
export function createClipStore(dataDir) {
  const uploadsDir = path.join(dataDir, 'uploads');
  const clipsFile = path.join(dataDir, 'clips.json');
  fs.mkdirSync(uploadsDir, { recursive: true });

  const builtin = JSON.parse(
    fs.readFileSync(path.join(import.meta.dirname, '..', 'shared', 'clips.json'), 'utf8'),
  ).map((c) => ({ ...c, builtin: true }));

  let custom = [];
  try {
    custom = JSON.parse(fs.readFileSync(clipsFile, 'utf8'));
    if (!Array.isArray(custom)) custom = [];
  } catch {
    custom = [];
  }

  function persist() {
    const tmp = `${clipsFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(custom, null, 2));
    fs.renameSync(tmp, clipsFile);
  }

  function findCustom(id) {
    return custom.find((c) => c.id === id) || null;
  }

  function resolveClipRef(ref) {
    if (!ref || typeof ref !== 'object') return null;
    if (ref.builtin === true || ref.kind === 'builtin') {
      const id = String(ref.id || '');
      return builtin.find((c) => c.id === id) || null;
    }
    if (typeof ref.customId === 'string') {
      return findCustom(ref.customId);
    }
    if (ref.id) {
      return builtin.find((c) => c.id === ref.id) || findCustom(String(ref.id)) || null;
    }
    return null;
  }

  function list() {
    return { builtin, custom };
  }

  function addCustomClip(input, ownerToken) {
    if (custom.length >= MAX_CUSTOM_CLIPS) {
      return { error: 'The community clip library is full. Try again later.' };
    }
    const title = String(input?.title || '').trim().slice(0, 60);
    if (title.length < 1) return { error: 'Give your clip a title.' };

    const videoUrl = String(input?.videoUrl || '');
    if (!/^\/uploads\/[a-f0-9]{24}\.(mp4|webm|m4v)$/i.test(videoUrl)) {
      return { error: 'Upload a video (MP4 or WebM) first.' };
    }
    const filePath = path.join(uploadsDir, path.basename(videoUrl));
    if (!fs.existsSync(filePath)) return { error: 'The uploaded video was not found. Upload it again.' };

    const duration = Number(input?.duration);
    if (!Number.isFinite(duration) || duration < 1 || duration > 150) {
      return { error: 'Clip video must be between 1 second and 2 minutes 30 seconds.' };
    }

    if (!Array.isArray(input?.characters) || input.characters.length < 1 || input.characters.length > MAX_CHARACTERS) {
      return { error: `Add between 1 and ${MAX_CHARACTERS} characters.` };
    }
    const characters = [];
    const seenChars = new Set();
    for (const [i, raw] of input.characters.entries()) {
      const id = `c${i + 1}`;
      if (seenChars.has(id)) continue;
      seenChars.add(id);
      const name = String(raw?.name || '').trim().slice(0, 24) || `Character ${i + 1}`;
      const emoji = sanitizeEmoji(raw?.emoji) || '🙂';
      const color = /^#[0-9a-f]{6}$/i.test(raw?.color || '') ? raw.color : '#ffd23f';
      const pitch = Number.isFinite(Number(raw?.pitch)) ? Math.min(2, Math.max(0.5, Number(raw.pitch))) : 1;
      characters.push({ id, name, emoji, color, pitch });
    }
    const charIds = new Set(characters.map((c) => c.id));

    if (!Array.isArray(input?.lines) || input.lines.length < 1 || input.lines.length > MAX_LINES) {
      return { error: `Add between 1 and ${MAX_LINES} lines.` };
    }
    const lines = [];
    for (const raw of input.lines) {
      const characterId = charIds.has(raw?.characterId) ? raw.characterId : characters[0].id;
      const text = String(raw?.text || '').trim().slice(0, 180);
      let start = Number(raw?.start);
      let end = Number(raw?.end);
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      start = Math.max(0, Math.min(duration - 0.3, start));
      end = Math.max(start + 0.3, Math.min(duration, end));
      if (text.length < 1) continue;
      lines.push({ characterId, text, start: round2(start), end: round2(end) });
    }
    if (lines.length < 1) return { error: 'Add at least one line with text and timing.' };
    lines.sort((a, b) => a.start - b.start);

    const clip = {
      id: `custom_${crypto.randomBytes(6).toString('hex')}`,
      builtin: false,
      title,
      tagline: String(input?.tagline || '').trim().slice(0, 90) || 'A community clip',
      emoji: sanitizeEmoji(input?.emoji) || '🎬',
      videoUrl,
      duration: round2(duration),
      characters,
      lines,
      createdAt: Date.now(),
      ownerToken,
    };
    custom.push(clip);
    persist();
    return { clip };
  }

  function deleteCustomClip(id, ownerToken) {
    const idx = custom.findIndex((c) => c.id === id);
    if (idx === -1) return { error: 'Clip not found.' };
    if (custom[idx].ownerToken !== ownerToken) return { error: 'Only the creator can delete this clip.' };
    const [clip] = custom.splice(idx, 1);
    persist();
    try {
      const p = path.join(uploadsDir, path.basename(clip.videoUrl || ''));
      if (clip.videoUrl && fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      /* the record is gone even if file cleanup fails */
    }
    return { ok: true };
  }

  function publicCustomClip(clip) {
    // Never expose the owner's token.
    const { ownerToken, ...rest } = clip;
    return rest;
  }

  return { uploadsDir, builtin, list, findCustom, resolveClipRef, addCustomClip, deleteCustomClip, publicCustomClip };
}

function sanitizeEmoji(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const chars = [...trimmed];
  return chars.slice(0, 4).join('');
}

function round2(n) {
  return Math.round(n * 100) / 100;
}
