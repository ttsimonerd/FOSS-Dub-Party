# Your clips folder

Put your own video clips in this folder. Dub Party finds them automatically — no restart needed.

## Video files

- Formats: `.mp4` (H.264 is the safest), `.webm`, `.m4v`
- Length: 1 second to 2 minutes 30 seconds (the Clip Maker checks this)
- The file name becomes the clip id, for example `dungeon-intern.mp4` → `dungeon-intern`.

## Script files

Each video needs a script (title, characters, lines and timings) to be playable. It lives next to the video with the same name:

```
clips/
  dungeon-intern.mp4
  dungeon-intern.json
```

You do not have to write the JSON by hand: open **Clip Maker** in the app, pick the video in the **Clips folder** list, fix the lines, and press **Save script to clips folder**.

When you open a video that has no `.json` yet, Clip Maker asks the server to find the **talk parts** from the audio (via `ffmpeg`, no AI). Detected lines all go to the first character and have **no text** — text is optional and only used for subtitles. Detection is a simple loudness check, so loud music can add extra lines; drag or edit the timings by hand, and press **🔍 Find talk parts** to run it again.

A script looks like this:

```json
{
  "title": "Dungeon Intern",
  "emoji": "🗡️",
  "tagline": "Probationary goblin, full-time vibes",
  "duration": 16,
  "characters": [
    { "id": "thaldar", "name": "Thaldar", "emoji": "🧙", "color": "#ffd23f" },
    { "id": "pip", "name": "Pip", "emoji": "🐸", "color": "#35d4f0" }
  ],
  "lines": [
    { "characterId": "thaldar", "text": "You turned her against me!", "start": 1, "end": 3.5 },
    { "characterId": "pip", "text": "", "start": 4, "end": 6.5 }
  ]
}
```

- `start` / `end` are in seconds from the start of the video.
- `text` is optional: leave it out or use `""` and the line just has a timing. Actors listen to the original line and record over it; subtitles show `♪ ♪`.
- `characterId` should match one of the character `id`s; if it is missing it falls back to the first character.
- A video without a `.json` file shows up in the Clip Maker as a draft and waits for its script.

## Background sound

By default the premiere keeps the video's own audio: the original voices and background play between lines and on lines with no take, and the video audio is lowered under each line where someone recorded a take.

To use your own background track instead, put it next to the video with the same name plus `.backing`:

```
clips/
  my-scene.mp4
  my-scene.backing.mp3
```

Supported: `.mp3`, `.wav`, `.ogg`, `.m4a`, `.aac`, `.opus`, `.flac`. At the premiere the backing track plays from the start of the pass, the video stays muted, and the dub takes mix over the track. The Clip Maker list shows *backing track* next to the video when it finds one.

## Talk-part detection

The Clip Maker's **🔍 Find talk parts** button (and opening a video without a script) uses `ffmpeg` on the server. The Docker image includes ffmpeg. For local runs, install ffmpeg or set `FFMPEG_PATH` — without it, Clip Maker shows a message and you add the lines by hand.

## Making a clip with the Clip Packer (AI CLI)

On your own computer (not on the server), you can turn a raw video into a ready-to-use pair of files:

```bash
npm run pack
```

This starts a wizard with simple questions (video, local or cloud AI, part to keep, folders). Or run `npm run pack -- path/to/video.mp4 --clips clips` with flags. The packer needs `ffmpeg` and a Deepgram key (`DEEPGRAM_API_KEY`); an optional LLM key (`PACK_LLM_KEY`) adds the AI best-part pick, title, tagline, character names and cleaned subtitles. To keep everything local, add `--local`: WhisperX does speech-to-text on your GPU and Ollama runs the chat model (no cloud keys). It writes `<name>.mp4` (H.264/AAC, loudness normalised, max 720p and 2:30) and `<name>.json`, and also makes `packed/<name>.zip` with both files at the root. `--clips clips` copies them into this folder right away. Setup, local-AI steps and all options are in the main [README](../README.md#-clip-packer-ai-cli-optional).

## Docker

`docker-compose.yml` mounts your host `./clips` folder into the container at `/app/clips`. Drop videos (and optional `.backing` audio files) into `./clips` on the host and refresh the Clip Maker list. The image already contains `ffmpeg` for talk-part detection.
