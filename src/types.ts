export type Line = {
  start: number;
  end: number;
};

export type Clip = {
  id: string;
  builtin?: boolean;
  title: string;
  tagline?: string;
  emoji: string;
  theme?: string;
  duration: number;
  videoUrl?: string;
  /** Optional background track (clips folder: <name>.backing.mp3) played at the premiere. */
  backingUrl?: string;
  lines: Line[];
  createdAt?: number;
};

export type Player = {
  id: string;
  name: string;
  emoji: string;
  color: string;
  avatarUrl?: string | null;
  connected: boolean;
  done: boolean;
  joinedAt: number;
  isHost: boolean;
  isSpectator: boolean;
};

export type Settings = {
  inTurns: boolean;
  autoLevel: boolean;
  noPreview: boolean;
  retakes: number; // -1 = unlimited
  isPublic: boolean;
};

/** One part of the clip for this round. Index in RoomState.parts is the id used by takes. */
export type LinePart = {
  /** Original clip line (for labels). */
  lineIndex: number;
  start: number;
  end: number;
  /** Player who records this part. */
  ownerId: string;
};

export type TakeMeta = {
  id: string;
  playerId: string;
  /** Part index in RoomState.parts. */
  lineIndex: number;
  score: number;
  durationMs: number;
  offsetMs?: number;
  starred: boolean;
  createdAt: number;
};

export type PremiereState = {
  premiereAt: number;
  endsAt: number;
};

export type VotingState = {
  startedAt: number;
  endsAt: number;
  votedBest: string[];
};

export type MiniState = {
  round: number;
  state: 'idle' | 'waiting' | 'go' | 'done';
  goAt: number | null;
  taps: Record<string, number>;
  startedBy: string | null;
};

export type DubScore = {
  playerId: string;
  score: number;
  takesCounted: number;
  lines: number;
};

export type Results = {
  finishedAt: number;
  bestVoice: string[];
  tally: Record<string, number>;
  maxVotes: number;
  votesCast: number;
  dubScores: DubScore[];
  cueMasters: string[];
  topScore: number;
  solo: boolean;
};

export type ChatMessage = {
  id: string;
  playerId: string;
  name: string;
  emoji: string;
  color: string;
  avatarUrl?: string | null;
  text: string;
  ts: number;
};

export type RoomState = {
  code: string;
  phase: 'lobby' | 'recording' | 'premiere' | 'voting' | 'results';
  hostId: string;
  isPublic: boolean;
  isSolo: boolean;
  settings: Settings;
  maxPlayers: number;
  players: Player[];
  clip: Clip;
  /** Line parts assigned to players for this round (empty in the lobby). */
  parts: LinePart[];
  takes: TakeMeta[];
  turnPlayerId: string | null;
  turnQueue: string[];
  candidates: string[];
  chat: ChatMessage[];
  mini: MiniState;
  premiere: PremiereState | null;
  voting: VotingState | null;
  results: Results | null;
  serverNow: number;
};

export type Profile = {
  name: string;
  emoji: string;
  color: string;
  avatarUrl?: string;
};

export type MicPrefs = {
  deviceId: string;
  noise: 'off' | 'standard' | 'strong';
  micOffsetMs: number;
  /** Play the original clip audio while recording. */
  playOriginal: boolean;
};

export type Session = {
  code: string;
  playerId: string;
  token: string;
};

export type PublicRoom = {
  code: string;
  hostName: string;
  playerCount: number;
  maxPlayers: number;
  clipTitle: string;
  clipEmoji: string;
  createdAt: number;
  ageMs: number;
};
