import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { Clip, MicPrefs, Profile, PublicRoom } from '../types';
import builtinRaw from '../../shared/clips.json';
import { emit } from '../lib/socket';
import { cls, formatTime, plural } from '../lib/util';
import { Avatar, EmojiPicker, Modal } from '../components/Bits';
import { Stage } from '../components/Stage';
import { MicSettings } from '../components/MicSettings';

const BUILTIN = (builtinRaw as unknown as Clip[]).map((c) => ({ ...c, builtin: true }));

type Props = {
  profile: Profile;
  onProfile: (p: Profile) => void;
  mic: MicPrefs;
  onMic: (m: MicPrefs) => void;
  createParty: (opts?: { isPublic?: boolean; solo?: boolean }) => Promise<boolean>;
  joinParty: (code: string) => Promise<boolean>;
  quickMatch: () => Promise<boolean>;
  navigate: (to: string) => void;
  connected: boolean;
  hasSession: boolean;
  onResume: () => void;
};

function HeroStage({ clip }: { clip: Clip }) {
  const [t, setT] = useState(0);
  useEffect(() => {
    let raf = 0;
    const begin = performance.now();
    const loop = () => {
      setT(((performance.now() - begin) / 1000) % clip.duration);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [clip.duration]);
  const active = clip.lines.filter((l) => t >= l.start && t < l.end).map((l) => l.characterId);
  return <Stage clip={clip} time={t} activeIds={active} />;
}

export function Home({ profile, onProfile, mic, onMic, createParty, joinParty, quickMatch, navigate, connected, hasSession, onResume }: Props) {
  const [publicRooms, setPublicRooms] = useState<PublicRoom[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [code, setCode] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [showMic, setShowMic] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const codeRef = useRef<HTMLInputElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);

  const heroClip = useMemo(() => {
    const pick = new URLSearchParams(location.search).get('clip');
    return BUILTIN.find((c) => c.id === pick) || BUILTIN[Math.floor(Math.random() * BUILTIN.length)] || BUILTIN[0];
  }, []);
  const [heroIdx, setHeroIdx] = useState(() => BUILTIN.findIndex((c) => c.id === heroClip.id));
  const hero = BUILTIN[heroIdx] || heroClip;

  const refreshRooms = useCallback(async () => {
    if (!connected) return;
    setLoadingRooms(true);
    const res = await emit<{ rooms?: PublicRoom[] }>('rooms:public', {});
    setLoadingRooms(false);
    if (res.rooms) setPublicRooms(res.rooms);
  }, [connected]);

  useEffect(() => {
    if (!connected) return;
    void refreshRooms();
    const t = window.setInterval(() => void refreshRooms(), 7000);
    const onFocus = () => void refreshRooms();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(t);
      window.removeEventListener('focus', onFocus);
    };
  }, [connected, refreshRooms]);

  const run = async (key: string, fn: () => Promise<boolean>) => {
    if (busy) return;
    if (!profile.name.trim()) {
      nameRef.current?.focus();
      nameRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      import('../lib/toast').then(({ toast }) => toast('Pick a stage name first so friends know who is talking.', 'err'));
      return;
    }
    setBusy(key);
    await fn();
    setBusy(null);
  };

  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    const clean = code.trim().toUpperCase();
    if (clean.length !== 4) {
      import('../lib/toast').then(({ toast }) => toast('Party codes are 4 letters, like WXYZ.', 'err'));
      return;
    }
    void run('join', () => joinParty(clean));
  };

  return (
    <div className="page home">
      <header className="site-header">
        <a className="brand" href="/" onClick={(e) => { e.preventDefault(); navigate('/'); }}>
          <span className="brand-mark" aria-hidden="true">🎙️</span>
          <span className="brand-text">
            DUB <span className="brand-accent">PARTY</span>
          </span>
          <span className="brand-tag">free &amp; open source</span>
        </a>
        <nav className="site-nav" aria-label="Main">
          <a href="#play">Play</a>
          <a href="#how">How to play</a>
          <button type="button" className="link-btn" onClick={() => navigate('/maker')}>
            Clip Maker
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowMic(true)}>
            🎤 Mic: {mic.noise === 'off' ? 'raw' : mic.noise}
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setShowProfile(true)} aria-label="Edit profile">
            <Avatar emoji={profile.emoji} color={profile.color} size={24} />
            <span className="nav-name">{profile.name || 'Set name'}</span>
          </button>
        </nav>
      </header>

      {!connected && (
        <div className="conn-banner" role="status">
          ⚡ Connecting to the party server… if this stays, check your connection and reload.
        </div>
      )}
      {hasSession && (
        <div className="resume-banner" role="status">
          <span>👋 You are still in a party!</span>
          <button type="button" className="btn btn-sm btn-yellow" onClick={onResume}>
            Jump back in
          </button>
        </div>
      )}

      <main>
        <section className="hero">
          <div className="hero-copy">
            <span className="hero-kicker">🎬 The party dubbing game · no download, no account</span>
            <h1>
              Mute the clip.
              <br />
              Cast your friends.
              <br />
              <span className="hl-pink">Record blind.</span> <span className="hl-yellow">Watch the premiere.</span>
            </h1>
            <p className="hero-lead">
              Dub Party is a free, open-source browser party game for 2–8 players (or a solo run). Everyone voices their own
              characters at the same time, nobody hears anyone else until the big premiere, then the room votes for Best Voice.
            </p>
            <div className="hero-cta">
              <button type="button" className="btn btn-big btn-pink" onClick={() => document.getElementById('play')?.scrollIntoView({ behavior: 'smooth' })}>
                🎉 Start a party
              </button>
              <button type="button" className="btn btn-big btn-cyan" disabled={busy === 'quick'} onClick={() => void run('quick', quickMatch)}>
                ⚡ Quick match
              </button>
            </div>
            <ul className="hero-facts">
              <li>💸 Free forever</li>
              <li>🧑‍🤝‍🧑 2–8 players + solo</li>
              <li>🔓 Open source (MIT)</li>
              <li>📱 Works on phones</li>
            </ul>
          </div>
          <div className="hero-poster">
            <div className="poster-frame">
              <div className="poster-top">
                <span className="pill pill-pink">● ON AIR</span>
                <span className="poster-title">{hero.title}</span>
              </div>
              <HeroStage clip={hero} />
              <div className="poster-bottom">
                <span>{hero.emoji} {hero.tagline}</span>
                <button
                  type="button"
                  className="btn btn-sm btn-yellow"
                  onClick={() => setHeroIdx((heroIdx + 1) % BUILTIN.length)}
                  aria-label="Show another clip"
                >
                  🔀 Next clip
                </button>
              </div>
            </div>
            <div className="poster-sticker">100% ORIGINAL CLIPS · ORIGINAL VOICES</div>
          </div>
        </section>

        <section id="play" className="play-section">
          <div className="section-head">
            <span className="eyebrow">Get in the booth</span>
            <h2>Pick your ticket</h2>
          </div>

          <div className="tiles">
            <div className="tile tile-host">
              <span className="tile-emoji">🎉</span>
              <h3>Host a party</h3>
              <p>Make a room, share a 4-letter code or link. Up to 8 players + spectators.</p>
              <label className="check-line">
                <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
                <span>List it in Find a Party (public lobby)</span>
              </label>
              <button type="button" className="btn btn-big btn-yellow" disabled={busy === 'host'} onClick={() => void run('host', () => createParty({ isPublic }))}>
                {busy === 'host' ? 'Opening the stage…' : 'Create a party'}
              </button>
            </div>

            <form className="tile tile-join" onSubmit={submitCode}>
              <span className="tile-emoji">🔑</span>
              <h3>Join with a code</h3>
              <p>Got a code from a friend? Type it here.</p>
              <input
                ref={codeRef}
                className="code-input"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 4))}
                placeholder="WXYZ"
                maxLength={4}
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                aria-label="Party code"
              />
              <button type="submit" className="btn btn-big btn-cyan" disabled={busy === 'join' || code.length !== 4}>
                {busy === 'join' ? 'Knocking on the door…' : 'Join the party'}
              </button>
            </form>

            <div className="tile tile-find">
              <div className="tile-head-row">
                <div>
                  <span className="tile-emoji">🧭</span>
                  <h3>Find a party</h3>
                </div>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => void refreshRooms()} disabled={!connected || loadingRooms}>
                  {loadingRooms ? '…' : '↻ Refresh'}
                </button>
              </div>
              <p>Jump into a public lobby, or let Quick Match find one for you.</p>
              <button type="button" className="btn btn-big" disabled={busy === 'quick'} onClick={() => void run('quick', quickMatch)}>
                ⚡ Quick match
              </button>
              <div className="public-list">
                {publicRooms.length === 0 && (
                  <span className="small muted">
                    {connected ? 'No public parties right now. Host one and it will show up here!' : 'Waiting for the server…'}
                  </span>
                )}
                {publicRooms.map((r) => (
                  <div key={r.code} className="public-row">
                    <span className="public-emoji">{r.clipEmoji}</span>
                    <span className="public-info">
                      <strong>{r.hostName}'s party</strong>
                      <span className="small muted">
                        {r.playerCount}/{r.maxPlayers} players · {r.clipTitle}
                      </span>
                    </span>
                    <span className="public-code">{r.code}</span>
                    <button type="button" className="btn btn-sm btn-pink" disabled={busy === `join-${r.code}`} onClick={() => void run(`join-${r.code}`, () => joinParty(r.code))}>
                      Join
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="tile tile-solo">
              <span className="tile-emoji">🎧</span>
              <h3>Solo run</h3>
              <p>Voice every character yourself, then watch your own premiere and chase a 100 Dub Score.</p>
              <button type="button" className="btn btn-big btn-pink" disabled={busy === 'solo'} onClick={() => void run('solo', () => createParty({ solo: true }))}>
                {busy === 'solo' ? 'Setting the stage…' : 'Start solo run'}
              </button>
            </div>

            <button type="button" className="tile tile-maker" onClick={() => navigate('/maker')}>
              <span className="tile-emoji">✂️</span>
              <h3>Clip Maker</h3>
              <p>Upload any video, mark the lines, add characters — then dub it with friends. Your clip joins the library.</p>
              <span className="tile-link">Open the Clip Maker →</span>
            </button>

            <div className="tile tile-browse">
              <span className="tile-emoji">🎞️</span>
              <h3>Built-in clip library</h3>
              <p>{BUILTIN.length} original animated scenes with cartoon voices — no copyright worries, no downloads.</p>
              <div className="mini-clip-row">
                {BUILTIN.map((c, i) => (
                  <button
                    key={c.id}
                    type="button"
                    className={cls('mini-clip', i === heroIdx && 'is-active')}
                    onClick={() => {
                      setHeroIdx(i);
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    title={`${c.title} · ${formatTime(c.duration)} · ${c.characters.length} roles`}
                  >
                    <span>{c.emoji}</span>
                    <span className="mini-clip-name">{c.title}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section id="how" className="how-section">
          <div className="section-head">
            <span className="eyebrow">How it works</span>
            <h2>From casting call to standing ovation</h2>
          </div>
          <ol className="how-steps">
            <li>
              <span className="step-num">1</span>
              <div>
                <h3>Pick a clip &amp; cast the roles</h3>
                <p>Choose an animated scene (or your own upload). Drag friends onto characters — one actor per role, or two for a Versus duel. Extra friends spectate, chat and vote.</p>
              </div>
            </li>
            <li>
              <span className="step-num">2</span>
              <div>
                <h3>Record blind</h3>
                <p>Each actor gets a cue bar for every line. The original voice can play softly in your headphones as a guide. No one hears anyone else's takes — retake and star your best. In Turns mode, one actor records at a time in story order.</p>
              </div>
            </li>
            <li>
              <span className="step-num">3</span>
              <div>
                <h3>Green room</h3>
                <p>When your takes are in, hang out with the others: chat, spam emoji, and settle it with a round of the Reaction Duel mini-game.</p>
              </div>
            </li>
            <li>
              <span className="step-num">4</span>
              <div>
                <h3>Premiere, vote, laugh</h3>
                <p>The finished dub plays on every screen, in sync, with subtitles and emoji reactions on keys 1–5. Then the room votes Best Voice (and each Versus duel) while Dub Score rates only your timing. Download the dub as a WAV and go again.</p>
              </div>
            </li>
          </ol>
        </section>

        <section className="selfhost-section">
          <div>
            <span className="eyebrow">Self-host it</span>
            <h2>Your party, your server</h2>
            <p className="muted">
              Dub Party is a single Node server + static web app. Run it on a laptop, a VPS, Docker, or one click on Coolify — no
              database, no external services, no accounts.
            </p>
          </div>
          <pre className="code-block">
            <code>{`# normal install
npm install
npm run build
npm start        # → http://localhost:3000

# or Docker
docker compose up -d

# or Coolify: New Resource → Dockerfile / compose`}</code>
          </pre>
        </section>
      </main>

      <footer className="site-footer">
        <div>
          <strong>🎙️ DUB PARTY</strong> · MIT licensed · free &amp; open source
        </div>
        <div className="small muted">
          Built as a free, browser-based reimagining of the party dubbing games we love. Not affiliated with, endorsed by, or
          containing assets from Dub Night Live or any other game. All built-in clips and voices are original.
        </div>
      </footer>

      <Modal open={showMic} title="Microphone settings" onClose={() => setShowMic(false)}>
        <MicSettings mic={mic} onMic={onMic} />
      </Modal>

      <Modal open={showProfile} title="Your stage identity" onClose={() => setShowProfile(false)}>
        <div className="profile-form">
          <div className="profile-preview">
            <Avatar emoji={profile.emoji} color={profile.color} size={64} />
            <div className="field">
              <label htmlFor="profile-name-modal">Stage name</label>
              <input
                id="profile-name-modal"
                ref={nameRef}
                value={profile.name}
                maxLength={16}
                placeholder="e.g. DJ McScreech"
                onChange={(e) => onProfile({ ...profile, name: e.target.value.slice(0, 16) })}
              />
            </div>
          </div>
          <EmojiPicker value={profile.emoji} color={profile.color} onChange={(emoji) => onProfile({ ...profile, emoji })} onColor={(color) => onProfile({ ...profile, color })} />
          <p className="small muted">Saved in this browser only. No account, no email, no tracking.</p>
        </div>
      </Modal>
    </div>
  );
}
