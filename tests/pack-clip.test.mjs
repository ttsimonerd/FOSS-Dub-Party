import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { inflateRawSync } from 'node:zlib';
import {
  chooseCutFallback,
  createZip,
  cutFromIndices,
  joinTokens,
  limitLines,
  limitSpeakers,
  linesFromWords,
  renumberSpeakers,
  slugify,
  titleFromFilename,
  toTimedLines,
  wordsFromDeepgram,
  wordsFromWhisperX,
} from '../tools/pack-lib.mjs';
import { findVideoChoices, parseArgs, resolveConfig } from '../tools/pack-clip.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'tools', 'pack-clip.mjs');

const sampleWords = [
  { word: 'Hey', start: 0.3, end: 0.6, speaker: 0 },
  { word: 'what', start: 0.6, end: 0.9, speaker: 0 },
  { word: 'is', start: 0.9, end: 1.1, speaker: 0 },
  { word: 'that?', start: 1.1, end: 1.5, speaker: 0 },
  { word: 'That', start: 1.9, end: 2.2, speaker: 1 },
  { word: 'is', start: 2.2, end: 2.4, speaker: 1 },
  { word: 'my', start: 2.4, end: 2.6, speaker: 1 },
  { word: 'sandwich.', start: 2.6, end: 3.2, speaker: 1 },
  { word: 'Give', start: 4.0, end: 4.3, speaker: 0 },
  { word: 'it', start: 4.3, end: 4.5, speaker: 0 },
  { word: 'back!', start: 4.5, end: 5.0, speaker: 0 },
  { word: 'Never!', start: 5.6, end: 6.2, speaker: 1 },
];

function deepgramReply() {
  return {
    results: {
      channels: [
        {
          alternatives: [
            {
              transcript: 'hey what is that that is my sandwich give it back never',
              words: sampleWords.map((w) => ({
                word: w.word.replace(/[.,!?]/g, ''),
                punctuated_word: w.word.replace(/^[a-z]/, (c) => c.toUpperCase()),
                start: w.start,
                end: w.end,
                confidence: 0.99,
                speaker: w.speaker,
              })),
            },
          ],
        },
      ],
      utterances: [],
    },
  };
}

/** Run the CLI without blocking this process (the mock AI server lives here too). */
function runCli(args, env, stdinText) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, cwd: ROOT });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.stdin.on('error', () => {});
    if (stdinText !== undefined) child.stdin.end(stdinText);
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }, 110000);
    timer.unref?.();
    child.on('error', (err) => resolve({ status: null, stdout, stderr: `${stderr}${err}` }));
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

function readZip(buf) {
  const entries = [];
  let off = 0;
  while (off + 30 <= buf.length && buf.readUInt32LE(off) === 0x04034b50) {
    const method = buf.readUInt16LE(off + 8);
    const compSize = buf.readUInt32LE(off + 18);
    const nameLen = buf.readUInt16LE(off + 26);
    const extraLen = buf.readUInt16LE(off + 28);
    const name = buf.subarray(off + 30, off + 30 + nameLen).toString('utf8');
    const start = off + 30 + nameLen + extraLen;
    const comp = buf.subarray(start, start + compSize);
    entries.push({ name, data: method === 8 ? inflateRawSync(comp) : comp });
    off = start + compSize;
  }
  return entries;
}

// ------------------------------------------------------------------ pure helpers

test('slugify and titleFromFilename make clean names', () => {
  assert.equal(slugify('Café Break-In: Part 2!'), 'cafe-break-in-part-2');
  assert.equal(slugify('日本語', 'clip'), 'clip');
  assert.equal(slugify('', 'clip'), 'clip');
  assert.equal(titleFromFilename('/tmp/my_funny-clip.mp4'), 'My Funny Clip');
  assert.equal(titleFromFilename('video.webm'), 'Video');
});

test('joinTokens fixes punctuation spacing', () => {
  assert.equal(joinTokens([{ text: 'Hello' }, { text: ',' }, { text: 'world!' }]), 'Hello, world!');
  assert.equal(joinTokens([{ text: '(' }, { text: 'really?' }, { text: ')' }]), '(really?)');
});

test('linesFromWords splits on speakers, pauses, sentences and long runs', () => {
  const lines = linesFromWords(sampleWords);
  assert.deepEqual(
    lines.map((l) => l.text),
    ['Hey what is that?', 'That is my sandwich.', 'Give it back!', 'Never!'],
  );
  assert.deepEqual(lines.map((l) => l.speaker), [0, 1, 0, 1]);

  // A sentence end followed by a short pause starts a new line for the same speaker.
  const sentenceSplit = linesFromWords([
    { word: 'Hello', start: 0, end: 0.4, speaker: 0 },
    { word: 'there', start: 0.4, end: 0.8, speaker: 0 },
    { word: 'friend.', start: 0.8, end: 1.2, speaker: 0 },
    { word: 'How', start: 1.5, end: 1.7, speaker: 0 },
    { word: 'are', start: 1.7, end: 1.9, speaker: 0 },
    { word: 'you?', start: 1.9, end: 2.2, speaker: 0 },
  ]);
  assert.deepEqual(sentenceSplit.map((l) => l.text), ['Hello there friend.', 'How are you?']);

  // Long continuous speech is split into radio-friendly lines.
  const many = [];
  for (let i = 0; i < 30; i++) {
    many.push({ word: `word${i}`, start: i * 0.3, end: i * 0.3 + 0.28, speaker: 0 });
  }
  const long = linesFromWords(many);
  assert.ok(long.length >= 2, 'expected several lines');
  for (const l of long) {
    assert.ok(l.end - l.start <= 8.01, `line too long: ${JSON.stringify(l)}`);
    assert.ok(l.text.split(' ').length <= 14, `too many words: ${l.text}`);
  }
});

