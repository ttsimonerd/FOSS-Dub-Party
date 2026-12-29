import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AVATAR_COLORS,
  AVATAR_EMOJIS,
  THEMES,
  cls,
  loadReducedMotion,
  loadTheme,
  saveReducedMotion,
  saveTheme,
  type ThemeId,
} from '../lib/util';
import { onToast, type ToastItem } from '../lib/toast';

export function Avatar({
  emoji,
  color,
  src,
  size = 40,
  dim,
  ring,
  className,
}: {
  emoji: string;
  color: string;
  src?: string | null;
  size?: number;
  dim?: boolean;
  ring?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cls('avatar', src && 'has-image', dim && 'is-dim', ring && 'is-ring', className)}
      style={{ width: size, height: size, background: color, fontSize: Math.round(size * 0.52) }}
      aria-hidden="true"
    >
      {src ? <img className="avatar-img" src={src} alt="" referrerPolicy="no-referrer" draggable={false} /> : emoji}
    </span>
  );
}

export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(
    () =>
      onToast((item) => {
        setItems((prev) => {
          if (item.text === '\u0000dismiss') return prev.filter((i) => i.id !== item.id);
          return [...prev.filter((i) => i.id !== item.id), item].slice(-4);
        });
      }),
    [],
  );
  return (
    <div className="toaster" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={cls('toast', `toast-${t.kind}`)}>
          {t.kind === 'err' ? '⚠️ ' : t.kind === 'ok' ? '✅ ' : '💬 '}
          {t.text}
        </div>
      ))}
    </div>
  );
}

export function Modal({
  open,
  title,
  onClose,
  children,
  wide,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const focusables = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) || [],
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
    const bodyFirst = dialog?.querySelector<HTMLElement>(
      '.modal-body a[href], .modal-body button:not([disabled]), .modal-body input:not([disabled]), .modal-body select:not([disabled]), .modal-body textarea:not([disabled])',
    );
    (bodyFirst || focusables()[0] || dialog)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const list = focusables();
      if (!list.length) {
        e.preventDefault();
        dialog?.focus();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !dialog?.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !dialog?.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (previous?.isConnected) previous.focus();
    };
  }, [open]);
  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialogRef} tabIndex={-1} className={cls('modal', wide && 'modal-wide')} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function EmojiPicker({
  value,
  color,
  onChange,
  onColor,
}: {
  value: string;
  color?: string;
  onChange: (emoji: string) => void;
  onColor?: (color: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const emojis = showAll ? AVATAR_EMOJIS : AVATAR_EMOJIS.slice(0, 12);
  return (
    <div className="emoji-picker">
      <div className="emoji-grid" role="group" aria-label="Pick an avatar">
        {emojis.map((e) => (
          <button
            type="button"
            key={e}
            className={cls('emoji-choice', value === e && 'is-active')}
            onClick={() => onChange(e)}
            aria-pressed={value === e}
            aria-label={`Avatar ${e}`}
          >
            {e}
          </button>
        ))}
        <button type="button" className="emoji-choice emoji-more" onClick={() => setShowAll((s) => !s)} aria-label="More avatars">
          {showAll ? '▲' : '⋯'}
        </button>
      </div>
      {onColor && (
        <div className="color-row" role="group" aria-label="Pick a color">
          {AVATAR_COLORS.map((c) => (
            <button
              type="button"
              key={c}
              className={cls('color-dot', color === c && 'is-active')}
              style={{ background: c }}
              onClick={() => onColor(c)}
              aria-label={`Color ${c}`}
              aria-pressed={color === c}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** Appearance bar for the profile popup: theme choice and reduced motion. */
export function ThemeBar() {
  const [theme, setTheme] = useState<ThemeId>(() => loadTheme());
  const [calm, setCalm] = useState<boolean>(() => loadReducedMotion());
  const pickTheme = (id: ThemeId) => {
    setTheme(id);
    saveTheme(id);
  };
  const pickMotion = (on: boolean) => {
    setCalm(on);
    saveReducedMotion(on);
  };
  const moveTheme = (delta: number) => {
    const idx = THEMES.findIndex((t) => t.id === theme);
    const next = THEMES[(idx + delta + THEMES.length) % THEMES.length];
    pickTheme(next.id);
    document.getElementById(`theme-${next.id}`)?.focus();
  };
  return (
    <div className="pref-bar">
      <div className="pref-title">Appearance</div>
      <div className="pref-block">
        <span className="field-label" id="theme-picker-label">
          Theme
        </span>
        <div className="theme-picker" role="radiogroup" aria-labelledby="theme-picker-label">
          {THEMES.map((t) => (
            <button
              key={t.id}
              id={`theme-${t.id}`}
              type="button"
              role="radio"
              aria-checked={theme === t.id}
              tabIndex={theme === t.id ? 0 : -1}
              className={cls('theme-swatch', theme === t.id && 'is-active')}
              onClick={() => pickTheme(t.id)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  moveTheme(1);
                } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  moveTheme(-1);
                }
              }}
              title={t.hint}
            >
              <span className="theme-preview" style={{ background: t.bg }} aria-hidden="true">
                <span className="theme-preview-card" style={{ background: t.panel }} />
                <span className="theme-preview-dots">
                  <i style={{ background: t.accent }} />
                  <i style={{ background: t.second }} />
                  <i style={{ background: t.ink }} />
                </span>
              </span>
              <span className="theme-name">{t.label}</span>
            </button>
          ))}
        </div>
      </div>
      <Toggle checked={calm} onChange={pickMotion} label="Reduce motion" hint="Turn off transitions and floating effects." />
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      className={cls('toggle-row', checked && 'is-on')}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-thumb" />
      </span>
      <span className="toggle-text">
        <span className="toggle-label">{label}</span>
        {hint && <span className="toggle-hint">{hint}</span>}
      </span>
    </button>
  );
}

export function Progress({ value, label }: { value: number; label?: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label || 'Progress'}>
      <div className="progress-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function ScorePill({ score }: { score: number }) {
  const tone = score >= 75 ? 'good' : score >= 45 ? 'mid' : 'low';
  return <span className={cls('score-pill', `score-${tone}`)}>{score}</span>;
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="spinner-wrap">
      <span className="spinner" aria-hidden="true" />
      {label && <span className="muted">{label}</span>}
    </div>
  );
}
