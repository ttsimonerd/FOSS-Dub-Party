import { useEffect, useMemo, useRef, useState } from 'react';
import type { RoomState } from '../types';
import { act } from '../lib/actions';
import { getAudioCtx, preparePass, schedulePrepared, stopNodes, unlockAudio, type PreparedTake } from '../lib/audio';
import { loadClipAudio } from '../lib/guide';
import { Avatar } from './Bits';
import { Stage } from './Stage';
import { ReactionBar, useReactionKeys } from './ReactionLayer';
import { chosenTake, cls, formatTime, passCast, playerById } from '../lib/util';

type Props = { room: RoomState; me: string; isHost: boolean };

type PlayPhase = 'preparing' | 'countdown' | 'playing' | 'ended';

export function Premiere({ room, me, isHost }: Props) {
  const pre = room.premiere!;
  const passIdx = pre.currentPass;
  const pass = pre.passes[passIdx];
  const clip = room.clip;

  const [phase, setPhase] = useState<PlayPhase>('preparing');
  const [time, setTime] = useState(0);
  const [countdown, setCountdown] = useState(0);
  const [missing, setMissing] = useState(0);
  const [captions, setCaptions] = useState(true);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const sourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const rafRef = useRef(0);
  const timersRef = useRef<number[]>([]);
  const startedRef = useRef(false);
  const backingRef = useRef<AudioBuffer | null>(null);
  const takeLinesRef = useRef<Set<number>>(new Set());
  const soundModeRef = useRef<'backing' | 'video'>('video');

  const passKey = `${passIdx}:${pre.premiereAt}`;
  useReactionKeys(true);

  useEffect(() => {
    let cancelled = false;
    startedRef.current = false;
    setPhase('preparing');
    setTime(0);
    setMissing(0);
    const localTarget = Date.now() + (pre.premiereAt - room.serverNow);
    const prepare = async () => {
      let prepared: PreparedTake[] = [];
      let miss = 0;
      let backing: AudioBuffer | null = null;
      try {
        // Decode the takes and the optional background track together.
        const [r, b] = await Promise.all([
          preparePass(room, passIdx).catch(() => null),
          clip.backingUrl ? loadClipAudio(clip.backingUrl) : Promise.resolve(null),
        ]);
        if (r) {
          prepared = r.prepared;
          miss = r.missing;
        } else {
          miss = Infinity;
        }
        backing = b;
      } catch {
        miss = Infinity;
      }
      if (cancelled) return;
      backingRef.current = backing;
      takeLinesRef.current = new Set(prepared.map((p) => p.item.lineIndex));
      setMissing(Number.isFinite(miss) ? miss : 0);
      const waitMs = Math.max(120, localTarget - Date.now());
      setCountdown(Math.ceil(waitMs / 1000));
      setPhase('countdown');
      const tickCd = () => {
        if (cancelled) return;
        const left = localTarget - Date.now();
        setCountdown(Math.max(0, Math.ceil(left / 1000)));
        if (left > 200) timersRef.current.push(window.setTimeout(tickCd, 150));
      };
      tickCd();
      timersRef.current.push(
        window.setTimeout(() => {
          if (cancelled || startedRef.current) return;
          startedRef.current = true;
          unlockAudio();
          const ctx = getAudioCtx();
          const startAt = ctx.currentTime + 0.06;
          const nodes = schedulePrepared(ctx, prepared, startAt, { autoLevel: room.settings.autoLevel });
          const backing = backingRef.current;
          if (backing) {
            // Own background track: play it from the audio context so the dub takes mix over it.
            const src = ctx.createBufferSource();
            src.buffer = backing;
            src.connect(ctx.destination);
            src.start(startAt);
            nodes.push(src);
            soundModeRef.current = 'backing';
          } else {
            soundModeRef.current = 'video';
          }
          sourcesRef.current = nodes;
          const v = videoRef.current;
          if (v) {
            try {
              v.currentTime = 0;
            } catch {
              /* ignore */
            }
            v.muted = soundModeRef.current === 'backing';
            v.volume = 0.95;
            void v.play().catch(() => undefined);
          }
          const startPerf = performance.now() + Math.max(0, (startAt - ctx.currentTime) * 1000);
          setPhase('playing');
          const takeLines = takeLinesRef.current;
          const useVideoSound = soundModeRef.current === 'video';
          const loop = () => {
            if (cancelled) return;
            const t = (performance.now() - startPerf) / 1000;
            if (t >= clip.duration + 0.7) {
              setTime(clip.duration + 0.7);
              setPhase('ended');
              if (v) v.pause();
              return;
            }
            if (useVideoSound && v) {
              // Keep the clip's own sound (voice + background) audible; duck it under a played dub take.
              let target = 0.95;
              for (let i = 0; i < clip.lines.length; i++) {
                const l = clip.lines[i];
                if (t >= l.start && t < l.end && takeLines.has(i)) {
                  target = 0.2;
                  break;
                }
              }
              v.volume = Math.max(0, Math.min(1, v.volume + (target - v.volume) * 0.25));
            }
            setTime(Math.max(0, t));
            rafRef.current = requestAnimationFrame(loop);
          };
          rafRef.current = requestAnimationFrame(loop);
        }, waitMs),
      );
    };
    void prepare();
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafRef.current);
      for (const t of timersRef.current) window.clearTimeout(t);
      timersRef.current = [];
      stopNodes(sourcesRef.current);
      const v = videoRef.current;
      if (v) {
        v.pause();
        v.muted = true;
      }
    };
    // Restart the whole playback pipeline when the pass or its start time changes.
  }, [passKey]);

  const activeIndex = useMemo(() => {
    if (phase !== 'playing') return -1;
    return clip.lines.findIndex((l) => time >= l.start && time < l.end);
  }, [clip, time, phase]);
  const activeLine = activeIndex >= 0 ? clip.lines[activeIndex] : null;
  const activeChar = activeLine ? clip.characters.find((c) => c.id === activeLine.characterId) : null;
  const mapping = useMemo(() => passCast(room, passIdx), [room, passIdx]);
  const activePlayerId = activeLine ? mapping[activeLine.characterId] : null;
  const activePlayer = activePlayerId ? playerById(room, activePlayerId) : null;
  const activeTake = activeLine && activePlayerId ? chosenTake(room.takes, activePlayerId, activeIndex) : null;

  const passCastRows = clip.characters.map((c) => {
    const ids = room.cast[c.id] || [];
    const pid = mapping[c.id];
    const p = pid ? playerById(room, pid) : null;
    return { character: c, player: p, side: ids.length === 2 ? (ids[0] === pid ? 'A' : 'B') : null, versus: ids.length === 2 };
  });

  const isLastPass = passIdx + 1 >= pre.passes.length;

  return (
    <div className="premiere">
      <div className="premiere-head">
        <div>
          <span className="eyebrow">🎬 World premiere</span>
          <h2>
            {clip.emoji} {clip.title}
            {pre.passes.length > 1 && <span className="pass-label"> — {pass.label}</span>}
          </h2>
        </div>
        <div className="btn-row wrap center">
          {pre.passes.length > 1 && (
            <div className="pass-chips" aria-label="Premiere passes">
              {pre.passes.map((p) => (
                <span key={p.index} className={cls('pass-chip', p.index === passIdx && 'is-active', p.index < passIdx && 'is-past')}>
                  {p.index < passIdx ? '✓ ' : ''}
                  {p.label}
                </span>
              ))}
            </div>
          )}
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setCaptions((c) => !c)} aria-pressed={captions}>
            CC {captions ? 'on' : 'off'}
          </button>
          {isHost && (
            <button type="button" className="btn btn-sm" onClick={() => void act('premiere:skip', {}, 'Skipping ahead…')}>
              {isLastPass ? 'End premiere ⏭' : 'Next version ⏭'}
            </button>
          )}
        </div>
      </div>

      <div className="premiere-stage card">
        <Stage clip={clip} time={Math.min(clip.duration, time)} videoRef={videoRef} syncVideo={false} />
        {phase !== 'playing' && (
          <div className={cls('premiere-overlay', `overlay-${phase}`)}>
            {phase === 'preparing' && (
              <>
                <span className="overlay-emoji">🎞️</span>
                <strong>Rolling film…</strong>
                <span className="small">Loading the takes</span>
              </>
            )}
            {phase === 'countdown' && (
              <>
                <span className="overlay-pass">{pass.label}</span>
                <span className="overlay-count">{countdown > 0 ? countdown : 'GO'}</span>
                <strong>Live in {Math.max(1, countdown)}…</strong>
                <span className="small">Grab your popcorn and get your reaction keys ready (1–5)</span>
              </>
            )}
            {phase === 'ended' && (
              <>
                <span className="overlay-emoji">🎉</span>
                <strong>{pass.label} — that's a wrap!</strong>
                <span className="small">
                  {isLastPass ? (room.isSolo ? 'Counting your Dub Score…' : 'Voting opens in a moment…') : 'Next version is loading…'}
                </span>
              </>
            )}
          </div>
        )}
        {phase === 'playing' && (
          <div className="premiere-live">
            <span className="live-pill">
              <span className="rec-dot is-live" /> PREMIERE
            </span>
            <span className="mono small">
              {formatTime(Math.min(clip.duration, time))} / {formatTime(clip.duration)}
            </span>
          </div>
        )}
      </div>

      <div className="subtitle-bar" aria-live="polite">
        {captions && activeLine ? (
          <span>
            <b style={{ color: activeChar?.color }}>{activeChar?.name}:</b> {activeLine.text.trim() ? `“${activeLine.text}”` : '♪ ♪'}
          </span>
        ) : (
          <span className="muted small">
            {phase === 'playing' ? '♪ …' : phase === 'ended' ? 'Applause!' : 'Subtitles appear here when someone speaks.'}
          </span>
        )}
      </div>

      {missing > 0 && phase !== 'playing' && (
        <p className="small muted center">
          🎧 {missing} {missing === 1 ? 'line has' : 'lines have'} no take this pass —{' '}
          {clip.backingUrl ? 'the background track plays on its own.' : 'the original voices stay in.'}
        </p>
      )}

      <div className="premiere-bottom">
        <section className="card now-speaking">
          <span className="eyebrow">Now speaking</span>
          {activeChar && activePlayer ? (
            <div className="speaker-row">
              <Avatar emoji={activeChar.emoji} color={activeChar.color} size={58} ring />
              <div>
                <div className="speaker-char">{activeChar.name}</div>
                <div className="speaker-actor">
                  voiced by <strong style={{ color: activePlayer.color }}>{activePlayer.name}</strong>
                  {activePlayerId === me ? ' (you!)' : ''}
                  {activeTake ? ` · timing ${activeTake.score}` : ' · no take (original audio)'}
                </div>
              </div>
            </div>
          ) : (
            <div className="speaker-idle small muted">
              {phase === 'ended' ? 'The dub is complete. 🎉' : 'The stage is quiet for a moment…'}
            </div>
          )}
          <div className="premiere-reactions">
            <ReactionBar showKeys />
            <span className="small muted">Keys 1–5 send reactions to everyone.</span>
          </div>
        </section>

        <section className="card cast-strip">
          <span className="eyebrow">Cast {pre.passes.length > 1 ? `· ${pass.label}` : ''}</span>
          <div className="cast-strip-rows">
            {passCastRows.map(({ character, player, side, versus }) => (
              <div key={character.id} className={cls('cast-strip-row', activeChar?.id === character.id && 'is-speaking')}>
                <Avatar emoji={character.emoji} color={character.color} size={30} />
                <span className="cast-strip-char">{character.name}</span>
                <span className="cast-strip-arrow">→</span>
                {player ? (
                  <span className="cast-strip-player">
                    <Avatar emoji={player.emoji} color={player.color} src={player.avatarUrl} size={22} />
                    {player.name}
                    {side && <span className={cls('side-tag', side === 'A' ? 'side-a' : 'side-b')}>{versus ? `Version ${side}` : side}</span>}
                  </span>
                ) : (
                  <span className="small muted">uncast</span>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
