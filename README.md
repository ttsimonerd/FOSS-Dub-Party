# 🎙️ Dub Party

**Mute the clip. Cast your friends. Record blind. Watch the premiere.**

Dub Party is a **free, open-source, browser-based party dubbing game** — a Gartic Phone-style room flow for dubbing clips together. Everyone gets a role, records their lines blind (nobody hears anyone else), then the whole room watches the finished dub premiere in sync and votes for **Best Voice**. No download, no account, no paywall.

It is an original, clean-room reimagining of the party dubbing games we love (inspired by *Dub Night Live*), rebuilt as a self-hostable website with extra modes and tools. All built-in clips, scenes and cartoon voices are original — no assets or code from any commercial game.

![Dub Party home page](docs/screenshots/home.png)

| Lobby & casting | Blind recording |
| --- | --- |
| ![Lobby](docs/screenshots/lobby-cast.png) | ![Recorder](docs/screenshots/recorder.png) |
| **Premiere** | **Voting** |
| ![Premiere](docs/screenshots/premiere.png) | ![Voting](docs/screenshots/voting.png) |
| **Results** | **Clip Maker** |
| ![Results](docs/screenshots/results.png) | ![Clip Maker](docs/screenshots/maker.png) |

---

## ✨ Features

- **Gartic Phone-style rooms** — 4-letter party code, invite link, 2–8 players (+ spectators), public lobby, and ⚡ Quick Match.
- **7 original built-in clips** — procedurally animated canvas scenes with emoji characters and synthesized "cartoon gibberish" guide voices. No copyright worries, no downloads.
- **Blind recording** — each actor gets a karaoke-style cue bar for every line. The original voice can play softly as a guide. Nobody hears anyone else's takes until the premiere.
- **Versus duels** — put **two actors on the same character**. The premiere plays *Version A* and *Version B*, and the room votes on each duel.
- **Green room + Reaction Duel mini-game** — finished actors chat, spam emoji, and play a reflex mini-game while the others record.
- **Synced premiere** — the dub plays on every screen at the same time, with subtitles, a "now speaking" panel, and keyboard emoji reactions (keys 1–5).
- **Voting & results** — Best Voice, Versus winners, a **Dub Score** cue-timing leaderboard (timing only, not acting!), cue masters, and a **WAV download** of each pass.
- **Solo run** — voice every character yourself, then watch your own premiere and chase a 100 Dub Score.
- **Clip Maker** — upload any MP4 / M4V / WebM (up to 2:30), mark characters and lines on a timeline, and publish it to the community library for every party on your server.
- **Recording tools** — retakes with starring, per-line retake limits (or unlimited), microphone delay compensation, noise processing presets, and mic test.
- **In Turns mode** — actors record one at a time in story order instead of all at once.
- **Made for households & phones** — fully responsive, reconnect-and-rejoin with a saved seat, host migration if the host drops.
- **Zero external services** — one Node process, in-memory rooms, local JSON + file storage. No database, no accounts, no tracking, no cloud keys.

### What's new compared to the original inspiration

| | Dub Party |
| --- | --- |
| Price & license | Free, MIT open source, self-hostable |
| Platform | Any modern browser — desktop & mobile |
| Rooms | 4-letter codes, invite links, public parties, Quick Match |
| Custom content | Clip Maker: upload your own videos and build the script |
| Modes | Party, Solo run, In Turns, Versus duels, spectating |
| Timing game | Dub Score leaderboard + cue masters, WAV export |
| Extras | Reaction Duel mini-game, emoji reactions, lobby chat |
| Hosting | `npm start`, Docker, Docker Compose, Coolify, any Node host |

---

## 🚀 Quick start (normal install)

**Requirements:** Node.js 20 or newer (22 recommended) and npm. A modern browser with microphone access.

```bash
# 1. Install dependencies
npm install

# 2. Build the web client into dist/
npm run build

# 3. Start the server (serves the API, Socket.IO and the built website)
npm start
# → open http://localhost:3000
```

