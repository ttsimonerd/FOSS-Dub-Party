import { io, type Socket } from 'socket.io-client';

export const socket: Socket = io({
  autoConnect: true,
  reconnection: true,
  reconnectionDelay: 500,
  reconnectionDelayMax: 4000,
});

/**
 * Emit with an ack and a timeout. Always resolves to an object; transport
 * failures come back as { error } so callers can show a toast.
 */
export function emit<T = Record<string, unknown>>(event: string, payload: unknown = {}): Promise<T & { error?: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ error: 'The server did not answer in time. Check your connection.' } as T & { error?: string });
    }, 15_000);
    socket.timeout(12_000).emit(event, payload, (err: Error | null, res: T & { error?: string }) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (err) resolve({ error: 'The server did not answer in time. Check your connection.' } as T & { error?: string });
      else resolve(res ?? ({ error: 'Empty reply from server.' } as T & { error?: string }));
    });
  });
}
