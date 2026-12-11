import Constants from 'expo-constants';

interface Extra {
  apiUrl: string;
  pinnedHost: string;
  publicKeyPins: string[];
}

const extra = (Constants.expoConfig?.extra ?? {}) as Partial<Extra>;

export const API_URL = (extra.apiUrl ?? '').replace(/\/$/, '');
export const PINNED_HOST = extra.pinnedHost ?? '';
export const PUBLIC_KEY_PINS = (extra.publicKeyPins ?? []).filter((p) => !p.startsWith('REPLACE_'));
export const REDIRECT_URI = 'ahmyms://auth';

/** The app locks (biometric) after this long in the background. */
export const LOCK_AFTER_MS = 5 * 60_000;

if (!API_URL.startsWith('https://') && !__DEV__) {
  throw new Error('apiUrl must use https in release builds');
}
