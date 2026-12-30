import { useEffect, useState } from 'react';
import type { RoomState } from '../types';
import { act } from '../lib/actions';
import { toast } from '../lib/toast';
import { Avatar } from './Bits';
import { ReactionBar, useReactionKeys } from './ReactionLayer';
import { cls, formatTime, plural, playerById } from '../lib/util';

type Props = { room: RoomState; me: string; isHost: boolean };

export function Voting({ room, me, isHost }: Props) {
  const voting = room.voting!;
  const clip = room.clip;
  const [myBest, setMyBest] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(() => Math.max(0, Math.round((voting.endsAt - voting.startedAt) / 1000)));
  useReactionKeys(true);

  useEffect(() => {
    const endLocal = Date.now() + (voting.endsAt - room.serverNow);
    const tick = () => setLeft(Math.max(0, Math.round((endLocal - Date.now()) / 1000)));
    tick();
    const t = window.setInterval(tick, 500);
    return () => window.clearInterval(t);
    // Resync the countdown only when the server moves the end time.
  }, [voting.endsAt]);

  const eligible = room.players.filter((p) => p.connected);
  const candidates = room.candidates.map((id) => playerById(room, id)).filter((p) => p !== null);
  const votedBest = eligible.filter((p) => voting.votedBest.includes(p.id)).length;
  const canSelfVote = candidates.filter((c) => c.id !== me).length === 0;

  const voteBest = async (pid: string) => {
    if (busy || pid === myBest) return;
    setBusy(true);
    const ok = await act('vote:best', { playerId: pid });
    setBusy(false);
    if (ok) {
      setMyBest(pid);
      toast('Best Voice vote locked in! You can change it until voting closes.', 'ok');
    }
  };

  return (
    <div className="voting">
      <div className="voting-head">
        <div>
          <span className="eyebrow">Voting is open</span>
          <h2>Who stole the show?</h2>
          <p className="muted small">
            Voting closes automatically when everyone has voted, or in {formatTime(left)}. Pick again any time before then.
          </p>
        </div>
        <div className="voting-actions">
          <div className="vote-progress">
            <span className="small">
              <strong>{votedBest}</strong> of {eligible.length} voted
            </span>
            <div className="voter-dots">
              {eligible.map((p) => (
                <span key={p.id} className={cls('voter-dot', voting.votedBest.includes(p.id) && 'is-voted')} title={`${p.name}${voting.votedBest.includes(p.id) ? ' voted' : ' has not voted'}`}>
                  <Avatar emoji={p.emoji} color={p.color} src={p.avatarUrl} size={26} />
                </span>
              ))}
            </div>
          </div>
          {isHost && (
            <button type="button" className="btn btn-yellow" onClick={() => void act('vote:finish', {}, 'Closing voting…')}>
              Close voting & show results
            </button>
          )}
        </div>
      </div>

      <section className="card">
        <div className="card-head">
          <div>
            <span className="eyebrow">Best Voice</span>
            <h3>Who did the best voice work?</h3>
          </div>
          <span className="small muted">Vote for one player{canSelfVote ? '' : ' (not yourself!)'}</span>
        </div>
        <div className="vote-grid">
          {candidates.map((p) => {
            const isMe = p.id === me;
            const blocked = isMe && !canSelfVote;
            const picked = myBest === p.id;
            return (
              <button
                key={p.id}
                type="button"
                className={cls('vote-card', picked && 'is-picked', blocked && 'is-blocked')}
                onClick={() => void voteBest(p.id)}
                disabled={busy || blocked}
                aria-pressed={picked}
              >
                <Avatar emoji={p.emoji} color={p.color} src={p.avatarUrl} size={62} dim={!p.connected} ring={picked} />
                <span className="vote-name">
                  {p.name}
                  {isMe ? ' (you)' : ''}
                </span>
                <span className="small muted vote-takes">
                  {(() => {
                    const n = room.takes.filter((t) => t.playerId === p.id).length;
                    return `${n} ${plural(n, 'take')}`;
                  })()}
                </span>
                <span className={cls('vote-pick-tag', picked && 'is-picked')}>
                  {blocked ? 'That is you — pick a friend' : picked ? '★ Your pick' : 'Vote Best Voice'}
                </span>
              </button>
            );
          })}
          {candidates.length === 0 && <p className="small muted">No players to vote for.</p>}
        </div>
      </section>

      <div className="voting-foot">
        <ReactionBar />
        <span className="small muted">Keys 1–5 send reactions. Results appear the moment voting closes.</span>
      </div>
    </div>
  );
}
