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

You do not have to write the JSON by hand: open **Clip Maker** in the app, pick the video in the **Clips folder** list, mark the lines, and press **Save script to clips folder**.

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
    { "characterId": "pip", "text": "I just showed her the snack drawer.", "start": 4, "end": 6.5 }
  ]
}
```

- `start` / `end` are in seconds from the start of the video.
- `characterId` must match one of the character `id`s.
- A video without a `.json` file shows up in the Clip Maker as a draft and waits for its script.

## Docker

`docker-compose.yml` mounts your host `./clips` folder into the container at `/app/clips`. Drop videos into `./clips` on the host and refresh the Clip Maker list.
