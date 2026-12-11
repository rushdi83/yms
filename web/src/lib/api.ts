/**
 * API client. The access token lives only in memory; the refresh token is an HttpOnly cookie the
 * page can never read. A 401 triggers one silent refresh, then the request is retried once.
 */
import { PREVIEW_MODE, previewApi } from './preview';

export interface User {
  id: string;
  email: string;
  name: string;
  role: 'ADMIN' | 'MANAGER' | 'STAFF' | 'OPERATOR' | 'TRANSPORTER';
  authType: 'SSO' | 'LOCAL';
  company: string;
  siteId: string | null;
  siteName: string | null;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public requestId?: string,
  ) {
    super(message);
  }
}

let accessToken: string | null = null;
let refreshing: Promise<User | null> | null = null;
const listeners = new Set<(u: User | null) => void>();

export const onSessionChange = (fn: (u: User | null) => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const emit = (u: User | null) => listeners.forEach((fn) => fn(u));

export function setSession(token: string | null, user: User | null) {
  accessToken = token;
  emit(user);
}

/** Uses the refresh cookie to get a new access token. Returns null when there is no live session. */
export function refresh(): Promise<User | null> {
  refreshing ??= (async () => {
    try {
      const r = await fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'same-origin', headers: { 'X-CSRF': '1', 'X-Client': 'web' } });
      if (!r.ok) {
        setSession(null, null);
        return null;
      }
      const body = await r.json();
      setSession(body.accessToken, body.user);
      return body.user as User;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}, retry = true): Promise<T> {
  if (PREVIEW_MODE) return (await previewApi(path, init)) as T;
  const r = await fetch(`/api/v1${path}`, {
    method: init.method ?? 'GET',
    credentials: 'same-origin',
    headers: {
      'X-Client': 'web',
      ...(init.body !== undefined && { 'Content-Type': 'application/json' }),
      ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (r.status === 401 && retry && !path.startsWith('/auth/')) {
    if (await refresh()) return api<T>(path, init, false);
  }
  const text = await r.text();
  const body = text ? JSON.parse(text) : undefined;
  if (!r.ok) {
    const details = Array.isArray(body?.details) ? ` (${body.details.map((d: { path: string; message: string }) => `${d.path}: ${d.message}`).join('; ')})` : '';
    throw new ApiError(r.status, (body?.message ?? `Request failed (${r.status})`) + details, body?.requestId);
  }
  return body as T;
}

export async function logout() {
  try {
    await api('/auth/logout', { method: 'POST' });
  } catch {
    /* session may already be gone */
  }
  setSession(null, null);
}

// ------------------------------------------------------------------ shared types

export type VehicleStatus = 'EXPECTED' | 'IN_YARD' | 'PDI' | 'READY' | 'ON_HOLD' | 'DELIVERED';
export interface Site { id: string; code: string; name: string; city: string; capacity: number; dockCount: number }
export interface BayVehicle { id: string; vin: string; brand: string; model: string; status: VehicleStatus; entity: string; daysInYard: number | null }
export interface Bay { id: string; code: string; position: number; vehicle: BayVehicle | null }
export interface Layout {
  site: { id: string; code: string; name: string; capacity: number };
  summary: { capacity: number; bays: number; used: number; free: number; byStatus: Record<string, number>; storedOver30Days: number };
  zones: { code: string; capacity: number; used: number; rows: { id: string; number: number; bays: Bay[] }[] }[];
}
export interface Company { id: string; name: string; kind: 'DISTRIBUTOR' | 'THREE_PL' | 'TRANSPORTER' }
export interface Brand { id: string; name: string; active: boolean }
