# 🎙️ Dub Party

**Mute the clip. Grab the mic. Record blind. Watch the premiere.**

Dub Party is a **free, open-source, browser-based party dubbing game** — a Gartic Phone-style room flow for dubbing clips together. Every player gets their own lines to record blind (nobody hears anyone else), then the whole room watches the finished dub premiere in sync and votes for **Best Voice**. No download, no account, no paywall.

It is a self-hostable website with extra modes and tools. Your clips are **real videos**: drop them into the `clips/` folder on your server (or upload them in the Clip Maker), and players copy a visual **overlap waveform** of each line with their own voice. Optionally, players can log in with **Discord** to use their server nickname and avatar, and a small **/dub bot** can open a room for everyone in a voice channel.

![Dub Party home page](docs/screenshots/home.png)

| Lobby & open lines | Blind recording |
| --- | --- |
| ![Lobby](docs/screenshots/lobby-cast.png) | ![Recorder](docs/screenshots/recorder.png) |
| **Premiere** | **Voting** |
| ![Premiere](docs/screenshots/premiere.png) | ![Voting](docs/screenshots/voting.png) |
| **Results** | **Clip Maker** |
| ![Results](docs/screenshots/results.png) | ![Clip Maker](docs/screenshots/maker.png) |

---

## ✨ Features

- **Gartic Phone-style rooms** — 4-letter party code, invite link, 2–8 players (+ spectators), public lobby, and ⚡ Quick Match.
- **Your own video clips from a folder** — drop `.mp4` / `.webm` / `.m4v` files into `clips/`; Dub Party finds them automatically. When you open a new video in the Clip Maker, it **finds the talk parts** from the audio (lightweight ffmpeg analysis, no AI) and fills the lines for you; you fix the timings. Clips are timing only — there are no captions.
- **Listen, then record (overlap waveform)** — a Choicer Voicer Studio-style **dub monitor**: video on top with a **Match score** strip, then an **overlap waveform** with the original line in magenta and your take in teal on the same timeline, both scaled to their own peak, plus a small mic level meter and a recording timing readout. Hit *🎧 Listen & record*: the original line plays once in your headphones, then the mic opens on cue and you copy its shape with your voice. *● Start recording* (or press `R`) skips the listen step and records over the silent waveform; turn on **Original during recording** to hear the clip while you record. Use the **◀ ▶ timing arrows** to nudge your take 25 ms at a time (up to 300 ms) and the **Previous / Next clip** buttons to move through your lines. *▶ Play recording* replays your latest take, and *▶ Hear clip* plays the original as a hint.
- **Optional Discord login & bot** — log in with Discord to play with your **server nickname and avatar**, or run `/dub` in a voice channel so the bot opens a room and posts the join link with everyone's seats reserved.
- **Your own lines each round (Gartic Phone style)** — every active player gets their own lines. When there are more players than lines, the longest lines split in half so every player voices their own different part at the premiere. No characters, roles or casting. You can only record your own lines. Late joiners watch the current round as spectators.
- **Green room + Reaction Duel mini-game** — finished players chat, spam emoji, and play a reflex mini-game while the others record.
- **Synced premiere** — one cut of the dub plays on every screen at the same time, with a "now speaking" panel and keyboard emoji reactions (keys 1–5).
- **Voting & results** — Best Voice, a **Dub Score** cue-timing leaderboard (timing only, not acting!), cue masters, a **WAV download** of the full cut, a **dubbed video (MP4) download** rendered in your browser when it can encode MP4 (with ffmpeg on the server as fallback), and a **PNG share card** with the clip title and winners. Your games played, Best Voice wins, best Dub Score and win streak stay in your browser and show on the home page.
- **My recordings (browser only)** — each finished round is mixed and saved automatically in this browser's IndexedDB. Open **🎧 My recordings** on the home page to replay, download as WAV, or delete saved dubs. Nothing is uploaded or stored on the server.
- **Solo run** — voice every line yourself, then watch your own premiere and chase a 100 Dub Score.
- **Clip Maker** — edit the script and line timings for videos in the `clips/` folder, or upload any MP4 / M4V / WebM (up to 2:30) and publish it to the community library.
- **Clip Packer CLI (optional AI)** — `npm run pack -- video.mp4` turns a raw video into a ready-to-use clip package: AI picks the best part of long videos, writes the title/tagline/emoji, and cuts a clean MP4 that is zipped with its script JSON for `clips/`.
- **Recording tools** — retakes with starring, per-line retake limits (or unlimited), microphone delay compensation, timing nudge arrows, Previous / Next line buttons, “Original during recording” playback, noise processing presets, and mic test.
- **In Turns mode** — one player records at a time in turn order instead of all at once.
- **Five themes + reduced motion** — pick **Studio Night** (default), **Daylight**, **Ocean**, **Ember** or **Cinema** in the profile popup (click your name at the top of the home page or a room). The same popup has a **Reduce motion** switch. Choices are saved in your browser and applied before the first paint, so there is no flash. The dub monitor and overlap waveform keep the same dark tape-deck look in every theme.
- **Made for households & phones** — every page adapts to the window, from wide desktop down to small phones (no sideways scrolling), with reconnect-and-rejoin on a saved seat and host migration if the host drops.
- **No required external services** — one Node process, in-memory rooms, local JSON + file storage. No database, no tracking. Discord is completely optional.

