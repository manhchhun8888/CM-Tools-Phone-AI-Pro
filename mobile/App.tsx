import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Text, TextInput, TouchableOpacity, View } from 'react-native';
import * as FileSystem from 'expo-file-system';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  useFonts,
  KantumruyPro_400Regular,
  KantumruyPro_600SemiBold,
  KantumruyPro_700Bold,
} from '@expo-google-fonts/kantumruy-pro';
import { AuthScreen } from './src/screens/AuthScreen';
import { LicenseScreen } from './src/screens/LicenseScreen';
import { DashboardScreen } from './src/screens/DashboardScreen';
import { api } from './src/api';
import { verifyOfflineGraceToken } from './src/device';
import { COLORS, FONTS } from './src/theme';
import { LicenseInfo, UserProfile } from './src/types';

const SESSION_KEY = 'cm_tools_session_v2';
const ENV_PUBLIC_KEY = process.env.EXPO_PUBLIC_OFFLINE_PUBLIC_KEY || '';

interface SavedSession {
  token: string;
  deviceToken?: string;
  offlineGraceToken?: string;
  offlinePublicKey?: string;
  baseUrl: string;
  user: UserProfile;
  license: LicenseInfo;
}

async function loadSavedSession(): Promise<SavedSession | null> {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const raw = window.localStorage.getItem(SESSION_KEY);
      return raw ? (JSON.parse(raw) as SavedSession) : null;
    }
    const path = `${FileSystem.documentDirectory}${SESSION_KEY}.json`;
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) return null;
    const raw = await FileSystem.readAsStringAsync(path);
    return JSON.parse(raw) as SavedSession;
  } catch {
    return null;
  }
}

async function persistSession(session: SavedSession | null): Promise<void> {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      if (session) window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
      else window.localStorage.removeItem(SESSION_KEY);
      return;
    }
    const path = `${FileSystem.documentDirectory}${SESSION_KEY}.json`;
    if (session) await FileSystem.writeAsStringAsync(path, JSON.stringify(session));
    else await FileSystem.deleteAsync(path, { idempotent: true });
  } catch {
    // ignore storage errors
  }
}

let defaultsApplied = false;
function applyGlobalKhmerFont() {
  if (defaultsApplied) return;
  defaultsApplied = true;

  const TextAny = Text as unknown as { defaultProps?: { style?: unknown } };
  TextAny.defaultProps = TextAny.defaultProps || {};
  TextAny.defaultProps.style = [{ fontFamily: FONTS.regular }, TextAny.defaultProps.style];

  const InputAny = TextInput as unknown as { defaultProps?: { style?: unknown } };
  InputAny.defaultProps = InputAny.defaultProps || {};
  InputAny.defaultProps.style = [{ fontFamily: FONTS.regular }, InputAny.defaultProps.style];
}

