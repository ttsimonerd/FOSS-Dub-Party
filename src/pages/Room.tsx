import { useState } from 'react';
import type { MicPrefs, Profile, RoomState, Session } from '../types';
import type { DiscordUser } from '../App';
import { toast } from '../lib/toast';
import { cls, copyText, playerById, roomLink } from '../lib/util';
import { Avatar, EmojiPicker, Modal, Spinner, ThemeBar } from '../components/Bits';
import { MicSettings } from '../components/MicSettings';
import { Lobby } from '../components/Lobby';
import { Recorder } from '../components/Recorder';
import { GreenRoom } from '../components/GreenRoom';
import { Premiere } from '../components/Premiere';
import { Voting } from '../components/Voting';
import { Results } from '../components/Results';

const PHASE_STEP = {
  lobby: 'Lobby',
  recording: 'Record',
  premiere: 'Premiere',
  voting: 'Vote',
  results: 'Results',
} as const;

type Props = {
  code: string;
  room: RoomState | null;
  session: Session | null;
  connected: boolean;
  bootstrapped: boolean;
  profile: Profile;
  onProfile: (p: Profile) => void;
  mic: MicPrefs;
  onMic: (m: MicPrefs) => void;
  joinParty: (code: string) => Promise<boolean>;
  leaveParty: () => Promise<void>;
  navigate: (to: string) => void;
  discord: DiscordUser | null;
  discordEnabled: boolean;
  onDiscordLogout: () => void;
};

