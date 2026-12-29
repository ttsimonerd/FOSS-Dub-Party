import { useEffect, useMemo, useRef, useState } from 'react';
import type { RoomState } from '../types';
import { act } from '../lib/actions';
import { emit } from '../lib/socket';
import { toast } from '../lib/toast';
import { Avatar, ScorePill } from './Bits';
import { Chat } from './Chat';
import { ReactionBar } from './ReactionLayer';
import { chosenTake, cls, linesForPlayer, plural, playerById } from '../lib/util';

type Props = { room: RoomState; me: string; isHost: boolean };

export function GreenRoom({ room, me, isHost }: Props) {
  const m = room.mini;
  const [myMs, setMyMs] = useState<number | null>(null);
  const [floatEmoji, setFloatEmoji] = useState<{ id: number; emoji: string }[]>([]);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const floatId = useRef(0);

  const mePlayer = playerById(room, me);
  const isSpectator = !room.candidates.includes(me);
  const currentTurn = playerById(room, room.turnPlayerId);

  useEffect(() => {
    setMyMs(null);
  }, [m.round, m.state === 'waiting']);

  useEffect(() => {
    const a = new Audio();
    a.preload = 'auto';
    const onEnd = () => setPlayingId(null);
    a.addEventListener('ended', onEnd);
    audioRef.current = a;
    return () => {
      a.removeEventListener('ended', onEnd);
      a.pause();
      a.removeAttribute('src');
    };
  }, []);

  const progress = useMemo(
    () =>
      room.candidates
        .map((pid) => playerById(room, pid))
        .filter((p) => p !== null)
        .map((p) => {
          const lines = linesForPlayer(room, p.id);
          const recorded = lines.filter((l) => room.takes.some((t) => t.playerId === p.id && t.lineIndex === l.lineIndex)).length;
          return { player: p, total: lines.length, recorded, done: p.done };
        }),
    [room],
  );

  const allDone = progress.length > 0 && progress.every((x) => x.done);
  const actorsLeft = progress.filter((x) => !x.done).length;

  const myLines = useMemo(() => linesForPlayer(room, me), [room, me]);

  const statusTitle = isSpectator
    ? 'Green room — spectator pass'
    : room.settings.inTurns && currentTurn && currentTurn.id !== me
      ? `Waiting for ${currentTurn.name}'s turn…`
      : allDone
        ? 'Everyone is done — premiere starting!'
        : mePlayer?.done
          ? 'Your takes are in! Hang out while the others finish.'
          : 'Green room';
  const statusText = isSpectator
    ? 'You do not have a role this round, but you can chat, play the duel, react and vote at the end.'
    : room.settings.inTurns && currentTurn && currentTurn.id !== me
      ? `${currentTurn.name} is recording their lines. When it's your turn, the recording booth opens for you.`
      : allDone
        ? 'Roll the cameras — the premiere is about to begin.'
        : mePlayer?.done
          ? `${actorsLeft} ${plural(actorsLeft, 'actor')} still recording. Play a duel or chat while you wait.`
          : 'Grab your headset — waiting for the room.';

  const myTap = m.taps[me];
  const iTapped = myTap !== undefined;

  const startDuel = () => void act('mini:start');
  const tapDuel = async () => {
    if (iTapped || (m.state !== 'waiting' && m.state !== 'go')) return;
    const res = await emit<{ ok?: boolean; ms?: number; early?: boolean; error?: string }>('mini:tap', {});
    if (res.error) {
      toast(res.error, 'err');
      return;
    }
    if (res.early) toast('Too soon! Wait for green. 😅', 'info');
    else if (res.ms != null) setMyMs(res.ms);
  };

  const duelSorted = useMemo(() => {
    const rows = Object.entries(m.taps)
      .filter(([, v]) => v >= 0)
      .sort((a, b) => a[1] - b[1]);
    return rows;
  }, [m.taps]);
  const falseStarts = Object.entries(m.taps).filter(([, v]) => v === -1);

  const emojiBurst = (e: string) => {
    const id = ++floatId.current;
    setFloatEmoji((prev) => [...prev.slice(-8), { id, emoji: e }]);
    window.setTimeout(() => setFloatEmoji((prev) => prev.filter((x) => x.id !== id)), 900);
    void emit('reaction:send', { emoji: e });
  };

  const playChosen = (takeId: string) => {
    const a = audioRef.current;
    if (!a) return;
    if (playingId === takeId) {
      a.pause();
      setPlayingId(null);
      return;
    }
    a.src = `/api/takes/${takeId}`;
    a.currentTime = 0;
    setPlayingId(takeId);
    void a.play().catch(() => {
      setPlayingId(null);
      toast('Could not play that take.', 'err');
    });
  };

  return (
    <div className="greenroom">
      <div className="greenroom-main">
        <section className="card">
          <div className="card-head">
            <div>
              <span className="eyebrow">Recording in progress</span>
              <h2>{statusTitle}</h2>
              <p className="muted small">{statusText}</p>
            </div>
            {isHost && (
              <button
                type="button"
                className="btn"
                onClick={() => void act('premiere:force', {}, 'Skipping to the premiere…')}
                title="Start the premiere now, even if some actors are still recording"
              >
                Skip to premiere ⏭
              </button>
            )}
          </div>

          {room.settings.inTurns && room.turnQueue.length > 0 && (
            <div className="turn-strip" aria-label="Turn order">
              {room.turnQueue.map((pid, i) => {
                const p = playerById(room, pid);
                if (!p) return null;
                const isNow = room.turnPlayerId === pid;
                return (
                  <div key={pid} className={cls('turn-step', isNow && 'is-now', p.done && 'is-done')}>
                    <span className="turn-num">{p.done ? '✓' : isNow ? '🎙' : i + 1}</span>
                    <Avatar emoji={p.emoji} color={p.color} src={p.avatarUrl} size={28} dim={!p.connected} />
                    <span>{p.name}</span>
                  </div>
                );
              })}
            </div>
          )}

          <div className="actor-progress">
            {progress.map(({ player: p, total, recorded, done }) => {
              const roleIds = Object.entries(room.cast)
                .filter(([, ids]) => ids.includes(p.id))
                .map(([cid]) => cid);
              const castChars = room.clip.characters.filter((c) => roleIds.includes(c.id));
              const recordingNow = !done && p.connected && (room.settings.inTurns ? room.turnPlayerId === p.id : true);
              return (
                <div key={p.id} className={cls('actor-row', done && 'is-done', recordingNow && 'is-recording')}>
                  <Avatar emoji={p.emoji} color={p.color} src={p.avatarUrl} size={36} dim={!p.connected} />
                  <div className="actor-info">
                    <strong>
                      {p.name}
                      {p.id === me && <span className="you-tag">you</span>}
                    </strong>
                    <span className="small muted">
                      {castChars.map((c) => `${c.emoji} ${c.name}`).join(' · ') || 'Spectator'}
                    </span>
                  </div>
                  <div className="actor-state">
                    {done ? (
                      <span className="pill pill-green small">✅ Done</span>
                    ) : recordingNow ? (
                      <span className="pill pill-pink small">🎙 {room.settings.inTurns && p.id !== me ? 'Recording' : 'Recording now'}</span>
                    ) : !p.connected ? (
                      <span className="pill pill-ghost small">offline</span>
                    ) : (
                      <span className="pill small">
                        {recorded}/{total} lines
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
            {progress.length === 0 && <p className="small muted">No actors cast yet.</p>}
          </div>
        </section>

        <section className={cls('card duel-card', `duel-${m.state}`)}>
          <div className="card-head">
            <div>
              <span className="eyebrow">Green room mini-game</span>
              <h3>⚡ Reaction Duel</h3>
            </div>
            <span className="pill pill-ghost small">Round {m.round || 1}</span>
          </div>
          <p className="small muted">
            When the circle turns <strong className="green-text">GREEN</strong>, tap as fast as you can. Tap while it is red and it is a
            false start!
          </p>

          {m.state === 'idle' && (
            <div className="duel-idle">
              <span className="duel-emoji">🟢</span>
              <button type="button" className="btn btn-big btn-cyan" onClick={startDuel}>
                Start a duel
              </button>
              <span className="small muted">Anyone can start one while actors record.</span>
            </div>
          )}

          {m.state === 'waiting' && (
            <button type="button" className={cls('duel-btn', 'is-waiting', myTap === -1 && 'is-out')} onPointerDown={() => void tapDuel()}>
              {myTap === -1 ? '😅 Too soon — you are out this round' : 'Wait for green…'}
              <span className="duel-sub">Do not tap yet!</span>
            </button>
          )}

          {m.state === 'go' && (
            <button type="button" className={cls('duel-btn', 'is-go', iTapped && 'is-tapped')} onPointerDown={() => void tapDuel()}>
              {iTapped ? (myTap === -1 ? 'False start 😅' : `You: ${myTap} ms`) : 'TAP NOW!'}
              <span className="duel-sub">{iTapped ? 'Waiting for the others…' : 'Go go go!'}</span>
            </button>
          )}

          {m.state === 'done' && (
            <div className="duel-results">
              <ol className="duel-list">
                {duelSorted.map(([pid, ms], i) => {
                  const p = playerById(room, pid);
                  if (!p) return null;
                  return (
                    <li key={pid} className={cls('duel-rank', i === 0 && 'is-winner')}>
                      <span className="duel-place">{i === 0 ? '🏆' : `#${i + 1}`}</span>
                      <Avatar emoji={p.emoji} color={p.color} src={p.avatarUrl} size={26} />
                      <span className="duel-name">
                        {p.name}
                        {pid === me ? ' (you)' : ''}
                      </span>
                      <span className="mono">{ms} ms</span>
                    </li>
                  );
                })}
                {duelSorted.length === 0 && <li className="small muted">Nobody tapped in time. Bold strategy.</li>}
              </ol>
              {falseStarts.length > 0 && (
                <p className="small muted">
                  False starts:{' '}
                  {falseStarts
                    .map(([pid]) => playerById(room, pid)?.name || 'Someone')
                    .join(', ')}
                </p>
              )}
              <button type="button" className="btn btn-cyan" onClick={startDuel}>
                ⚡ Play again
              </button>
            </div>
          )}
        </section>

        {myLines.length > 0 && (
          <section className="card">
            <div className="card-head">
              <h3>Your takes</h3>
              <span className="small muted">Starred takes play at the premiere</span>
            </div>
            <div className="take-list">
              {myLines.map((l) => {
                const take = chosenTake(room.takes, me, l.lineIndex);
                return (
                  <div key={l.lineIndex} className="my-take-row">
                    <Avatar emoji={l.character.emoji} color={l.character.color} size={28} />
                    <div className="my-take-info">
                      <span className="small muted">
                        {l.character.name} · {l.line.text.trim() ? `“${l.line.text.length > 64 ? `${l.line.text.slice(0, 64)}…` : l.line.text}”` : '♪ ♪'}
                      </span>
                    </div>
                    {take ? (
                      <>
                        <ScorePill score={take.score} />
                        <button type="button" className="btn btn-sm" onClick={() => playChosen(take.id)}>
                          {playingId === take.id ? '■ Stop' : '▶ Play'}
                        </button>
                      </>
                    ) : (
                      <span className="pill pill-ghost small">no take</span>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>

      <aside className="greenroom-side">
        <section className="card chat-card">
          <div className="card-head">
            <h3>Green room chat</h3>
            <span className="small muted">{room.players.filter((p) => p.connected).length} online</span>
          </div>
          <Chat room={room} />
        </section>

        <section className="card">
          <div className="card-head">
            <h3>Quick reactions</h3>
          </div>
          <ReactionBar />
          <div className="emoji-burst-row">
            {['🍿', '🎬', '😎', '🤞'].map((e) => (
              <button key={e} type="button" className="btn btn-sm btn-ghost" onClick={() => emojiBurst(e)}>
                {e}
              </button>
            ))}
          </div>
          <div className="burst-zone" aria-hidden="true">
            {floatEmoji.map((f) => (
              <span
                key={f.id}
                className="burst-emoji"
                style={{ left: `${20 + ((f.id * 37) % 60)}%` }}
              >
                {f.emoji}
              </span>
            ))}
          </div>
        </section>
      </aside>
    </div>
  );
}
