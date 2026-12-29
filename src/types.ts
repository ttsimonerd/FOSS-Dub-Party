export type Character = {
  id: string;
  name: string;
  emoji: string;
  color: string;
};

export type Line = {
  characterId: string;
  text: string;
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
  characters: Character[];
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

export type TakeMeta = {
  id: string;
  playerId: string;
  characterId: string;
  lineIndex: number;
  score: number;
  durationMs: number;
  offsetMs?: number;
  starred: boolean;
  createdAt: number;
};

export type Pass = {
  index: number;
  label: string;
  contested: Record<string, string>;
};

export type PremiereState = {
  passes: Pass[];
  currentPass: number;
  premiereAt: number;
  passEndsAt: number;
};

export type VotingState = {
  startedAt: number;
  endsAt: number;
  votedBest: string[];
  vsVoted: Record<string, string[]>;
};

export type MiniState = {
  round: number;
  state: 'idle' | 'waiting' | 'go' | 'done';
  goAt: number | null;
  taps: Record<string, number>;
  startedBy: string | null;
};

export type VsResult = {
  a: string;
  b: string;
  votesA: number;
  votesB: number;
  winnerId: string | null;
  tied: boolean;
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
  vsResults: Record<string, VsResult>;
  dubScores: DubScore[];
  cueMasters: string[];
  topScore: number;
  passLabels: string[];
  passContested: Record<string, string>[];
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
  cast: Record<string, string[]>;
  clip: Clip;
  takes: TakeMeta[];
  turnPlayerId: string | null;
  turnQueue: string[];
  candidates: string[];
  contested: string[];
  canRestoreCast: boolean;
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
