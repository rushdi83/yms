import { initializeSslPinning, isSslPinningAvailable } from 'react-native-ssl-public-key-pinning';
import { PINNED_HOST, PUBLIC_KEY_PINS } from './config';

/**
 * Certificate pinning: every TLS connection to the API must present one of the pinned public keys.
 * Two pins are required (current key + backup key) so a certificate renewal never locks users out.
 * Release builds refuse to start without pins; development builds warn.
 */
export async function setupPinning(): Promise<void> {
  if (PUBLIC_KEY_PINS.length < 2) {
    if (__DEV__) {
      console.warn('Certificate pinning is OFF: set extra.publicKeyPins in app.json');
      return;
    }
    throw new Error('Release build without certificate pins');
  }
  if (!isSslPinningAvailable()) {
    // Expo Go has no native module; real builds (EAS / prebuild) do.
    if (__DEV__) return;
    throw new Error('Certificate pinning module missing from this build');
  }
  await initializeSslPinning({ [PINNED_HOST]: { includeSubdomains: false, publicKeyHashes: PUBLIC_KEY_PINS } });
}
