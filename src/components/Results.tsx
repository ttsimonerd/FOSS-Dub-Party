import { useEffect, useState } from 'react';
import type { RoomState } from '../types';
import { act } from '../lib/actions';
import { downloadBlob, renderDubWav, safeFilePart } from '../lib/audio';
import { recordRoundResult } from '../lib/stats';
import { renderShareCard } from '../lib/shareCard';
import { toast } from '../lib/toast';
import { Avatar, Progress } from './Bits';
import { ReactionBar, useReactionKeys } from './ReactionLayer';
import { buildSchedule, cls, plural, playerById, scoreLabel } from '../lib/util';

type Props = { room: RoomState; me: string; isHost: boolean };

export function Results({ room, me, isHost }: Props) {
  const res = room.results!;
  const clip = room.clip;
  const [downloading, setDownloading] = useState(false);
  const [mp4Busy, setMp4Busy] = useState(false);
  const [cardBusy, setCardBusy] = useState(false);
  const [nextBusy, setNextBusy] = useState(false);
  useReactionKeys(true);

  useEffect(() => {
    // Count this finished round once and keep local player stats in the browser.
    recordRoundResult(room, me);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room.code, res.finishedAt, me]);

  const candidates = room.candidates.map((id) => playerById(room, id)).filter((p) => p !== null);
  const scores = [...res.dubScores].sort((a, b) => b.score - a.score || b.takesCounted - a.takesCounted);

  const download = async () => {
    if (downloading) return;
    setDownloading(true);
    toast('Mixing your dub into a WAV file…', 'info');
    try {
      const blob = await renderDubWav(room);
      downloadBlob(blob, `dub-party-${safeFilePart(clip.id)}.wav`);
      toast('Download ready — check your downloads folder!', 'ok');
    } catch {
      toast('Could not render the download. Some takes may not be playable in this browser.', 'err');
    } finally {
      setDownloading(false);
    }
  };

  const downloadMp4 = async () => {
    if (mp4Busy) return;
    setMp4Busy(true);
    toast('Mixing the clip and your takes into an MP4…', 'info');
    try {
      const response = await fetch(`/api/rooms/${encodeURIComponent(room.code)}/dub.mp4`);
      if (!response.ok) {
        let message = 'Could not build the video. Try the WAV download instead.';
        try {
          const data = (await response.json()) as { error?: string };
          if (data?.error) message = data.error;
        } catch {
          /* not a JSON error */
        }
        toast(message, 'err');
        return;
      }
      const blob = await response.blob();
      downloadBlob(blob, `dub-party-${safeFilePart(clip.id)}.mp4`);
      toast('Video ready — check your downloads folder!', 'ok');
    } catch {
      toast('Could not download the video. Check your connection and try again.', 'err');
    } finally {
      setMp4Busy(false);
    }
  };

  const downloadCard = async () => {
    if (cardBusy) return;
    setCardBusy(true);
    try {
      const blob = await renderShareCard(room, me);
      downloadBlob(blob, `dub-party-${safeFilePart(clip.id)}-results.png`);
      toast('Share card ready — check your downloads folder!', 'ok');
    } catch {
      toast('Could not draw the share card. Try another browser.', 'err');
    } finally {
      setCardBusy(false);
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
          {clip.emoji} {clip.title} · {clip.lines.length} {plural(clip.lines.length, 'line')} · {candidates.length} {plural(candidates.length, 'player')}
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
            <h3>⬇️ Download &amp; share</h3>
          </div>
          <span className="small muted">Video, audio and a results card</span>
        </div>
        <div className="btn-row wrap">
          {(() => {
            const silent = buildSchedule(room).filter((s) => !s.take).length;
            return (
              <>
                <button type="button" className="btn btn-cyan" onClick={() => void downloadMp4()} disabled={mp4Busy}>
                  {mp4Busy ? 'Rendering video…' : '🎬 Download dubbed video (MP4)'}
                </button>
                <button type="button" className="btn" onClick={() => void download()} disabled={downloading}>
                  {downloading ? 'Mixing…' : '⬇️ Download full cut.wav'}
                  {silent > 0 ? ` (${silent} silent)` : ''}
                </button>
                <button type="button" className="btn" onClick={() => void downloadCard()} disabled={cardBusy}>
                  {cardBusy ? 'Drawing…' : '🖼️ Save results card (PNG)'}
                </button>
              </>
            );
          })()}
          <ReactionBar />
        </div>
        <p className="small muted">
          MP4: the clip with your chosen takes mixed by the server (needs ffmpeg). WAV: audio-only, built in your browser. PNG: a
          results card with the clip title and winners.
        </p>
      </section>

      <div className="results-foot">
        {isHost ? (
          <>
            <button type="button" className="btn btn-big btn-yellow" onClick={() => void nextRound()} disabled={nextBusy}>
              🔁 Next round
            </button>
            <span className="small muted">Back to the lobby with the same players. Swap the clip, then go again.</span>
          </>
        ) : (
          <span className="pill pill-ghost">⏳ Waiting for the host to start the next round…</span>
        )}
      </div>
    </div>
  );
}
