import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import type { Clip } from '../types';
import { toast } from '../lib/toast';
import { getOwnerToken, cls, formatTime, plural } from '../lib/util';
import { EmojiPicker } from '../components/Bits';

type Props = { navigate: (to: string) => void; profile: { name: string } };

type DraftChar = { key: string; name: string; emoji: string; color: string };
type FolderVideo = {
  filename: string;
  name: string;
  videoUrl: string;
  title: string;
  hasScript: boolean;
  backing?: string | null;
  script: {
    title: string;
    emoji: string;
    tagline: string;
    duration: number;
    characters: Array<{ id: string; name: string; emoji: string; color: string }>;
    lines: Array<{ characterId: string; text: string; start: number; end: number }>;
  } | null;
};
type DraftLine = { key: string; charKey: string; text: string; start: number; end: number };
type Segment = { start: number; end: number };

const COLORS = ['#ffd23f', '#ff6fb5', '#35d4f0', '#4ade80', '#c084fc', '#fb923c', '#f87171', '#60a5fa'];
const MAX_DURATION = 150; // 2:30 like a good party clip
const MAX_FILE_BYTES = 120 * 1024 * 1024;

let keySeq = 0;
const nextKey = () => `k${++keySeq}`;
const round5 = (n: number) => Math.round(n * 20) / 20;

function readVideoMeta(url: string): Promise<{ duration: number }> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    let settled = false;
    const fail = () => {
      if (settled) return;
      settled = true;
      reject(new Error('Could not read that video. Try MP4 (H.264) or WebM.'));
    };
    const succeed = () => {
      if (settled) return;
      if (Number.isFinite(v.duration) && v.duration > 0) {
        settled = true;
        resolve({ duration: v.duration });
      } else {
        fail();
      }
    };
    v.onloadedmetadata = () => {
      if (v.duration === Infinity) {
        // Some WebM files (e.g. browser recordings) do not store a duration header.
        // Seeking far ahead forces the browser to compute it.
        v.ontimeupdate = () => {
          v.ontimeupdate = null;
          succeed();
        };
        v.currentTime = 1e7;
      } else {
        succeed();
      }
    };
    v.onerror = fail;
    v.src = url;
  });
}