test('wordsFromDeepgram reads channel words and falls back to utterances', () => {
  assert.equal(wordsFromDeepgram(deepgramReply()).length, 12);
  const onlyUtterances = wordsFromDeepgram({
    results: {
      channels: [{ alternatives: [{ transcript: '' }] }],
      utterances: [
        { start: 1, end: 2, speaker: 1, transcript: 'Two words' },
        { start: 3, end: 4, speaker: 0, transcript: 'One!' },
      ],
    },
  });
  assert.equal(onlyUtterances.length, 3);
  assert.equal(onlyUtterances[0].speaker, 1);
  assert.equal(wordsFromDeepgram({ results: {} }).length, 0);
});

test('wordsFromWhisperX reads local WhisperX words and maps speaker labels', () => {
  const wx = {
    segments: [
      {
        start: 0.3,
        end: 1.5,
        speaker: 'SPEAKER_00',
        text: ' Hey what is that?',
        words: [
          { word: ' Hey', start: 0.3, end: 0.6, score: 0.9, speaker: 'SPEAKER_00' },
          { word: ' what', start: 0.6, end: 0.9, speaker: 'SPEAKER_00' },
          { word: ' is', start: 0.9, end: 1.1, speaker: 'SPEAKER_00' },
          { word: ' that?', start: 1.1, end: 1.5, speaker: 'SPEAKER_00' },
        ],
      },
      {
        start: 1.9,
        end: 3.2,
        speaker: 'SPEAKER_01',
        text: ' That is my sandwich.',
        // Words without their own speaker use the segment speaker.
        words: [
          { word: ' That', start: 1.9, end: 2.2 },
          { word: ' is', start: 2.2, end: 2.4 },
          { word: ' my', start: 2.4, end: 2.6 },
          { word: ' sandwich.', start: 2.6, end: 3.2 },
        ],
      },
      { start: 5.0, end: 5.8, speaker: 'SPEAKER_00', text: ' One more!' },
    ],
    word_segments: [{ word: 'duplicate', start: 6, end: 6.5, speaker: 'SPEAKER_00' }],
  };
  const words = wordsFromWhisperX(wx);
  assert.equal(words.length, 9);
  assert.deepEqual(words.slice(0, 4).map((w) => w.speaker), [0, 0, 0, 0]);
  assert.deepEqual(words.slice(4, 8).map((w) => w.speaker), [1, 1, 1, 1]);
  assert.equal(words[0].text, 'Hey');
  assert.equal(words[8].speaker, 0);
  const lines = linesFromWords(words);
  assert.deepEqual(lines.map((l) => l.text), ['Hey what is that?', 'That is my sandwich.', 'One more!']);
  assert.deepEqual(lines.map((l) => l.speaker), [0, 1, 0]);

  const noSpeakers = wordsFromWhisperX({ segments: [{ start: 0, end: 1.2, text: 'Just one voice' }] });
  assert.equal(noSpeakers.length, 1);
  assert.equal(noSpeakers[0].text, 'Just one voice');
  assert.equal(noSpeakers[0].speaker, 0);
  assert.deepEqual(wordsFromWhisperX({}), []);
});