### What's new compared to the original inspiration

| | Dub Party |
| --- | --- |
| Price & license | Free, MIT open source, self-hostable |
| Platform | Any modern browser — desktop & mobile |
| Rooms | 4-letter codes, invite links, public parties, Quick Match |
| Custom content | Videos from the `clips/` folder + Clip Maker script/timing editor |
| Modes | Party, Solo run, In Turns, late spectating |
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
| `npm run pack -- <video>` | Optional AI Clip Packer CLI: turns a raw video into a ready-to-use clip package (MP4 + script JSON in a zip) for `clips/`. Needs ffmpeg and a Deepgram key, or use `--local` with WhisperX + Ollama — see [Clip Packer](#-clip-packer-ai-cli-optional). |
| `npm test` | Runs the server + game-flow test suites (Node test runner). |
| `npm run test:e2e` | Optional browser end-to-end test with two players using your local Chrome + a fake microphone (see [Testing](#-testing)). |
| `npm run qa:capture` | Optional visual QA pass: drives several scenarios (desktop + 390px phone) and saves screenshots to `/tmp/dubparty-qa` (set `QA_DIR` to change, `ONLY="<text>"` to run one scenario). |

> **Microphone note:** browsers only allow microphone access on `localhost` or **HTTPS**. When you host Dub Party on a domain, put it behind HTTPS (Coolify, Caddy, Traefik, nginx + Let's Encrypt, etc.) or recording will be blocked by the browser. On a phone over your local network, do not open `http://192.168.x.x:3000` — Chrome, Vivaldi and other mobile browsers hide the microphone on plain HTTP. Use an HTTPS tunnel/proxy, or let the server speak HTTPS directly: create a self-signed certificate with `openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 365 -subj "/CN=dub-party" -addext "subjectAltName=IP:192.168.1.50"` (use your computer's LAN IP), set `HTTPS_KEY=key.pem` and `HTTPS_CERT=cert.pem`, run `npm start`, open `https://192.168.1.50:3000` on the phone and accept the certificate warning.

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
  -v "$PWD/clips:/app/clips" \
  --restart unless-stopped \
  dub-party
```

- Port: `3000` (change the host side in `docker-compose.yml` or with `-p 8080:3000`).
- Persistent data lives in `/app/data` (uploaded videos + community clip library). The compose file uses a named volume `dubparty-data`, so it works on any Docker host or panel without permission headaches. To use a host folder instead, mount `./data:/app/data` and make sure uid `1000` can write to it (`chown -R 1000:1000 data`).
- **Your clips folder** is mounted from `./clips` on the host to `/app/clips` in the container. Drop videos into `./clips` and refresh the Clip Maker list — no rebuild needed. Scripts are saved back to `./clips/<name>.json`, so that folder must be writable by uid `1000` (`chown -R 1000:1000 clips`). See [`clips/README.md`](clips/README.md).
- Health check: `GET /healthz`.
- Put it behind an HTTPS reverse proxy (Caddy, Traefik, nginx, Cloudflare Tunnel…) for microphone access on real devices. Make sure the proxy forwards WebSocket upgrades for `/socket.io/`.

---

## ☁️ Deploy on Coolify (and other easy hosts)

**Coolify** (self-hosted PaaS) — click-by-click:

1. The code lives on GitHub: `ttsimonerd/FOSS-Dub-Party` (public repo, no deploy key needed). If you deploy from a private fork instead: in the fork, go to **Settings → Deploy keys → Add deploy key** and paste a new SSH public key (or install the Coolify GitHub App for the repo). Coolify needs read access to clone.
2. In Coolify: **Projects → your project → + New Resource → Public Repository** (for a private fork, use **Private Repository (with GitHub App)**). Repository URL: `https://github.com/ttsimonerd/FOSS-Dub-Party` (or `git@github.com:ttsimonerd/FOSS-Dub-Party.git`), branch `main`.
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
| `CLIPS_DIR` | `./clips` (`/app/clips` in Docker) | Folder scanned for your own video clips (`*.mp4`, `*.webm`, `*.m4v`) and their `.json` scripts. |
| `HTTPS_KEY` | — | Optional path to a TLS private key. With `HTTPS_CERT`, the server itself serves HTTPS instead of HTTP (useful for phone mic access on a local network). Leave empty behind an HTTPS reverse proxy. |
| `HTTPS_CERT` | — | Optional path to the matching TLS certificate for `HTTPS_KEY`. |
| `PUBLIC_URL` | request host | Public URL of the server. Used for Discord login redirects and bot join links (for example `https://dub.example.com`). |
| `SESSION_SECRET` | `DISCORD_CLIENT_SECRET` | Secret that signs the Discord login cookie. Use a long random string. |
| `DISCORD_CLIENT_ID` | — | Discord application Client ID. Enables Discord login together with the secret. |
| `DISCORD_CLIENT_SECRET` | — | Discord application Client Secret. Enables Discord login together with the id. |
| `DISCORD_BOT_TOKEN` | — | Bot token. Starts the small `/dub` bot with the server. |
| `DISCORD_GUILD_ID` | — | Optional server (guild) id. Registers `/dub` in that server immediately and uses it for server nicknames/avatars. |
| `DISCORD_BOT_DISABLED` | — | Set to `1` to keep this server process from starting the bot (for example when the bot runs elsewhere) while `/api/discord/room` stays available. |
| `INTERNAL_URL` | `http://127.0.0.1:$PORT` | Where the bot process reaches the Dub Party server. |
| `FFMPEG_PATH` | `ffmpeg` | ffmpeg binary used for talk-part detection, the MP4 dub download and the Clip Packer (the Docker image already has it). |
| `DEEPGRAM_API_KEY` | — | **Clip Packer CLI only.** Deepgram key for cloud speech-to-text. Without it (and without `--local`), the packer tries local WhisperX. |
| `PACK_LLM_KEY` | `OPENAI_API_KEY` | **Clip Packer CLI only.** Optional key for an OpenAI-compatible chat model (best-part pick + clip metadata). Not needed for a local Ollama URL. |
| `PACK_LLM_URL` | `https://api.openai.com/v1/chat/completions` | **Clip Packer CLI only.** Chat completions endpoint. With `--local` and no `PACK_LLM_URL`, it defaults to Ollama at `http://127.0.0.1:11434/v1/chat/completions`. |
| `PACK_LLM_MODEL` | `gpt-4o-mini` (`qwen2.5:7b` with `--local`) | **Clip Packer CLI only.** Chat model name. |
| `PACK_STT` | auto | **Clip Packer CLI only.** Speech-to-text backend: `deepgram` or `whisperx`. Same as `--stt`. |
| `WHISPERX_PATH` | `whisperx` | **Clip Packer CLI only.** Path to the WhisperX executable (for example inside a virtual environment). |
| `WHISPERX_MODEL` | `medium` | **Clip Packer CLI only.** Whisper model for WhisperX (`small`, `medium`, `large-v3`, …). Same as `--whisper-model`. |
| `WHISPERX_DEVICE` | auto | **Clip Packer CLI only.** WhisperX device: `cuda` or `cpu`. |
| `WHISPERX_COMPUTE_TYPE` | auto | **Clip Packer CLI only.** WhisperX compute type, for example `float16` on a GPU. |

Client dev-only variable: `VITE_SERVER_URL` (default `http://localhost:3000`) — where the Vite dev server proxies `/api`, `/uploads`, `/clips` and `/socket.io`.

No database, API keys or third-party accounts are needed. Everything Discord-related is optional — leave those variables empty and the app runs exactly as before (emoji avatars and stage names).

---

## 💬 Discord login & /dub bot (optional)

**1. Create the Discord application** at the [Discord Developer Portal](https://discord.com/developers/applications) → *New Application*.

**2. OAuth2 (login)** — open *OAuth2*:
- Copy the **Client ID** and **Client Secret** → `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`.
- Add a **Redirect URL**: `${PUBLIC_URL}/api/auth/discord/callback` (for example `https://dub.example.com/api/auth/discord/callback`).
- Set `PUBLIC_URL` and a random `SESSION_SECRET`.

**3. Bot** — open *Bot* → *Reset Token* → `DISCORD_BOT_TOKEN`. No privileged intents are needed; the bot only uses the `Guilds` and `GuildVoiceStates` intents. The bot needs **Manage Channels** (to create and delete the temporary voice channel) and **Move Members** (to move everyone into it) in the voice channel's category.

**4. Invite the bot** to your server ( *OAuth2 → URL Generator*: scopes `bot` and `applications.commands` ):

```
https://discord.com/api/oauth2/authorize?client_id=YOUR_CLIENT_ID&permissions=16780304&scope=bot%20applications.commands
```

*(`16780304` = View Channels + Manage Channels + Send Messages + Move Members. If you invited the bot earlier with `2048`, update its permissions or re-invite it with this URL so the temporary voice channel works.)*

**5. Configure and restart Dub Party** with the variables from `.env.example`. On start the log shows `Discord login: on · Bot: on`.

**Using it:**
- **Login (optional):** on the home page, in the profile dialog, or on a room's join screen, press *Use your Discord name & avatar*. After the OAuth redirect you are back where you were, and rooms show your **server nickname** (the guild from `DISCORD_GUILD_ID`, or the first server you share where a member profile can be read) and your **server avatar**. Bot seats are claimed automatically when you join with Discord logged in; you can log out at any time from the profile dialog or join screen.
- **Bot:** join a voice channel and run `/dub`. The bot reads the members of your voice channel, creates a room, reserves a seat for each of them (with their server name and avatar), creates a temporary voice channel named `dub-party-CODE`, moves everyone from the voice channel into it, and posts a link + the 4-letter code. When the last person leaves that temporary channel, the bot deletes it. If you set `DISCORD_GUILD_ID` the slash command is registered in that server right away; otherwise it is registered globally and may take up to an hour to appear.
- **Not a Discord Activity:** the game itself plays in the normal browser, opened from the link the bot posts. No Activity SDK or embedded app is needed.

> Discord login and the bot need a public HTTPS URL (`PUBLIC_URL`) that Discord can redirect to. If `PUBLIC_URL` is empty the server derives it from the request headers (`X-Forwarded-Proto` / `Host`), which works behind most reverse proxies.

---

## 🎮 How to play

1. **Open a room** — pick a stage name and emoji, then *Host a party* (share the 4-letter code or link), *Join with a code*, *Find a party*, *Quick match*, or *Solo run*.
2. **Pick a clip & share the mic** — choose from the clip library (or a community clip). When recording starts, every active player gets their own lines: one line per player, and when there are more players than lines, the longest lines split in half so everyone gets a different part. You can only record your own lines. Friends who join after the round starts watch, chat and vote. In Turns mode, players get one turn each.
3. **Listen, then record** — use **◀ Prev** / **Next ▶** to move through your lines and see the video and an **overlap waveform** for the active line: the original in magenta, your take in teal. Hit *🎧 Listen & record*: the original line plays once, then the mic opens on cue and you copy the pink shape with your voice while your take draws in teal on top, next to a mic level meter and a **Match score** readout. *● Start recording* (or press `R`) opens the mic on cue over the silent waveform instead; turn on **Original during recording** to hear the original clip while you record (use headphones). Use the **◀ ▶ timing arrows** under the waveform to shift the take timing by 25 ms (up to 300 ms). *▶ Play recording* plays your latest take, and *▶ Hear clip* plays the original again. The first take on a line is starred. You can retake and ★ star your best take; only your starred take plays at the premiere. When every one of your lines has a take, hit **Finish my takes**. In Turns mode, finish after you have covered your own lines.
4. **Green room** — while others finish, chat, send emoji bursts, or start a **Reaction Duel**: tap as soon as the button turns green. Tapping early is a false start.
5. **Premiere** — the whole room watches one cut in sync. Use keys `1`–`5` for flying emoji reactions.
6. **Vote** — vote for **Best Voice** (not yourself). Voting closes automatically when everyone has voted (or after 90 seconds); the host can close it early. Solo runs skip voting.
7. **Results** — Best Voice, the **Dub Score** timing leaderboard, a **WAV download** of the full cut, an **MP4 download** of the dubbed video (the clip with your takes mixed in; the server needs ffmpeg), and a **share card** PNG to post with friends. The host starts the next round with the same players; swap the clip and go again.

### Tips for good takes

- **Use headphones** — *🎧 Listen & record*, *▶ Hear clip* and **Original during recording** play the original line through your speakers otherwise and can bleed into the mic. By default the original is muted during recording, so only your mic is recorded.
- **The original voices and background stay in the premiere** — each line is replaced only where someone recorded a take. Lines without a take keep the clip's own audio, and between lines the clip's own sound stays audible. If you add a backing track (see below), the premiere plays that instead.
- The magenta **Original** waveform is read from the clip's real audio track; the teal **Your take** waveform is your live mic (or your saved take) on the same timeline. Each is scaled to its own peak, so match the timing and loudness shape: start and end where the pink shape starts and ends.
- If your voice lands late/early in the premiere, adjust **Mic delay** in 🎤 Mic settings (it offsets where takes are placed).
- **Dub Score measures timing only** — did your voice start on cue and end near the end of the line? Acting, accents and jokes are up to the room's Best Voice vote.

---

## ✂️ Clip Maker

Open **Clip Maker** from the home page (`/maker`).

### Clips from the `clips/` folder (auto-loaded)

1. Drop video files (`.mp4` H.264, `.webm`, `.m4v`) into the `clips/` folder on the server — in Docker that is the mounted `./clips` host folder. No restart is needed: the folder is scanned on every request.
2. In Clip Maker, the **Clips folder** list shows every video. A video without a script is marked *needs a script*.
3. Press **Add script** / **Edit script** on a video. The editor loads the video from `/clips/<file>`.
4. **Talk parts are found for you** — when a video has no script yet, the server reads its audio with ffmpeg and fills the Lines list with the parts where someone talks. This is a simple loudness check, not AI: loud music or sound effects can trigger extra lines, so fix the timings by hand. Press *🔍 Find talk parts* any time to detect again (it replaces the current lines after a confirm).
5. **Add details** — title, emoji, optional tagline.
6. **Fix the lines** — play/scrub the video, hit *Add line at …*, drag a line on the timeline or use *Set line start* / *Set line end* (or the number fields). The timeline bar shows every timed line.
7. **Save script to clips folder** — writes `clips/<name>.json` next to the video (title, emoji, optional tagline, timed lines). The clip is immediately playable in every party on this server. `clips/README.md` documents the JSON format if you prefer to write it by hand.

### Uploaded community clips

1. **Pick a video** — MP4 (H.264), M4V or WebM, up to **120 MB** and **2:30** long.
2. Fill in details and lines the same way.
3. **Publish clip to the library** — the video uploads to your server (`DATA_DIR/uploads`) and the clip is saved to the community library (`DATA_DIR/clips.json`). It then appears in every lobby's clip library, ready to be dubbed.
4. **Your library** — clips you created are marked *yours* and can be deleted again from the Clip Maker page (deleting removes the clip and its video file; parties that already picked it keep it until they pick another).

Only upload videos you have the right to share. Keep it friendly.

### Background sound and the original voices

- **Without a backing file**, the premiere keeps the video's own audio. It plays the clip's original voices and background between lines and for every line that has no take; under a line where someone recorded a take, the video audio is lowered automatically so the dub take sits on top.
- **With a backing file**, the premiere plays your own background track instead and keeps the video muted. Put it in `clips/` next to the video with the same name plus `.backing`, for example `my-scene.mp4` + `my-scene.backing.mp3` (also `.wav`, `.ogg`, `.m4a`, `.aac`, `.opus`, `.flac`). Dub takes mix over the track; unrecorded lines just play the track.
- **No captions** — a line needs only `start` and `end`. Players listen to the original line and record their own take blind. Old scripts with a `text` field still load and play; the text is ignored (and dropped the next time Clip Maker saves them).

Auto talk-part detection and the server-side MP4 fallback use `ffmpeg`. The Docker image already includes it; for local runs install ffmpeg or set `FFMPEG_PATH` (see `.env.example`). On the results screen, your browser renders the MP4 itself when it supports MP4 recording (recent Chrome or Safari); otherwise the server produces it with ffmpeg, and WebM in the browser is the last resort.

---

## 📦 Clip Packer (AI CLI, optional)

Turn a raw video into a ready-to-use Dub Party clip package on your own computer:

```bash
npm run pack
```

In a terminal, `npm run pack` starts a **wizard**: it lists the videos it finds, then asks simple questions — local AI or cloud, the WhisperX model, the chat model, whole clip or best part or your own start/end, output folder, and whether to copy into `clips/` — and shows a summary before it starts. Press Enter to accept a default. You can also run the wizard with a video or anywhere: `npm run pack -- --wizard`.

Prefer flags or scripts? Pass the video and options directly:

```bash
npm run pack -- path/to/video.mp4
```

It runs outside the server (the Pi and the Docker image do not need it). It uses `ffmpeg`/`ffprobe`, **Deepgram** (cloud) or **WhisperX** (local, on your GPU) for speech-to-text, and optionally an **OpenAI-compatible chat model** — cloud or a local **Ollama** model — for the smart parts. Add `--local` to keep everything on your own computer:

1. **Reads the audio** with ffmpeg (mono 16 kHz: small MP3 for Deepgram, lossless WAV for WhisperX).
2. **Transcribes** with Deepgram, or locally with WhisperX (word-level timings).
3. **Picks the best part** — if the video is longer than 2:30 (or you pass `--cut`), the AI picks the most entertaining self-contained exchange of about 90 seconds. Cut it yourself with `--start` / `--end`. Without an LLM it keeps the busiest speech window.
4. **Writes the script** — natural timed lines (at most 40 lines) with word-accurate timings from the transcript, plus a title, tagline and emoji (AI-written when an LLM is configured, otherwise simple defaults). No captions are stored: players dub blind.
5. **Makes the video game-ready** — H.264 MP4 (max 1280×720, even dimensions, `faststart`) with AAC stereo audio normalised to −16 LUFS, at most 2:30 long and under 120 MB. The original voices and background stay in the clip audio, so unrecorded lines keep the original sound at the premiere.
6. **Packs it** into:

```
packed/
  <slug>.zip          ← <slug>.mp4 + <slug>.json at the root (unzip straight into clips/)
  <slug>/
    <slug>.mp4
    <slug>.json
```

Add `--clips clips` to copy the MP4 and JSON straight into your `clips/` folder, ready for a party.

```bash
# Pack a short clip as it is
npm run pack -- funny-scene.mp4

# Let AI pick the best ~60 seconds of a long recording, and install it into clips/
npm run pack -- long-recording.mkv --cut --length 60 --clips clips

# Cut a part yourself and skip the LLM
npm run pack -- video.mp4 --start 12 --end 47 --no-llm

# Use a fixed file name
npm run pack -- video.mp4 --name rooftop-talk

# Use local AI only: WhisperX on your GPU + Ollama (no cloud keys)
npm run pack -- video.mp4 --local --clips clips

# Check what is ready on this computer
npm run pack -- --check
```

Run `npm run pack -- --help` for all options (`--wizard` / `-w`, `--local`, `--stt`, `--whisper-model`, `--out`, `--clips`, `--name`, `--start`, `--end`, `--cut`, `--length`, `--lang`, `--model`, `--no-llm`, `--check`). The wizard and the flags call the same packer and produce the same files.

**Setup (cloud):**
- Install `ffmpeg` (it includes `ffprobe`), or set `FFMPEG_PATH` / `FFPROBE_PATH`.
- Get a Deepgram API key at <https://console.deepgram.com/> and put `DEEPGRAM_API_KEY=...` in your local `.env` (or your shell). Deepgram has a free credit tier; check their current pricing before using long videos.
- Optional: set `PACK_LLM_KEY=...` for an OpenAI-compatible chat model (`PACK_LLM_URL` defaults to OpenAI's `/v1/chat/completions`, `PACK_LLM_MODEL` defaults to `gpt-4o-mini`); `OPENAI_API_KEY` also works. With `--no-llm` or no key, the packer still uses Deepgram for text and timings.

### Local AI (`--local`, for an RTX 3050 / 8 GB GPU)

With `--local` no audio or text leaves your computer: WhisperX does speech-to-text on your GPU, and Ollama runs the chat model.

**1. Ollama (the chat model)**
- Install Ollama from <https://ollama.com/download> (Windows, macOS or Linux).
- Pull a model that fits in 8 GB VRAM, for example `qwen2.5:7b` (the default) or `llama3.1:8b`:
  ```bash
  ollama pull qwen2.5:7b
  ```
- Keep Ollama running: the desktop app does it for you; on Linux run `ollama serve`.
- With `--local` and no `PACK_LLM_URL`, the packer calls `http://127.0.0.1:11434/v1/chat/completions` with model `qwen2.5:7b` and sends no API key. Set `PACK_LLM_URL` / `PACK_LLM_MODEL` to use a different local model or server. If Ollama is down, the packer prints a hint and falls back to simple defaults.

**2. WhisperX (speech-to-text with timings)**
- Install Python 3.10–3.12, then in a virtual environment install CUDA PyTorch from <https://pytorch.org/get-started/locally/> and WhisperX:
  ```bash
  pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu124
  pip install whisperx
  ```
- Make `whisperx` available: activate the venv before `npm run pack`, or set `WHISPERX_PATH` (Windows example: `WHISPERX_PATH=C:\tools\whisperx-venv\Scripts\whisperx.exe`).
- The default model is `medium` (good speed on 8 GB). For better accuracy use `--whisper-model large-v3` — it needs about 8 GB VRAM; if CUDA runs out of memory use `medium` or `small` (or set `WHISPERX_COMPUTE_TYPE=int8_float16`). The first run downloads the model.
- Optional: `WHISPERX_DEVICE=cuda` or `cpu` and `WHISPERX_COMPUTE_TYPE=float16` override the automatic choice.

**3. Check your setup**
```bash
npm run pack -- --check
```
This shows ffmpeg, Deepgram, WhisperX and the LLM endpoint, and lists whether your Ollama model is installed.

**Notes**
- `--local` turns on WhisperX + Ollama unless you set `--stt`, `PACK_LLM_URL` or `--no-llm`. Without `--local`, a Deepgram key picks Deepgram; with no key the packer tries local WhisperX automatically.
- Local runs are slower on the first video (model download + model load into VRAM). A 90-second clip usually takes well under a minute on an RTX 3050 after that.
- The local path is tested in the test suite with a stand-in WhisperX executable and a mock Ollama server, not on a physical GPU. Run `--check` and one short video on your machine to confirm the CUDA install.

**Privacy & rights:** in cloud mode the extracted audio goes to Deepgram and the transcript goes to the LLM provider you configure. With `--local`, both stay on your computer (only the first model downloads need the internet). The Dub Party server itself sends nothing. Only pack videos you have the right to share. Keep the generated `.json` together with its `.mp4` — the game needs both, and you can still edit the script in Clip Maker.

---

## 🧱 Project structure

```
├── server/
│   ├── index.js        Express 5 + Socket.IO server: API, uploads, takes, static client, SPA fallback
│   ├── realtime.js     Authoritative room state machine (lobby → recording → premiere → voting → results)
│   ├── clips.js        Clip library: folder clips (videos + JSON scripts) + community clips & uploads
│   ├── video-export.js Server-side MP4 download: ffmpeg mixes the clip audio/backing track with the chosen takes
│   ├── discord.js      Optional Discord OAuth login, signed session cookie, /api/auth/*
│   └── bot.js          Optional Discord bot: /dub slash command → room + temporary voice channel
├── clips/
│   ├── README.md       How the clips folder works (video + script JSON format)
│   └── *.mp4/*.json    Your video clips and their scripts (empty by default)
├── tools/
│   ├── pack-clip.mjs   Clip Packer CLI: ffmpeg + Deepgram/WhisperX + optional LLM (cloud/Ollama) → clip package (MP4 + JSON + zip)
│   └── pack-lib.mjs    Pure helpers for the packer (line timing, line limits, cut choice, ZIP writer)
├── src/
│   ├── pages/          Home, Room (join gate + phase router), Maker (Clip Maker / script editor)
│   ├── components/     Lobby, Recorder, LineGuide (overlap waveform canvas), GreenRoom, Premiere,
│   │                   Voting, Results, Stage (video), ClipPreview, Chat, ReactionLayer,
│   │                   MicSettings, Bits (modal/avatar/toasts…)
│   ├── lib/            audio.ts (mic, capture, decode, WAV render, audio ctx), guide.ts (line waveform
│   │                   analysis), score.ts, socket.ts, actions.ts, util.ts
│   ├── styles.css      Hand-written design system (no CSS framework): theme tokens for the five palettes, fluid layout, container queries
│   ├── App.tsx         Routing, socket lifecycle, session rejoin
│   └── main.tsx        Entry point + fonts
├── tests/
│   ├── party-flow.test.mjs   Full multiplayer round, In Turns, solo (real server + socket.io clients)
│   ├── clips-api.test.mjs    Health, folder clips + library API, Discord bot API, upload/publish/delete lifecycle
│   ├── speech.test.mjs       Talk-part detector tests (synthetic bursts + ffmpeg integration)
│   ├── pack-clip.test.mjs    Clip Packer unit tests + CLI end-to-end with mock AI servers, fake WhisperX and ffmpeg
│   ├── helpers.mjs           Test server spawner + socket peer helper
│   └── e2e.mjs               Optional two-browser Playwright smoke test (system Chrome)
├── Dockerfile · docker-compose.yml · .env.example
└── .github/workflows/ci.yml
```

### How it works

- **Stack:** Node 22, Express 5, Socket.IO 4, React 19, Vite 8, TypeScript 5.9. Plain ESM JavaScript on the server; hand-written CSS with theme tokens (all colours come from CSS custom properties, one set per theme); self-hosted fonts (Anton + Inter via `@fontsource`). No native dependencies.
- **Rooms are server-authoritative and in-memory.** The server owns phases, takes metadata, timers, votes and results, and broadcasts a serialized `room:state` snapshot to everyone in the room. Client clocks are mapped to the server clock (`serverNow`) so the premiere starts at the same moment on every screen.
- **Audio:** recording uses `MediaRecorder` + `AnalyserNode` (voice-onset detection, timing score, live waveform and level meter). Takes are uploaded to the server as binary over Socket.IO and served from `GET /api/takes/:id` (they are kept in memory and expire with the room). The premiere decodes each chosen take with Web Audio and schedules it sample-accurately from the cut start time. The original video audio is ducked under played takes, or a `.backing` track from `clips/` is scheduled through the same audio context.
- **Talk-part detection:** `server/speech.js` asks ffmpeg for 16 kHz mono PCM of the clip, passes it through a 250–3400 Hz band-pass, measures energy in 20 ms frames, and uses an adaptive noise floor / peak with hysteresis, short-gap merging and padding to find speech segments. It is a small heuristic (no ML models) meant for a Raspberry Pi; results are cached per file and one ffmpeg job runs at a time.
- **Video clips:** the stage is a plain `<video>` element. Folder clips are served from `/clips/<file>` with range requests; the recording screen decodes the clip's own audio track with `decodeAudioData` (cached per clip) and analyses each line into loudness peaks (`src/lib/guide.ts`) for the `LineGuide` overlap-waveform canvas. *🎧 Listen & record* plays the original line with the video unmuted, then mutes it and opens the mic on cue; *● Start recording* (or `R`) records over the silent guide.
- **Discord:** `server/discord.js` handles OAuth2 (`identify guilds guilds.members.read`), resolves the guild nickname/avatar, and stores a signed HttpOnly cookie. Socket.IO verifies that cookie on connect; logged-in players always use the Discord server name/avatar in rooms and claim their reserved seat by Discord id. `server/bot.js` (discord.js) handles `/dub`, calls `POST /api/discord/room` with `x-bot-token`, creates a temporary voice channel, moves the callers there, and deletes the channel when it is empty.
- **Reconnection:** the browser keeps `{code, playerId, token}` in `sessionStorage`. On reconnect it rejoins with the token and keeps its seat and takes. Opening the same seat in a second tab replaces the first tab.
- **Persistence:** only the community clip library is persisted (`DATA_DIR/clips.json` + `DATA_DIR/uploads/`). Rooms and takes are intentionally ephemeral.

---

## 🧪 Testing

```bash
npm test          # server + game flow, clips folder + library API, talk detection, Clip Packer
```

`npm test` spawns real server processes on free ports with temporary data folders and a temporary `clips/` folder (two fixture videos), and drives them with `socket.io-client`: it plays a complete two-player round (free-for-all take upload on any line, global starring, delete promotion, Reaction Duel, single premiere, voting, tie results, Dub Score, next round), an In Turns round (turn gating, retake limits, early finish) and a solo run, plus a late joiner spectator, the clips folder scan/script-save API, the community clip lifecycle and permission checks, and `tests/speech.test.mjs` checks the talk-part detector on synthetic speech bursts (and with real ffmpeg when it is installed).

Optional browser test (not required for CI, needs a local Chrome/Chromium):

```bash
npm run build
npm run test:e2e      # set CHROME_PATH=/path/to/chrome if it is not auto-detected
```

It launches headless Chrome with a fake microphone, has two players join via an invite link, record every line, watch the premiere, vote, see results and start the next round, then generates a WebM in the browser and publishes a custom clip through the Clip Maker UI. Screenshots are written to `/tmp/dubparty-e2e` (override with `SHOT_DIR`).

---

## 🔒 Privacy & operational notes

- **No accounts, no analytics, no third-party requests** — unless you choose to log in with Discord. Your stage name, emoji, colour, chosen theme, reduced-motion setting, mic preferences and local game stats (games played, Best Voice wins, best Dub Score, win streak) live in `localStorage`; your seat token lives in `sessionStorage`.
- **Optional Discord login:** when enabled and used, Discord receives the OAuth request; this server stores your Discord id, username, display name, guild nickname and avatar URL in a signed HttpOnly cookie. Avatars are loaded from `cdn.discordapp.com` (only URLs on that host are accepted); the server never talks to Discord except for the OAuth token/profile exchange and for the optional bot connection. Log out to delete the cookie from your browser.
- **Uploaded videos and community clips are public** on your server (served from `/uploads/…`) and can be listed by anyone using the same server. Clip deletion requires the creator token stored in the creator's browser.
- **Limits:** 120 MB per video, 2:30 per clip, 4 MB per take, 120 MB of takes per room, 8 players per party, 40 lines per custom clip, 500 custom clips.
- **Single instance only.** Rooms live in one process's memory, so do not run multiple replicas behind a load balancer without sticky sessions / shared state. One Node process comfortably hosts many parties at once.
- **Takes are not persisted** — they are dropped when a round ends, the room closes, or the server restarts. Community clips and uploads survive restarts because they live in `DATA_DIR`.
- **Clip Packer CLI is opt-in:** it only runs when you start it yourself with `npm run pack`. In cloud mode it sends the clip audio to Deepgram and (if an LLM key is set) the transcript to your configured chat provider. With `--local` it uses WhisperX and Ollama on your own computer. The server never calls either service.
- **Moderation is yours:** if you run a public server, you are responsible for the videos people upload and the content of parties. `DATA_DIR` should be backed up if you care about the community library.
- **HTTPS is required** for microphone recording on any non-localhost origin.

---

## 🤝 Contributing

Ideas, bug reports and pull requests are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, coding conventions and what to run before opening a PR. Good first areas: accessibility polish, extra languages, more mini-games, Discord bot polish, and hosting guides.

**Found a security problem?** Please do not open a public issue. Use GitHub's private report form from the [Security tab](https://github.com/ttsimonerd/FOSS-Dub-Party/security) — see [SECURITY.md](SECURITY.md) for details.

---

## 📜 Credits & disclaimer

- Built by the Dub Party contributors. Inspired by the joy of party dubbing games — in particular the Steam game *Dub Night Live* — but **not affiliated with, endorsed by, or containing any assets or code from it**. Clips are supplied by you via the clips folder or Clip Maker; any sample scripts in this repository are original works made for this project.
- Fonts: [Anton](https://fonts.google.com/specimen/Anton) and [Inter](https://fonts.google.com/specimen/Inter) (SIL Open Font License), bundled via `@fontsource`.
- Runtime libraries: Express, Socket.IO, React, Vite (all MIT).

## 📄 License

[MIT](LICENSE) © 2026 Dub Party contributors. Use it, host it, fork it, remix it.
