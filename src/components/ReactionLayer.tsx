import { useEffect, useState } from 'react';
import { socket } from '../lib/socket';
import { clamp } from '../lib/util';

type FloatItem = { id: string; emoji: string; name: string; x: number; drift: number; dur: number };

type ReactionEvent = { id: string; emoji: string; playerId: string; name: string; ts: number };

/** Floating emoji reactions broadcast from the server (premiere, voting, results). */
export function ReactionLayer() {
  const [items, setItems] = useState<FloatItem[]>([]);

  useEffect(() => {
    const timers: number[] = [];
    const onReaction = (r: ReactionEvent) => {
      const item: FloatItem = {
        id: r.id,
        emoji: r.emoji,
        name: r.name,
        x: clamp(8 + Math.random() * 84, 6, 92),
        drift: Math.round((Math.random() - 0.5) * 120),
        dur: 2.1 + Math.random() * 0.8,
      };
      setItems((prev) => [...prev.slice(-40), item]);
      timers.push(
        window.setTimeout(() => {
          setItems((prev) => prev.filter((i) => i.id !== item.id));
        }, item.dur * 1000 + 200),
      );
    };
    socket.on('room:reaction', onReaction);
    return () => {
      socket.off('room:reaction', onReaction);
      for (const t of timers) window.clearTimeout(t);
    };
  }, []);

  return (
    <div className="reaction-layer" aria-hidden="true">
      {items.map((i) => (
        <span
          key={i.id}
          className="float-emoji"
          style={
            {
              left: `${i.x}%`,
              animationDuration: `${i.dur}s`,
              '--drift': `${i.drift}px`,
            } as React.CSSProperties
          }
        >
          <span className="float-emoji-glyph">{i.emoji}</span>
          <span className="float-emoji-name">{i.name}</span>
        </span>
      ))}
    </div>
  );
}

/** Keyboard shortcuts 1-5 send reactions (ignored while typing in a field). */
export function useReactionKeys(enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const emojis = ['😂', '😱', '🔥', '👏', '💀'];
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const n = Number(e.key);
      if (n >= 1 && n <= 5) socket.emit('reaction:send', { emoji: emojis[n - 1] }, () => undefined);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
}

export function ReactionBar({ showKeys, disabled }: { showKeys?: boolean; disabled?: boolean }) {
  const emojis = ['😂', '😱', '🔥', '👏', '💀'];
  return (
    <div className="reaction-bar" role="group" aria-label="Send a reaction">
      {emojis.map((e, i) => (
        <button
          key={e}
          type="button"
          className="reaction-btn"
          disabled={disabled}
          onClick={() => void socket.emit('reaction:send', { emoji: e }, () => undefined)}
          aria-label={`React ${e}${showKeys ? ` (key ${i + 1})` : ''}`}
          title={showKeys ? `Press ${i + 1}` : undefined}
        >
          <span>{e}</span>
          {showKeys && <kbd>{i + 1}</kbd>}
        </button>
      ))}
    </div>
  );
}
