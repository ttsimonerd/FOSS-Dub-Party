import { useCallback, useEffect, useRef, useState } from 'react';
import type { MicPrefs, Profile, RoomState, Session } from './types';
import { emit, socket } from './lib/socket';
import { loadMicPrefs, loadProfile, loadSession, saveMicPrefs, saveProfile, saveSession } from './lib/util';
import { clearToasts, toast } from './lib/toast';
import { Toaster } from './components/Bits';
import { ReactionLayer } from './components/ReactionLayer';
import { Home } from './pages/Home';
import { Room } from './pages/Room';
import { Maker } from './pages/Maker';

type Ack = {
  ok?: boolean;
  error?: string;
  code?: string;
  playerId?: string;
  token?: string;
  state?: RoomState;
};

export type DiscordUser = {
  id: string;
  username: string;
  globalName?: string;
  displayName: string;
  avatarUrl: string;
  guildId?: string | null;
  guildName?: string;
};

export function App() {
  const [path, setPath] = useState(() => window.location.pathname);
  const [profile, setProfileState] = useState<Profile>(() => loadProfile());
  const [mic, setMicState] = useState<MicPrefs>(() => loadMicPrefs());
  const [session, setSession] = useState<Session | null>(() => loadSession());
  const [room, setRoom] = useState<RoomState | null>(null);
  const [connected, setConnected] = useState(() => socket.connected);
  const [bootstrapped, setBootstrapped] = useState(false);
  const [discord, setDiscord] = useState<DiscordUser | null>(null);
  const [discordEnabled, setDiscordEnabled] = useState(false);

  const sessionRef = useRef(session);
  sessionRef.current = session;
  const lastPhaseRef = useRef<{ code: string; phase: string } | null>(null);
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const pathRef = useRef(path);
  pathRef.current = path;

  const navigate = useCallback((to: string) => {
    if (to !== window.location.pathname) window.history.pushState({}, '', to);
    setPath(window.location.pathname);
    window.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const updateProfile = useCallback((p: Profile) => {
    setProfileState(p);
    saveProfile(p);
  }, []);

  const updateMic = useCallback((m: MicPrefs) => {
    setMicState(m);
    saveMicPrefs(m);
  }, []);

  const applyDiscordProfile = useCallback((user: DiscordUser) => {
    setProfileState((prev) => {
      const next: Profile = { ...prev, name: user.displayName.slice(0, 16), avatarUrl: user.avatarUrl };
      saveProfile(next);
      return next;
    });
  }, []);

  // Optional Discord login: load who is signed in and use their server name + avatar.
  useEffect(() => {
    let alive = true;
    fetch('/api/auth/me')
      .then((r) => r.json())
      .then((data: { user?: DiscordUser | null; discord?: boolean }) => {
        if (!alive) return;
        setDiscordEnabled(!!data.discord);
        setDiscord(data.user || null);
        if (data.user) applyDiscordProfile(data.user);
      })
      .catch(() => undefined);
    const params = new URLSearchParams(window.location.search);
    if (params.get('auth') === 'error' || params.get('auth') === 'state' || params.get('auth') === 'denied') {
      toast('Discord login did not work. Try again.', 'err');
      params.delete('auth');
      const q = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${q ? `?${q}` : ''}${window.location.hash}`);
    }
    return () => {
      alive = false;
    };
  }, [applyDiscordProfile]);

  const logoutDiscord = useCallback(async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    setDiscord(null);
    setProfileState((prev) => {
      const next: Profile = { ...prev, avatarUrl: undefined };
      saveProfile(next);
      return next;
    });
    toast('Logged out of Discord.', 'info');
  }, []);

  const storeAck = useCallback((res: Ack): boolean => {
    if (!res || res.error || !res.code || !res.playerId || !res.token) return false;
    const s: Session = { code: res.code, playerId: res.playerId, token: res.token };
    saveSession(s);
    setSession(s);
    if (res.state) setRoom(res.state);
    return true;
  }, []);

  // Socket lifecycle: (re)join the saved party on connect, track state, handle closes.
  useEffect(() => {
    const rejoin = async () => {
      const sess = sessionRef.current;
      if (!sess) {
        setBootstrapped(true);
        return;
      }
      const res = await emit<Ack>('room:join', { code: sess.code, token: sess.token, ...profileRef.current });
      if (res.error) {
        // If a rejoin fails because the room is full (e.g. round in progress), keep the seat info for a retry; otherwise drop it.
        if (/full/i.test(res.error)) {
          setBootstrapped(true);
          return;
        }
        saveSession(null);
        setSession(null);
        setRoom(null);
        if (pathRef.current.startsWith('/r/')) toast('That party has closed.', 'info');
      } else {
        storeAck(res);
      }
      setBootstrapped(true);
    };
    const onConnect = () => {
      setConnected(true);
      setBootstrapped(false);
      void rejoin();
    };
    const onDisconnect = () => setConnected(false);
    const onState = (s: RoomState) => {
      const sess = sessionRef.current;
      if (!sess || s.code !== sess.code) return;
      const last = lastPhaseRef.current;
      // A new phase deserves a clean screen: clear leftover toasts so they never cover a fresh headline.
      if (last && last.code === s.code && last.phase !== s.phase) clearToasts();
      lastPhaseRef.current = { code: s.code, phase: s.phase };
      setRoom(s);
    };
    const onKicked = ({ code }: { code?: string } = {}) => {
      const sess = sessionRef.current;
      if (!sess || (code && code !== sess.code)) return;
      lastPhaseRef.current = null;
      saveSession(null);
      setSession(null);
      setRoom(null);
      toast('The host removed you from the party.', 'info');
      navigate('/');
    };
    const onClosed = ({ reason }: { reason?: string }) => {
      if (!sessionRef.current) return;
      saveSession(null);
      setSession(null);
      setRoom(null);
      if (pathRef.current.startsWith('/r/')) {
        toast(reason === 'everyone left' ? 'The party closed because everyone left.' : 'The party has closed.', 'info');
        navigate('/');
      }
    };
    const onReplaced = () =>
      toast('You opened Dub Party in another tab — this tab was disconnected from the party.', 'info');

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('room:state', onState);
    socket.on('room:closed', onClosed);
    socket.on('room:replaced', onReplaced);
    socket.on('room:kicked', onKicked);
    if (socket.connected) {
      setConnected(true);
      void rejoin();
    }
    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('room:state', onState);
      socket.off('room:closed', onClosed);
      socket.off('room:replaced', onReplaced);
      socket.off('room:kicked', onKicked);
    };
  }, [navigate, storeAck]);

  const createParty = useCallback(
    async (opts: { isPublic?: boolean; solo?: boolean } = {}): Promise<boolean> => {
      if (!profileRef.current.name.trim()) {
        toast('Pick a stage name first so friends know who is talking.', 'err');
        return false;
      }
      const res = await emit<Ack>('room:create', { ...profileRef.current, ...opts });
      if (res.error) {
        toast(res.error, 'err');
        return false;
      }
      storeAck(res);
      if (res.code) navigate(`/r/${res.code}`);
      return true;
    },
    [navigate, storeAck],
  );

  const joinParty = useCallback(
    async (code: string): Promise<boolean> => {
      if (!profileRef.current.name.trim()) {
        toast('Pick a stage name first so friends know who is talking.', 'err');
        return false;
      }
      const clean = code.trim().toUpperCase();
      const res = await emit<Ack>('room:join', { ...profileRef.current, code: clean });
      if (res.error) {
        toast(res.error, 'err');
        return false;
      }
      storeAck(res);
      if (res.code) navigate(`/r/${res.code}`);
      return true;
    },
    [navigate, storeAck],
  );

  const quickMatch = useCallback(async (): Promise<boolean> => {
    if (!profileRef.current.name.trim()) {
      toast('Pick a stage name first so friends know who is talking.', 'err');
      return false;
    }
    const res = await emit<Ack & { created?: boolean }>('room:quickMatch', { ...profileRef.current });
    if (res.error) {
      toast(res.error, 'err');
      return false;
    }
    storeAck(res);
    if (res.code) navigate(`/r/${res.code}`);
    toast(res.created ? 'No open party found — you are hosting a new one!' : 'Matched! Jumping into a party.', 'ok');
    return true;
  }, [navigate, storeAck]);

  const leaveParty = useCallback(async () => {
    await emit('room:leave', {});
    saveSession(null);
    setSession(null);
    setRoom(null);
    navigate('/');
  }, [navigate]);

  const roomMatch = path.match(/^\/r\/([A-Za-z0-9]{1,8})/);
  let page;
  if (roomMatch) {
    const code = roomMatch[1].toUpperCase();
    page = (
      <Room
        code={code}
        room={room && room.code === code ? room : null}
        session={session}
        connected={connected}
        bootstrapped={bootstrapped}
        profile={profile}
        onProfile={updateProfile}
        mic={mic}
        onMic={updateMic}
        joinParty={joinParty}
        leaveParty={leaveParty}
        navigate={navigate}
        discord={discord}
        discordEnabled={discordEnabled}
        onDiscordLogout={logoutDiscord}
      />
    );
  } else if (/^\/maker\/?$/.test(path)) {
    page = <Maker navigate={navigate} profile={profile} />;
  } else {
    page = (
      <Home
        profile={profile}
        onProfile={updateProfile}
        mic={mic}
        onMic={updateMic}
        createParty={createParty}
        joinParty={joinParty}
        quickMatch={quickMatch}
        navigate={navigate}
        connected={connected}
        hasSession={!!session}
        onResume={() => session && navigate(`/r/${session.code}`)}
        discord={discord}
        discordEnabled={discordEnabled}
        onDiscordLogout={logoutDiscord}
      />
    );
  }

  return (
    <>
      <div className="app-bg" aria-hidden="true" />
      {page}
      <ReactionLayer />
      <Toaster />
    </>
  );
}
