import { useEffect, useMemo, useState } from 'react';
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
  const [picked, setPicked] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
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
  const assignedTo = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const c of clip.characters) {
      for (const pid of room.cast[c.id] || []) {
        if (!map[pid]) map[pid] = [];
        map[pid].push(c.id);
      }
    }
    return map;
  }, [clip, room.cast]);
  const unassigned = room.players.filter((p) => !assignedTo[p.id]);

  const selectClip = async (c: Clip) => {
    if (!isHost || busy) return;
    setBusy(true);
    await act('room:selectClip', c.builtin ? { builtin: true, id: c.id } : { customId: c.id });
    setBusy(false);
  };

  const toggleRole = async (characterId: string, playerId: string) => {
    if (!isHost) return;
    const cur = room.cast[characterId] || [];
    if (cur.includes(playerId)) {
      await act('cast:set', { characterId, playerIds: cur.filter((id) => id !== playerId) });
      return;
    }
    if (cur.length >= 2) {
      toast('That role already has 2 actors (a Versus duel). Remove one first.', 'err');
      return;
    }
    await act('cast:set', { characterId, playerIds: [...cur, playerId] });
  };

  const removeFromAll = async (playerId: string) => {
    if (!isHost) return;
    for (const c of clip.characters) {
      const cur = room.cast[c.id] || [];
      if (cur.includes(playerId)) await act('cast:set', { characterId: c.id, playerIds: cur.filter((id) => id !== playerId) });
    }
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
              <span className="pill">🎭 {clip.characters.length} {plural(clip.characters.length, 'role')}</span>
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
                  {c.characters.length} roles · {c.lines.length} lines · {formatTime(c.duration)}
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
                  🎬 community clip · {c.characters.length} roles · {formatTime(c.duration)}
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
              <span className="eyebrow">Casting</span>
              <h3>Who plays who?</h3>
            </div>
            {isHost && (
              <div className="btn-row wrap">
                <button type="button" className="btn btn-sm" onClick={() => void act('cast:auto')}>
                  ✨ Auto-cast
                </button>
                <button type="button" className="btn btn-sm" onClick={() => void act('cast:shuffle')}>
                  🎲 Shuffle
                </button>
                <button type="button" className="btn btn-sm" onClick={() => void act('cast:last')} disabled={!room.canRestoreCast}>
                  ↩️ Last cast
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => void act('cast:clear')}>
                  Clear
                </button>
              </div>
            )}
          </div>

          <p className="small muted cast-help">
            {isHost ? (
              <>
                Drag a player onto a role, or tap a player then tap a role. Put <strong>2 players on the same role</strong> for a
                head-to-head <strong>Versus</strong> duel — the room votes for the winner at the premiere.
              </>
            ) : (
              'The host is casting. Roles can have one actor, or two for a Versus duel. Spectators can still chat and vote!'
            )}
          </p>

          <div className="cast-grid">
            {clip.characters.map((c) => {
              const ids = (room.cast[c.id] || []).filter((id) => playerById(room, id));
              const lineCount = clip.lines.filter((l) => l.characterId === c.id).length;
              return (
                <div
                  key={c.id}
                  className={cls(
                    'cast-card',
                    ids.length === 2 && 'is-versus',
                    dragOver === c.id && 'is-dragover',
                    isHost && picked && 'is-droppable',
                  )}
                  style={{ borderColor: ids.length ? c.color : undefined }}
                  onDragOver={(e) => {
                    if (!isHost) return;
                    e.preventDefault();
                    setDragOver(c.id);
                  }}
                  onDragLeave={() => setDragOver((d) => (d === c.id ? null : d))}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(null);
                    const pid = e.dataTransfer.getData('text/plain');
                    if (pid) void toggleRole(c.id, pid);
                  }}
                  onClick={() => {
                    if (isHost && picked) {
                      void toggleRole(c.id, picked);
                      setPicked(null);
                    }
                  }}
                >
                  <div className="cast-head">
                    <Avatar emoji={c.emoji} color={c.color} size={54} />
                    <div className="cast-name-wrap">
                      <span className="cast-name">{c.name}</span>
                      <span className="small muted">{lineCount} {plural(lineCount, 'line')}</span>
                    </div>
                    {ids.length === 2 && <span className="versus-tag">VS</span>}
                  </div>
                  <div className="cast-slots">
                    {ids.length === 0 && (
                      <span className="cast-empty">{isHost ? 'Drop a player here' : 'Open role'}</span>
                    )}
                    {ids.map((pid, i) => {
                      const p = playerById(room, pid)!;
                      return (
                        <div
                          key={pid}
                          className="cast-chip"
                          draggable={isHost}
                          onDragStart={(e) => {
                            e.dataTransfer.setData('text/plain', pid);
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Avatar emoji={p.emoji} color={p.color} src={p.avatarUrl} size={26} dim={!p.connected} />
                          <span className="cast-chip-name">
                            {p.name}
                            {pid === me ? ' (you)' : ''}
                          </span>
                          {ids.length === 2 && <span className="cast-side">{i === 0 ? 'A' : 'B'}</span>}
                          {isHost && (
                            <button
                              type="button"
                              className="chip-x"
                              aria-label={`Remove ${p.name} from ${c.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                void toggleRole(c.id, pid);
                              }}
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {isHost && picked && (
                    <button
                      type="button"
                      className="btn btn-sm btn-yellow cast-pick"
                      onClick={(e) => {
                        e.stopPropagation();
                        void toggleRole(c.id, picked);
                        setPicked(null);
                      }}
                    >
                      Cast {playerById(room, picked)?.name || 'player'} here
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div className="tray">
            <div className="tray-head">
              <span className="eyebrow">Waiting in the wings</span>
              <span className="small muted">{unassigned.length ? 'No role yet — spectators can cheer and vote.' : 'Everyone has a role!'}</span>
            </div>
            <div className="tray-players">
              {unassigned.map((p) => (
                <div
                  key={p.id}
                  className={cls('player-chip', picked === p.id && 'is-picked', !isHost && 'is-static')}
                  draggable={isHost}
                  onDragStart={(e) => {
                    e.dataTransfer.setData('text/plain', p.id);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onClick={() => {
                    if (isHost) setPicked((cur) => (cur === p.id ? null : p.id));
                  }}
                  role={isHost ? 'button' : undefined}
                  tabIndex={isHost ? 0 : undefined}
                  onKeyDown={(e) => {
                    if (isHost && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      setPicked((cur) => (cur === p.id ? null : p.id));
                    }
                  }}
                  title={isHost ? 'Tap to pick, then tap a role — or drag me' : undefined}
                >
                  <Avatar emoji={p.emoji} color={p.color} src={p.avatarUrl} size={28} dim={!p.connected} />
                  <span>{p.name}</span>
                  {p.id === me && <span className="you-tag">you</span>}
                </div>
              ))}
            </div>
            {isHost && picked && (
              <div className="pick-hint">
                👆 Now tap a role above to cast <strong>{playerById(room, picked)?.name}</strong> — or tap them again to cancel.
              </div>
            )}
          </div>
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
                hint="One actor records at a time in story order; everyone else hangs out in the green room."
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
            <p className="small muted">Solo run: you voice every role. Great for testing your mic and warming up.</p>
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
              ? 'Nobody has a role yet'
              : `${activeCount} ${plural(activeCount, 'actor')} ready · ${room.settings.inTurns ? 'In Turns' : 'Everyone records at once'}`}
          </strong>
          <span className="small muted">
            {room.isSolo
              ? 'You will record every line yourself, then watch your premiere.'
              : 'Every actor records their lines blind — no one hears the others until the premiere.'}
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
