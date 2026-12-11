import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { API_URL } from './config';

/**
 * The refresh token lives in the iOS Keychain / Android Keystore (SecureStore, this-device-only),
 * the access token only in memory. A 401 triggers one refresh (rotating the refresh token).
 */
const RT_KEY = 'yms.refresh';
const STORE_OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export interface User {
  id: string;
  email: string;
  name: string;
  role: 'ADMIN' | 'MANAGER' | 'STAFF' | 'OPERATOR' | 'TRANSPORTER';
  company: string;
  siteId: string | null;
  siteName: string | null;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

let accessToken: string | null = null;
let refreshing: Promise<User | null> | null = null;
let onSignedOut: () => void = () => undefined;
export const setSignedOutHandler = (fn: () => void) => {
  onSignedOut = fn;
};

const headers = (json: boolean): Record<string, string> => ({
  'X-Client': 'mobile',
  'X-Device-Platform': `${Platform.OS} ${Platform.Version}`,
  ...(json && { 'Content-Type': 'application/json' }),
  ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
});

async function parse(r: Response) {
  const text = await r.text();
  const body = text ? JSON.parse(text) : undefined;
  if (!r.ok) {
    const details = Array.isArray(body?.details) ? `: ${body.details.map((d: { message: string }) => d.message).join('; ')}` : '';
    throw new ApiError(r.status, (body?.message ?? `Request failed (${r.status})`) + details);
  }
  return body;
}

export async function storeSession(body: { accessToken: string; refreshToken: string; user: User }) {
  accessToken = body.accessToken;
  await SecureStore.setItemAsync(RT_KEY, body.refreshToken, STORE_OPTS);
  return body.user;
}

export const hasStoredSession = async () => Boolean(await SecureStore.getItemAsync(RT_KEY, STORE_OPTS));

export function refresh(): Promise<User | null> {
  refreshing ??= (async () => {
    try {
      const rt = await SecureStore.getItemAsync(RT_KEY, STORE_OPTS);
      if (!rt) return null;
      const r = await fetch(`${API_URL}/api/v1/auth/refresh`, { method: 'POST', headers: headers(true), body: JSON.stringify({ refreshToken: rt }) });
      if (r.status === 401) {
        await clearSession();
        return null;
      }
      return await storeSession(await parse(r));
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export async function clearSession() {
  accessToken = null;
  await SecureStore.deleteItemAsync(RT_KEY, STORE_OPTS);
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}, retry = true): Promise<T> {
  const r = await fetch(`${API_URL}/api/v1${path}`, {
    method: init.method ?? 'GET',
    headers: headers(init.body !== undefined),
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (r.status === 401 && retry && !path.startsWith('/auth/')) {
    if (await refresh()) return api<T>(path, init, false);
    onSignedOut();
  }
  return parse(r) as Promise<T>;
}

export async function signOut() {
  try {
    if (accessToken) await api('/auth/logout', { method: 'POST' }, false);
  } catch {
    /* already gone */
  }
  await clearSession();
}

/** Uploads a photo straight to private storage through a 5-minute signed link. */
export async function uploadPhoto(vehicleId: string, uri: string, size: number, gateEventId?: string) {
  const link = await api<{ key: string; uploadUrl: string; headers: Record<string, string> }>(`/vehicles/${vehicleId}/photos/upload-url`, {
    method: 'POST',
    body: { contentType: 'image/jpeg', size },
  });
  const blob = await (await fetch(uri)).blob();
  const put = await fetch(link.uploadUrl, { method: 'PUT', headers: link.headers, body: blob });
  if (!put.ok) throw new ApiError(put.status, 'Photo upload failed');
  await api(`/vehicles/${vehicleId}/photos`, { method: 'POST', body: { key: link.key, contentType: 'image/jpeg', ...(gateEventId && { gateEventId }) } });
}
