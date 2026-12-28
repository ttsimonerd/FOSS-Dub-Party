import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Clip } from '../types';
import { Stage } from './Stage';
import { cls, formatTime } from '../lib/util';
import { getAudioCtx, scheduleClipVoices, stopNodes, unlockAudio } from '../lib/voice';

type Props = {
  clip: Clip;
  cover?: boolean | string;
  compact?: boolean;
  className?: string;
};

/** Lobby player: plays the original clip (gibberish voices for built-in clips, real audio for uploads). */
export function ClipPreview({ clip, cover, compact, className }: Props) {
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const raf = useRef(0);
  const nodes = useRef<AudioScheduledSourceNode[]>([]);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const stop = useCallback(() => {
    setPlaying(false);
    cancelAnimationFrame(raf.current);
    stopNodes(nodes.current);
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.muted = true;
      try {
        v.currentTime = 0;
      } catch {
        /* ignore */
      }
    }
    setTime(0);
  }, []);

  useEffect(() => {
    stop();
  }, [clip.id, stop]);

  useEffect(() => () => {
    cancelAnimationFrame(raf.current);
    stopNodes(nodes.current);
  }, []);

  const toggle = () => {
    if (cover) return;
    if (playing) {
      stop();
      return;
    }
    unlockAudio();
    const dur = clip.duration;
    const begin = performance.now();
    setPlaying(true);
    if (clip.builtin) {
      const ctx = getAudioCtx();
      nodes.current = scheduleClipVoices(ctx, clip, 0, ctx.currentTime + 0.08, 0.6);
    } else if (videoRef.current) {
      const v = videoRef.current;
      v.muted = false;
      v.volume = 1;
      try {
        v.currentTime = 0;
      } catch {
        /* ignore */
      }
      void v.play().catch(() => undefined);
    }
    const tick = () => {
      const t = clip.builtin ? (performance.now() - begin) / 1000 : videoRef.current?.currentTime ?? 0;
      setTime(t);
      if (t >= dur) {
        stop();
        return;
      }
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };

  const activeIds = useMemo(
    () => (playing ? clip.lines.filter((l) => time >= l.start && time < l.end).map((l) => l.characterId) : []),
    [clip, time, playing],
  );

  const pct = Math.min(100, (time / Math.max(0.1, clip.duration)) * 100);

  return (
    <div className={cls('clip-preview', className)}>
      <Stage clip={clip} time={time} activeIds={activeIds} cover={cover} videoRef={videoRef} syncVideo={false} />
      {!cover && (
        <div className="preview-bar">
          <button type="button" className="btn btn-sm btn-yellow" onClick={toggle} aria-label={playing ? 'Stop the original' : 'Play the original'}>
            {playing ? '■ Stop' : '▶ Play original'}
          </button>
          <div className="preview-progress">
            <div className="preview-progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <span className="mono small">
            {formatTime(time)} / {formatTime(clip.duration)}
          </span>
          <span className="pill pill-ghost small">{clip.builtin ? '🎙️ cartoon voices' : '🔊 original audio'}</span>
        </div>
      )}
      {compact && !cover && <div className="preview-caption small muted">{clip.tagline}</div>}
    </div>
  );
}
