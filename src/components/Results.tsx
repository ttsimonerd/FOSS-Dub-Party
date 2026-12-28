import { useState } from 'react';
import type { RoomState } from '../types';
import { act } from '../lib/actions';
import { downloadBlob, renderDubWav, safeFilePart } from '../lib/audio';
import { toast } from '../lib/toast';
import { Avatar, Progress } from './Bits';
import { ReactionBar, useReactionKeys } from './ReactionLayer';
import { buildSchedule, cls, linesForPlayer, plural, playerById, scoreLabel } from '../lib/util';

type Props = { room: RoomState; me: string; isHost: boolean };

export function Results({ room, me, isHost }: Props) {
  const res = room.results!;
  const clip = room.clip;
  const [downloading, setDownloading] = useState<number | null>(null);
  const [nextBusy, setNextBusy] = useState(false);
  useReactionKeys(true);

  const candidates = room.candidates.map((id) => playerById(room, id)).filter((p) => p !== null);
  const scores = [...res.dubScores].sort((a, b) => b.score - a.score || b.takesCounted - a.takesCounted);

  const download = async (passIndex: number, label: string) => {
    if (downloading != null) return;
    setDownloading(passIndex);
    toast('Mixing your dub into a WAV file…', 'info');
    try {
      const blob = await renderDubWav(room, passIndex);
      downloadBlob(blob, `dub-party-${safeFilePart(clip.id)}-${safeFilePart(label)}.wav`);
      toast('Download ready — check your downloads folder!', 'ok');
    } catch {
      toast('Could not render the download. Some takes may not be playable in this browser.', 'err');
    } finally {
      setDownloading(null);
    }
  };

  const nextRound = async () => {
    if (nextBusy) return;
    setNextBusy(true);
    const ok = await act('room:nextRound', {}, 'Back to the lobby for the next round!');
    setNextBusy(false);
    if (!ok) return;
  };

  const bestWinners = res.bestVoice.map((id) => playerById(room, id)).filter((p) => p !== null);
  const winnerLabel =
    bestWinners.length === 0 ? 'No Best Voice votes' : bestWinners.length === 1 ? 'Best Voice' : 'Best Voice (tie)';

  return (
    <div className="results">
      <section className="results-hero">
        <span className="eyebrow">🎉 That's a wrap</span>
        <h2>
          {res.solo ? 'Solo dub complete!' : bestWinners.length ? `${bestWinners.map((p) => p.name).join(' & ')} ${bestWinners.length > 1 ? 'share' : 'takes'} Best Voice!` : 'The dub is in the can!'}
        </h2>
        <p className="muted">
          {clip.emoji} {clip.title} · {clip.lines.length} {plural(clip.lines.length, 'line')} · {candidates.length} {plural(candidates.length, 'actor')}
          {res.passLabels.length > 1 ? ` · ${res.passLabels.length} versions` : ''}
        </p>
      </section>

      {!res.solo && (
        <section className="card">
          <div className="card-head">
            <div>
              <span className="eyebrow">{winnerLabel}</span>
              <h3>🏆 Room vote</h3>
            </div>
            <span className="small muted">{res.votesCast} {plural(res.votesCast, 'vote')} cast</span>
          </div>
          {bestWinners.length > 0 && (
            <div className="winner-row">
              {bestWinners.map((p) => (
                <div key={p.id} className="winner-card">
                  <span className="winner-crown">👑</span>
                  <Avatar emoji={p.emoji} color={p.color} src={p.avatarUrl} size={64} ring />
                  <strong>{p.name}</strong>
                  <span className="small muted">
                    {res.maxVotes} {plural(res.maxVotes, 'vote')}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="tally-list">
            {candidates.map((p) => {
              const votes = res.tally[p.id] || 0;
              return (
                <div key={p.id} className="tally-row">
                  <Avatar emoji={p.emoji} color={p.color} src={p.avatarUrl} size={26} />
                  <span className="tally-name">
                    {p.name}
                    {p.id === me ? ' (you)' : ''}
                  </span>
                  <div className="tally-bar">
                    <Progress value={res.maxVotes ? votes / res.maxVotes : 0} label={`${p.name} votes`} />
                  </div>
                  <span className="mono small tally-num">{votes}</span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {Object.keys(res.vsResults).length > 0 && (
        <section className="card">
          <div className="card-head">
            <div>
              <span className="eyebrow">Versus results</span>
              <h3>⚔️ Head-to-head duels</h3>
            </div>
          </div>
          <div className="vs-results">
            {Object.entries(res.vsResults).map(([cid, r]) => {
              const ch = clip.characters.find((c) => c.id === cid);
              const a = playerById(room, r.a);
              const b = playerById(room, r.b);
              if (!ch || !a || !b) return null;
              return (
                <div key={cid} className="vs-result" style={{ borderColor: ch.color }}>
                  <div className="vs-result-head">
                    <Avatar emoji={ch.emoji} color={ch.color} size={36} />
                    <strong>{ch.name}</strong>
                  </div>
                  <div className="vs-result-sides">
                    {[a, b].map((p, i) => {
                      const votes = i === 0 ? r.votesA : r.votesB;
                      const won = r.winnerId === p.id;
                      return (
                        <div key={p.id} className={cls('vs-result-side', won && 'is-winner', r.tied && 'is-tie')}>
                          <span className={cls('vs-side', i === 0 ? 'side-a' : 'side-b')}>{i === 0 ? 'A' : 'B'}</span>
                          <Avatar emoji={p.emoji} color={p.color} src={p.avatarUrl} size={40} />
                          <strong>{p.name}</strong>
                          <span className="mono">{votes} {plural(votes, 'vote')}</span>
                          <span className="small">{r.tied ? '🤝 Tie' : won ? '🏆 Winner' : '—'}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <div>
            <span className="eyebrow">Dub Score</span>
            <h3>🎯 Cue timing leaderboard</h3>
          </div>
          <span className="small muted">Timing only — on cue starts and endings</span>
        </div>
        <div className="score-list">
          {scores.map((d, i) => {
            const p = playerById(room, d.playerId);
            if (!p) return null;
            const isCueMaster = res.cueMasters.includes(d.playerId);
            return (
              <div key={d.playerId} className={cls('score-row', isCueMaster && d.score > 0 && 'is-master')}>
                <span className="score-rank">{isCueMaster && d.score > 0 ? '🏆' : `#${i + 1}`}</span>
                <Avatar emoji={p.emoji} color={p.color} src={p.avatarUrl} size={34} />
                <div className="score-who">
                  <strong>
                    {p.name}
                    {p.id === me ? ' (you)' : ''}
                    {isCueMaster && d.score > 0 && <span className="pill pill-yellow small">🎯 Cue Master</span>}
                  </strong>
                  <span className="small muted">
                    {d.takesCounted}/{d.lines} {plural(d.lines, 'line')} counted · {scoreLabel(d.score)}
                  </span>
                </div>
                <div className="score-bar">
                  <Progress value={d.score / 100} label={`${p.name} Dub Score`} />
                </div>
                <span className="score-big mono">{d.score}</span>
              </div>
            );
          })}
        </div>
        <p className="small muted">
          Dub Score only measures timing: did your voice start on cue and end near the end of the line? Acting, accents and jokes are
          judged by the room's Best Voice vote.
        </p>
      </section>

      <section className="card results-extra">
        <div className="card-head">
          <div>
            <span className="eyebrow">Take it home</span>
            <h3>⬇️ Download your dub</h3>
          </div>
          <span className="small muted">WAV audio · built in your browser</span>
        </div>
        <div className="btn-row wrap">
          {(res.passLabels.length ? res.passLabels : ['Full cut']).map((label, i) => {
            const scheduled = buildSchedule(room, i);
            const silent = scheduled.filter((s) => !s.take).length;
            return (
              <button
                key={`${label}-${i}`}
                type="button"
                className="btn btn-cyan"
                onClick={() => void download(i, label)}
                disabled={downloading != null}
              >
                {downloading === i ? 'Mixing…' : `⬇️ ${label}.wav`}
                {silent > 0 ? ` (${silent} silent)` : ''}
              </button>
            );
          })}
          <ReactionBar />
        </div>
        <p className="small muted">
          The WAV contains every chosen take placed at its line start. Uploaded clips are audio-only here — the video stays untouched.
        </p>
      </section>

      <div className="results-foot">
        {isHost ? (
          <>
            <button type="button" className="btn btn-big btn-yellow" onClick={() => void nextRound()} disabled={nextBusy}>
              🔁 Next round — keep the cast
            </button>
            <span className="small muted">Back to the lobby with the same cast. Swap the clip or the roles, then go again.</span>
          </>
        ) : (
          <span className="pill pill-ghost">⏳ Waiting for the host to start the next round…</span>
        )}
      </div>
    </div>
  );
}