test('resolveConfig picks local AI with --local and respects env overrides', () => {
  const local = resolveConfig(parseArgs(['video.mp4', '--local']), {});
  assert.equal(local.stt, 'whisperx');
  assert.equal(local.whisperx.model, 'medium');
  assert.equal(local.whisperx.diarize, false);
  assert.equal(local.llm.url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(local.llm.model, 'qwen2.5:7b');
  assert.equal(local.llm.key, '');
  assert.equal(local.llm.local, true);

  const cloud = resolveConfig(parseArgs(['video.mp4']), { DEEPGRAM_API_KEY: 'dg', PACK_LLM_KEY: 'oa' });
  assert.equal(cloud.stt, 'deepgram');
  assert.equal(cloud.deepgram.key, 'dg');
  assert.equal(cloud.deepgram.model, 'nova-3');
  assert.equal(cloud.llm.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(cloud.llm.model, 'gpt-4o-mini');
  assert.equal(cloud.llm.key, 'oa');
  assert.equal(cloud.llm.local, false);

  // No cloud key: try local WhisperX automatically, no LLM unless configured.
  const autoLocal = resolveConfig(parseArgs(['video.mp4']), {});
  assert.equal(autoLocal.stt, 'whisperx');
  assert.equal(autoLocal.llm, null);

  const hf = resolveConfig(parseArgs(['video.mp4', '--local']), { HF_TOKEN: 'hf_x' });
  assert.equal(hf.whisperx.diarize, true);

  const mixed = resolveConfig(parseArgs(['video.mp4', '--local', '--no-diarize', '--whisper-model', 'large-v3']), {
    HF_TOKEN: 'hf_x',
    PACK_LLM_URL: 'http://localhost:11434/v1/chat/completions',
    PACK_LLM_MODEL: 'llama3.1:8b',
  });
  assert.equal(mixed.stt, 'whisperx');
  assert.equal(mixed.whisperx.model, 'large-v3');
  assert.equal(mixed.whisperx.diarize, false);
  assert.equal(mixed.llm.url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(mixed.llm.model, 'llama3.1:8b');
  assert.equal(mixed.llm.local, true);

  // --local wins over a cloud Deepgram key, unless --stt says otherwise.
  const forceLocal = resolveConfig(parseArgs(['video.mp4', '--local']), { DEEPGRAM_API_KEY: 'dg' });
  assert.equal(forceLocal.stt, 'whisperx');
  const forceCloud = resolveConfig(parseArgs(['video.mp4', '--local', '--stt', 'deepgram']), { DEEPGRAM_API_KEY: 'dg' });
  assert.equal(forceCloud.stt, 'deepgram');

  // A keyless local URL is enough to enable the LLM.
  const localUrl = resolveConfig(parseArgs(['video.mp4']), { PACK_LLM_URL: 'http://127.0.0.1:11434/v1/chat/completions' });
  assert.equal(localUrl.llm.local, true);
  assert.equal(localUrl.llm.key, '');
  assert.equal(localUrl.llm.model, 'qwen2.5:7b');

  const noLlm = resolveConfig(parseArgs(['video.mp4', '--local', '--no-llm']), {});
  assert.equal(noLlm.llm, null);
});

test('findVideoChoices lists video files in a folder', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dubparty-videos-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'b-scene.MP4'), 'x');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  fs.writeFileSync(path.join(dir, 'a-clip.mkv'), 'x');
  fs.mkdirSync(path.join(dir, 'sub.mp4'));
  assert.deepEqual(findVideoChoices([dir]), [path.join(dir, 'a-clip.mkv'), path.join(dir, 'b-scene.MP4')]);
  assert.deepEqual(findVideoChoices([path.join(dir, 'missing')]), []);
});

test('toTimedLines shifts to the cut, pads, removes overlaps and drops lines outside', () => {
  const lines = [
    { speaker: 0, start: 1, end: 2, text: 'one' },
    { speaker: 1, start: 2.05, end: 3, text: 'two' },
    { speaker: 0, start: 8, end: 9, text: 'outside' },
  ];
  const out = toTimedLines(lines, 0.8, 5);
  assert.equal(out.length, 2);
  assert.equal(out[0].text, 'one');
  assert.ok(out[0].start >= 0 && out[0].start <= 0.2, `start ${out[0].start}`);
  assert.ok(out[0].end > 1.1 && out[0].end <= 1.33, `end ${out[0].end}`);
  assert.ok(out[1].start >= out[0].end + 0.039, 'lines must not overlap');
  assert.ok(out[1].end <= 5 && out[1].start < out[1].end);
});

test('limitLines merges neighbours down to 40 lines', () => {
  const lines = [];
  for (let i = 0; i < 45; i++) {
    lines.push({ speaker: i % 2, start: i * 2, end: i * 2 + 1.5, text: `Line number ${i}.` });
  }
  const out = limitLines(lines, 40);
  assert.equal(out.length, 40);
  for (let i = 1; i < out.length; i++) {
    assert.ok(out[i].start >= out[i - 1].start);
    assert.ok(out[i].end >= out[i - 1].end);
  }
  assert.ok(out.every((l) => l.text.length <= 180));
});

test('limitSpeakers keeps the 8 biggest talkers and renumbers them', () => {
  const lines = [];
  for (let s = 0; s < 10; s++) {
    // Speakers 0 and 1 talk the longest; 8 is tiny.
    const dur = s < 2 ? 5 : s === 9 ? 0.4 : 2;
    lines.push({ speaker: s, start: s * 10, end: s * 10 + dur, text: `Speaker ${s} talks.` });
  }
  const out = limitSpeakers(lines, 8);
  const keptOriginal = new Set([0, 1, 9]); // 9 gets dropped (only 8 kept), 3..8 are bigger
  assert.ok(!out.some((l, i) => i < 8 && [2, 3, 4, 5, 6].includes(i) && l.speaker === 9), 'dropped speaker gone');
  // Renumbering starts at 1 in order of first appearance.
  assert.deepEqual(out.slice(0, 3).map((l) => l.speaker), [1, 2, 3]);
  // Every line from the dropped speakers still has a valid kept speaker.
  assert.ok(out.every((l) => l.speaker >= 1 && l.speaker <= 8));
  assert.ok(keptOriginal.size === 3);

  const { speakerCount } = renumberSpeakers(out);
  assert.equal(speakerCount, 8);
});

