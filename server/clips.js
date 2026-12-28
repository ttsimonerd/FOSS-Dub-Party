import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MAX_CUSTOM_CLIPS = 500;
const MAX_LINES = 40;
const MAX_CHARACTERS = 8;
const MAX_NAME_LEN = 16;
const VIDEO_EXT = /\.(mp4|webm|m4v)$/i;

/**
 * Clip library store.
 *
 * Folder clips: every video (mp4 / webm / m4v) inside CLIPS_DIR is picked up
 * automatically. Its script (title, characters, lines) lives next to it in a
 * JSON sidecar with the same base name, for example "my-scene.mp4" +
 * "my-scene.json". Sidecars are created/edited with the Clip Maker.
 *
 * Community clips: uploaded videos in <DATA_DIR>/uploads plus metadata in
 * <DATA_DIR>/clips.json.
 */
export function createClipStore(dataDir, { clipsDir } = {}) {
  const uploadsDir = path.join(dataDir, 'uploads');
  const clipsFile = path.join(dataDir, 'clips.json');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const folderDir = path.resolve(clipsDir || process.env.CLIPS_DIR || path.join(import.meta.dirname, '..', 'clips'));
  fs.mkdirSync(folderDir, { recursive: true });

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

  // ------------------------------------------------------------ folder clips

  function scanFolder() {
    let entries = [];
    try {
      entries = fs.readdirSync(folderDir);
    } catch {
      entries = [];
    }
    const filenames = entries.filter((f) => VIDEO_EXT.test(f) && !f.startsWith('.')).sort((a, b) => a.localeCompare(b));
    const builtin = [];
    const files = [];
    for (const filename of filenames) {
      const base = filename.replace(VIDEO_EXT, '');
      const sidecarName = `${base}.json`;
      let raw = null;
      try {
        raw = JSON.parse(fs.readFileSync(path.join(folderDir, sidecarName), 'utf8'));
      } catch {
        raw = null;
      }
      const videoUrl = `/clips/${encodeURIComponent(filename)}`;
      const file = { filename, name: base, videoUrl, title: base, hasScript: false, script: null };
      if (raw && typeof raw === 'object') {
        const duration = Number(raw.duration);
        const norm = normalizeClipInput(raw, { videoUrl, duration, id: safeId(base), builtin: true });
        if (!norm.error && duration >= 1 && duration <= 150) {
          builtin.push(norm.clip);
          file.hasScript = true;
          file.title = norm.clip.title;
          file.script = {
            title: norm.clip.title,
            emoji: norm.clip.emoji,
            tagline: norm.clip.tagline || '',
            duration: norm.clip.duration,
            characters: norm.clip.characters.map(({ id, name, emoji, color }) => ({ id, name, emoji, color })),
            lines: norm.clip.lines.map(({ characterId, text, start, end }) => ({ characterId, text, start, end })),
          };
        }
      }
      files.push(file);
    }
    return { builtin, files };
  }

  function findFolderFile(filename) {
    const clean = String(filename || '');
    if (!clean || clean !== path.basename(clean) || !VIDEO_EXT.test(clean) || clean.startsWith('.')) return null;
    const full = path.join(folderDir, clean);
    if (!fs.existsSync(full)) return null;
    return { filename: clean, base: clean.replace(VIDEO_EXT, ''), full };
  }

  /** Save the script for a video in the clips folder (writes <video>.json next to it). */
  function saveFolderScript(filename, input) {
    const file = findFolderFile(filename);
    if (!file) return { error: 'That video is not in the clips folder anymore.' };
    const duration = Number(input?.duration);
    if (!Number.isFinite(duration) || duration < 1 || duration > 150) {
      return { error: 'Clip length must be between 1 second and 2 minutes 30 seconds.' };
    }
    const result = normalizeClipInput(input, { videoUrl: `/clips/${encodeURIComponent(file.filename)}`, duration, id: safeId(file.base), builtin: true });
    if (result.error) return result;
    const clip = result.clip;
    const sidecar = {
      title: clip.title,
      emoji: clip.emoji,
      tagline: clip.tagline || '',
      duration: clip.duration,
      characters: clip.characters.map(({ id, name, emoji, color }) => ({ id, name, emoji, color })),
      lines: clip.lines,
    };
    const target = path.join(folderDir, `${file.base}.json`);
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(sidecar, null, 2)}\n`);
    fs.renameSync(tmp, target);
    return { clip };
  }

  // -------------------------------------------------------- community clips

  function findCustom(id) {
    return custom.find((c) => c.id === id) || null;
  }

  function resolveClipRef(ref) {
    if (!ref || typeof ref !== 'object') return null;
    if (ref.builtin === true || ref.kind === 'builtin') {
      const id = String(ref.id || '');
      return scanFolder().builtin.find((c) => c.id === id) || null;
    }
    if (typeof ref.customId === 'string') {
      return findCustom(ref.customId);
    }
    if (ref.id) {
      return scanFolder().builtin.find((c) => c.id === ref.id) || findCustom(String(ref.id)) || null;
    }
    return null;
  }

  function list() {
    const { builtin } = scanFolder();
    return { builtin, custom };
  }

  function listLibraryFiles() {
    return scanFolder().files;
  }

  function addCustomClip(input, ownerToken) {
    if (custom.length >= MAX_CUSTOM_CLIPS) {
      return { error: 'The community clip library is full. Try again later.' };
    }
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
    const result = normalizeClipInput(input, {
      videoUrl,
      duration,
      id: `custom_${crypto.randomBytes(6).toString('hex')}`,
      builtin: false,
    });
    if (result.error) return result;
    const clip = { ...result.clip, createdAt: Date.now(), ownerToken };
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

  function publicClip(clip) {
    if (!clip) return null;
    if (clip.builtin) return { ...clip, builtin: true };
    return publicCustomClip(clip);
  }

  return {
    uploadsDir,
    folderDir,
    get builtin() {
      return scanFolder().builtin;
    },
    list,
    listLibraryFiles,
    saveFolderScript,
    findCustom,
    resolveClipRef,
    addCustomClip,
    deleteCustomClip,
    publicClip,
    publicCustomClip,
    refresh() {
      try {
        const fresh = JSON.parse(fs.readFileSync(clipsFile, 'utf8'));
        if (Array.isArray(fresh)) custom = fresh;
      } catch {
        /* keep the current list */
      }
    },
  };
}

/** Validate and normalise a clip or script payload. Character ids are c1..cN unless valid ids are supplied. */
function normalizeClipInput(input, { videoUrl, duration, id, builtin }) {
  const title = String(input?.title || '').trim().slice(0, 60);
  if (title.length < 1) return { error: 'Give your clip a title.' };

  if (!Array.isArray(input?.characters) || input.characters.length < 1 || input.characters.length > MAX_CHARACTERS) {
    return { error: `Add between 1 and ${MAX_CHARACTERS} characters.` };
  }
  const seenIds = new Set();
  const characters = [];
  for (const [i, raw] of input.characters.entries()) {
    const supplied = safeId(String(raw?.id || '').slice(0, 24));
    const charId = supplied && !seenIds.has(supplied) ? supplied : `c${i + 1}`;
    seenIds.add(charId);
    characters.push({
      id: charId,
      name: String(raw?.name || '').trim().slice(0, 24) || `Character ${i + 1}`,
      emoji: sanitizeEmoji(raw?.emoji) || '🙂',
      color: /^#[0-9a-f]{6}$/i.test(raw?.color || '') ? raw.color : '#ffd23f',
    });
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

  return {
    clip: {
      id,
      builtin,
      title,
      tagline: String(input?.tagline || '').trim().slice(0, 90) || (builtin ? '' : 'A community clip'),
      emoji: sanitizeEmoji(input?.emoji) || '🎬',
      videoUrl,
      duration: round2(duration),
      characters,
      lines,
    },
  };
}

function safeId(raw) {
  const clean = String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
  return clean.length ? clean : '';
}

function sanitizeEmoji(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return [...trimmed].slice(0, 4).join('');
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

export { MAX_NAME_LEN };
