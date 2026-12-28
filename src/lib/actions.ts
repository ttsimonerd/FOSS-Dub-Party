import { emit } from './socket';
import { toast } from './toast';

/** Emit an action and toast any error the server sends back. */
export async function act<T = Record<string, unknown>>(event: string, payload: unknown = {}, okMsg?: string): Promise<boolean> {
  const res = await emit<T>(event, payload);
  if (res.error) {
    toast(res.error, 'err');
    return false;
  }
  if (okMsg) toast(okMsg, 'ok');
  return true;
}
