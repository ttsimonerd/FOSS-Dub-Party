export type ToastKind = 'info' | 'ok' | 'err';
export type ToastItem = { id: number; kind: ToastKind; text: string };

let nextId = 1;
const listeners = new Set<(item: ToastItem) => void>();
const timers = new Map<number, number>();

export function onToast(fn: (item: ToastItem) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function dismissToast(id: number) {
  const timer = timers.get(id);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    timers.delete(id);
  }
  for (const l of listeners) l({ id, kind: 'info' as ToastKind, text: '\u0000dismiss' });
}

/** Remove every visible toast (used when the party moves to a new phase). */
export function clearToasts() {
  for (const id of [...timers.keys()]) dismissToast(id);
}

export function toast(text: string, kind: ToastKind = 'info', ttl = 3600) {
  const item: ToastItem = { id: nextId++, kind, text };
  for (const l of listeners) l(item);
  timers.set(
    item.id,
    window.setTimeout(() => dismissToast(item.id), ttl),
  );
}
