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
type Reply<T> = T & { error?: string };

const TIMEOUT_ERROR = 'The server did not answer in time. Check your connection.';

export function emit<T = Record<string, unknown>>(event: string, payload: unknown = {}): Promise<Reply<T>> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: Reply<T>) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(res);
    };
    const timer = window.setTimeout(() => finish({ error: TIMEOUT_ERROR } as Reply<T>), 15_000);
    socket.timeout(12_000).emit(event, payload, (err: Error | null, res: Reply<T>) => {
      if (err) finish({ error: TIMEOUT_ERROR } as Reply<T>);
      else finish(res ?? ({ error: 'Empty reply from server.' } as Reply<T>));
    });
  });
}
