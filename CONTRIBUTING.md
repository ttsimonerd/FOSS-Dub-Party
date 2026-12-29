# Contributing to Dub Party

Thanks for wanting to make Dub Party better! 🎙️

## Getting set up

```bash
npm install
npm run dev        # API on :3000, Vite dev server on :5173 (open http://localhost:5173)
```

- Server code is plain ESM JavaScript in `server/` — no build step, `node --watch` reloads it.
- Client code is React 19 + TypeScript in `src/`, bundled by Vite.
- To try the production build locally: `npm run build && npm start` and open `http://localhost:3000`.

## Before opening a pull request

Please run:

```bash
npm run build      # TypeScript type-check + production build
npm test           # server, game-flow and clips API tests
```

If you touched browser-facing code (UI, audio, canvas, routing), also run the optional browser smoke test when you have Chrome/Chromium available:

```bash
npm run test:e2e   # set CHROME_PATH if needed
```

Keep the diff small and focused. If you change how the game plays, add or adjust a test in `tests/`.

## Project conventions

- **Keep it dependency-light.** No CSS framework (hand-written CSS in `src/styles.css`), no state library (React state + the room snapshot from the server), no native modules. Ask first before adding a package.
- **The server is authoritative.** Phases, casting, timers, votes and results live in `server/realtime.js`; the client renders the serialized `room:state` snapshot and sends intents (`act('event', payload)`). Don't move game rules into the client.
- **Acks everywhere.** Socket events reply `{ ok: true, ... }` or `{ error: 'friendly message' }`. Surface errors with a toast.
- **Copy & tone:** playful but clear, plain English, no jargon on screen. Server error messages are shown to players directly.
- **Original content only.** Do not add assets, audio, clips, names or code from *Dub Night Live* or any other commercial game. Clips in `clips/` or in the community library must be videos and scripts you have the right to share.
- **Accessibility & phones:** keep buttons as real `<button>`s with labels, preserve keyboard support (reactions on 1–5, `aria-*` attributes) and check layouts at narrow widths.

## Where to add things

| I want to… | Look here |
| --- | --- |
| Add or edit a clip script | the `clips/` folder (drop a video and describe it in the Clip Maker) — see `clips/README.md` for the JSON format |
| Change lobby / casting / settings UI | `src/components/Lobby.tsx` |
| Change recording behaviour or scoring | `src/components/Recorder.tsx`, `src/lib/audio.ts`, `src/lib/score.ts` |
| Change premiere, voting or results | `src/components/Premiere.tsx`, `Voting.tsx`, `Results.tsx` |
| Change game flow or room rules | `server/realtime.js` |
| Work on uploads / the clip library | `server/clips.js`, `server/index.js`, `src/pages/Maker.tsx` |
| Change the visual design | `src/styles.css` (`:root` and the `html[data-theme='…']` blocks hold the design tokens for each theme) |

## Reporting bugs

Open an issue with: what you did, what you expected, what happened, your browser/OS, and whether you ran locally or on a hosted instance. If it involves audio, mention headphones/speakers and the mic preset you used.

## Security

Please report security problems privately to the maintainers rather than in a public issue — see [SECURITY.md](SECURITY.md) for how. Note that Dub Party has no accounts and runs no third-party services by default; the main risks are around uploaded content and hosting configuration.
