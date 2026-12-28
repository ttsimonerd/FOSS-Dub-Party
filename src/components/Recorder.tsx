import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MicPrefs, RoomState, TakeMeta } from '../types';
import { acquireMic, captureLine, micErrorMessage, type CaptureHandle, type MicSession } from '../lib/audio';
import { emit } from '../lib/socket';
import { toast } from '../lib/toast';
import { getAudioCtx, speakGibberish, stopNodes, unlockAudio } from '../lib/voice';
import { act } from '../lib/actions';
import { Avatar, ScorePill, Spinner } from './Bits';
import { Stage } from './Stage';
import { cls, linesForPlayer, plural, scoreLabel } from '../lib/util';

type Props = {
  room: RoomState;
  me: string;
  isHost: boolean;
  mic: MicPrefs;
  onOpenMicSettings?: () => void;
};

type RecPhase = 'idle' | 'leadin' | 'recording' | 'saving';

const LEAD = 0.5;
const TAIL = 0.45;

export function Recorder({ room, me, isHost, mic, onOpenMicSettings }: Props) {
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

  const sessionRef = useRef<MicSession | null>(null);
  const handleRef = useRef<CaptureHandle | null>(null);
  const rafRef = useRef(0);
  const beginRef = useRef(0);
  const guideNodesRef = useRef<AudioScheduledSourceNode[]>([]);
  const previewNodesRef = useRef<AudioScheduledSourceNode[]>([]);
  const previewRafRef = useRef(0);
  const previewingRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const recPhaseRef = useRef<RecPhase>('idle');
  recPhaseRef.current = recPhase;
  const activeLineRef = useRef<number | null>(null);
  activeLineRef.current = activeLine;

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
    const missing = myLines.find((l) => !room.takes.some((t) => t.playerId === me && t.lineIndex === l.lineIndex));
    setActiveLine((missing ?? myLines[0]).lineIndex);
    // Only re-pick when the line set or clip changes; take updates must not reset the tab.
  }, [myLines.length, room.clip.id]);

  // Keep the stage parked on the active line while idle.
  useEffect(() => {
    if (!current) return;
    if (recPhaseRef.current !== 'idle' || previewingRef.current) return;
    setStageTime(current.line.start);
    const v = videoRef.current;
    if (v && !clip.builtin) {
      try {
        v.pause();
        v.muted = true;
        v.currentTime = current.line.start;
      } catch {
        /* ignore */
      }
    }
  }, [current, clip.builtin]);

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
        sessionRef.current = s;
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
      cancelAnimationFrame(rafRef.current);
      cancelAnimationFrame(previewRafRef.current);
      stopNodes(guideNodesRef.current);
      stopNodes(previewNodesRef.current);
      sess?.stop();
      sessionRef.current = null;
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
    stopNodes(previewNodesRef.current);
    const v = videoRef.current;
    if (v && !clip.builtin) {
      v.pause();
      v.muted = true;
    }
  }, [clip.builtin]);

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

  const hearOriginal = () => {
    if (!current || recPhase !== 'idle') return;
    if (previewing) {
      stopPreview();
      setStageTime(current.line.start);
      return;
    }
    stopTakePlayback();
    unlockAudio();
    const line = current.line;
    const dur = line.end - line.start;
    const begin = performance.now();
    previewingRef.current = true;
    setPreviewing(true);
    const ctx = getAudioCtx();
    const v = videoRef.current;
    if (clip.builtin) {
      previewNodesRef.current = speakGibberish(ctx, line.text, {
        pitch: current.character.pitch,
        when: ctx.currentTime + 0.06,
        duration: dur,
        volume: 0.6,
      });
    } else if (v) {
      v.muted = false;
      v.volume = 0.9;
      try {
        v.currentTime = line.start;
      } catch {
        /* ignore */
      }
      void v.play().catch(() => undefined);
    }
    const tick = () => {
      if (!previewingRef.current) return;
      const elapsed = (performance.now() - begin) / 1000;
      const t = clip.builtin ? line.start + elapsed : v?.currentTime ?? line.start + elapsed;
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

  const startRecord = () => {
    const cur = currentRef.current;
    const sess = sessionRef.current;
    if (!cur || !sess) {
      toast('Your microphone is not ready yet.', 'err');
      return;
    }
    if (recPhaseRef.current !== 'idle') return;
    stopTakePlayback();
    if (previewingRef.current) stopPreview();
    unlockAudio();

    const line = cur.line;
    const lineDur = line.end - line.start;
    const video = videoRef.current;

    const handle = captureLine(
      {
        stream: sess.recordStream,
        analyser: sess.analyser,
        lineDuration: lineDur,
        leadSec: LEAD,
        tailSec: TAIL,
        play: (lead) => {
          const ctx = getAudioCtx();
          if (room.settings.guideVoice) {
            if (clip.builtin) {
              guideNodesRef.current = speakGibberish(ctx, line.text, {
                pitch: cur.character.pitch,
                when: ctx.currentTime + 0.06 + lead,
                duration: lineDur,
                volume: 0.28,
              });
            } else if (video) {
              video.muted = false;
              video.volume = 0.25;
              try {
                video.currentTime = line.start - lead;
              } catch {
                /* ignore */
              }
              void video.play().catch(() => undefined);
            }
          } else if (video) {
            video.muted = true;
            try {
              video.currentTime = line.start - lead;
            } catch {
              /* ignore */
            }
            void video.play().catch(() => undefined);
          }
          setRecPhase('leadin');
          beginRef.current = performance.now();
          const tick = () => {
            const elapsed = (performance.now() - beginRef.current) / 1000;
            let t = line.start - lead + elapsed;
            if (!clip.builtin && video && !video.paused) t = video.currentTime;
            setStageTime(Math.max(0, Math.min(clip.duration, t)));
            if (elapsed < lead) setRecPhase('leadin');
            else if (elapsed < lead + lineDur + TAIL) setRecPhase('recording');
            if (elapsed >= lead + lineDur + TAIL) return;
            rafRef.current = requestAnimationFrame(tick);
          };
          rafRef.current = requestAnimationFrame(tick);
        },
        onFinishVisual: () => {
          cancelAnimationFrame(rafRef.current);
          stopNodes(guideNodesRef.current);
          if (video) {
            video.pause();
            video.muted = true;
          }
          setStageTime(line.end);
          setRecPhase('idle');
        },
      });
    handleRef.current = handle;

    void handle.promise.then(async (res) => {
      handleRef.current = null;
      if (!res) {
        setRecPhase('idle');
        return;
      }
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
          offsetMs: mic.micOffsetMs,
        });
        if (ack.error) {
          toast(ack.error, 'err');
          setRecPhase('idle');
          return;
        }
        const firstTake = takesForCurrent.length === 0;
        toast(`Take saved! Timing score ${res.score} — ${scoreLabel(res.score)}.`, 'ok');
        setRecPhase('idle');
        setActiveLine((curActive) => {
          if (!firstTake) return curActive;
          const has = (idx: number) =>
            room.takes.some((t) => t.playerId === me && t.lineIndex === idx) || idx === cur.lineIndex;
          const remaining = myLines.find((l) => !has(l.lineIndex));
          return remaining ? remaining.lineIndex : curActive;
        });
      } catch {
        toast('Could not save that take. Try recording again.', 'err');
        setRecPhase('idle');
      }
    });
  };

  const cancelTake = () => {
    handleRef.current?.cancel();
    handleRef.current = null;
    cancelAnimationFrame(rafRef.current);
    stopNodes(guideNodesRef.current);
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.muted = true;
    }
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

  const allDone = myLines.length > 0 && myLines.every((l) => room.takes.some((t) => t.playerId === me && t.lineIndex === l.lineIndex));
  const missingCount = myLines.filter((l) => !room.takes.some((t) => t.playerId === me && t.lineIndex === l.lineIndex)).length;

  const finish = async () => {
    if (!allDone || finishing) return;
    setFinishing(true);
    stopTakePlayback();
    if (previewing) stopPreview();
    await act('player:done', { done: true });
    setFinishing(false);
  };

  if (!current) {
    return (
      <div className="card empty-card">
        <h3>No lines assigned</h3>
        <p className="muted">You are watching this round as a spectator. Hang tight for the premiere!</p>
      </div>
    );
  }

  const line = current.line;
  const lineDur = line.end - line.start;
  const karaoke = Math.max(0, Math.min(1, (stageTime - line.start) / lineDur));
  const inLine = stageTime >= line.start && stageTime <= line.end;
  const activeIds = inLine && (recPhase === 'recording' || previewing) ? [current.character.id] : [];
  const atLimit = takesForCurrent.length >= maxTakes;
  const busy = recPhase !== 'idle';
  const nextMissing = myLines.find((l) => !room.takes.some((t) => t.playerId === me && t.lineIndex === l.lineIndex));

  return (
    <div className="recorder">
      <div className="rec-stage card">
        <div className="rec-stage-head">
          <div className="rec-now">
            <span className="eyebrow">{room.settings.inTurns ? 'Your turn — record your lines' : 'Blind recording'}</span>
            <h2>
              {current.character.name} <span className="muted">· your line {myLines.findIndex((l) => l.lineIndex === current.lineIndex) + 1} of {myLines.length}</span>
            </h2>
          </div>
          {room.settings.guideVoice && <span className="pill pill-ghost small">🎧 guide voice on</span>}
        </div>
        <Stage
          clip={clip}
          time={stageTime}
          activeIds={activeIds}
          videoRef={videoRef}
          syncVideo={false}
          cover={room.settings.noPreview ? 'Blind take — no peeking' : undefined}
        />
        <div className="karaoke">
          <div className="karaoke-cue" style={{ left: `${Math.max(0, Math.min(100, ((line.start - (line.start - LEAD)) / (LEAD + lineDur + TAIL + 0.4)) * 100))}%` }} />
          <div className="karaoke-fill" style={{ width: `${karaoke * 100}%` }} />
        </div>
        <div className="rec-status-row">
          <span className={cls('rec-dot', recPhase === 'recording' && 'is-live', recPhase === 'leadin' && 'is-leadin')} />
          <span className="small">
            {recPhase === 'leadin' && 'Get ready… the mic opens when the cue starts.'}
            {recPhase === 'recording' && 'Recording now — go!'}
            {recPhase === 'saving' && 'Saving your take…'}
            {recPhase === 'idle' && (previewing ? 'Playing the original line…' : `Cue starts at ${line.start.toFixed(1)}s — lead-in is ${LEAD.toFixed(1)}s.`)}
          </span>
        </div>
      </div>

      <div className="rec-panel">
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
                <Avatar emoji={l.character.emoji} color={l.character.color} size={22} />
                <span className="line-tab-name">{l.character.name}</span>
              </button>
            );
          })}
        </div>

        <div className="card line-card">
          <div className="line-head">
            <Avatar emoji={current.character.emoji} color={current.character.color} size={44} />
            <div>
              <span className="eyebrow">{current.character.name} says</span>
              <div className="line-time mono small muted">
                {line.start.toFixed(2)}s → {line.end.toFixed(2)}s · {lineDur.toFixed(1)}s
              </div>
            </div>
          </div>
          <p className="line-text">“{line.text}”</p>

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
                  <button
                    type="button"
                    className="btn btn-big btn-yellow"
                    onClick={startRecord}
                    disabled={previewing || atLimit || takesForCurrent.length >= maxTakes}
                  >
                    🎙 {takesForCurrent.length === 0 ? 'Record line' : 'Retake'}
                  </button>
                ) : recPhase === 'saving' ? (
                  <button type="button" className="btn btn-big" disabled>
                    Saving…
                  </button>
                ) : (
                  <button type="button" className="btn btn-big btn-danger" onClick={cancelTake}>
                    ■ Stop
                  </button>
                )}
                <button type="button" className="btn" onClick={hearOriginal} disabled={recPhase !== 'idle'}>
                  {previewing ? '■ Stop original' : '🎧 Hear original'}
                </button>
                {onOpenMicSettings && (
                  <button type="button" className="btn btn-ghost" onClick={onOpenMicSettings} disabled={busy || previewing}>
                    🎤 Mic
                  </button>
                )}
              </div>
              <p className="small muted">
                {atLimit
                  ? `Retake limit reached (${maxTakes} ${plural(maxTakes, 'take')} per line). Star your best take, or delete one to record again.`
                  : `${takesForCurrent.length} of ${maxTakes === 50 ? 'unlimited' : maxTakes} ${plural(maxTakes, 'take')} used.`}{' '}
                Nothing leaves your browser until a take finishes.
              </p>
            </>
          )}
        </div>

        <div className="card takes-card">
          <div className="card-head">
            <h3>Your takes for this line</h3>
            <span className="small muted">★ = plays at the premiere</span>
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
                  {room.settings.retakes < 0 || takesForCurrent.length > 0 ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => recordAnotherCheck(t)}
                      disabled={busy || t.starred}
                      aria-label={`Delete take ${i + 1}`}
                      title={t.starred ? 'Star another take first to delete this one' : 'Delete this take'}
                    >
                      🗑
                    </button>
                  ) : null}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="finish-bar">
          <div className="start-info">
            <strong>
              {allDone ? 'All your lines have a take!' : `${missingCount} ${plural(missingCount, 'line')} still to record`}
            </strong>
            <span className="small muted">
              {room.settings.inTurns ? 'When you finish, the next actor gets their turn.' : 'When everyone finishes, the premiere starts automatically.'}
            </span>
          </div>
          <div className="btn-row wrap">
            {nextMissing && allDone === false && nextMissing.lineIndex !== current.lineIndex && (
              <button type="button" className="btn" onClick={() => selectLine(nextMissing.lineIndex)} disabled={busy}>
                Next open line →
              </button>
            )}
            <button type="button" className="btn btn-big btn-pink" onClick={() => void finish()} disabled={!allDone || finishing || busy}>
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
