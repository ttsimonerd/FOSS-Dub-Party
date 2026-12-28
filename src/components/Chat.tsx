import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { RoomState } from '../types';
import { emit } from '../lib/socket';
import { toast } from '../lib/toast';
import { cls } from '../lib/util';
import { Avatar } from './Bits';

export function Chat({ room, compact }: { room: RoomState; compact?: boolean }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [room.chat.length]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    const res = await emit('chat:send', { text: t });
    setSending(false);
    if (res.error) {
      toast(res.error, 'err');
      return;
    }
    setText('');
  };

  return (
    <div className={cls('chat', compact && 'chat-compact')}>
      <div className="chat-list" ref={listRef}>
        {room.chat.length === 0 && <div className="muted small chat-empty">No messages yet. Break the ice! 🧊</div>}
        {room.chat.map((m) => (
          <div className="chat-msg" key={m.id}>
            <Avatar emoji={m.emoji} color={m.color} src={m.avatarUrl} size={22} className="chat-emoji" />
            <span className="chat-body">
              <b style={{ color: m.color }}>{m.name}</b>{' '}
              <span className="chat-text">{m.text}</span>
            </span>
          </div>
        ))}
      </div>
      <form className="chat-form" onSubmit={send}>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={200}
          placeholder="Say something…"
          aria-label="Chat message"
        />
        <button className="btn btn-sm" type="submit" disabled={sending || !text.trim()}>
          Send
        </button>
      </form>
    </div>
  );
}