export function Room(props: Props) {
  const { code, room, session, connected, profile, onProfile, mic, onMic, joinParty, leaveParty, navigate, discord, discordEnabled, onDiscordLogout } = props;
  const [showMic, setShowMic] = useState(false);
  const [showProfile, setShowProfile] = useState(false);

  if (!room || room.code !== code || !session || session.code !== code) {
    if (session?.code === code) {
      return (
        <div className="page gate-page">
          <div className="card gate-card">
            {connected ? <Spinner label={`Reconnecting to party ${code}…`} /> : <Spinner label="Connecting to the party server…" />}
            <p className="small muted">If the party closed while you were away, you will be sent back home.</p>
            <div className="btn-row center">
              <button type="button" className="btn btn-ghost" onClick={() => void leaveParty()}>
                Leave party
              </button>
            </div>
          </div>
        </div>
      );
    }
    return (
      <JoinGate
        code={code}
        profile={profile}
        onProfile={onProfile}
        joinParty={joinParty}
        navigate={navigate}
        connected={connected}
        discord={discord}
        discordEnabled={discordEnabled}
        onDiscordLogout={onDiscordLogout}
      />
    );
  }

  const me = session.playerId;
  const mePlayer = playerById(room, me);
  if (!mePlayer) {
    return (
      <div className="page gate-page">
        <div className="card gate-card">
          <h2>You are not on the guest list anymore</h2>
          <p className="muted">The host may have removed you, or this seat expired. Join again with the code {code} or head home.</p>
          <div className="btn-row center">
            <button type="button" className="btn btn-yellow" onClick={() => void leaveParty()}>
              Back to home
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isHost = room.hostId === me;
  const steps = room.isSolo ? ['Lobby', 'Record', 'Premiere', 'Results'] : ['Lobby', 'Record', 'Premiere', 'Vote', 'Results'];
  const stepKey = PHASE_STEP[room.phase];
  const stepIndex = steps.indexOf(stepKey);

  const inRecorder =
    room.phase === 'recording' &&
    !mePlayer.isSpectator &&
    !mePlayer.done &&
    (!room.settings.inTurns || room.turnPlayerId === me);

  const leave = async () => {
    if (window.confirm('Leave this party? In the lobby your seat is freed. During a round you can rejoin with the party code.')) {
      await leaveParty();
    }
  };

  const share = async () => {
    const ok = await copyText(roomLink(room.code));
    toast(ok ? 'Invite link copied!' : 'Could not copy the link.', ok ? 'ok' : 'err');
  };

  return (
    <div className="page room-page">
      <header className="room-header">
        <div className="room-header-left">
          <button type="button" className="brand brand-btn" onClick={() => navigate('/')} title="Back to the home page (keeps your seat)">
            <span className="brand-mark" aria-hidden="true">🎙️</span>
            <span className="brand-text">
              DUB <span className="brand-accent">PARTY</span>
            </span>
          </button>
          <div className="room-code-chip">
            <span className="small muted">Code</span>
            <strong className="mono room-code-text">{room.code}</strong>
            <button type="button" className="icon-btn" onClick={() => void share()} aria-label="Copy invite link" title="Copy invite link">
              🔗
            </button>
            {room.isSolo && <span className="pill pill-pink small">Solo</span>}
            {!room.isSolo && room.isPublic && room.phase === 'lobby' && <span className="pill pill-cyan small">🌐 Public</span>}
          </div>
        </div>

        <ol className="stepper" aria-label="Game phases">
          {steps.map((s, i) => (
            <li key={s} className={cls('step', i === stepIndex && 'is-current', i < stepIndex && 'is-past')} aria-current={i === stepIndex ? 'step' : undefined}>
              <span className="step-index">{i < stepIndex ? '✓' : i + 1}</span>
              <span className="step-name">{s}</span>
            </li>
          ))}
        </ol>

        <div className="room-header-right">
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowMic(true)} aria-label="Microphone settings">
            🎤
          </button>
          <button
            type="button"
            className="me-chip"
            onClick={() => setShowProfile(true)}
            title={`${mePlayer.name}${isHost ? ' (host)' : ''} — profile and appearance`}
            aria-label="Profile and appearance"
          >
            <Avatar emoji={mePlayer.emoji} color={mePlayer.color} src={mePlayer.avatarUrl} size={28} />
            <span className="me-name">
              {mePlayer.name}
              {isHost ? ' 👑' : ''}
            </span>
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void leave()}>
            Leave
          </button>
        </div>
      </header>

      {!connected && (
        <div className="conn-banner" role="status">
          ⚡ Connection lost — reconnecting… Your seat is held. If this stays, reload the page.
        </div>
      )}

      <main className="room-main">
        {room.phase === 'lobby' && <Lobby room={room} me={me} isHost={isHost} />}
        {room.phase === 'recording' &&
          (inRecorder ? (
            <Recorder room={room} me={me} isHost={isHost} mic={mic} onMic={onMic} onOpenMicSettings={() => setShowMic(true)} />
          ) : (
            <GreenRoom room={room} me={me} isHost={isHost} />
          ))}
        {room.phase === 'premiere' && room.premiere && <Premiere room={room} me={me} isHost={isHost} />}
        {room.phase === 'voting' && room.voting && <Voting room={room} me={me} isHost={isHost} />}
        {room.phase === 'results' && room.results && <Results room={room} me={me} isHost={isHost} />}
      </main>

      <Modal open={showMic} title="Microphone settings" onClose={() => setShowMic(false)}>
        <MicSettings mic={mic} onMic={onMic} />
      </Modal>

      <Modal open={showProfile} title="Your stage identity" onClose={() => setShowProfile(false)}>
        <div className="profile-form">
          <div className="profile-preview">
            <Avatar emoji={profile.emoji} color={profile.color} src={profile.avatarUrl} size={64} />
            <div className="field">
              <label htmlFor="room-profile-name">Stage name</label>
              <input
                id="room-profile-name"
                value={profile.name}
                maxLength={16}
                placeholder="e.g. DJ McScreech"
                onChange={(e) => onProfile({ ...profile, name: e.target.value.slice(0, 16) })}
              />
            </div>
          </div>
          <EmojiPicker value={profile.emoji} color={profile.color} onChange={(emoji) => onProfile({ ...profile, emoji })} onColor={(color) => onProfile({ ...profile, color })} />
          <ThemeBar />
          {discord ? (
            <div className="discord-user">
              <Avatar emoji={profile.emoji} color={profile.color} src={profile.avatarUrl} size={36} />
              <div className="grow">
                <strong>Discord: {discord.displayName}</strong>
                <div className="small muted">Your server name and avatar are used while you are logged in.</div>
              </div>
              <button type="button" className="btn btn-sm btn-ghost" onClick={onDiscordLogout}>
                Log out
              </button>
            </div>
          ) : (
            discordEnabled && (
              <a className="btn btn-sm discord-login" href={`/api/auth/discord?next=${encodeURIComponent(`/r/${code}`)}`}>
                Use your Discord name &amp; avatar
              </a>
            )
          )}
          <p className="small muted">Saved in this browser only. No account, no email, no tracking.</p>
        </div>
      </Modal>
    </div>
  );
}