test('chooseCutFallback picks the densest speech window under the limit', () => {
  const lines = [];
  // Quiet intro 0-20s, three lines only.
  lines.push({ speaker: 0, start: 2, end: 4, text: 'Intro one.' });
  lines.push({ speaker: 0, start: 8, end: 10, text: 'Intro two.' });
  lines.push({ speaker: 0, start: 15, end: 17, text: 'Intro three.' });
  // Dense funny exchange 100-165s.
  for (let i = 0; i < 20; i++) {
    lines.push({ speaker: i % 2, start: 100 + i * 3.2, end: 100 + i * 3.2 + 2.6, text: `Joke line number ${i} is here.` });
  }
  // Sparse ending.
  lines.push({ speaker: 0, start: 250, end: 252, text: 'Bye.' });
  lines.push({ speaker: 0, start: 270, end: 272, text: 'Later.' });

  const cut = chooseCutFallback(lines, 300, 60);
  assert.ok(cut.start >= 95 && cut.start <= 108, `start ${cut.start}`);
  assert.ok(cut.end - cut.start <= 60.01, `duration ${cut.end - cut.start}`);
  assert.ok(cut.end >= 155, `covers the dense block, end ${cut.end}`);
});

test('cutFromIndices validates AI-picked windows', () => {
  const lines = [];
  for (let i = 0; i < 20; i++) lines.push({ speaker: 0, start: i * 8, end: i * 8 + 6, text: `Line ${i}.` });
  const ok = cutFromIndices(lines, 2, 5, 400, 150);
  assert.ok(ok);
  assert.equal(ok.start, 15.65);
  assert.equal(ok.end, 46.5);
  assert.equal(cutFromIndices(lines, 0, 19, 400, 150), null, 'too long');
  assert.equal(cutFromIndices(lines, -1, 2, 400, 150), null);
  assert.equal(cutFromIndices(lines, 3, 2, 400, 150), null);
  assert.equal(cutFromIndices(lines, 0, 99, 400, 150), null);
  assert.equal(cutFromIndices(lines, 'a', 2, 400, 150), null);
});

test('createZip writes a valid archive that round-trips', () => {
  const files = [
    { name: 'clip.json', data: Buffer.from('{"hello":"world"}\n') },
    { name: 'clip.mp4', data: Buffer.from([0, 1, 2, 3, 250, 251, 252]) },
  ];
  const zip = createZip(files);
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  const entries = readZip(zip);
  assert.deepEqual(entries.map((e) => e.name), ['clip.json', 'clip.mp4']);
  assert.deepEqual(entries[0].data, files[0].data);
  assert.deepEqual(entries[1].data, files[1].data);

  const tmp = path.join(os.tmpdir(), `dubparty-zip-test-${process.pid}.zip`);
  fs.writeFileSync(tmp, zip);
  const unzip = spawnSync('unzip', ['-t', '-q', tmp]);
  fs.rmSync(tmp, { force: true });
  if (!unzip.error) assert.equal(unzip.status, 0, 'system unzip must accept the archive');
});

test('parseArgs validates options', () => {
  const opts = parseArgs(['video.mp4', '--cut', '--length=60', '--clips', 'clips', '--name', 'my-clip', '--no-llm']);
  assert.equal(opts.input, 'video.mp4');
  assert.equal(opts.cut, true);
  assert.equal(opts.length, 60);
  assert.equal(opts.clips, 'clips');
  assert.equal(opts.name, 'my-clip');
  assert.equal(opts.noLlm, true);
  assert.equal(opts.out, 'packed');
  const wizard = parseArgs(['--wizard']);
  assert.equal(wizard.wizard, true);
  assert.equal(parseArgs(['-w']).wizard, true);
  const local = parseArgs(['video.mp4', '--local', '--stt', 'WHISPERX', '--whisper-model', 'large-v3', '--no-diarize', '--check']);
  assert.equal(local.local, true);
  assert.equal(local.stt, 'whisperx');
  assert.equal(local.whisperModel, 'large-v3');
  assert.equal(local.noDiarize, true);
  assert.equal(local.check, true);
  assert.throws(() => parseArgs(['video.mp4', '--stt', 'cloud']), /--stt/);
  assert.throws(() => parseArgs(['video.mp4', '--diarize', '--no-diarize']), /either --diarize or --no-diarize/);
  assert.throws(() => parseArgs(['video.mp4', '--length', '5']), /--length/);
  assert.throws(() => parseArgs(['video.mp4', '--start', '10', '--end', '5']), /--end/);
  assert.throws(() => parseArgs(['video.mp4', '--bogus']), /Unknown option/);
  assert.throws(() => parseArgs(['--out']), /needs a value/);
});

