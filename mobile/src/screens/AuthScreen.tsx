import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Platform,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as FileSystem from 'expo-file-system';
import * as WebBrowser from 'expo-web-browser';
import * as Google from 'expo-auth-session/providers/google';
import { LinearGradient } from 'expo-linear-gradient';
import { ShieldCheck, LogIn, Server, Trash2 } from 'lucide-react-native';
import { CinemaLogo } from '../components/CinemaLogo';
import { api } from '../api';
import { COLORS, RADIUS, SPACING } from '../theme';
import { LicenseInfo, UserProfile } from '../types';

WebBrowser.maybeCompleteAuthSession();

interface Props {
  onSignedIn: (user: UserProfile, license: LicenseInfo) => void;
}

const ENV_WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID || '';
const ENV_IOS_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID || '';
const ENV_ANDROID_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID || '';

export const AuthScreen: React.FC<Props> = ({ onSignedIn }) => {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [serverUrl, setServerUrl] = useState(api.getBaseUrl());
  const [showServerConfig, setShowServerConfig] = useState(false);
  const [customEmail, setCustomEmail] = useState('');
  const [useGoogleOAuth, setUseGoogleOAuth] = useState(() => {
    if (ENV_WEB_CLIENT_ID) return true;
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      return window.localStorage.getItem('cm_use_google_oauth') === '1';
    }
    return false;
  });
  const [savedGmails, setSavedGmails] = useState<UserProfile[]>(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      try {
        return JSON.parse(window.localStorage.getItem('cm_saved_gmails') || '[]');
      } catch {
        return [];
      }
    }
    return [];
  });

  useEffect(() => {
    api.setBaseUrl(serverUrl);
    api.listSavedAccounts().then((serverAccs) => {
      if (serverAccs.length > 0) {
        setSavedGmails((prev) => {
          const map = new Map<string, UserProfile>();
          for (const a of [...serverAccs, ...prev]) {
            if (a.email && !map.has(a.email)) map.set(a.email, a);
          }
          const merged = Array.from(map.values()).slice(0, 8);
          persistSavedList(merged);
          return merged;
        });
      }
    }).catch(() => {});

    if (Platform.OS !== 'web') {
      const path = `${FileSystem.documentDirectory}cm_saved_gmails.json`;
      FileSystem.getInfoAsync(path).then((info) => {
        if (info.exists) {
          FileSystem.readAsStringAsync(path).then((raw) => {
            try {
              setSavedGmails(JSON.parse(raw));
            } catch {}
          });
        }
      });
    }
  }, [pickerOpen]);

  const [googleClientId, setGoogleClientId] = useState(() => {
    if (ENV_WEB_CLIENT_ID) return ENV_WEB_CLIENT_ID;
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      return window.localStorage.getItem('cm_google_client_id') || '';
    }
    return '';
  });

  const persistSavedList = (next: UserProfile[]) => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.localStorage.setItem('cm_saved_gmails', JSON.stringify(next));
    } else {
      const path = `${FileSystem.documentDirectory}cm_saved_gmails.json`;
      FileSystem.writeAsStringAsync(path, JSON.stringify(next)).catch(() => {});
    }
  };

  const saveAccountLocally = (u: UserProfile) => {
    setSavedGmails((prev) => {
      const next = [u, ...prev.filter((x) => x.email !== u.email)].slice(0, 8);
      persistSavedList(next);
      return next;
    });
  };

  const removeSavedAccount = (emailToRemove: string) => {
    api.deleteSavedAccount(emailToRemove).catch(() => {});
    setSavedGmails((prev) => {
      const next = prev.filter((x) => x.email !== emailToRemove);
      persistSavedList(next);
      return next;
    });
  };

  const [request, response, promptAsync] = Google.useAuthRequest({
    webClientId: googleClientId || 'unconfigured-client-id',
    iosClientId: ENV_IOS_CLIENT_ID || googleClientId || 'unconfigured-client-id',
    androidClientId: ENV_ANDROID_CLIENT_ID || googleClientId || 'unconfigured-client-id',
  });

  useEffect(() => {
    if (response?.type === 'success' && response.authentication?.accessToken) {
      handleGoogleOAuthSuccess(response.authentication.accessToken);
    } else if (response?.type === 'error') {
      setError('ការចូលគណនី Google ត្រូវបានបដិសេធ ឬ Client ID មិនត្រឹមត្រូវ');
    }
  }, [response]);

  const handleGoogleOAuthSuccess = async (accessToken: string) => {
    setLoading(true);
    setError('');
    try {
      api.setBaseUrl(serverUrl);
      const res = await api.socialSignIn('', '', 'google', accessToken);
      saveAccountLocally(res.user);
      setPickerOpen(false);
      onSignedIn(res.user, res.license);
    } catch (e) {
      setError((e as Error).message || 'មិនអាចផ្ទៀងផ្ទាត់គណនី Google បានទេ');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleButtonPress = async () => {
    setError('');
    if (useGoogleOAuth && googleClientId.trim() && request) {
      await promptAsync();
    } else {
      setPickerOpen(true);
    }
  };

  const handleEmailSignIn = async (overrideEmail?: string) => {
    const email = (overrideEmail ?? customEmail).trim().toLowerCase();
    if (!email || !email.includes('@')) {
      setError('សូមបញ្ចូលគណនី Gmail របស់អ្នកឱ្យបានត្រឹមត្រូវ');
      return;
    }
    setLoading(true);
    setError('');
    try {
      api.setBaseUrl(serverUrl);
      const res = await api.socialSignIn(email, email.split('@')[0], 'google');
      saveAccountLocally(res.user);
      setPickerOpen(false);
      onSignedIn(res.user, res.license);
    } catch (e) {
      setError((e as Error).message || 'មិនអាចភ្ជាប់ទៅ Server បានទេ');
    } finally {
      setLoading(false);
    }
  };

  return (
    <View style={styles.container}>
      <CinemaLogo size={124} />
      <Text style={styles.title}>CM Tools AI Pro</Text>
      <Text style={styles.subtitle}>ប្រព័ន្ធការពារសុវត្ថិភាព Key ដំណើរការ</Text>

      <View style={styles.card}>
        <View style={styles.shieldCircle}>
          <ShieldCheck size={28} color={COLORS.cyan} />
        </View>
        <Text style={styles.cardTitle}>ចូលគណនី Google ដើម្បីបន្ត</Text>
        <Text style={styles.cardDesc}>
          Key ដំណើរការ 1 ប្រើបានជាមួយគណនី Google 1 សម្រាប់សុវត្ថិភាព និងរក្សាសិទ្ធិប្រើប្រាស់របស់អ្នក។
        </Text>

        {error ? <Text style={styles.errorText}>{error}</Text> : null}

        <TouchableOpacity activeOpacity={0.85} onPress={handleGoogleButtonPress} style={{ width: '100%' }}>
          <LinearGradient colors={COLORS.gradientPrimary} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.googleBtn}>
            <LogIn size={18} color="#FFF" />
            <Text style={styles.googleBtnText}>ចូលគណនី Google</Text>
          </LinearGradient>
        </TouchableOpacity>

        <TouchableOpacity style={styles.serverToggle} onPress={() => setShowServerConfig((v) => !v)}>
          <Server size={14} color={COLORS.textMuted} />
          <Text style={styles.serverToggleText}>កំណត់ Server URL / Google Client ID</Text>
        </TouchableOpacity>

        {showServerConfig && (
          <View style={{ width: '100%', gap: 8, marginTop: 8 }}>
            <TextInput
              value={serverUrl}
              onChangeText={setServerUrl}
              placeholder="Backend URL (ឧ. http://127.0.0.1:8000)"
              placeholderTextColor={COLORS.textMuted}
              style={styles.serverInput}
              autoCapitalize="none"
            />
            <TextInput
              value={googleClientId}
              onChangeText={(v) => {
                setGoogleClientId(v);
                if (Platform.OS === 'web' && typeof window !== 'undefined') {
                  window.localStorage.setItem('cm_google_client_id', v.trim());
                }
              }}
              placeholder="Google OAuth Client ID (សម្រាប់បើក Google Acc លើទូរស័ព្ទ)"
              placeholderTextColor={COLORS.textMuted}
              style={styles.serverInput}
              autoCapitalize="none"
            />
          </View>
        )}
      </View>

      <Modal visible={pickerOpen} transparent animationType="fade" onRequestClose={() => setPickerOpen(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <CinemaLogo size={54} />
            <Text style={styles.modalTitle}>Choose an account</Text>
            <Text style={styles.modalSub}>to continue to CM Tools AI Pro</Text>

            <TextInput
              value={customEmail}
              onChangeText={setCustomEmail}
              placeholder="បញ្ចូលគណនី Gmail ថ្មី (ឧ. yourname@gmail.com)"
              placeholderTextColor={COLORS.textMuted}
              style={styles.emailInput}
              autoCapitalize="none"
              keyboardType="email-address"
            />

            {error ? <Text style={styles.errorText}>{error}</Text> : null}

            <TouchableOpacity activeOpacity={0.85} onPress={() => handleEmailSignIn()} disabled={loading} style={{ width: '100%' }}>
              <LinearGradient colors={COLORS.gradientPrimary} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.googleBtn}>
                {loading ? <ActivityIndicator color="#FFF" /> : <Text style={styles.googleBtnText}>បន្តដោយប្រើ Gmail នេះ</Text>}
              </LinearGradient>
            </TouchableOpacity>

            {savedGmails.length > 0 && (
              <View style={{ width: '100%', marginTop: 16 }}>
                <Text style={styles.savedHeader}>គណនី Gmail ដែលធ្លាប់បាន Login៖</Text>
                {savedGmails.map((acc) => (
                  <View key={acc.email} style={styles.savedRow}>
                    <TouchableOpacity
                      style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 }}
                      onPress={() => handleEmailSignIn(acc.email)}
                    >
                      <View style={styles.avatar}>
                        <Text style={styles.avatarText}>{(acc.name || acc.email)[0].toUpperCase()}</Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.savedName}>{acc.name}</Text>
                        <Text style={styles.savedEmail}>{acc.email}</Text>
                      </View>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => removeSavedAccount(acc.email)} style={styles.deleteAccBtn}>
                      <Trash2 size={16} color={COLORS.danger} />
                    </TouchableOpacity>
                  </View>
                ))}
              </View>
            )}

            <TouchableOpacity style={styles.cancelBtn} onPress={() => setPickerOpen(false)}>
              <Text style={styles.cancelText}>បោះបង់</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.bg,
    alignItems: 'center',
    justifyContent: 'center',
    padding: SPACING.lg,
  },
  title: {
    marginTop: 14,
    fontSize: 27,
    fontWeight: '800',
    color: '#F1F5F9',
    letterSpacing: 0.8,
  },
  subtitle: {
    marginTop: 6,
    fontSize: 13,
    color: '#38BDF8',
    fontWeight: '600',
    marginBottom: SPACING.lg,
  },
  card: {
    width: '100%',
    maxWidth: 460,
    alignSelf: 'center',
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    padding: SPACING.lg,
    alignItems: 'center',
  },
  shieldCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: 'rgba(6, 182, 212, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(6, 182, 212, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACING.md,
  },
  cardTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.textPrimary,
    marginBottom: 8,
  },
  cardDesc: {
    fontSize: 13,
    color: COLORS.textSecondary,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: SPACING.lg,
  },
  googleBtn: {
    height: 50,
    borderRadius: RADIUS.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  googleBtnText: {
    color: '#FFF',
    fontSize: 15,
    fontWeight: '700',
  },
  serverToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 14,
  },
  serverToggleText: {
    color: COLORS.textMuted,
    fontSize: 12,
  },
  serverInput: {
    width: '100%',
    backgroundColor: '#0B1020',
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    color: COLORS.textPrimary,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
  emailInput: {
    width: '100%',
    backgroundColor: '#0B1020',
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    color: COLORS.textPrimary,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
    marginBottom: 14,
  },
  errorText: {
    color: COLORS.danger,
    fontSize: 12,
    marginBottom: 10,
    textAlign: 'center',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.72)',
    justifyContent: 'center',
    padding: SPACING.lg,
  },
  modalSheet: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    backgroundColor: '#1E2433',
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
  },
  modalTitle: {
    marginTop: 10,
    fontSize: 20,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  modalSub: {
    fontSize: 13,
    color: COLORS.textSecondary,
    marginBottom: 16,
    textAlign: 'center',
  },
  cancelBtn: {
    marginTop: 14,
    paddingVertical: 8,
    paddingHorizontal: 20,
  },
  cancelText: {
    color: COLORS.cyan,
    fontWeight: '600',
  },
  savedRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.08)',
    gap: 12,
  },
  avatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: COLORS.violet,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    color: '#FFF',
    fontWeight: '700',
    fontSize: 16,
  },
  savedName: {
    color: COLORS.textPrimary,
    fontWeight: '600',
    fontSize: 14,
  },
  savedEmail: {
    color: COLORS.textSecondary,
    fontSize: 12,
  },
  oauthHintBox: {
    width: '100%',
    marginTop: 14,
    padding: 10,
    borderRadius: RADIUS.md,
    backgroundColor: 'rgba(6, 182, 212, 0.08)',
    borderWidth: 1,
    borderColor: 'rgba(6, 182, 212, 0.25)',
    gap: 8,
  },
  oauthHintTitle: {
    color: COLORS.cyan,
    fontSize: 11,
    fontWeight: '600',
  },
  oauthLaunchBtn: {
    backgroundColor: COLORS.cyan,
    borderRadius: RADIUS.sm,
    paddingVertical: 8,
    alignItems: 'center',
  },
  oauthLaunchText: {
    color: '#060913',
    fontWeight: '700',
    fontSize: 12,
  },
  oauthLinkText: {
    color: COLORS.textSecondary,
    fontSize: 11,
    textDecorationLine: 'underline',
  },
  savedHeader: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 6,
  },
  deleteAccBtn: {
    padding: 8,
  },
});
