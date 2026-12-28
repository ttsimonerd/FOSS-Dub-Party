/**
 * Original "cartoon gibberish" voices for built-in animated clips.
 * Each character has a pitch; the text is turned into syllables, and every
 * syllable becomes a tiny pitched blip. Works offline in every browser and
 * never uses a real recording — so the built-in library is 100% original.
 */

let audioCtx: AudioContext | null = null;

export function getAudioCtx(): AudioContext {
  if (!audioCtx) {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    audioCtx = new Ctor();
  }
  return audioCtx;
}

export function unlockAudio() {
  const ctx = getAudioCtx();
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
}

export function stopNodes(nodes: AudioScheduledSourceNode[]) {
  for (const n of nodes) {
    try {
      n.stop();
    } catch {
      /* already stopped */
    }
  }
  nodes.length = 0;
}

type SpeakOptions = {
  pitch?: number;
  when: number;
  duration: number;
  volume?: number;
  dest?: AudioNode;
};

export function countSyllables(text: string): number[] {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      const groups = word.match(/[aeiouy]+/gi);
      return Math.max(1, Math.min(5, groups ? groups.length : 1));
    });
}

/** Schedule a line of gibberish speech. Returns the source nodes so a caller can stop them. */
export function speakGibberish(ctx: AudioContext, text: string, opts: SpeakOptions): AudioScheduledSourceNode[] {
  const { pitch = 1, when, duration, volume = 0.5, dest = ctx.destination } = opts;
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const units = countSyllables(text);
  const total = units.reduce((a, b) => a + b, 0) || 1;
  const dur = Math.max(0.25, duration);
  const question = /\?\s*$/.test(text);
  const exclaim = /!\s*$/.test(text);

  const master = ctx.createGain();
  master.gain.value = Math.max(0, Math.min(1, volume));
  master.connect(dest);
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = 820 + 180 * pitch;
  filter.Q.value = 0.8;
  filter.connect(master);

  const nodes: AudioScheduledSourceNode[] = [];
  let cursor = when;
  let idx = 0;
  words.forEach((_, wi) => {
    const wordDur = dur * (units[wi] / total);
    const n = units[wi];
    for (let s = 0; s < n; s++) {
      const slot = wordDur / n;
      const len = Math.min(0.24, Math.max(0.045, slot * 0.78));
      const t0 = cursor + s * slot;
      const isLastWord = wi === words.length - 1;
      const isLastSyl = s === n - 1;
      let f = 155 * pitch * (0.9 + 0.22 * ((idx * 5 + wi) % 3));
      if (isLastWord && isLastSyl && question) f *= 1.45;
      if (exclaim) f *= 1.08;

      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, t0);
      osc.frequency.linearRampToValueAtTime(f * (isLastSyl ? 0.93 : 1.04), t0 + len);

      const sub = ctx.createOscillator();
      sub.type = 'sawtooth';
      sub.frequency.setValueAtTime(f * 0.5, t0);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.34, t0 + Math.min(0.018, len * 0.4));
      g.gain.setValueAtTime(0.28, t0 + Math.max(0.02, len - 0.035));
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + len);

      const subGain = ctx.createGain();
      subGain.gain.value = 0.22;

      osc.connect(g);
      sub.connect(subGain);
      subGain.connect(g);
      g.connect(filter);

      osc.start(t0);
      osc.stop(t0 + len + 0.02);
      sub.start(t0);
      sub.stop(t0 + len + 0.02);
      nodes.push(osc, sub);
      idx++;
    }
    cursor += wordDur;
  });

  const last = nodes[nodes.length - 1];
  if (last) {
    last.onended = () => {
      try {
        master.disconnect();
        filter.disconnect();
      } catch {
        /* ignore */
      }
    };
  }
  return nodes;
}

/** Schedule every gibberish line of a built-in clip starting at `from` seconds. */
export function scheduleClipVoices(
  ctx: AudioContext,
  clip: { characters: Array<{ id: string; pitch: number }>; lines: Array<{ characterId: string; text: string; start: number; end: number }> },
  from: number,
  when: number,
  volume = 0.55,
  dest: AudioNode = ctx.destination,
  onlyLineIndex?: number,
): AudioScheduledSourceNode[] {
  const pitches = new Map(clip.characters.map((c) => [c.id, c.pitch]));
  const nodes: AudioScheduledSourceNode[] = [];
  clip.lines.forEach((line, i) => {
    if (onlyLineIndex != null && i !== onlyLineIndex) return;
    if (from > 0 && line.end <= from) return;
    const lineStart = Math.max(0, line.start - from);
    const remaining = Math.max(0, line.end - Math.max(from, line.start));
    if (remaining < 0.15) return;
    nodes.push(
      ...speakGibberish(ctx, line.text, {
        pitch: pitches.get(line.characterId) || 1,
        when: when + lineStart,
        duration: remaining,
        volume,
        dest,
      }),
    );
  });
  return nodes;
}