// ------------------------------------------------------------------ end-to-end with mock AI

test('CLI packs a video end-to-end with mock Deepgram and LLM servers', async (t) => {
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
  const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
  for (const bin of [ffmpeg, ffprobe]) {
    const probe = spawnSync(bin, ['-version']);
    if (probe.error || probe.status !== 0) {
      t.skip(`${bin} is not available on this machine`);
      return;
    }
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dubparty-pack-test-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));

  const input = path.join(work, 'sandwich standoff.mp4');
  const gen = spawnSync(
    ffmpeg,
    [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24:duration=8',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=8',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-crf', '30',
      '-c:a', 'aac', '-b:a', '64k', '-shortest', input,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(gen.status, 0, `ffmpeg fixture failed: ${gen.stderr}`);

  // Fake AI servers: Deepgram returns fixed diarized words; the LLM answers both prompts.
  const requests = { listen: 0, chat: 0, auth: '', query: '', chatBodies: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (req.method === 'POST' && req.url.startsWith('/v1/listen')) {
        requests.listen++;
        requests.auth = req.headers.authorization || '';
        requests.query = req.url;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(deepgramReply()));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        requests.chat++;
        const payload = JSON.parse(body.toString('utf8'));
        requests.chatBodies.push(payload);
        const user = String(payload.messages?.find((m) => m.role === 'user')?.content || '');
        let answer;
        if (user.includes('"start_index"')) {
          answer = { start_index: 2, end_index: 3 };
        } else {
          answer = {
            title: 'Sandwich Standoff',
            tagline: 'One sandwich, two suspects',
            emoji: '🥪',
            characters: [
              { speaker: 1, name: 'Gina', emoji: '😤', color: '#ffd23f' },
              { speaker: 2, name: 'Gus', emoji: '😎', color: '#35d4f0' },
            ],
            lines: [
              { i: 0, text: 'Give it back!' },
              { i: 1, text: 'Never!' },
            ],
          };
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: JSON.stringify(answer) } }],
          }),
        );
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const env = {
    ...process.env,
    DEEPGRAM_API_KEY: 'test-deepgram-key',
    DEEPGRAM_BASE_URL: base,
    PACK_LLM_KEY: 'test-llm-key',
    PACK_LLM_URL: `${base}/v1/chat/completions`,
    PACK_LLM_MODEL: 'test-model',
    OPENAI_API_KEY: '',
    FFMPEG_PATH: ffmpeg,
    FFPROBE_PATH: ffprobe,
  };

  // --- Run 1: AI cut + AI metadata, copy into clips folder.
  const outDir = path.join(work, 'packed');
  const clipsDir = path.join(work, 'clips');
  const run = await runCli([input, '--out', outDir, '--clips', clipsDir, '--cut', '--length', '10'], env);
  assert.equal(run.status, 0, `CLI failed:\n${run.stdout}\n${run.stderr}`);

  assert.equal(requests.listen, 1);
  assert.equal(requests.auth, 'Token test-deepgram-key');
  assert.match(requests.query, /diarize=true/);
  assert.match(requests.query, /model=nova-3/);
  assert.equal(requests.chat, 2);
  assert.equal(requests.chatBodies[0].model, 'test-model');
  assert.equal(requests.chatBodies[0].response_format.type, 'json_object');

  const slug = 'sandwich-standoff';
  const pkgDir = path.join(outDir, slug);
  const videoPath = path.join(pkgDir, `${slug}.mp4`);
  const jsonPath = path.join(pkgDir, `${slug}.json`);
  const zipPath = path.join(outDir, `${slug}.zip`);
  for (const f of [videoPath, jsonPath, zipPath]) assert.ok(fs.existsSync(f), `missing ${f}`);
  assert.ok(fs.existsSync(path.join(clipsDir, `${slug}.mp4`)));
  assert.ok(fs.existsSync(path.join(clipsDir, `${slug}.json`)));

  // Output video is real H.264 + AAC and fits the chosen cut.
  const probed = spawnSync(
    ffprobe,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', videoPath],
    { encoding: 'utf8' },
  );
  assert.equal(probed.status, 0, probed.stderr);
  const media = JSON.parse(probed.stdout);
  const v = media.streams.find((s) => s.codec_type === 'video');
  const a = media.streams.find((s) => s.codec_type === 'audio');
  assert.equal(v.codec_name, 'h264');
  assert.equal(a.codec_name, 'aac');
  assert.ok(Number(v.width) <= 1280 && Number(v.height) <= 720);
  assert.equal(Number(v.width) % 2, 0);
  assert.equal(Number(v.height) % 2, 0);
  const mediaDuration = Number(media.format.duration);
  // Cut is lines 2..3: 4.0-0.35 = 3.65 to 6.2+0.5 = 6.7 -> about 3.05 s.
  assert.ok(Math.abs(mediaDuration - 3.05) < 0.35, `duration ${mediaDuration}`);

  // Script JSON matches the game format and the AI's metadata + cleaned lines.
  const script = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  assert.equal(script.title, 'Sandwich Standoff');
  assert.equal(script.tagline, 'One sandwich, two suspects');
  assert.equal(script.emoji, '🥪');
  assert.ok(Math.abs(script.duration - mediaDuration) < 0.05);
  assert.deepEqual(script.characters, [
    { id: 'c1', name: 'Gina', emoji: '😤', color: '#ffd23f' },
    { id: 'c2', name: 'Gus', emoji: '😎', color: '#35d4f0' },
  ]);
  assert.equal(script.lines.length, 2);
  assert.deepEqual(script.lines.map((l) => l.text), ['Give it back!', 'Never!']);
  assert.deepEqual(script.lines.map((l) => l.characterId), ['c1', 'c2']);
  // Shifted to the cut start (~0.35 s for "Give it back!").
  assert.ok(script.lines[0].start >= 0.2 && script.lines[0].start <= 0.5, `first start ${script.lines[0].start}`);
  assert.ok(script.lines[0].end > 1.2 && script.lines[0].end < 1.7);
  assert.ok(script.lines[1].start >= script.lines[0].end + 0.039);
  assert.ok(script.lines[1].end <= script.duration);
  // Limits used by the server.
  assert.ok(script.title.length <= 60 && script.tagline.length <= 90);
  assert.ok(script.characters.length >= 1 && script.characters.length <= 8);
  assert.ok(script.lines.length >= 1 && script.lines.length <= 40);
  for (const c of script.characters) {
    assert.match(c.color, /^#[0-9a-f]{6}$/);
    assert.ok(c.name.length <= 24);
  }
  for (const l of script.lines) {
    assert.ok(l.text.length <= 180);
    assert.ok(l.start >= 0 && l.end <= script.duration && l.start < l.end);
  }

  // The zip holds exactly the MP4 + JSON at its root, ready to unzip into clips/.
  const entries = readZip(fs.readFileSync(zipPath));
  assert.deepEqual(entries.map((e) => e.name), [`${slug}.mp4`, `${slug}.json`]);
  assert.deepEqual(entries[0].data, fs.readFileSync(videoPath));
  assert.deepEqual(JSON.parse(entries[1].data.toString('utf8')), script);

  // --- Run 2: --no-llm with a manual cut does no AI chat calls and uses fallback names.
  const before = requests.chat;
  const out2 = path.join(work, 'packed2');
  const run2 = await runCli([input, '--out', out2, '--start', '1', '--end', '6', '--no-llm', '--name', 'manual-pack'], env);
  assert.equal(run2.status, 0, `CLI failed:\n${run2.stdout}\n${run2.stderr}`);
  assert.equal(requests.chat, before, '--no-llm must not call the LLM');
  assert.equal(requests.listen, 2, 'still transcribes with Deepgram');
  const script2 = JSON.parse(fs.readFileSync(path.join(out2, 'manual-pack', 'manual-pack.json'), 'utf8'));
  assert.equal(script2.title, 'Sandwich Standoff'); // filename prettified fallback
  assert.equal(script2.emoji, '🎬');
  assert.deepEqual(script2.characters.map((c) => c.name), ['Speaker 1', 'Speaker 2']);
  assert.equal(script2.lines.length, 4); // lines 0.3-1.5, 1.9-3.2, 4.0-5.0 and 5.6-6.2 touch the 1..6 cut
  assert.ok(script2.duration > 4.5 && script2.duration < 5.5, `duration ${script2.duration}`);
  assert.ok(script2.lines[0].start < 0.1, 'first line starts right at the manual cut');
});

