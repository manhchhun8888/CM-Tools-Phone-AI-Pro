import { Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system';
import nacl from 'tweetnacl';

const DEVICE_ID_KEY = 'cm_tools_device_id_v1';

export async function getOrCreateDeviceId(): Promise<string> {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const existing = window.localStorage.getItem(DEVICE_ID_KEY);
    if (existing) return existing;
    const generated = Crypto.randomUUID();
    window.localStorage.setItem(DEVICE_ID_KEY, generated);
    return generated;
  }

  const path = `${FileSystem.documentDirectory}${DEVICE_ID_KEY}.txt`;
  try {
    const info = await FileSystem.getInfoAsync(path);
    if (info.exists) {
      const val = (await FileSystem.readAsStringAsync(path)).trim();
      if (val) return val;
    }
  } catch {
    // ignore read errors
  }

  const generated = Crypto.randomUUID();
  try {
    await FileSystem.writeAsStringAsync(path, generated);
  } catch {
    // ignore write errors
  }
  return generated;
}

export function getDevicePlatform(): string {
  if (Platform.OS === 'web' && typeof navigator !== 'undefined') {
    const ua = navigator.userAgent || '';
    if (/iPhone|iPad|iPod/i.test(ua)) return 'pwa-ios';
    if (/Android/i.test(ua)) return 'pwa-android';
    return 'pwa-web';
  }
  return Platform.OS;
}

export function getDeviceLabel(): string {
  if (Platform.OS === 'web' && typeof navigator !== 'undefined') {
    const ua = navigator.userAgent || '';
    if (/iPhone/i.test(ua)) return 'iPhone Safari PWA';
    if (/iPad/i.test(ua)) return 'iPad Safari PWA';
    if (/Android/i.test(ua)) return 'Android Chrome PWA';
    return 'Desktop Browser PWA';
  }
  return `${Platform.OS.toUpperCase()} App`;
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const bin = atob(normalized + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export interface OfflineGraceClaims {
  key_id: string;
  device_hash: string;
  exp: number;
  lifetime: boolean;
}

/**
 * Verify server-signed Ed25519 offline_grace_token using ONLY the public key.
 * Never embeds any private key or signing secret in the client bundle.
 */
export function verifyOfflineGraceToken(
  token: string | undefined,
  publicKeyB64: string | undefined,
): OfflineGraceClaims | null {
  if (!token || !publicKeyB64) return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, sigB64] = parts;

    const msgBytes = new TextEncoder().encode(payloadB64);
    const sigBytes = decodeBase64ToBytes(sigB64);
    const pubBytes = decodeBase64ToBytes(publicKeyB64);

    const valid = nacl.sign.detached.verify(msgBytes, sigBytes, pubBytes);
    if (!valid) return null;

    const jsonStr = new TextDecoder().decode(decodeBase64ToBytes(payloadB64));
    const claims = JSON.parse(jsonStr) as OfflineGraceClaims;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!claims.exp || claims.exp <= nowSec) return null;
    return claims;
  } catch {
    return null;
  }
}
