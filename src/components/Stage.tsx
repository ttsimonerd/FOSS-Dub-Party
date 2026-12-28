import { useEffect, useLayoutEffect, useMemo, useRef, type MutableRefObject } from 'react';
import type { Clip } from '../types';
import { drawScene, STAGE_H, STAGE_W } from '../lib/draw';
import { cls } from '../lib/util';

type StageProps = {
  clip: Clip;
  time: number;
  activeIds: string[];
  cover?: boolean | string;
  className?: string;
  videoRef?: MutableRefObject<HTMLVideoElement | null>;
  syncVideo?: boolean;
};

/** 16:9 stage: procedural canvas scene for built-in clips, <video> for uploaded clips. */
export function Stage({ clip, time, activeIds, cover, className, videoRef, syncVideo = true }: StageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ownVideoRef = useRef<HTMLVideoElement | null>(null);
  const dpr = useMemo(() => Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1), []);

  useLayoutEffect(() => {
    if (!clip.builtin) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const w = Math.round(STAGE_W * dpr);
    const h = Math.round(STAGE_H * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawScene(ctx, clip, time, activeIds);
  }, [clip, time, activeIds, dpr]);

  useEffect(() => {
    if (clip.builtin || !syncVideo) return;
    const v = videoRef?.current || ownVideoRef.current;
    if (!v) return;
    if (Math.abs(v.currentTime - time) > 0.08) {
      try {
        v.currentTime = time;
      } catch {
        /* seeking not ready yet */
      }
    }
  }, [clip.builtin, syncVideo, time, videoRef]);

  const setVideoNode = (el: HTMLVideoElement | null) => {
    ownVideoRef.current = el;
    if (videoRef) videoRef.current = el;
  };

  return (
    <div className={cls('stage', className)}>
      {clip.builtin ? (
        <canvas ref={canvasRef} className="stage-canvas" role="img" aria-label={`Animated scene from ${clip.title}`} />
      ) : (
        <video ref={setVideoNode} className="stage-video" src={clip.videoUrl} muted playsInline preload="auto" aria-label={`Video clip ${clip.title}`} />
      )}
      {cover && (
        <div className="stage-cover">
          <span className="stage-cover-emoji">🙈</span>
          <strong>{typeof cover === 'string' ? cover : 'No preview is on'}</strong>
          <span className="small muted">The scene stays secret until the premiere.</span>
        </div>
      )}
    </div>
  );
}