Useful commands:

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs the API server (`:3000`) and Vite dev server (`:5173`) together with hot reload. Open `http://localhost:5173`. |
| `npm run build` | Type-checks the client (`tsc --noEmit`) and builds `dist/`. |
| `npm start` | Runs the production server on `PORT` (default `3000`). |
| `npm test` | Runs the server + game-flow test suites (Node test runner). |
| `npm run test:e2e` | Optional browser end-to-end test with two players using your local Chrome + a fake microphone (see [Testing](#-testing)). |
| `npm run qa:capture` | Optional visual QA pass: drives several scenarios (desktop + 390px phone) and saves screenshots to `/tmp/dubparty-qa` (set `QA_DIR` to change, `ONLY="<text>"` to run one scenario). |

> **Microphone note:** browsers only allow microphone access on `localhost` or **HTTPS**. When you host Dub Party on a domain, put it behind HTTPS (Coolify, Caddy, Traefik, nginx + Let's Encrypt, etc.) or recording will be blocked by the browser.

To configure locally, copy `.env.example` to `.env` (or export the variables) — see [Configuration](#-configuration).

---

## 🐳 Docker

A multi-stage `Dockerfile` (Node 22 Alpine, non-root user, health check) and a `docker-compose.yml` are included.

```bash
# Option A — Docker Compose (easiest)
docker compose up -d --build
# → http://localhost:3000

# Option B — plain Docker
docker build -t dub-party .
docker run -d --name dub-party -p 3000:3000 \
  -v dubparty-data:/app/data \
  --restart unless-stopped \
  dub-party
```

- Port: `3000` (change the host side in `docker-compose.yml` or with `-p 8080:3000`).
- Persistent data lives in `/app/data` (uploaded videos + community clip library). The compose file uses a named volume `dubparty-data`, so it works on any Docker host or panel without permission headaches. To use a host folder instead, mount `./data:/app/data` and make sure uid `1000` can write to it (`chown -R 1000:1000 data`).
- Health check: `GET /healthz`.
- Put it behind an HTTPS reverse proxy (Caddy, Traefik, nginx, Cloudflare Tunnel…) for microphone access on real devices. Make sure the proxy forwards WebSocket upgrades for `/socket.io/`.

---

## ☁️ Deploy on Coolify (and other easy hosts)

**Coolify** (self-hosted PaaS) — click-by-click:

1. The code lives in a **private** GitHub repo (`ttsimonerd/FOSS-Dub-Party`). In the repo: **Settings → Deploy keys → Add deploy key** and paste a new SSH public key (or install the Coolify GitHub App for the repo). Coolify needs read access to clone.
2. In Coolify: **Projects → your project → + New Resource → Private Repository (with GitHub App)** or **Public Repository → Docker Compose / Dockerfile** as your setup. Repository URL: `https://github.com/ttsimonerd/FOSS-Dub-Party` (or `git@github.com:ttsimonerd/FOSS-Dub-Party.git`), branch `main`.
3. Build pack:
   - **Docker Compose** (recommended): Compose file `/docker-compose.yml`. Keep the named volume `dubparty-data` → `/app/data`, so uploaded clips survive redeploys. Set the port to `3000`.
   - **Dockerfile** (alternative): base directory `/`, Dockerfile `/Dockerfile`. Set port `3000`, health check path `/healthz`, and add a persistent volume with target `/app/data`.
4. **Domains**: enter your HTTPS domain for port `3000`. Coolify gets a Let's Encrypt certificate automatically. WebSockets for `/socket.io/` work through Coolify's proxy with no extra settings.
5. **Environment** (optional): `DATA_DIR=/app/data`, `PORT=3000`, `HOST=0.0.0.0` are already set in the image and compose file. `DATA_DIR` must stay `/app/data` so the volume matches.
6. **Deploy**. Then open the domain, create a party, and check `https://your-domain/healthz` returns `{"ok":true,...}`. 🎉

> **What was verified:** the Compose stack, HTTPS reverse proxy, WebSocket upgrade and a microphone on a secure origin were tested locally (Compose + Tailscale HTTPS) and with automated tests. The Coolify panel itself was not reachable from the build machine, so steps 1–6 above are documented, not executed. If a step differs in your Coolify version, the health check (`/healthz`) and port (`3000`) are the two things to confirm.

**Other hosts:**

- **Render / Railway / Fly.io / Koyeb (any Node/Docker host):** build command `npm ci && npm run build`, start command `npm start`, port from `PORT` (most platforms set it automatically — the server respects it). Attach a persistent disk at `/app/data` (`DATA_DIR`) if you want community clips and uploads to survive redeploys.
- **A VPS:** install Node 22, clone the repo, `npm ci && npm run build`, run with `systemd` or `pm2` (`npm start`), and reverse-proxy port 3000 with Caddy or nginx (WebSocket upgrade required for `/socket.io/`).
- **Running it without Docker:** the API server also serves the built client from `dist/`, so only **one port** has to be exposed. There is no separate web server to configure.
- **Static-only hosting (GitHub Pages, Netlify static) will not work** for the game itself, because the realtime rooms need the Node/Socket.IO server. Use a Node or Docker host (all of the above).

---

## ⚙️ Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | Port the Node server listens on. |
| `HOST` | `0.0.0.0` | Interface to bind. |
| `DATA_DIR` | `./data` | Folder for `uploads/` (custom videos) and `clips.json` (community clip library). Created automatically. |

Client dev-only variable: `VITE_SERVER_URL` (default `http://localhost:3000`) — where the Vite dev server proxies `/api`, `/uploads` and `/socket.io`.

No database, API keys or third-party accounts are needed.

---

## 🎮 How to play

1. **Open a room** — pick a stage name and emoji, then *Host a party* (share the 4-letter code or link), *Join with a code*, *Find a party*, *Quick match*, or *Solo run*.
2. **Pick a clip & cast roles** — choose from the clip library (or a community clip). Drag players onto characters, or type a name in a role's pick box. Put two actors on one character for a **Versus** duel. Unassigned players spectate, chat and vote.
3. **Record blind** — every role player gets a tab per line, a karaoke cue bar, and a *Record line* button that automatically opens the mic on cue and stops at the line's end. Retake and ★ star the take that should play at the premiere. When every line has a take, hit **Finish my takes**.
4. **Green room** — while others finish, chat, send emoji bursts, or start a **Reaction Duel**: tap as soon as the button turns green. Tapping early is a false start.
5. **Premiere** — the whole room watches in sync. One pass, or *Version A* / *Version B* when there are Versus duels. Use keys `1`–`5` for flying emoji reactions.
6. **Vote** — vote for **Best Voice** (not yourself) and pick a winner in each Versus duel. Voting closes automatically when everyone has voted (or after 90 seconds); the host can close it early.
7. **Results** — Best Voice, duel winners, the **Dub Score** timing leaderboard, and a **WAV download** of each pass. The host starts the next round — the cast is kept so you can swap the clip and go again.

### Tips for good takes

- **Headphones strongly recommended.** With the guide voice on, the original audio plays in your ears while you record — speakers will bleed into the mic.
- The guide voice is the original clip's audio for uploaded clips, or a synthesized cartoon voice for built-in clips. You can turn it off in the lobby.
- If your voice lands late/early in the premiere, adjust **Mic delay** in 🎤 Mic settings (it offsets where takes are placed).
- **Dub Score measures timing only** — did your voice start on cue and end near the end of the line? Acting, accents and jokes are up to the room's Best Voice vote.

---

## ✂️ Clip Maker

Open **Clip Maker** from the home page (`/maker`):

1. **Pick a video** — MP4 (H.264), M4V or WebM, up to **120 MB** and **2:30** long. (You can test your own clip immediately, or publish it for everyone.)
2. **Add details** — title, emoji, optional tagline.
3. **Add characters** — up to 8, each with a name, emoji, colour and voice pitch.
4. **Write the lines** — play/scrub the video, hit *Add line at …*, type what the character says, and use *Set line start* / *Set line end* (or the number fields) to time each line. The timeline bar shows every line in its character's colour.
5. **Publish** — the video uploads to your server (`DATA_DIR/uploads`) and the clip is saved to the community library (`DATA_DIR/clips.json`). It then appears in every lobby's clip library, ready to be dubbed.
6. **Your library** — clips you created are marked *yours* and can be deleted again from the Clip Maker page (deleting removes the clip and its video file; parties that already picked it keep it until they pick another).

Only upload videos you have the right to share. Keep it friendly.

---

## 🧱 Project structure

```
├── server/
│   ├── index.js        Express 5 + Socket.IO server: API, uploads, takes, static client, SPA fallback
│   ├── realtime.js     Authoritative room state machine (lobby → recording → premiere → voting → results)
│   └── clips.js        Clip library: built-in clips + persistent community clips & video uploads
├── shared/
│   └── clips.json      7 original built-in clips (characters, lines, timing, themes)
├── src/
│   ├── pages/          Home, Room (join gate + phase router), Maker (Clip Maker)
│   ├── components/     Lobby, Recorder, GreenRoom, Premiere, Voting, Results, Stage (canvas/video),
│   │                   ClipPreview, Chat, ReactionLayer, MicSettings, Bits (modal/avatar/toasts…)
│   ├── lib/            audio.ts (mic, capture, decode, WAV render), voice.ts (gibberish synth),
│   │                   draw.ts (procedural canvas scenes), score.ts, socket.ts, actions.ts, util.ts
│   ├── styles.css      Hand-written design system (no CSS framework)
│   ├── App.tsx         Routing, socket lifecycle, session rejoin
│   └── main.tsx        Entry point + fonts
├── tests/
│   ├── party-flow.test.mjs   Full multiplayer round, In Turns, solo (real server + socket.io clients)
│   ├── clips-api.test.mjs    Health, built-in clips, upload/publish/delete lifecycle, permissions
│   ├── helpers.mjs           Test server spawner + socket peer helper
│   └── e2e.mjs               Optional two-browser Playwright smoke test (system Chrome)
├── Dockerfile · docker-compose.yml · .env.example
└── .github/workflows/ci.yml
```

### How it works

- **Stack:** Node 22, Express 5, Socket.IO 4, React 19, Vite 8, TypeScript 5.9. Plain ESM JavaScript on the server; hand-written CSS; self-hosted fonts (Anton + Inter via `@fontsource`). No native dependencies.
- **Rooms are server-authoritative and in-memory.** The server owns phases, casting, takes metadata, timers, votes and results, and broadcasts a serialized `room:state` snapshot to everyone in the room. Client clocks are mapped to the server clock (`serverNow`) so the premiere starts at the same moment on every screen.
- **Audio:** recording uses `MediaRecorder` + `AnalyserNode` (voice-onset detection, timing score). Takes are uploaded to the server as binary over Socket.IO and served from `GET /api/takes/:id` (they are kept in memory and expire with the room). The premiere decodes each chosen take with Web Audio and schedules it sample-accurately at the server's pass start time. The original audio for uploaded clips plays from the `<video>` element directly.
- **Built-in clips** are drawn every frame on a 960×540 `<canvas>` by `src/lib/draw.ts` (seven original themed scenes), with speech bubbles, name pills and a synthesized gibberish voice built from oscillators/noise in `src/lib/voice.ts`.
- **Reconnection:** the browser keeps `{code, playerId, token}` in `sessionStorage`. On reconnect it rejoins with the token and keeps its seat, cast and takes. Opening the same seat in a second tab replaces the first tab.
- **Persistence:** only the community clip library is persisted (`DATA_DIR/clips.json` + `DATA_DIR/uploads/`). Rooms and takes are intentionally ephemeral.

---

## 🧪 Testing

```bash
npm test          # 7 tests: multiplayer round, In Turns, solo, manual cast, host kick, clips API, uploads
```

`npm test` spawns real server processes on free ports with temporary data folders and drives them with `socket.io-client`: it plays a complete two-player round (auto-cast, manual Versus cast, take upload/star/delete, Reaction Duel, two premiere passes, voting, tie results, Dub Score with the starred take, next round), an In Turns round (turn gating, retake limits) and a solo run, plus the clip API lifecycle and permission checks.

Optional browser test (not required for CI, needs a local Chrome/Chromium):

```bash
npm run build
npm run test:e2e      # set CHROME_PATH=/path/to/chrome if it is not auto-detected
```

It launches headless Chrome with a fake microphone, has two players join via an invite link, record every line, watch the premiere, vote, see results and start the next round, then generates a WebM in the browser and publishes a custom clip through the Clip Maker UI. Screenshots are written to `/tmp/dubparty-e2e` (override with `SHOT_DIR`).

---

## 🔒 Privacy & operational notes

- **No accounts, no analytics, no third-party requests.** Your stage name, emoji, colour and mic preferences live in `localStorage`; your seat token lives in `sessionStorage`.
- **Uploaded videos and community clips are public** on your server (served from `/uploads/…`) and can be listed by anyone using the same server. Clip deletion requires the creator token stored in the creator's browser.
- **Limits:** 120 MB per video, 2:30 per clip, 4 MB per take, 120 MB of takes per room, 8 players per party, 8 characters and 40 lines per custom clip, 500 custom clips.
- **Single instance only.** Rooms live in one process's memory, so do not run multiple replicas behind a load balancer without sticky sessions / shared state. One Node process comfortably hosts many parties at once.
- **Takes are not persisted** — they are dropped when a round ends, the room closes, or the server restarts. Community clips and uploads survive restarts because they live in `DATA_DIR`.
- **Moderation is yours:** if you run a public server, you are responsible for the videos people upload and the content of parties. `DATA_DIR` should be backed up if you care about the community library.
- **HTTPS is required** for microphone recording on any non-localhost origin.

---

## 🤝 Contributing

Ideas, bug reports and pull requests are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, coding conventions and what to run before opening a PR. Good first areas: more original built-in clips, accessibility polish, extra languages, more mini-games, and hosting guides.

---

## 📜 Credits & disclaimer

- Built by the Dub Party contributors. Inspired by the joy of party dubbing games — in particular the Steam game *Dub Night Live* — but **not affiliated with, endorsed by, or containing any assets or code from it**. All built-in clips, scenes, scripts and synthesized voices are original works made for this project.
- Fonts: [Anton](https://fonts.google.com/specimen/Anton) and [Inter](https://fonts.google.com/specimen/Inter) (SIL Open Font License), bundled via `@fontsource`.
- Runtime libraries: Express, Socket.IO, React, Vite (all MIT).

## 📄 License

[MIT](LICENSE) © 2026 Dub Party contributors. Use it, host it, fork it, remix it.