export default function App() {
  const [fontsLoaded] = useFonts({
    KantumruyPro_400Regular,
    KantumruyPro_600SemiBold,
    KantumruyPro_700Bold,
  });
  const [user, setUser] = useState<UserProfile | null>(null);
  const [license, setLicense] = useState<LicenseInfo | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);

  useEffect(() => {
    if (fontsLoaded) applyGlobalKhmerFont();
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const id = 'cm-tools-khmer-font-style';
      if (!document.getElementById(id)) {
        const style = document.createElement('style');
        style.id = id;
        style.textContent = `
          * {
            font-family: 'KantumruyPro_400Regular', 'Kantumruy Pro', 'Noto Sans Khmer', sans-serif !important;
            -webkit-font-smoothing: antialiased;
            -moz-osx-font-smoothing: grayscale;
            text-rendering: optimizeLegibility;
          }
          html, body, #root {
            -webkit-overflow-scrolling: touch;
            scroll-behavior: smooth;
            overscroll-behavior-y: contain;
          }
          video {
            outline: none;
            background: #000;
            touch-action: pan-y;
          }
        `;
        document.head.appendChild(style);
      }
      // Register PWA manifest & Service Worker on production web with auto-update check
      if ('serviceWorker' in navigator && !window.location.origin.includes('localhost:8081')) {
        navigator.serviceWorker
          .register('/sw.js')
          .then((reg) => {
            if (reg.waiting) setWaitingWorker(reg.waiting);
            reg.addEventListener('updatefound', () => {
              const nw = reg.installing;
              if (!nw) return;
              nw.addEventListener('statechange', () => {
                if (nw.state === 'installed' && navigator.serviceWorker.controller) {
                  setWaitingWorker(nw);
                }
              });
            });
            reg.update().catch(() => {});
            document.addEventListener('visibilitychange', () => {
              if (document.visibilityState === 'visible') reg.update().catch(() => {});
            });
          })
          .catch(() => {});

        let refreshing = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (!refreshing) {
            refreshing = true;
            window.location.reload();
          }
        });
      }
    }
  }, [fontsLoaded]);

  useEffect(() => {
    (async () => {
      const saved = await loadSavedSession();
      if (saved?.user) {
        api.setBaseUrl(saved.baseUrl || api.getBaseUrl());
        const activeToken = saved.deviceToken || saved.token || '';
        api.setToken(activeToken);
        setUser(saved.user);

        if (saved.deviceToken) {
          try {
            const freshLic = await api.checkDeviceKeyStatus();
            setLicense(freshLic);
            await persistSession({ ...saved, license: freshLic });
          } catch (err) {
            const status = (err as { status?: number })?.status;
            if (status === 401 || status === 403 || status === 409) {
              // Revoked, unbound, or expired on server -> lock immediately
              const locked: LicenseInfo = { unlocked: false, remaining_days: 0, expires_at: null, key: null };
              setLicense(locked);
              api.setToken(saved.token || '');
              await persistSession({ ...saved, deviceToken: undefined, offlineGraceToken: undefined, license: locked });
            } else {
              // Network offline: verify short-lived Ed25519 offline grace token using public key
              const pub = ENV_PUBLIC_KEY || saved.offlinePublicKey;
              const claims = verifyOfflineGraceToken(saved.offlineGraceToken, pub);
              if (claims) {
                setLicense(saved.license);
              } else {
                setLicense({ unlocked: false, remaining_days: 0, expires_at: null, key: null });
              }
            }
          }
        } else {
          setLicense({ unlocked: false, remaining_days: 0, expires_at: null, key: null });
        }
      }
      setSessionReady(true);
    })();
  }, []);

  if (!fontsLoaded || !sessionReady) {
    return (
      <View style={{ flex: 1, backgroundColor: COLORS.bg, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator size="large" color={COLORS.cyan} />
      </View>
    );
  }

  applyGlobalKhmerFont();

  const handleSwitchAccount = async () => {
    setUser(null);
    setLicense(null);
    api.setToken('');
    await persistSession(null);
  };

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      {waitingWorker && Platform.OS === 'web' && (
        <View
          style={{
            backgroundColor: '#0E2439',
            borderBottomWidth: 1,
            borderBottomColor: COLORS.cyan,
            paddingHorizontal: 14,
            paddingVertical: 10,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <Text style={{ color: '#FFF', fontSize: 13, fontWeight: '600', flex: 1 }}>
            មាន Version ថ្មីរបស់ CM Tools AI Pro!
          </Text>
          <TouchableOpacity
            onPress={() => waitingWorker.postMessage({ type: 'SKIP_WAITING' })}
            style={{
              backgroundColor: COLORS.cyan,
              paddingHorizontal: 12,
              paddingVertical: 6,
              borderRadius: 8,
            }}
          >
            <Text style={{ color: '#060913', fontSize: 12, fontWeight: '700' }}>Update ឥឡូវនេះ</Text>
          </TouchableOpacity>
        </View>
      )}
      {!user ? (
        <AuthScreen
          onSignedIn={async (u, lic, tokens) => {
            const resolvedLic: LicenseInfo =
              lic?.unlocked && tokens?.deviceToken
                ? lic
                : { unlocked: false, remaining_days: 0, expires_at: null, key: null };
            setUser(u);
            setLicense(resolvedLic);
            await persistSession({
              token: tokens?.deviceToken || api.getToken(),
              deviceToken: tokens?.deviceToken,
              offlineGraceToken: tokens?.offlineGraceToken,
              offlinePublicKey: tokens?.publicKey,
              baseUrl: api.getBaseUrl(),
              user: u,
              license: resolvedLic,
            });
          }}
        />
      ) : !license?.unlocked ? (
        <LicenseScreen
          user={user}
          onUnlocked={async (lic, tokens) => {
            setLicense(lic);
            await persistSession({
              token: tokens.deviceToken,
              deviceToken: tokens.deviceToken,
              offlineGraceToken: tokens.offlineGraceToken,
              offlinePublicKey: tokens.publicKey,
              baseUrl: api.getBaseUrl(),
              user,
              license: lic,
            });
          }}
          onSignOut={handleSwitchAccount}
        />
      ) : (
        <DashboardScreen license={license} onSignOut={handleSwitchAccount} />
      )}
    </SafeAreaProvider>
  );
}