export function Maker({ navigate, profile }: Props) {
  const [video, setVideo] = useState<{ file: File | null; url: string; ext: string; duration: number; filename?: string; remoteUrl?: string } | null>(null);
  const [folderVideos, setFolderVideos] = useState<FolderVideo[]>([]);
  const [folderDir, setFolderDir] = useState('');
  const [editingName, setEditingName] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [emoji, setEmoji] = useState('🎬');
  const [tagline, setTagline] = useState('');
  const [chars, setChars] = useState<DraftChar[]>([
    { key: nextKey(), name: 'Character 1', emoji: '🙂', color: COLORS[0] },
    { key: nextKey(), name: 'Character 2', emoji: '😎', color: COLORS[2] },
  ]);
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [savedClip, setSavedClip] = useState<Clip | null>(null);
  const [custom, setCustom] = useState<Clip[]>([]);
  const [videoTime, setVideoTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const charsRef = useRef(chars);
  charsRef.current = chars;
  const videoUrlRef = useRef('');
  const uploadRef = useRef<{ ext: string; promise: Promise<string> } | null>(null);

  const token = useMemo(() => getOwnerToken(), []);

  async function requestSegments(endpoint: string): Promise<{ segments: Segment[]; duration?: number; reason?: string }> {
    const res = await fetch(endpoint);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || 'Could not find the talk parts. Add lines by hand.');
    return {
      segments: Array.isArray(data.segments) ? (data.segments as Segment[]) : [],
      duration: Number(data.duration) || undefined,
      reason: typeof data.reason === 'string' ? data.reason : undefined,
    };
  }

  /** Fill the Lines list from detected talk parts. Text stays empty and all lines go to the first character. */
  function applyDetected(segments: Segment[], force = false): number {
    if (!segments.length) return 0;
    if (!force && linesRef.current.some((l) => l.text.trim())) return 0;
    const charKey = charsRef.current[0]?.key || 'c1';
    const mapped: DraftLine[] = segments.slice(0, 40).map((s) => {
      const start = round5(Math.max(0, Math.min(MAX_DURATION - 0.3, s.start)));
      const end = round5(Math.min(MAX_DURATION, Math.max(start + 0.3, s.end)));
      return { key: nextKey(), charKey, text: '', start, end };
    });
    setLines(mapped);
    setActiveKey(null);
    return mapped.length;
  }

  function startUpload(file: File, ext: string): Promise<string> {
    const promise = (async () => {
      const res = await fetch(`/api/uploads?ext=${encodeURIComponent(ext)}`, {
        method: 'POST',
        headers: { 'content-type': file.type || 'application/octet-stream' },
        body: file,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) throw new Error(data?.error || 'Upload failed.');
      return String(data.url);
    })();
    uploadRef.current = { ext, promise };
    promise.catch(() => undefined);
    return promise;
  }

  const loadCustom = useCallback(async () => {
    try {
      const res = await fetch('/api/clips', { headers: { 'x-owner-token': token } });
      const data = await res.json();
      setCustom((data.custom || []) as Array<Clip & { owned?: boolean }>);
    } catch {
      /* ignore */
    }
  }, [token]);

  const loadFolder = useCallback(async () => {
    try {
      const res = await fetch('/api/library');
      const data = await res.json();
      setFolderVideos(Array.isArray(data.videos) ? (data.videos as FolderVideo[]) : []);
      setFolderDir(typeof data.folder === 'string' ? data.folder : '');
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    void loadCustom();
    void loadFolder();
  }, [loadCustom, loadFolder]);

  useEffect(() => {
    return () => {
      if (video?.url) URL.revokeObjectURL(video.url);
    };
  }, [video?.url]);

  // Track playhead for the transport controls.
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const v = videoRef.current;
      if (v) setVideoTime(v.currentTime);
      raf = requestAnimationFrame(loop);
    };
    if (video) raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [video]);

  const pickFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void loadFile(file);
  };

  const loadFile = async (file: File) => {
    const extMatch = /\.(mp4|webm|m4v)$/i.exec(file.name);
    if (!extMatch) {
      toast('Use an MP4, M4V or WebM video file.', 'err');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      toast('That video is larger than 120 MB. Trim or compress it first.', 'err');
      return;
    }
    const ext = extMatch[1].toLowerCase();
    const url = URL.createObjectURL(file);
    let meta: { duration: number };
    try {
      meta = await readVideoMeta(url);
      if (!Number.isFinite(meta.duration) || meta.duration < 1) throw new Error('bad duration');
      if (meta.duration > MAX_DURATION + 0.5) {
        URL.revokeObjectURL(url);
        toast(`Clips can be at most 2:30 long. This one is ${formatTime(meta.duration)}.`, 'err');
        return;
      }
    } catch (err) {
      URL.revokeObjectURL(url);
      toast(err instanceof Error ? err.message : 'Could not load that video.', 'err');
      return;
    }
    const duration = Math.min(MAX_DURATION, meta.duration);
    videoUrlRef.current = url;
    setVideo({ file, url, ext, duration });
    setEditingName(null);
    setDetecting(true);
    if (!title) setTitle(file.name.replace(/\.[^.]+$/, '').slice(0, 60));
    if (!lines.length) {
      const first = chars[0]?.key || '';
      setLines([{ key: nextKey(), charKey: first, text: '', start: 0, end: Math.min(2.5, Math.max(1, duration - 0.2)) }]);
      setActiveKey(null);
    }
    toast('Video loaded! Uploading it and finding the talk parts…', 'ok');
    const uploadPromise = startUpload(file, ext);
    void (async () => {
      try {
        const remote = await uploadPromise;
        if (videoUrlRef.current !== url) return;
        setVideo((v) => (v && v.url === url ? { ...v, remoteUrl: remote } : v));
        const name = remote.split('/').pop() || '';
        const data = await requestSegments(`/api/uploads/${encodeURIComponent(name)}/segments`);
        if (videoUrlRef.current !== url) return;
        const count = applyDetected(data.segments);
        if (count) toast(`Found ${count} talk parts. Fix the timing, type the words if you like, and pick the speakers.`, 'ok');
        else if (!data.segments.length) toast(data.reason === 'no-audio' ? 'This video has no audio track — add lines by hand.' : 'No talk parts found — add lines by hand.', 'info');
      } catch (err) {
        if (videoUrlRef.current !== url) return;
        toast(err instanceof Error ? err.message : 'Could not upload the video.', 'err');
      } finally {
        if (videoUrlRef.current === url) setDetecting(false);
      }
    })();
  };

  /** Load a video from the clips/ folder into the editor (with its script if one exists). */
  const editFolderVideo = async (file: FolderVideo) => {
    if (saving) return;
    let duration = file.script?.duration || 0;
    if (!duration) {
      try {
        duration = Math.min(MAX_DURATION, (await readVideoMeta(file.videoUrl)).duration);
      } catch {
        toast('Could not read that video. Is it still in the clips folder?', 'err');
        return;
      }
    }
    videoUrlRef.current = file.videoUrl;
    uploadRef.current = null;
    setVideo({ file: null, url: file.videoUrl, ext: file.filename.split('.').pop()?.toLowerCase() || 'mp4', duration, filename: file.filename });
    setEditingName(file.title);
    setSavedClip(null);
    const script = file.script;
    if (script) {
      setTitle(script.title);
      setEmoji(script.emoji || '🎬');
      setTagline(script.tagline || '');
      const nextChars: DraftChar[] = script.characters.map((c) => ({
        key: c.id,
        name: c.name,
        emoji: c.emoji,
        color: c.color,
      }));
      setChars(nextChars);
      setLines(
        script.lines.map((l) => ({
          key: nextKey(),
          charKey: nextChars.some((c) => c.key === l.characterId) ? l.characterId : nextChars[0]?.key || '',
          text: l.text,
          start: l.start,
          end: l.end,
        })),
      );
      setActiveKey(null);
      toast(`Editing “${file.title}”. Mark its lines and save the script.`, 'info');
    } else {
      setTitle(file.name.slice(0, 60));
      setEmoji('🎬');
      setTagline('');
      setChars([
        { key: 'c1', name: 'Character 1', emoji: '🙂', color: COLORS[0] },
        { key: 'c2', name: 'Character 2', emoji: '😎', color: COLORS[2] },
      ]);
      setLines([{ key: nextKey(), charKey: 'c1', text: '', start: 0, end: Math.min(2.5, Math.max(1, duration - 0.2)) }]);
      setActiveKey(null);
      setDetecting(true);
      toast(`Editing “${file.title}”. Finding the talk parts…`, 'info');
      const vid = file.videoUrl;
      void (async () => {
        try {
          const data = await requestSegments(`/api/library/${encodeURIComponent(file.filename)}/segments`);
          if (videoUrlRef.current !== vid) return;
          const count = applyDetected(data.segments);
          if (count) toast(`Found ${count} talk parts. Fix the timing, type the words if you like, and pick the speakers.`, 'ok');
          else if (!data.segments.length) toast(data.reason === 'no-audio' ? 'This video has no audio track — add lines by hand.' : 'No talk parts found — add lines by hand.', 'info');
        } catch (err) {
          if (videoUrlRef.current !== vid) return;
          toast(err instanceof Error ? err.message : 'Could not find the talk parts. Add lines by hand.', 'err');
        } finally {
          if (videoUrlRef.current === vid) setDetecting(false);
        }
      })();
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const changeVideo = () => {
    if (video && !video.file) {
      // Switching from a folder clip to a fresh upload: clear the current draft script.
      resetAll();
    }
    fileRef.current?.click();
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().then(() => setPlaying(true)).catch(() => undefined);
    } else {
      v.pause();
      setPlaying(false);
    }
  };

  const seek = (t: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(video?.duration || 0, t));
    setVideoTime(v.currentTime);
  };

  const addLine = () => {
    if (!video) {
      toast('Load a video first.', 'err');
      return;
    }
    const start = round5(Math.min(Math.max(0, videoTime), Math.max(0, video.duration - 0.6)));
    const key = nextKey();
    setLines((prev) => [...prev, { key, charKey: chars[0]?.key || '', text: '', start, end: Math.min(video.duration, round5(start + 2.5)) }]);
    setActiveKey(key);
  };

  const updateLine = (key: string, patch: Partial<DraftLine>) => {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const markStart = (key: string) => {
    if (!video) return;
    const t = round5(videoTime);
    setLines((prev) =>
      prev.map((l) => {
        if (l.key !== key) return l;
        const start = Math.max(0, Math.min(t, video.duration - 0.3));
        return { ...l, start, end: Math.max(l.end, round5(start + 0.4)) > video.duration ? video.duration : Math.max(l.end, round5(start + 0.4)) };
      }),
    );
    setActiveKey(key);
  };

  const markEnd = (key: string) => {
    if (!video) return;
    const t = round5(videoTime);
    setLines((prev) =>
      prev.map((l) => {
        if (l.key !== key) return l;
        let end = Math.max(0.1, Math.min(t, video.duration));
        if (end <= l.start + 0.1) end = Math.min(video.duration, round5(l.start + 0.4));
        return { ...l, end };
      }),
    );
    setActiveKey(key);
  };

  const removeLine = (key: string) => {
    setLines((prev) => prev.filter((l) => l.key !== key));
    setActiveKey((k) => (k === key ? null : k));
  };

  const addChar = () => {
    if (chars.length >= 8) {
      toast('A clip can have up to 8 characters.', 'err');
      return;
    }
    setChars((prev) => [
      ...prev,
      {
        key: nextKey(),
        name: `Character ${prev.length + 1}`,
        emoji: ['🐸', '👽', '🤖', '🧙', '🐰', '🦊', '👻'][prev.length % 7],
        color: COLORS[prev.length % COLORS.length],
      },
    ]);
  };

  const updateChar = (key: string, patch: Partial<DraftChar>) => {
    setChars((prev) => prev.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  };

  const removeChar = (key: string) => {
    if (chars.length <= 1) {
      toast('Keep at least one character.', 'err');
      return;
    }
    const rest = chars.filter((c) => c.key !== key);
    setChars(rest);
    setLines((prev) => prev.map((l) => (l.charKey === key ? { ...l, charKey: rest[0].key } : l)));
  };

  /** Ask the server to find talk parts again for the loaded video (replaces the line timing). */
  const detectTalkParts = async () => {
    if (!video || detecting || saving) return;
    setDetecting(true);
    try {
      let segments: Segment[] = [];
      let reason: string | undefined;
      if (video.filename) {
        const data = await requestSegments(`/api/library/${encodeURIComponent(video.filename)}/segments`);
        segments = data.segments;
        reason = data.reason;
      } else {
        let remote = video.remoteUrl;
        if (!remote && uploadRef.current && uploadRef.current.ext === video.ext) {
          try {
            remote = await uploadRef.current.promise;
          } catch {
            remote = '';
          }
        }
        if (!remote && video.file) remote = await startUpload(video.file, video.ext);
        if (remote) setVideo((v) => (v && v.url === video.url ? { ...v, remoteUrl: remote } : v));
        if (!remote) throw new Error('Choose a video file first.');
        const name = remote.split('/').pop() || '';
        const data = await requestSegments(`/api/uploads/${encodeURIComponent(name)}/segments`);
        segments = data.segments;
        reason = data.reason;
      }
      if (videoUrlRef.current !== video.url) return;
      if (!segments.length) {
        toast(reason === 'no-audio' ? 'This video has no audio track — add lines by hand.' : 'No talk parts found — add lines by hand.', 'info');
        return;
      }
      if (linesRef.current.length && !window.confirm('Replace the current lines with the talk parts found in the audio? Any text you typed will be lost.')) return;
      if (videoUrlRef.current !== video.url) return;
      const count = applyDetected(segments, true);
      if (count) toast(`Found ${count} talk parts. Fix the timing, type the words if you like, and pick the speakers.`, 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not find the talk parts. Add lines by hand.', 'err');
    } finally {
      if (videoUrlRef.current === video?.url) setDetecting(false);
    }
  };

  const validate = (): string | null => {
    if (!video) return 'Load a video first.';
    if (title.trim().length < 1) return 'Give your clip a title.';
    if (chars.some((c) => !c.name.trim())) return 'Every character needs a name.';
    if (lines.length < 1) return 'Add at least one line.';
    if (lines.length > 40) return 'Clips can have at most 40 lines. Merge or delete some.';
    for (const [i, l] of lines.entries()) {
      if (l.end - l.start < 0.2) return `Line ${i + 1}: the end must be after the start.`;
    }
    return null;
  };

  const save = async () => {
    const problem = validate();
    if (problem) {
      toast(problem, 'err');
      return;
    }
    if (!video || saving) return;
    setSaving(true);
    try {
      const charIdByKey = new Map(chars.map((c, i) => [c.key, `c${i + 1}`]));
      const linesPayload = [...lines]
        .sort((a, b) => a.start - b.start)
        .map((l) => ({
          characterId: charIdByKey.get(l.charKey) || 'c1',
          text: l.text.trim(),
          start: l.start,
          end: l.end,
        }));
      let res: Response;
      if (video.filename) {
        // Folder clip: save only the script next to the video (clips/<name>.json).
        const payload = {
          title: title.trim(),
          emoji,
          tagline: tagline.trim(),
          duration: video.duration,
          characters: chars.map((c) => ({ id: c.key, name: c.name.trim(), emoji: c.emoji, color: c.color })),
          lines: linesPayload,
        };
        res = await fetch(`/api/library/${encodeURIComponent(video.filename)}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } else {
        if (!video.file) throw new Error('Choose a video file first.');
        let remoteUrl = video.remoteUrl || '';
        if (!remoteUrl && uploadRef.current && uploadRef.current.ext === video.ext) {
          try {
            remoteUrl = await uploadRef.current.promise;
          } catch {
            remoteUrl = '';
          }
        }
        if (!remoteUrl) {
          toast('Uploading your video…', 'info');
          remoteUrl = await startUpload(video.file, video.ext);
        }
        if (videoUrlRef.current === video.url) setVideo((v) => (v && v.url === video.url ? { ...v, remoteUrl } : v));
        const payload = {
          title: title.trim(),
          emoji,
          tagline: tagline.trim(),
          videoUrl: remoteUrl,
          duration: video.duration,
          characters: chars.map((c) => ({ name: c.name.trim(), emoji: c.emoji, color: c.color })),
          lines: linesPayload,
        };
        res = await fetch('/api/clips', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-owner-token': token },
          body: JSON.stringify(payload),
        });
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not save the clip.');
      setSavedClip(data.clip);
      toast(video.filename ? 'Script saved for the clips folder! 🎬' : 'Clip published to the library! 🎬', 'ok');
      void loadCustom();
      void loadFolder();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Something went wrong while saving.', 'err');
    } finally {
      setSaving(false);
    }
  };

  const resetAll = () => {
    if (video?.url && video.url.startsWith('blob:')) URL.revokeObjectURL(video.url);
    uploadRef.current = null;
    videoUrlRef.current = '';
    setDetecting(false);
    setVideo(null);
    setEditingName(null);
    setTitle('');
    setEmoji('🎬');
    setTagline('');
    setLines([]);
    setActiveKey(null);
    setSavedClip(null);
    setChars([
      { key: nextKey(), name: 'Character 1', emoji: '🙂', color: COLORS[0] },
      { key: nextKey(), name: 'Character 2', emoji: '😎', color: COLORS[2] },
    ]);
  };

  const deleteCustom = async (clip: Clip) => {
    if (!window.confirm(`Delete “${clip.title}” from the community library? Parties currently using it keep it until they pick another clip.`)) return;
    const res = await fetch(`/api/clips/${encodeURIComponent(clip.id)}`, { method: 'DELETE', headers: { 'x-owner-token': token } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast(data?.error || 'Could not delete the clip.', 'err');
      return;
    }
    toast('Clip deleted.', 'ok');
    void loadCustom();
  };

  const previewActive = activeKey ? lines.find((l) => l.key === activeKey) : null;
  const activeChar = previewActive ? chars.find((c) => c.key === previewActive.charKey) : null;
  const vDur = video ? video.duration : 2;

  return (
    <div
      className="page maker-page"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
    >
      <header className="site-header">
        <button type="button" className="brand brand-btn" onClick={() => navigate('/')}>
          <span className="brand-mark" aria-hidden="true">🎙️</span>
          <span className="brand-text">
            DUB <span className="brand-accent">PARTY</span>
          </span>
        </button>
        <nav className="site-nav" aria-label="Main">
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => navigate('/')}>
            ← Back to play
          </button>
        </nav>
      </header>

      <main className="maker">
        <div className="section-head">
          <span className="eyebrow">Clip Maker</span>
          <h1>Turn any video into a party clip</h1>
          <p className="muted">
            Videos dropped into the <code>clips/</code> folder on the server are picked up automatically — use the list below to mark
            their lines and timing (the script is saved as a JSON file next to the video). You can also upload a new video up to
            2:30 and share it with the community library.
          </p>
        </div>

        {savedClip && (
          <div className="card success-card">
            <span className="success-emoji">🎉</span>
            <div>
              <h3>“{savedClip.title}” is saved and ready to play!</h3>
              <p className="muted small">Everyone can now pick it in the lobby's clip library.</p>
            </div>
            <div className="btn-row wrap">
              <button type="button" className="btn btn-yellow" onClick={() => navigate('/')}>
                🎉 Host a party with it
              </button>
              <button type="button" className="btn" onClick={resetAll}>
                ✂️ Make another clip
              </button>
            </div>
          </div>
        )}

        <div className="maker-grid">
          <div className="maker-left">
            <section className="card">
              <div className="card-head">
                <div>
                  <span className="eyebrow">Step 1</span>
                  <h3>Pick your video</h3>
                </div>
                <span className="pill pill-ghost small">MP4 · M4V · WebM · max 2:30</span>
              </div>
              <input ref={fileRef} id="clip-file" type="file" accept=".mp4,.m4v,.webm,video/mp4,video/webm" className="visually-hidden" onChange={(e) => void pickFile(e)} />
              {!video ? (
                <button
                  type="button"
                  className={cls('dropzone', dragOver && 'is-dragover')}
                  onClick={() => fileRef.current?.click()}
                  onDragOver={(e) => {
                    if (!e.dataTransfer.types.includes('Files')) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    if (!e.dataTransfer.types.includes('Files')) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOver(false);
                    const file = e.dataTransfer.files?.[0];
                    if (file) void loadFile(file);
                  }}
                >
                  <span className="dropzone-emoji">🎞️</span>
                  <strong>Choose or drop a video file</strong>
                  <span className="small muted">A funny clip, a home video, a game capture… up to 120 MB and 2:30 long.</span>
                  <span className="small muted">Only upload videos you have the right to share. Keep it friendly!</span>
                </button>
              ) : (
                <>
                  <div className="maker-video-wrap">
                    <video
                      ref={videoRef}
                      src={video.url}
                      controls
                      playsInline
                      preload="metadata"
                      onPlay={() => setPlaying(true)}
                      onPause={() => setPlaying(false)}
                      onSeeked={() => setVideoTime(videoRef.current?.currentTime || 0)}
                      onLoadedMetadata={() => {
                        const el = videoRef.current;
                        if (!el) return;
                        const d = el.duration;
                        if (Number.isFinite(d) && d > 0) setVideo((v) => (v ? { ...v, duration: Math.min(MAX_DURATION, d) } : v));
                      }}
                    />
                  </div>
                  {editingName && (
                    <div className="folder-edit-note small">
                      🗂 Editing script for <code>{video.filename}</code> from the clips folder — saving writes the matching JSON file.
                    </div>
                  )}
                  <div className="transport">
                    <button type="button" className="btn btn-sm" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>
                      {playing ? '⏸ Pause' : '▶ Play'}
                    </button>
                    <span className="mono small">
                      {videoTime.toFixed(2)}s / {video.duration.toFixed(2)}s
                    </span>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => seek(0)}>
                      ⏮ Start
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={changeVideo}>
                      🔄 Change video
                    </button>
                  </div>
                  {previewActive && (
                    <div className="mark-bar" style={{ borderColor: activeChar?.color }}>
                      <span className="small">
                        Marking <strong>{activeChar?.emoji} {activeChar?.name}</strong> at <span className="mono">{videoTime.toFixed(2)}s</span>
                      </span>
                      <div className="btn-row wrap">
                        <button type="button" className="btn btn-sm btn-cyan" onClick={() => markStart(previewActive.key)}>
                          ⬅ Set line start
                        </button>
                        <button type="button" className="btn btn-sm btn-pink" onClick={() => markEnd(previewActive.key)}>
                          Set line end ➡
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>

            {video && (
              <section className="card">
                <div className="card-head">
                  <div>
                    <span className="eyebrow">Timeline</span>
                    <h3>Your lines at a glance</h3>
                  </div>
                  <span className="small muted">Click the bar to jump, then fine-tune in the list</span>
                </div>
                <div
                  className="timeline"
                  role="slider"
                  aria-label="Video timeline"
                  aria-valuemin={0}
                  aria-valuemax={Math.round(video.duration)}
                  aria-valuenow={Math.round(videoTime)}
                  tabIndex={0}
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    seek(((e.clientX - rect.left) / rect.width) * video.duration);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight') seek(videoTime + 0.25);
                    if (e.key === 'ArrowLeft') seek(videoTime - 0.25);
                  }}
                >
                  {lines.map((l) => {
                    const c = chars.find((x) => x.key === l.charKey);
                    const left = (l.start / video.duration) * 100;
                    const width = Math.max(0.8, ((l.end - l.start) / video.duration) * 100);
                    return (
                      <span
                        key={l.key}
                        className={cls('timeline-line', l.key === activeKey && 'is-active')}
                        style={{ left: `${left}%`, width: `${Math.min(100 - left, width)}%`, background: c?.color || '#ffd23f' }}
                        title={`${c?.name || ''}: ${l.start.toFixed(1)}s–${l.end.toFixed(1)}s`}
                      />
                    );
                  })}
                  <span className="timeline-playhead" style={{ left: `${(videoTime / video.duration) * 100}%` }} />
                </div>
                <div className="timeline-legend">
                  {chars.map((c) => (
                    <span key={c.key} className="legend-item">
                      <i style={{ background: c.color }} /> {c.emoji} {c.name}
                    </span>
                  ))}
                </div>
              </section>
            )}

            <section className="card">
              <div className="card-head">
                <div>
                  <span className="eyebrow">Auto folder</span>
                  <h3>Clips folder {folderVideos.length > 0 && <span className="count-badge">{folderVideos.length}</span>}</h3>
                </div>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => void loadFolder()}>
                  ↻ Rescan
                </button>
              </div>
              <p className="small muted">
                Drop <code>.mp4</code>, <code>.webm</code> or <code>.m4v</code> videos into <code>clips/</code> on the server (or the mounted
                folder in Docker){folderDir ? <> — <code>{folderDir}</code></> : null}. When you open a video that has no script yet, the talk
                parts are found for you from the audio. Add a matching <code>&lt;name&gt;.backing.mp3</code> (or .wav / .ogg / .m4a) next to
                the video to use your own background track at the premiere.
              </p>
              {folderVideos.length === 0 && <p className="small muted">No videos in the clips folder yet.</p>}
              <div className="custom-list">
                {folderVideos.map((f) => (
                  <div key={f.filename} className={cls('custom-row', video?.filename === f.filename && 'is-editing')}>
                    <span className="custom-emoji">{f.script ? f.script.emoji : '🎞️'}</span>
                    <div className="custom-info">
                      <strong>{f.title}</strong>
                      <span className="small muted">
                        <code>{f.filename}</code>
                        {f.hasScript && f.script
                          ? ` · ${f.script.characters.length} ${plural(f.script.characters.length, 'role')} · ${f.script.lines.length} ${plural(f.script.lines.length, 'line')} · ${formatTime(f.script.duration)}`
                          : ' · needs a script'}
                        {f.backing ? ' · backing track' : ''}
                      </span>
                    </div>
                    <button type="button" className="btn btn-sm btn-yellow" onClick={() => void editFolderVideo(f)} disabled={saving}>
                      {f.hasScript ? '✎ Edit script' : '＋ Add script'}
                    </button>
                  </div>
                ))}
              </div>
            </section>

            <section className="card">
              <div className="card-head">
                <div>
                  <span className="eyebrow">Your library</span>
                  <h3>Community clips {custom.length > 0 && <span className="count-badge">{custom.length}</span>}</h3>
                </div>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => void loadCustom()}>
                  ↻ Refresh
                </button>
              </div>
              {custom.length === 0 && <p className="small muted">No community clips yet. Yours could be the first!</p>}
              <div className="custom-list">
                {custom.map((c) => {
                  const owned = (c as Clip & { owned?: boolean }).owned;
                  return (
                    <div key={c.id} className="custom-row">
                      <span className="custom-emoji">{c.emoji}</span>
                      <div className="custom-info">
                        <strong>{c.title}</strong>
                        <span className="small muted">
                          {c.characters.length} {plural(c.characters.length, 'role')} · {c.lines.length} {plural(c.lines.length, 'line')} · {formatTime(c.duration)}
                          {owned ? ' · yours' : ''}
                        </span>
                      </div>
                      {owned && (
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => void deleteCustom(c)}>
                          🗑 Delete
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </div>

          <div className="maker-right">
            <section className="card">
              <div className="card-head">
                <div>
                  <span className="eyebrow">Step 2</span>
                  <h3>Clip details</h3>
                </div>
              </div>
              <div className="field">
                <label htmlFor="clip-title">Title</label>
                <input id="clip-title" value={title} maxLength={60} placeholder="e.g. The Great Toast Heist" onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="clip-emoji">Emoji</label>
                  <input id="clip-emoji" value={emoji} maxLength={4} className="emoji-input" onChange={(e) => setEmoji(e.target.value)} />
                </div>
                <div className="field grow">
                  <label htmlFor="clip-tagline">Tagline (optional)</label>
                  <input id="clip-tagline" value={tagline} maxLength={90} placeholder="One line that sells the scene" onChange={(e) => setTagline(e.target.value)} />
                </div>
              </div>
              <details className="emoji-details">
                <summary>Pick clip emoji</summary>
                <EmojiPicker value={emoji} onChange={setEmoji} />
              </details>
            </section>

            <section className="card">
              <div className="card-head">
                <div>
                  <span className="eyebrow">Step 3</span>
                  <h3>Characters <span className="count-badge">{chars.length}</span></h3>
                </div>
                <button type="button" className="btn btn-sm" onClick={addChar} disabled={chars.length >= 8}>
                  ＋ Add character
                </button>
              </div>
              <div className="char-list">
                {chars.map((c, i) => (
                  <div key={c.key} className="char-row" style={{ borderColor: c.color }}>
                    <div className="char-row-main">
                      <input
                        className="emoji-input"
                        value={c.emoji}
                        maxLength={4}
                        aria-label={`Character ${i + 1} emoji`}
                        onChange={(e) => updateChar(c.key, { emoji: e.target.value })}
                      />
                      <input
                        value={c.name}
                        maxLength={24}
                        aria-label={`Character ${i + 1} name`}
                        placeholder={`Character ${i + 1}`}
                        onChange={(e) => updateChar(c.key, { name: e.target.value })}
                      />
                      <button type="button" className="chip-x" onClick={() => removeChar(c.key)} aria-label={`Remove character ${i + 1}`}>
                        ✕
                      </button>
                    </div>
                    <div className="char-row-extra">
                      <div className="color-picks" role="group" aria-label={`Character ${i + 1} color`}>
                        {COLORS.map((col) => (
                          <button
                            key={col}
                            type="button"
                            className={cls('color-dot', c.color === col && 'is-active')}
                            style={{ background: col }}
                            onClick={() => updateChar(c.key, { color: col })}
                            aria-label={`Color ${col}`}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              <p className="small muted">Colors label characters on the timeline and during the party.</p>
            </section>

            <section className="card">
              <div className="card-head">
                <div>
                  <span className="eyebrow">Step 4</span>
                  <h3>Lines <span className="count-badge">{lines.length}</span></h3>
                </div>
                <div className="btn-row wrap">
                  <button type="button" className="btn btn-sm" onClick={() => void detectTalkParts()} disabled={!video || detecting || saving}>
                    {detecting ? 'Finding talk parts…' : '🔍 Find talk parts'}
                  </button>
                  <button type="button" className="btn btn-sm btn-cyan" onClick={addLine} disabled={!video || lines.length >= 40}>
                    ＋ Add line at {videoTime.toFixed(1)}s
                  </button>
                </div>
              </div>
              {!video && <p className="small muted">Load a video first, then add lines and mark when each one starts and ends.</p>}
              {video && lines.length === 0 && <p className="small muted">No lines yet. Add one at the playhead!</p>}
              {video && lines.length > 0 && !lines.some((l) => l.text.trim()) && (
                <p className="small muted">Talk parts found from the audio. Text is optional — actors hear the original line before they record.</p>
              )}
              <div className="draft-lines">
                {lines.map((l, i) => {
                  const isActive = l.key === activeKey;
                  const c = chars.find((x) => x.key === l.charKey) || chars[0];
                  return (
                    <div
                      key={l.key}
                      className={cls('draft-line', isActive && 'is-active')}
                      style={{ borderLeftColor: c?.color }}
                      onClick={() => setActiveKey(l.key)}
                    >
                      <div className="draft-line-top">
                        <span className="draft-line-num">{i + 1}</span>
                        <select
                          value={l.charKey}
                          aria-label={`Line ${i + 1} character`}
                          onChange={(e) => updateLine(l.key, { charKey: e.target.value })}
                        >
                          {chars.map((ch) => (
                            <option key={ch.key} value={ch.key}>
                              {ch.emoji} {ch.name}
                            </option>
                          ))}
                        </select>
                        <span className="time-inputs">
                          <label className="small muted">
                            start
                            <input
                              type="number"
                              min={0}
                              max={vDur}
                              step={0.1}
                              value={l.start}
                              aria-label={`Line ${i + 1} start time`}
                              onChange={(e) => {
                                const start = Math.max(0, Math.min(vDur - 0.2, Number(e.target.value) || 0));
                                updateLine(l.key, { start, end: Math.max(l.end, Math.min(vDur, round5(start + 0.3))) });
                              }}
                            />
                          </label>
                          <label className="small muted">
                            end
                            <input
                              type="number"
                              min={0}
                              max={vDur}
                              step={0.1}
                              value={l.end}
                              aria-label={`Line ${i + 1} end time`}
                              onChange={(e) => {
                                const end = Math.max(l.start + 0.2, Math.min(vDur, Number(e.target.value) || 0));
                                updateLine(l.key, { end });
                              }}
                            />
                          </label>
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={(e) => {
                            e.stopPropagation();
                            seek(l.start);
                            setActiveKey(l.key);
                          }}
                          title="Jump the video to this line"
                        >
                          ⏵ Jump
                        </button>
                        <button
                          type="button"
                          className="chip-x"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeLine(l.key);
                          }}
                          aria-label={`Delete line ${i + 1}`}
                        >
                          ✕
                        </button>
                      </div>
                      <div className="draft-line-bottom">
                        <input
                          value={l.text}
                          maxLength={180}
                          placeholder="What does this character say?"
                          aria-label={`Line ${i + 1} text`}
                          onChange={(e) => updateLine(l.key, { text: e.target.value })}
                        />
                        <div className="btn-row">
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              markStart(l.key);
                            }}
                          >
                            ⬅ Start @ {videoTime.toFixed(1)}s
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              markEnd(l.key);
                            }}
                          >
                            End @ {videoTime.toFixed(1)}s ➡
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              <p className="small muted">
                Lines play in start-time order. Keep each line short enough to fit its timing window — actors get a lead-in and must finish by the end cue.
                Text is optional: leave it empty and the actor just listens to the original line before recording.
              </p>
            </section>

            <div className="maker-save">
              <button type="button" className="btn btn-big btn-yellow" onClick={() => void save()} disabled={saving || !video}>
                {saving
                  ? video?.filename
                    ? 'Saving script…'
                    : 'Uploading & saving…'
                  : video?.filename
                    ? '💾 Save script to clips folder'
                    : '🚀 Publish clip to the library'}
              </button>
              <span className="small muted">
                {profile.name ? `Created by ${profile.name}. ` : ''}
                {video?.filename
                  ? `The script is saved next to the video as clips/${video.filename.replace(/\.[^.]+$/, '')}.json.`
                  : 'Uploaded videos are stored on this server under data/uploads. Only upload clips you can share.'}
              </span>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
