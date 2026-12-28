export type ToastKind = 'info' | 'ok' | 'err';
export type ToastItem = { id: number; kind: ToastKind; text: string };

let nextId = 1;
const listeners = new Set<(item: ToastItem) => void>();

export function onToast(fn: (item: ToastItem) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function dismissToast(id: number) {
  for (const l of listeners) l({ id, kind: 'info' as ToastKind, text: '\u0000dismiss' });
}

export function toast(text: string, kind: ToastKind = 'info', ttl = 3600) {
  const item: ToastItem = { id: nextId++, kind, text };
  for (const l of listeners) l(item);
  window.setTimeout(() => {
    for (const l of listeners) l({ id: item.id, kind: 'info', text: '\u0000dismiss' });
  }, ttl);
}
