import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { api, ApiError } from './api';

/**
 * Offline queue for yard actions taken with no signal. It holds only what the API call needs
 * (VIN, bay, status) — no tokens, no personal data — and is wiped on sign-out.
 * Photos are never queued; they need a connection.
 */
const KEY = 'yms.queue.v1';
export interface QueuedAction {
  id: string;
  label: string;
  path: string;
  method: 'POST' | 'PATCH';
  body: unknown;
  createdAt: number;
}
export interface FlushResult {
  sent: number;
  failed: { label: string; reason: string }[];
}

async function read(): Promise<QueuedAction[]> {
  try {
    return JSON.parse((await AsyncStorage.getItem(KEY)) ?? '[]');
  } catch {
    return [];
  }
}
const write = (q: QueuedAction[]) => AsyncStorage.setItem(KEY, JSON.stringify(q));

export const pendingCount = async () => (await read()).length;
export const clearQueue = () => AsyncStorage.removeItem(KEY);

/** Sends now when online; otherwise stores it. Returns 'sent' or 'queued'. */
export async function submit(a: Omit<QueuedAction, 'id' | 'createdAt'>): Promise<'sent' | 'queued'> {
  const net = await NetInfo.fetch();
  if (net.isConnected && net.isInternetReachable !== false) {
    try {
      await api(a.path, { method: a.method, body: a.body });
      return 'sent';
    } catch (e) {
      if (e instanceof ApiError) throw e; // the server answered: show the reason, do not queue
    }
  }
  const q = await read();
  q.push({ ...a, id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, createdAt: Date.now() });
  await write(q);
  return 'queued';
}

let flushing = false;
/** Sends queued actions in order. A refusal (e.g. bay taken meanwhile) is reported, not retried. */
export async function flush(): Promise<FlushResult> {
  const result: FlushResult = { sent: 0, failed: [] };
  if (flushing) return result;
  flushing = true;
  try {
    let q = await read();
    while (q.length) {
      const a = q[0]!;
      try {
        await api(a.path, { method: a.method, body: a.body });
        result.sent++;
      } catch (e) {
        if (!(e instanceof ApiError)) break; // still offline — keep the rest
        result.failed.push({ label: a.label, reason: e.message });
      }
      q = q.slice(1);
      await write(q);
    }
  } finally {
    flushing = false;
  }
  return result;
}
