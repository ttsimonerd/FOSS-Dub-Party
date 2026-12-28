import { useCallback, useEffect, useRef, useState } from 'react';
import type { Clip } from '../types';
import { Stage } from './Stage';
import { cls, formatTime } from '../lib/util';

type Props = {
  clip: Clip;
  cover?: boolean | string;
  compact?: boolean;
  className?: string;
};

/** Lobby player: plays the original clip video with its sound. */
export function ClipPreview({ clip, cover, compact, className }: Props) {
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const raf = useRef(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const stop = useCallback(() => {
    setPlaying(false);
    cancelAnimationFrame(raf.current);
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

  useEffect(
    () => () => {
      cancelAnimationFrame(raf.current);
    },
    [],
  );

  const toggle = () => {
    if (cover) return;
    if (playing) {
      stop();
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    const dur = clip.duration;
    setPlaying(true);
    v.muted = false;
    v.volume = 1;
    try {
      v.currentTime = 0;
    } catch {
      /* ignore */
    }
    void v.play().catch(() => undefined);
    const tick = () => {
      const t = v.currentTime;
      setTime(t);
      if (t >= dur) {
        stop();
        return;
      }
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };

  const pct = Math.min(100, (time / Math.max(0.1, clip.duration)) * 100);

  return (
    <div className={cls('clip-preview', className)}>
      <Stage clip={clip} time={time} cover={cover} videoRef={videoRef} syncVideo={false} />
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
          <span className="pill pill-ghost small">🔊 original audio</span>
        </div>
      )}
      {compact && !cover && <div className="preview-caption small muted">{clip.tagline}</div>}
    </div>
  );
}
