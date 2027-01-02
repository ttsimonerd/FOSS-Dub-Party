import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MicPrefs, RoomState, TakeMeta } from '../types';
import { acquireMic, captureLine, micErrorMessage, unlockAudio, type CaptureHandle, type MicSession } from '../lib/audio';
import { emit } from '../lib/socket';
import { toast } from '../lib/toast';
import { act } from '../lib/actions';
import { analyzeLine, loadClipAudio, type LineGuideData } from '../lib/guide';
import { ScorePill, Spinner } from './Bits';
import { Stage } from './Stage';
import { LineGuide, type GuidePhase } from './LineGuide';
import { clamp, cls, linesForPlayer, plural, scoreLabel } from '../lib/util';

type Props = {
  room: RoomState;
  me: string;
  isHost: boolean;
  mic: MicPrefs;
  onMic?: (m: MicPrefs) => void;
  onOpenMicSettings?: () => void;
};

type RecPhase = GuidePhase;

const LEAD = 0.5;
const TAIL = 0.45;

export function Recorder({ room, me, isHost, mic, onMic, onOpenMicSettings }: Props) {
  const clip = room.clip;
  const myLines = useMemo(() => linesForPlayer(room, me), [room, me]);
  const maxTakes = room.settings.retakes < 0 ? 50 : 1 + room.settings.retakes;

  const [session, setSession] = useState<MicSession | null>(null);
  const [micState, setMicState] = useState<'idle' | 'starting' | 'ready' | 'error'>('idle');
  const [micError, setMicError] = useState<string | null>(null);
  const [activeLine, setActiveLine] = useState<number | null>(null);
  const [recPhase, setRecPhase] = useState<RecPhase>('idle');
  const [stageTime, setStageTime] = useState(0);
  const [previewing, setPreviewing] = useState(false);
  const [playingTake, setPlayingTake] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [guide, setGuide] = useState<LineGuideData | null>(null);
  const [guideLoading, setGuideLoading] = useState(false);
  const [guideFailed, setGuideFailed] = useState(false);

  const handleRef = useRef<CaptureHandle | null>(null);
  const rafRef = useRef(0);
  const listenRafRef = useRef(0);
  const listeningRef = useRef(false);
  const beginRef = useRef(0);
  const progressRef = useRef(-1);
  const previewRafRef = useRef(0);
  const previewingRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const takesRef = useRef(room.takes);
  takesRef.current = room.takes;
  const recPhaseRef = useRef<RecPhase>('idle');
  recPhaseRef.current = recPhase;
  const activeLineRef = useRef<number | null>(null);
  activeLineRef.current = activeLine;
  const startRecordRef = useRef<(listenFirst?: boolean) => void>(() => {});
  const meRef = useRef(me);
  meRef.current = me;
  const maxTakesRef = useRef(maxTakes);
  maxTakesRef.current = maxTakes;
  const micRef = useRef(mic);
  micRef.current = mic;

  const current = useMemo(
    () => myLines.find((l) => l.lineIndex === activeLine) ?? myLines[0] ?? null,
    [myLines, activeLine],
  );
  const currentRef = useRef(current);
  currentRef.current = current;

  // Pick a sensible first line: the first one without a take.
  useEffect(() => {
    if (!myLines.length) return;
    if (activeLine != null && myLines.some((l) => l.lineIndex === activeLine)) return;
    const missing = myLines.find((l) => !room.takes.some((t) => t.lineIndex === l.lineIndex));
    setActiveLine((missing ?? myLines[0]).lineIndex);
    // Only re-pick when the line set or clip changes; take updates must not reset the tab.
  }, [myLines.length, room.clip.id]);

  // Keep the stage parked on the active line while idle.
  useEffect(() => {
    if (!current) return;
    if (recPhaseRef.current !== 'idle' || previewingRef.current) return;
    setStageTime(current.line.start);
    progressRef.current = -1;
    const v = videoRef.current;
    if (v) {
      try {
        v.pause();
        v.muted = true;
        v.currentTime = current.line.start;
      } catch {
        /* ignore */
      }
    }
  }, [current]);

  // Decode the original clip audio and build the waveform + pitch guide for the active line.
  useEffect(() => {
    if (!current) return;
    let alive = true;
    setGuide(null);
    setGuideLoading(true);
    setGuideFailed(false);
    const line = current.line;
    void (async () => {
      const buffer = await loadClipAudio(clip.videoUrl);
      if (!alive) return;
      if (!buffer) {
        setGuideLoading(false);
        setGuideFailed(true);
        return;
      }
      // Let "Loading…" paint before the (short) number crunching.
      await new Promise((r) => window.setTimeout(r, 20));
      if (!alive) return;
      try {
        setGuide(analyzeLine(buffer, line.start, line.end));
      } catch {
        setGuideFailed(true);
      }
      setGuideLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [clip.videoUrl, current?.lineIndex, current?.line.start, current?.line.end]);

  // Microphone session
  useEffect(() => {
    let cancelled = false;
    let sess: MicSession | null = null;
    setMicState('starting');
    setMicError(null);
    acquireMic(mic)
      .then((s) => {
        if (cancelled) {
          s.stop();
          return;
        }
        sess = s;
        setSession(s);
        setMicState('ready');
      })
      .catch((err) => {
        if (cancelled) return;
        setMicState('error');
        setMicError(micErrorMessage(err));
      });
    return () => {
      cancelled = true;
      try {
        handleRef.current?.cancel();
      } catch {
        /* ignore */
      }
      listeningRef.current = false;
      cancelAnimationFrame(rafRef.current);
      cancelAnimationFrame(listenRafRef.current);
      cancelAnimationFrame(previewRafRef.current);
      sess?.stop();
    };
  }, [mic]);

  // Audio element for take playback
  useEffect(() => {
    const a = new Audio();
    a.preload = 'auto';
    const onEnd = () => setPlayingTake(null);
    a.addEventListener('ended', onEnd);
    audioRef.current = a;
    return () => {
      a.removeEventListener('ended', onEnd);
      a.pause();
      a.removeAttribute('src');
      audioRef.current = null;
    };
  }, []);

  const stopPreview = useCallback(() => {
    previewingRef.current = false;
    setPreviewing(false);
    cancelAnimationFrame(previewRafRef.current);
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.muted = true;
    }
  }, []);

  const stopTakePlayback = useCallback(() => {
    const a = audioRef.current;
    if (a) {
      a.pause();
      a.currentTime = 0;
    }
    setPlayingTake(null);
  }, []);

  const selectLine = (lineIndex: number) => {
    if (recPhase !== 'idle' || previewing) return;
    stopTakePlayback();
    stopPreview();
    setActiveLine(lineIndex);
  };

  const takesForCurrent = useMemo(
    () =>
      current
        ? room.takes
            .filter((t) => t.playerId === me && t.lineIndex === current.lineIndex)
            .sort((a, b) => a.createdAt - b.createdAt)
        : [],
    [room.takes, me, current],
  );
  const latestTake = takesForCurrent[takesForCurrent.length - 1] ?? null;
  const bestScore = takesForCurrent.reduce((best, t) => Math.max(best, t.score), 0);

  /** Hint only: plays the original line once with sound. Recording itself stays silent. */
  const hearOriginal = () => {
    if (!current || recPhase !== 'idle') return;
    const v = videoRef.current;
    if (previewing) {
      stopPreview();
      setStageTime(current.line.start);
      return;
    }
    if (!v) return;
    stopTakePlayback();
    const line = current.line;
    const dur = line.end - line.start;
    const begin = performance.now();
    previewingRef.current = true;
    setPreviewing(true);
    v.muted = false;
    v.volume = 0.9;
    try {
      v.currentTime = line.start;
    } catch {
      /* ignore */
    }
    void v.play().catch(() => undefined);
    const tick = () => {
      if (!previewingRef.current) return;
      const elapsed = (performance.now() - begin) / 1000;
      const t = v.paused ? line.start + elapsed : v.currentTime;
      setStageTime(Math.min(clip.duration, t));
      if (elapsed >= dur + 0.15) {
        stopPreview();
        setStageTime(line.start);
        return;
      }
      previewRafRef.current = requestAnimationFrame(tick);
    };
    previewRafRef.current = requestAnimationFrame(tick);
  };

  const beginCapture = (cur: NonNullable<typeof current>, sess: MicSession) => {
    const line = cur.line;
    const lineDur = line.end - line.start;
    const video = videoRef.current;

    const handle = captureLine({
      stream: sess.recordStream,
      analyser: sess.analyser,
      lineDuration: lineDur,
      leadSec: LEAD,
      tailSec: TAIL,
      play: (lead) => {
        // The original video stays muted unless the player turned on "play original while recording".
        if (video) {
          const playOriginal = !!micRef.current.playOriginal;
          video.muted = !playOriginal;
          video.volume = playOriginal ? 0.85 : 1;
          try {
            video.currentTime = Math.max(0, line.start - lead);
          } catch {
            /* ignore */
          }
          void video.play().catch(() => undefined);
        }
        progressRef.current = -lead;
        recPhaseRef.current = 'leadin';
        setRecPhase('leadin');
        beginRef.current = performance.now();
        const tick = () => {
          const elapsed = (performance.now() - beginRef.current) / 1000;
          let t = line.start - lead + elapsed;
          if (video && !video.paused) t = video.currentTime;
          setStageTime(Math.max(0, Math.min(clip.duration, t)));
          progressRef.current = elapsed - lead;
          if (elapsed < lead) setRecPhase('leadin');
          else if (elapsed < lead + lineDur + TAIL) setRecPhase('recording');
          if (elapsed >= lead + lineDur + TAIL) return;
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      },
      onFinishVisual: () => {
        cancelAnimationFrame(rafRef.current);
        if (video) {
          video.pause();
          video.muted = true;
        }
        progressRef.current = -1;
        setStageTime(line.end);
        recPhaseRef.current = 'idle';
        setRecPhase('idle');
      },
    });
    handleRef.current = handle;

    void handle.promise.then(async (res) => {
      handleRef.current = null;
      if (!res) {
        recPhaseRef.current = 'idle';
        setRecPhase('idle');
        return;
      }
      recPhaseRef.current = 'saving';
      setRecPhase('saving');
      try {
        const buffer = await res.blob.arrayBuffer();
        const ack = await emit<{ ok?: boolean; takeId?: string }>('take:upload', {
          lineIndex: cur.lineIndex,
          mime: res.mime,
          buffer,
          durationMs: res.durationMs,
          score: res.score,
          onsetMs: res.onsetMs,
          endMs: res.endMs,
          offsetMs: micRef.current.micOffsetMs,
        });
        if (ack.error) {
          toast(ack.error, 'err');
          recPhaseRef.current = 'idle';
          setRecPhase('idle');
          return;
        }
        const latestTakes = takesRef.current;
        const firstTake = !latestTakes.some((t) => t.playerId === me && t.lineIndex === cur.lineIndex);
        toast(`Take saved! Timing score ${res.score} — ${scoreLabel(res.score)}.`, 'ok');
        recPhaseRef.current = 'idle';
        setRecPhase('idle');
        setActiveLine((curActive) => {
          if (!firstTake) return curActive;
          const has = (idx: number) =>
            latestTakes.some((t) => t.lineIndex === idx) || idx === cur.lineIndex;
          const remaining = myLines.find((l) => !has(l.lineIndex));
          return remaining ? remaining.lineIndex : curActive;
        });
      } catch {
        toast('Could not save that take. Try recording again.', 'err');
        recPhaseRef.current = 'idle';
        setRecPhase('idle');
      }
    });
  };

  /** Choicer Voicer style: hear the original line first, then record your version over the same window. */
  const startRecord = (listenFirst = true) => {
    unlockAudio();
    const cur = currentRef.current;
    const sess = sessionRef.current;
    if (!cur || !sess) {
      toast('Your microphone is not ready yet.', 'err');
      return;
    }
    if (recPhaseRef.current !== 'idle') return;
    stopTakePlayback();
    if (previewingRef.current) stopPreview();

    const line = cur.line;
    const lineDur = line.end - line.start;
    const video = videoRef.current;
    if (listenFirst && lineDur >= 0.2 && video) {
      listeningRef.current = true;
      recPhaseRef.current = 'listen';
      setRecPhase('listen');
      setStageTime(line.start);
      try {
        video.currentTime = line.start;
      } catch {
        /* ignore */
      }
      video.muted = false;
      video.volume = 0.9;
      void video.play().catch(() => undefined);
      const started = performance.now();
      const tick = () => {
        if (!listeningRef.current) return;
        const v = videoRef.current;
        let t = line.start + (performance.now() - started) / 1000;
        if (v && !v.paused) t = v.currentTime;
        setStageTime(Math.max(0, Math.min(clip.duration, t)));
        if ((performance.now() - started) / 1000 >= lineDur + 0.12) {
          listeningRef.current = false;
          cancelAnimationFrame(listenRafRef.current);
          if (v) {
            v.pause();
            v.muted = true;
          }
          setStageTime(line.start);
          recPhaseRef.current = 'idle';
          beginCapture(cur, sess);
          return;
        }
        listenRafRef.current = requestAnimationFrame(tick);
      };
      listenRafRef.current = requestAnimationFrame(tick);
      return;
    }
    beginCapture(cur, sess);
  };

  const sessionRef = useRef<MicSession | null>(null);
  sessionRef.current = session;
  startRecordRef.current = startRecord;

  // Choicer Voicer Studio-style shortcut: press R to start recording the current line.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'r' || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (recPhaseRef.current !== 'idle' || previewingRef.current) return;
      const cur = currentRef.current;
      if (!cur || !sessionRef.current) return;
      const used = takesRef.current.filter((t) => t.playerId === meRef.current && t.lineIndex === cur.lineIndex).length;
      if (used >= maxTakesRef.current) return;
      e.preventDefault();
      startRecordRef.current(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const cancelTake = () => {
    listeningRef.current = false;
    cancelAnimationFrame(listenRafRef.current);
    handleRef.current?.cancel();
    handleRef.current = null;
    cancelAnimationFrame(rafRef.current);
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.muted = true;
    }
    progressRef.current = -1;
    recPhaseRef.current = 'idle';
    setRecPhase('idle');
    if (current) setStageTime(current.line.start);
  };

  const playTake = (t: TakeMeta) => {
    const a = audioRef.current;
    if (!a) return;
    if (playingTake === t.id) {
      stopTakePlayback();
      return;
    }
    a.src = `/api/takes/${t.id}`;
    a.currentTime = 0;
    setPlayingTake(t.id);
    void a.play().catch(() => {
      toast('Could not play that take. It may have expired.', 'err');
      setPlayingTake(null);
    });
  };

  const recordAnotherCheck = (t: TakeMeta | null) => {
    if (!t || recPhase !== 'idle') return;
    stopTakePlayback();
    void act('take:delete', { takeId: t.id }, 'Take deleted.');
  };

  const missingCount = myLines.filter((l) => !room.takes.some((t) => t.playerId === me && t.lineIndex === l.lineIndex)).length;
  const allCovered = missingCount === 0;
  const canFinish = allCovered;

  const finish = async () => {
    if (!canFinish || finishing) return;
    setFinishing(true);
    stopTakePlayback();
    if (previewing) stopPreview();
    await act('player:done', { done: true });
    setFinishing(false);
  };

  if (!current) {
    return (
      <div className="card empty-card">
        <h3>Spectator pass</h3>
        <p className="muted">You are watching this round as a spectator. Hang tight for the premiere!</p>
      </div>
    );
  }

  const line = current.line;
  const lineDur = line.end - line.start;
  const atLimit = takesForCurrent.length >= maxTakes;
  const busy = recPhase !== 'idle';
  const navBusy = busy || previewing;
  const myIndex = myLines.findIndex((l) => l.lineIndex === current.lineIndex);
  const nextMissing = myLines.find((l) => !room.takes.some((t) => t.playerId === me && t.lineIndex === l.lineIndex));
  const lineName = current.label || `Line ${current.lineIndex + 1}`;

  return (
    <div className="recorder">
      <div className="rec-stage card cv-deck">
        <div className="rec-stage-head">
          <div className="rec-now">
            <span className="eyebrow">{room.settings.inTurns ? 'Your turn — record your lines' : 'Blind recording'}</span>
            <h2>
              {lineName} <span className="muted">of {clip.lines.length} clip lines</span>
            </h2>
          </div>
          <span className="pill pill-ghost small">📺 dub monitor</span>
        </div>
        <Stage
          clip={clip}
          time={stageTime}
          videoRef={videoRef}
          syncVideo={false}
          cover={room.settings.noPreview ? 'Blind take — no peeking' : undefined}
        />
        <div className="cv-score-strip" role="status" aria-label="Match score">
          <span className="cv-score-label">Match score</span>
          <span className={cls('cv-score-value', !takesForCurrent.length && 'is-empty')}>
            {takesForCurrent.length ? `${bestScore}%` : '—%'}
          </span>
        </div>
        <div className="rec-line">
          <div className="line-time mono small muted">
            {line.start.toFixed(2)}s → {line.end.toFixed(2)}s · {lineDur.toFixed(1)}s
          </div>
        </div>
        <LineGuide
          guide={guide}
          loading={guideLoading}
          failed={guideFailed}
          analyser={session?.analyser ?? null}
          phase={recPhase}
          progressRef={progressRef}
          lineDuration={lineDur}
          takeUrl={latestTake ? `/api/takes/${latestTake.id}` : null}
          micOffsetMs={mic.micOffsetMs}
          onNudgeOffset={
            onMic
              ? (delta) => {
                  if (recPhaseRef.current !== 'idle' || previewingRef.current) return;
                  onMic({ ...micRef.current, micOffsetMs: clamp(micRef.current.micOffsetMs + delta, -300, 300) });
                }
              : undefined
          }
          nudgeDisabled={navBusy}
          lineKey={`${clip.id}:${current.lineIndex}`}
        />
        <div className="rec-status-row">
          <span className={cls('rec-dot', recPhase === 'recording' && 'is-live', recPhase === 'leadin' && 'is-leadin')} />
          <span className="small">
            {recPhase === 'listen' && 'Listen to the original line… the mic opens right after.'}
            {recPhase === 'leadin' && 'Get ready… the mic opens when the playhead starts.'}
            {recPhase === 'recording' && 'Recording now — match the pink waveform!'}
            {recPhase === 'saving' && 'Saving your take…'}
            {recPhase === 'idle' &&
              (previewing
                ? 'Playing the original line (hint)…'
                : mic.playOriginal
                  ? 'Hear the clip or start recording (R) — the original plays while you record. Copy its timing and shape.'
                  : 'Hear the clip, start recording (R), then copy the waveform shape with your voice.')}
          </span>
        </div>

      </div>

      <div className="rec-panel">
        <div className="card cv-rail">
          <div className="cv-rail-head">
            <span className="cv-rail-title">
              {lineName} · {myLines.length} {plural(myLines.length, 'line')} yours
            </span>
            <span>
              {takesForCurrent.length} {plural(takesForCurrent.length, 'take')}
            </span>
          </div>
          <div className="cv-clip-nav" role="group" aria-label="Your lines">
            <button
              type="button"
              className="btn cv-btn"
              onClick={() => myIndex > 0 && selectLine(myLines[myIndex - 1].lineIndex)}
              disabled={navBusy || myIndex <= 0}
              title="Go to your previous line"
            >
              ◀ Previous clip
            </button>
            <button
              type="button"
              className="btn cv-btn"
              onClick={() => myIndex >= 0 && myIndex < myLines.length - 1 && selectLine(myLines[myIndex + 1].lineIndex)}
              disabled={navBusy || myIndex < 0 || myIndex >= myLines.length - 1}
              title="Go to your next line"
            >
              Next clip ▶
            </button>
          </div>
          {micState === 'starting' && <Spinner label="Opening your microphone…" />}
          {micState === 'error' && (
            <div className="alert alert-err" role="alert">
              <strong>Mic problem:</strong> {micError}
              <div className="btn-row">
                <button type="button" className="btn btn-sm" onClick={() => onOpenMicSettings?.()}>
                  🎤 Mic settings
                </button>
              </div>
            </div>
          )}
          {micState === 'ready' && (
            <>
              <div className="record-actions">
                {recPhase === 'idle' ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-yellow cv-btn cv-btn-rec"
                      onClick={() => startRecord(true)}
                      disabled={previewing || atLimit}
                    >
                      <span className="cv-rec-dot" aria-hidden="true" />
                      {takesForCurrent.length === 0 ? 'Listen & record' : 'Listen & retake'}
                    </button>
                    <button
                      type="button"
                      className="btn cv-btn cv-btn-rec"
                      onClick={() => startRecord(false)}
                      disabled={previewing || atLimit}
                      title="Skip the listen step and record over the silent waveform guide"
                    >
                      <span className="cv-rec-dot" aria-hidden="true" />
                      Start recording
                      <kbd className="cv-key">R</kbd>
                    </button>
                    <button
                      type="button"
                      className="btn cv-btn"
                      onClick={() => latestTake && playTake(latestTake)}
                      disabled={!latestTake || busy || previewing}
                    >
                      {latestTake && playingTake === latestTake.id ? '■ Stop recording' : '▶ Play recording'}
                    </button>
                    <button type="button" className="btn cv-btn" onClick={hearOriginal} disabled={recPhase !== 'idle'}>
                      {previewing ? '■ Stop clip' : '▶ Hear clip'}
                    </button>
                    {onOpenMicSettings && (
                      <button type="button" className="btn cv-btn" onClick={onOpenMicSettings} disabled={busy || previewing}>
                        <span className="cv-led-dot" aria-hidden="true" />
                        Mic settings
                      </button>
                    )}
                  </>
                ) : recPhase === 'saving' ? (
                  <button type="button" className="btn cv-btn" disabled>
                    Saving…
                  </button>
                ) : (
                  <button type="button" className="btn cv-btn cv-btn-stop" onClick={cancelTake}>
                    <span className="cv-rec-dot is-on" aria-hidden="true" />
                    Stop recording
                  </button>
                )}
              </div>
              <p className="small muted cv-rail-note">
                {atLimit
                  ? `Retake limit reached (${maxTakes} ${plural(maxTakes, 'take')} per line). Star your best take, or delete one to record again.`
                  : `${takesForCurrent.length} of ${maxTakes === 50 ? 'unlimited' : maxTakes} ${plural(maxTakes, 'take')} used.`}{' '}
                Nothing leaves your browser until a take finishes.
              </p>
            </>
          )}
          {onMic && (
            <button
              type="button"
              className={cls('btn cv-btn cv-original-toggle', mic.playOriginal && 'is-on')}
              aria-pressed={!!mic.playOriginal}
              onClick={() => onMic({ ...micRef.current, playOriginal: !micRef.current.playOriginal })}
              disabled={busy}
              title="Play the original clip audio while you record (use headphones to avoid echo)"
            >
              <span aria-hidden="true">{mic.playOriginal ? '🔊' : '🔇'}</span>
              Original during recording: {mic.playOriginal ? 'On' : 'Off'}
            </button>
          )}
        </div>

        <div className="line-tabs" role="tablist" aria-label="Your lines">
          {myLines.map((l, i) => {
            const has = room.takes.some((t) => t.playerId === me && t.lineIndex === l.lineIndex);
            return (
              <button
                key={l.lineIndex}
                type="button"
                role="tab"
                aria-selected={current.lineIndex === l.lineIndex}
                className={cls('line-tab', current.lineIndex === l.lineIndex && 'is-active', has && 'has-take')}
                disabled={busy}
                onClick={() => selectLine(l.lineIndex)}
              >
                <span className="line-tab-num">{has ? '✓' : i + 1}</span>
                <span className="line-tab-name">{l.label}</span>
              </button>
            );
          })}
        </div>

        <div className="card line-card">
          <div className="line-head">
            <div>
              <span className="eyebrow">{lineName}</span>
              <div className="small muted">
                The pink waveform is the original line. Your take draws in teal on top — match its timing and loudness shape.
              </div>
              <div className="small muted">
                This round every player records their own lines, so everyone voices a different part at the premiere.
              </div>
            </div>
          </div>
        </div>

        <div className="card takes-card">
          <div className="card-head">
            <h3>Your takes for this line</h3>
            <span className="small muted">★ = plays at the premiere (one take per line)</span>
          </div>
          {takesForCurrent.length === 0 && <p className="small muted">No takes yet. Hit record when you are ready!</p>}
          <div className="take-list">
            {takesForCurrent.map((t, i) => (
              <div key={t.id} className={cls('take-row', t.starred && 'is-starred')}>
                <span className="take-num">Take {i + 1}</span>
                <ScorePill score={t.score} />
                <span className="small muted take-label">{scoreLabel(t.score)}</span>
                <span className="take-actions">
                  <button type="button" className="btn btn-sm" onClick={() => playTake(t)} disabled={busy}>
                    {playingTake === t.id ? '■ Stop' : '▶ Play'}
                  </button>
                  <button
                    type="button"
                    className={cls('btn btn-sm', t.starred ? 'btn-yellow' : 'btn-ghost')}
                    onClick={() => void act('take:star', { takeId: t.id }, 'Starred for the premiere.')}
                    disabled={t.starred || busy}
                    aria-label={`Use take ${i + 1} at the premiere`}
                  >
                    {t.starred ? '★ Best' : '☆ Star'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => recordAnotherCheck(t)}
                    disabled={busy}
                    aria-label={`Delete take ${i + 1}`}
                    title="Delete this take"
                  >
                    🗑
                  </button>
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="finish-bar">
          <div className="start-info">
            <strong>
              {allCovered ? 'All your lines have a take!' : `${missingCount} of your ${plural(missingCount, 'line')} still need a take`}
            </strong>
            <span className="small muted">
              {room.settings.inTurns
                ? 'When you finish your turn, the next player gets a turn.'
                : 'Each player records their own lines. When everyone finishes, the premiere starts.'}
            </span>
          </div>
          <div className="btn-row wrap">
            {nextMissing && nextMissing.lineIndex !== current.lineIndex && (
              <button type="button" className="btn" onClick={() => selectLine(nextMissing.lineIndex)} disabled={busy}>
                Next open line →
              </button>
            )}
            <button type="button" className="btn btn-big btn-pink" onClick={() => void finish()} disabled={!canFinish || finishing || busy}>
              {finishing ? 'Finishing…' : '✅ Finish my takes'}
            </button>
            {isHost && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => void act('premiere:force', {}, 'Skipping to the premiere…')}
                title="Host: start the premiere now, even if some takes are missing"
              >
                Skip to premiere ⏭
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
