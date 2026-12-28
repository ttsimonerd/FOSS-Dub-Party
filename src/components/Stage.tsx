import { useEffect, useRef, type MutableRefObject } from 'react';
import type { Clip } from '../types';
import { cls } from '../lib/util';

type StageProps = {
  clip: Clip;
  time: number;
  cover?: boolean | string;
  className?: string;
  videoRef?: MutableRefObject<HTMLVideoElement | null>;
  syncVideo?: boolean;
};

/** 16:9 stage: the clip video. Muted; players watch and record over it. */
export function Stage({ clip, time, cover, className, videoRef, syncVideo = true }: StageProps) {
  const ownVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (!syncVideo) return;
    const v = videoRef?.current || ownVideoRef.current;
    if (!v) return;
    if (Math.abs(v.currentTime - time) > 0.08) {
      try {
        v.currentTime = time;
      } catch {
        /* seeking not ready yet */
      }
    }
  }, [syncVideo, time, videoRef]);

  const setVideoNode = (el: HTMLVideoElement | null) => {
    ownVideoRef.current = el;
    if (videoRef) videoRef.current = el;
  };

  return (
    <div className={cls('stage', className)}>
      <video
        ref={setVideoNode}
        className="stage-video"
        src={clip.videoUrl}
        muted
        playsInline
        preload="auto"
        aria-label={`Video clip ${clip.title}`}
      />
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