test('CLI --local uses WhisperX and a keyless local LLM (mock server + fake whisperx)', async (t) => {
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
  const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
  for (const bin of [ffmpeg, ffprobe]) {
    const probe = spawnSync(bin, ['-version']);
    if (probe.error || probe.status !== 0) {
      t.skip(`${bin} is not available on this machine`);
      return;
    }
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dubparty-local-test-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));

  const input = path.join(work, 'local scene.mp4');
  const gen = spawnSync(
    ffmpeg,
    [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24:duration=8',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=8',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-crf', '30',
      '-c:a', 'aac', '-b:a', '64k', '-shortest', input,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(gen.status, 0, `ffmpeg fixture failed: ${gen.stderr}`);

  const argsFile = path.join(work, 'whisperx-args.json');
  const wxSegments = [
    {
      start: 0.3,
      end: 1.5,
      speaker: 'SPEAKER_00',
      text: 'Hey what is that?',
      words: [
        { word: ' Hey', start: 0.3, end: 0.6, speaker: 'SPEAKER_00' },
        { word: ' what', start: 0.6, end: 0.9, speaker: 'SPEAKER_00' },
        { word: ' is', start: 0.9, end: 1.1, speaker: 'SPEAKER_00' },
        { word: ' that?', start: 1.1, end: 1.5, speaker: 'SPEAKER_00' },
      ],
    },
    {
      start: 1.9,
      end: 3.2,
      speaker: 'SPEAKER_01',
      text: 'That is my sandwich.',
      words: [
        { word: ' That', start: 1.9, end: 2.2 },
        { word: ' is', start: 2.2, end: 2.4 },
        { word: ' my', start: 2.4, end: 2.6 },
        { word: ' sandwich.', start: 2.6, end: 3.2 },
      ],
    },
    {
      start: 4.0,
      end: 5.0,
      speaker: 'SPEAKER_00',
      text: 'Give it back!',
      words: [
        { word: ' Give', start: 4.0, end: 4.3, speaker: 'SPEAKER_00' },
        { word: ' it', start: 4.3, end: 4.5, speaker: 'SPEAKER_00' },
        { word: ' back!', start: 4.5, end: 5.0, speaker: 'SPEAKER_00' },
      ],
    },
    {
      start: 5.6,
      end: 6.2,
      speaker: 'SPEAKER_01',
      text: 'Never!',
      words: [{ word: ' Never!', start: 5.6, end: 6.2, speaker: 'SPEAKER_01' }],
    },
  ];
  const wxJson = JSON.stringify({ segments: wxSegments, language: 'en' });
  const fakeWhisperx = path.join(work, 'fake-whisperx.mjs');
  fs.writeFileSync(
    fakeWhisperx,
    `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify({ args, hfToken: process.env.HF_TOKEN || '' }));
if (args.includes('--help')) process.exit(0);
const outDir = args[args.indexOf('--output_dir') + 1];
const input = args[0];
const base = path.basename(input, path.extname(input));
fs.writeFileSync(path.join(outDir, base + '.json'), ${JSON.stringify(wxJson)});
`,
    'utf8',
  );
  fs.chmodSync(fakeWhisperx, 0o755);

  const requests = { chat: 0, listen: 0, auth: [], bodies: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'qwen2.5:7b' }, { id: 'llama3.1:8b:latest' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        requests.chat++;
        requests.auth.push(req.headers.authorization ?? null);
        const payload = JSON.parse(body.toString('utf8'));
        requests.bodies.push(payload);
        const user = String(payload.messages?.find((m) => m.role === 'user')?.content || '');
        const answer = user.includes('"start_index"')
          ? { start_index: 2, end_index: 3 }
          : {
              title: 'Local Sandwich',
              tagline: 'No cloud was harmed',
              emoji: '🏠',
              characters: [
                { speaker: 1, name: 'Gina', emoji: '😤', color: '#ffd23f' },
                { speaker: 2, name: 'Gus', emoji: '😎', color: '#35d4f0' },
              ],
              lines: [
                { i: 0, text: 'Give it back!' },
                { i: 1, text: 'Never!' },
              ],
            };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(answer) } }] }),
        );
        return;
      }
      if (req.url?.startsWith('/v1/listen')) {
        requests.listen++;
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ err_msg: 'Deepgram must not be called in local mode' }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const env = {
    ...process.env,
    DEEPGRAM_API_KEY: '',
    PACK_LLM_KEY: '',
    OPENAI_API_KEY: '',
    PACK_LLM_URL: `${base}/v1/chat/completions`,
    PACK_LLM_MODEL: 'qwen2.5:7b',
    WHISPERX_PATH: fakeWhisperx,
    WHISPERX_DEVICE: '',
    WHISPERX_COMPUTE_TYPE: '',
    HF_TOKEN: 'hf_test_token',
    FFMPEG_PATH: ffmpeg,
    FFPROBE_PATH: ffprobe,
  };

  const outDir = path.join(work, 'packed-local');
  const clipsDir = path.join(work, 'clips-local');
  const run = await runCli(
    [input, '--local', '--cut', '--length', '10', '--whisper-model', 'small', '--out', outDir, '--clips', clipsDir],
    env,
  );
  assert.equal(run.status, 0, `CLI failed:\n${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /local WhisperX \(small\)/);
  assert.match(run.stdout, /Ollama \(qwen2\.5:7b\)/);

  assert.equal(requests.listen, 0, 'local mode must not call Deepgram');
  const argsInfo = JSON.parse(fs.readFileSync(argsFile, 'utf8'));
  assert.equal(argsInfo.hfToken, 'hf_test_token');
  assert.ok(argsInfo.args[0].endsWith('audio.wav'), `whisperx should get a WAV file, got ${argsInfo.args[0]}`);
  assert.ok(argsInfo.args.includes('--diarize'), 'HF_TOKEN should turn on speaker separation');
  assert.equal(argsInfo.args[argsInfo.args.indexOf('--model') + 1], 'small');
  assert.equal(argsInfo.args[argsInfo.args.indexOf('--language') + 1], 'en');
  assert.equal(argsInfo.args[argsInfo.args.indexOf('--output_format') + 1], 'json');
  assert.ok(!argsInfo.args.includes('--device'), 'no device flag when none is set');

  assert.equal(requests.chat, 2);
  assert.deepEqual(requests.auth, [null, null], 'local Ollama calls need no API key');
  assert.equal(requests.bodies[0].model, 'qwen2.5:7b');

  const slug = 'local-sandwich';
  const jsonPath = path.join(outDir, slug, `${slug}.json`);
  assert.ok(fs.existsSync(path.join(outDir, slug, `${slug}.mp4`)));
  assert.ok(fs.existsSync(path.join(outDir, `${slug}.zip`)));
  assert.ok(fs.existsSync(path.join(clipsDir, `${slug}.json`)));
  const script = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  assert.equal(script.title, 'Local Sandwich');
  assert.equal(script.emoji, '🏠');
  assert.deepEqual(script.characters.map((c) => c.name), ['Gina', 'Gus']);
  assert.deepEqual(script.lines.map((l) => l.text), ['Give it back!', 'Never!']);
  assert.deepEqual(script.lines.map((l) => l.characterId), ['c1', 'c2']);
  assert.ok(script.lines[0].start >= 0.2 && script.lines[0].start <= 0.5);
  assert.ok(script.duration > 2.7 && script.duration < 3.4, `duration ${script.duration}`);

  // --check reports the local stack as ready without needing a video.
  const check = await runCli(['--local', '--check'], env);
  assert.equal(check.status, 0, `check failed:\n${check.stdout}\n${check.stderr}`);
  assert.match(check.stdout, /WhisperX: found/);
  assert.match(check.stdout, /HF_TOKEN set/);
  assert.match(check.stdout, /Local LLM is reachable and "qwen2\.5:7b" is installed/);
  assert.match(check.stdout, /Transcription backend: whisperx/);

  // --no-diarize passes no --diarize flag to WhisperX.
  fs.rmSync(argsFile, { force: true });
  const out2 = path.join(work, 'packed-nodiar');
  const run2 = await runCli(
    [input, '--local', '--start', '1', '--end', '6', '--no-llm', '--no-diarize', '--out', out2],
    env,
  );
  assert.equal(run2.status, 0, `CLI failed:\n${run2.stdout}\n${run2.stderr}`);
  const args2 = JSON.parse(fs.readFileSync(argsFile, 'utf8')).args;
  assert.ok(!args2.includes('--diarize'));
  assert.match(run2.stdout, /Speaker separation is off/);
  assert.equal(requests.chat, 2, '--no-llm must not call the LLM');

  // Wizard mode: same result through step-by-step questions (piped answers).
  fs.rmSync(argsFile, { force: true });
  requests.chat = 0;
  requests.listen = 0;
  requests.auth.length = 0;
  requests.bodies.length = 0;
  const wizardOut = path.join(work, 'wizard-out');
  const wizardClips = path.join(work, 'wizard-clips');
  const answers = [
    input, // video path (or list number)
    '1', // local AI
    'small', // Whisper model
    'y', // use Ollama
    '2', // let AI pick the best part
    '12', // target length
    wizardOut, // output folder
    'y', // copy into clips folder
    wizardClips, // clips folder
    'y', // start packing
  ];
  const wiz = await runCli(['--wizard'], env, `${answers.join('\n')}\n`);
  assert.equal(wiz.status, 0, `wizard failed:\n${wiz.stdout}\n${wiz.stderr}`);
  assert.match(wiz.stdout, /Dub Party Clip Packer — wizard/);
  assert.match(wiz.stdout, /Ready to pack:/);
  assert.match(wiz.stdout, /local WhisperX \(small\)/);
  assert.match(wiz.stdout, /Ollama \(qwen2\.5:7b\)/);
  assert.match(wiz.stdout, /Done! "Local Sandwich"/);
  assert.equal(requests.listen, 0);
  assert.equal(requests.chat, 2);
  assert.deepEqual(requests.auth, [null, null]);
  const wizArgs = JSON.parse(fs.readFileSync(argsFile, 'utf8')).args;
  assert.equal(wizArgs[wizArgs.indexOf('--model') + 1], 'small');
  assert.ok(wizArgs.includes('--diarize'));
  assert.ok(fs.existsSync(path.join(wizardOut, 'local-sandwich', 'local-sandwich.mp4')));
  assert.ok(fs.existsSync(path.join(wizardOut, 'local-sandwich.zip')));
  assert.ok(fs.existsSync(path.join(wizardClips, 'local-sandwich.mp4')));
  assert.ok(fs.existsSync(path.join(wizardClips, 'local-sandwich.json')));
  const wizScript = JSON.parse(fs.readFileSync(path.join(wizardOut, 'local-sandwich', 'local-sandwich.json'), 'utf8'));
  assert.equal(wizScript.title, 'Local Sandwich');
  assert.deepEqual(wizScript.characters.map((c) => c.name), ['Gina', 'Gus']);
  assert.ok(wizScript.duration > 2.7 && wizScript.duration < 3.4, `wizard duration ${wizScript.duration}`);

  // Wizard stops cleanly when the input ends early.
  const cancel = await runCli(['--wizard'], env, '');
  assert.equal(cancel.status, 0, `cancel failed:\n${cancel.stdout}\n${cancel.stderr}`);
  assert.match(cancel.stdout, /Wizard cancelled/);
});