function JoinGate({
  code,
  profile,
  onProfile,
  joinParty,
  navigate,
  connected,
  discord,
  discordEnabled,
  onDiscordLogout,
}: {
  code: string;
  profile: Profile;
  onProfile: (p: Profile) => void;
  joinParty: (code: string) => Promise<boolean>;
  navigate: (to: string) => void;
  connected: boolean;
  discord: DiscordUser | null;
  discordEnabled: boolean;
  onDiscordLogout: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const join = async () => {
    if (busy) return;
    if (!profile.name.trim()) {
      toast('Pick a stage name first so friends know who is talking.', 'err');
      return;
    }
    setBusy(true);
    await joinParty(code);
    setBusy(false);
  };
  const clean = code.replace(/[^A-Z0-9]/g, '').slice(0, 6);
  return (
    <div className="page gate-page">
      <div className="card gate-card">
        <span className="eyebrow">You are invited</span>
        <h2>
          Join party <span className="mono hl-yellow">{clean}</span>
        </h2>
        <p className="muted small">Pick how you want to appear, then jump into the lobby. Late joiners watch the current round as spectators.</p>
        {discord ? (
          <div className="discord-user">
            <Avatar emoji={profile.emoji} color={profile.color} src={profile.avatarUrl} size={56} />
            <div>
              <strong>{profile.name}</strong>
              <div className="small muted">
                Playing with Discord{discord.guildName ? ` · server ${discord.guildName}` : ''} — server name and avatar
              </div>
            </div>
            <button type="button" className="btn btn-sm btn-ghost" onClick={onDiscordLogout}>
              Log out
            </button>
          </div>
        ) : (
          <>
            <div className="profile-preview">
              <Avatar emoji={profile.emoji} color={profile.color} size={56} />
              <div className="field grow">
                <label htmlFor="gate-name">Stage name</label>
                <input
                  id="gate-name"
                  value={profile.name}
                  maxLength={16}
                  placeholder="e.g. DJ McScreech"
                  onChange={(e) => onProfile({ ...profile, name: e.target.value.slice(0, 16) })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void join();
                  }}
                />
              </div>
            </div>
            <EmojiPicker value={profile.emoji} color={profile.color} onChange={(emoji) => onProfile({ ...profile, emoji })} onColor={(color) => onProfile({ ...profile, color })} />
            {discordEnabled && (
              <a className="btn btn-sm discord-login" href={`/api/auth/discord?next=${encodeURIComponent(`/r/${code}`)}`}>
                Use your Discord name &amp; avatar
              </a>
            )}
          </>
        )}
        <div className="btn-row wrap center">
          <button type="button" className="btn btn-big btn-yellow" onClick={() => void join()} disabled={busy || !connected}>
            {busy ? 'Joining…' : '🎉 Join the party'}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => navigate('/')}>
            Back home
          </button>
        </div>
        {!connected && <span className="small muted center">Waiting for the server…</span>}
      </div>
    </div>
  );
}
