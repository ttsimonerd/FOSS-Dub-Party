import { useEffect, useState } from 'react';
import type { Clip, RoomState } from '../types';
import { act } from '../lib/actions';
import { toast } from '../lib/toast';
import { Avatar, Toggle } from './Bits';
import { ClipPreview } from './ClipPreview';
import { Chat } from './Chat';
import { cls, copyText, formatTime, playerById, roomLink, plural } from '../lib/util';

type Props = { room: RoomState; me: string; isHost: boolean };

export function Lobby({ room, me, isHost }: Props) {
  const [library, setLibrary] = useState<{ builtin: Clip[]; custom: Clip[] }>({ builtin: [], custom: [] });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/clips')
      .then((r) => r.json())
      .then((data) => {
        if (alive && data) setLibrary({ builtin: data.builtin || [], custom: data.custom || [] });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const clip = room.clip;
  const host = playerById(room, room.hostId);
  const activeCount = room.candidates.filter((id) => room.players.find((p) => p.id === id)?.connected).length;

  const selectClip = async (c: Clip) => {
    if (!isHost || busy) return;
    setBusy(true);
    await act('room:selectClip', c.builtin ? { builtin: true, id: c.id } : { customId: c.id });
    setBusy(false);
  };

  const setSetting = (key: string, value: boolean | number) => {
    if (!isHost) return;
    void act('room:updateSettings', { [key]: value });
  };

  const startRecording = async () => {
    if (!isHost || busy) return;
    setBusy(true);
    const ok = await act('room:startRecording', {});
    setBusy(false);
    if (!ok) return;
  };

  const shareLink = async () => {
    const ok = await copyText(roomLink(room.code));
    toast(ok ? 'Invite link copied! Send it to your friends.' : 'Could not copy. Select the code and share it manually.', ok ? 'ok' : 'err');
  };

  const customClips = library.custom;
  const builtinClips = library.builtin.length ? library.builtin : [clip];
  const selected = (c: Clip) => c.id === clip.id && !!c.builtin === !!clip.builtin;

  return (
    <div className="lobby">
      <div className="lobby-main">
        <section className="card card-stage">
          <div className="card-head">
            <div>
              <span className="eyebrow">Now auditioning</span>
              <h2 className="clip-title">
                <span className="clip-emoji">{clip.emoji}</span> {clip.title}
              </h2>
            </div>
            <div className="meta-row">
              <span className="pill">💬 {clip.lines.length} {plural(clip.lines.length, 'line')}</span>
              <span className="pill">⏱ {formatTime(clip.duration)}</span>
            </div>
          </div>
          <ClipPreview
            clip={clip}
            cover={
              room.settings.noPreview && !room.isSolo
                ? 'No Preview is ON'
                : room.settings.noPreview && room.isSolo
                  ? 'No Preview is ON'
                  : undefined
            }
          />
          <p className="clip-tagline">{clip.tagline}</p>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <span className="eyebrow">Clip library</span>
              <h3>{isHost ? 'Pick the clip' : 'The host picks the clip'}</h3>
            </div>
            {!isHost && <span className="small muted">You can still play the original above 🎧</span>}
          </div>
          <div className="clip-grid">
            {builtinClips.map((c) => (
              <button
                key={c.id}
                type="button"
                className={cls('clip-card', selected(c) && 'is-selected')}
                onClick={() => void selectClip(c)}
                disabled={!isHost || busy}
                aria-pressed={selected(c)}
              >
                <span className="clip-card-emoji">{c.emoji}</span>
                <span className="clip-card-title">{c.title}</span>
                <span className="clip-card-meta">
                  {c.lines.length} lines · {formatTime(c.duration)}
                </span>
                {selected(c) && <span className="clip-card-badge">Selected</span>}
              </button>
            ))}
            {customClips.map((c) => (
              <button
                key={c.id}
                type="button"
                className={cls('clip-card', 'clip-card-custom', selected(c) && 'is-selected')}
                onClick={() => void selectClip(c)}
                disabled={!isHost || busy}
                aria-pressed={selected(c)}
              >
                <span className="clip-card-emoji">{c.emoji}</span>
                <span className="clip-card-title">{c.title}</span>
                <span className="clip-card-meta">
                  🎬 community clip · {c.lines.length} lines · {formatTime(c.duration)}
                </span>
                {selected(c) && <span className="clip-card-badge">Selected</span>}
              </button>
            ))}
          </div>
          <p className="small muted">
            Want your own scene here?{' '}
            <a href="/maker" className="link">
              Make a clip from any video →
            </a>
          </p>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <span className="eyebrow">Party settings</span>
              <h3>How this round plays</h3>
            </div>
            {!isHost && <span className="pill pill-ghost">Host only</span>}
          </div>
          <div className="settings-grid">
            {!room.isSolo && (
              <Toggle
                label="In Turns"
                hint="One player records at a time; everyone else hangs out in the green room."
                checked={room.settings.inTurns}
                onChange={(v) => setSetting('inTurns', v)}
                disabled={!isHost}
              />
            )}
            <Toggle
              label="Auto-level"
              hint="Quiet takes are lifted toward the scene's loudness at the premiere."
              checked={room.settings.autoLevel}
              onChange={(v) => setSetting('autoLevel', v)}
              disabled={!isHost}
            />
            <Toggle
              label="No Preview (blind)"
              hint="Hide the scene until the premiere. Everyone sees the picture for the very first time together."
              checked={room.settings.noPreview}
              onChange={(v) => setSetting('noPreview', v)}
              disabled={!isHost}
            />
            {!room.isSolo && (
              <Toggle
                label="Public party"
                hint="List this room in Find a Party so anyone can join the lobby."
                checked={room.settings.isPublic}
                onChange={(v) => setSetting('isPublic', v)}
                disabled={!isHost}
              />
            )}
            <div className="retakes-row">
              <label htmlFor="retakes-select" className="toggle-label">
                Retakes per line
              </label>
              <select
                id="retakes-select"
                value={room.settings.retakes}
                disabled={!isHost}
                onChange={(e) => setSetting('retakes', Number(e.target.value))}
              >
                <option value={0}>None (1 take)</option>
                <option value={1}>1 retake (2 takes)</option>
                <option value={2}>2 retakes (3 takes)</option>
                <option value={3}>3 retakes (4 takes)</option>
                <option value={4}>4 retakes (5 takes)</option>
                <option value={-1}>Unlimited</option>
              </select>
            </div>
          </div>
        </section>
      </div>

      <aside className="lobby-side">
        <section className="card invite-card">
          <span className="eyebrow">{room.isSolo ? 'Solo run' : 'Invite your friends'}</span>
          {!room.isSolo && (
            <>
              <div className="invite-code" aria-label={`Party code ${room.code}`}>
                {room.code.split('').map((ch, i) => (
                  <span key={i} className="code-letter">
                    {ch}
                  </span>
                ))}
              </div>
              <div className="btn-row wrap">
                <button type="button" className="btn btn-sm btn-cyan" onClick={() => void shareLink()}>
                  🔗 Copy invite link
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    const ok = await copyText(room.code);
                    toast(ok ? `Code ${room.code} copied!` : 'Could not copy the code.', ok ? 'ok' : 'err');
                  }}
                >
                  Copy code
                </button>
              </div>
            </>
          )}
          {room.isSolo ? (
            <p className="small muted">Solo run: you voice every line. Great for testing your mic and warming up.</p>
          ) : room.isPublic ? (
            <p className="small muted">🌐 Public party — anyone can find it in Find a Party.</p>
          ) : (
            <p className="small muted">🔒 Friends only — only people with the code or link can join.</p>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <h3>
              Players <span className="count-badge">{room.players.length}</span>
            </h3>
            {!room.isSolo && <span className="small muted">up to {room.maxPlayers}</span>}
          </div>
          <div className="player-list">
            {room.players.map((p) => (
              <div key={p.id} className={cls('player-row', !p.connected && 'is-offline')}>
                <Avatar emoji={p.emoji} color={p.color} src={p.avatarUrl} size={34} />
                <span className="player-row-name">
                  {p.name}
                  {p.id === me && <span className="you-tag">you</span>}
                </span>
                {p.isHost && <span className="pill pill-yellow small">👑 Host</span>}
                {!p.connected && <span className="pill pill-ghost small">offline</span>}
                {isHost && p.id !== me && room.phase === 'lobby' && (
                  <button
                    type="button"
                    className="chip-x"
                    aria-label={`Remove ${p.name} from the party`}
                    onClick={() => void act('room:kick', { playerId: p.id }, `${p.name} was removed from the party.`)}
                  >
                    ✕
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>

        {!room.isSolo && (
          <section className="card">
            <div className="card-head">
              <h3>Lobby chat</h3>
            </div>
            <Chat room={room} compact />
          </section>
        )}
      </aside>

      <div className="start-bar">
        <div className="start-info">
          <strong>
            {activeCount === 0
              ? 'Waiting for players to connect'
              : `${activeCount} ${plural(activeCount, 'player')} ready · ${room.settings.inTurns ? 'In Turns' : 'Everyone records at once'}`}
          </strong>
          <span className="small muted">
            {room.isSolo
              ? 'You will record every line yourself, then watch your premiere.'
              : 'Each player gets their own lines to record — no one hears the others until the premiere.'}
          </span>
        </div>
        {isHost ? (
          <button type="button" className="btn btn-big btn-yellow" onClick={() => void startRecording()} disabled={busy || activeCount === 0}>
            🎬 Start recording
          </button>
        ) : (
          <span className="pill pill-ghost">⏳ Waiting for {host?.name || 'the host'} to start…</span>
        )}
      </div>
    </div>
  );
}
