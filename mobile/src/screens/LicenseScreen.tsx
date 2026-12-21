import React, { useRef, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { ClipboardPaste, KeyRound, Lock, LogOut } from 'lucide-react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { CinemaLogo } from '../components/CinemaLogo';
import { api, DeviceMismatchError } from '../api';
import { getDeviceLabel, getDevicePlatform, getOrCreateDeviceId } from '../device';
import { COLORS, RADIUS, SPACING } from '../theme';
import { LicenseInfo, UserProfile } from '../types';

interface Props {
  user: UserProfile;
  onUnlocked: (
    license: LicenseInfo,
    tokens: { deviceToken: string; offlineGraceToken: string; publicKey: string },
  ) => void;
  onSignOut: () => void;
}

export const LicenseScreen: React.FC<Props> = ({ user, onUnlocked, onSignOut }) => {
  const [keyInput, setKeyInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<TextInput | null>(null);

  const handlePaste = async () => {
    setError('');
    try {
      let text = '';
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        text = await navigator.clipboard.readText();
      } else {
        text = await Clipboard.getStringAsync();
      }
      if (text && text.trim()) {
        setKeyInput(text.trim());
        return;
      }
    } catch {
      // Fallback: focus input and try execCommand('paste') on Web
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        inputRef.current?.focus();
        try {
          const ok = document.execCommand('paste');
          if (ok) return;
        } catch {}
      }
      setError('សូមចុច Allow សិទ្ធិ Clipboard លើ Chrome ឬចុច Ctrl+V');
    }
  };

  const handleUnlock = async () => {
    if (!keyInput.trim()) {
      setError('សូមបញ្ចូល Key ដំណើរការដែលទទួលបានពី Admin ជាមុនសិន');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const [deviceId, platform, deviceLabel] = await Promise.all([
        getOrCreateDeviceId(),
        Promise.resolve(getDevicePlatform()),
        Promise.resolve(getDeviceLabel()),
      ]);
      const res = await api.activateDeviceKey({
        key: keyInput,
        deviceId,
        platform,
        deviceLabel,
        email: user.email,
      });
      onUnlocked(res.license, {
        deviceToken: res.device_token,
        offlineGraceToken: res.offline_grace_token,
        publicKey: res.public_key,
      });
    } catch (e) {
      if (e instanceof DeviceMismatchError) {
        api.setToken('');
        setError(
          'Key នេះត្រូវបានភ្ជាប់ជាមួយឧបករណ៍ផ្សេងរួចហើយ (1 Key = 1 Device)។ សូមទាក់ទង Admin ដើម្បី Reset ឧបករណ៍។',
        );
      } else {
        setError((e as Error).message || 'Key មិនត្រឹមត្រូវ');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <View style={styles.container}>
      <CinemaLogo size={108} />
      <Text style={styles.title}>CM Tools AI Pro</Text>
      <Text style={styles.subtitle}>កម្មវិធីត្រូវបានចាក់សោសុវត្ថិភាព</Text>

      <View style={styles.card}>
        <View style={styles.badge}>
          <Lock size={14} color={COLORS.cyan} />
          <Text style={styles.badgeText}>ត្រូវការ Key ពី Admin</Text>
        </View>

        <Text style={styles.desc}>
          សូមបញ្ចូល Key ដែលអ្នកទទួលបានពី Admin ដើម្បីដោះសោប្រើប្រាស់កម្មវិធី។
        </Text>
        <Text style={styles.emailText}>គណនី៖ {user.email}</Text>

        <View style={styles.inputRow}>
          <KeyRound size={18} color={COLORS.cyan} />
          <TextInput
            ref={inputRef}
            value={keyInput}
            onChangeText={setKeyInput}
            placeholder="បញ្ចូល Key ដំណើរការពី Admin"
            placeholderTextColor={COLORS.textMuted}
            style={styles.input}
            autoCapitalize="characters"
          />
          {Platform.OS === 'web' ? (
            <button
              type="button"
              onClick={handlePaste}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                backgroundColor: 'rgba(6, 182, 212, 0.16)',
                border: '1px solid rgba(6, 182, 212, 0.4)',
                borderRadius: 10,
                padding: '6px 10px',
                color: '#06B6D4',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <ClipboardPaste size={15} color={COLORS.cyan} />
              <span>Paste</span>
            </button>
          ) : (
            <TouchableOpacity onPress={handlePaste} style={styles.pasteBtn}>
              <ClipboardPaste size={15} color={COLORS.cyan} />
              <Text style={styles.pasteBtnText}>Paste</Text>
            </TouchableOpacity>
          )}
        </View>

        {error ? <Text style={styles.errorText}>{error}</Text> : null}

        <TouchableOpacity activeOpacity={0.85} onPress={handleUnlock} disabled={loading} style={{ width: '100%' }}>
          <LinearGradient colors={COLORS.gradientPrimary} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.unlockBtn}>
            {loading ? (
              <ActivityIndicator color="#FFF" />
            ) : (
              <>
                <KeyRound size={17} color="#FFF" />
                <Text style={styles.unlockBtnText}>ដោះសោប្រើប្រាស់</Text>
              </>
            )}
          </LinearGradient>
        </TouchableOpacity>

        <TouchableOpacity style={styles.signOutBtn} onPress={onSignOut}>
          <LogOut size={16} color={COLORS.textSecondary} />
          <Text style={styles.signOutText}>ប្តូរគណនី Google</Text>
        </TouchableOpacity>
      </View>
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
    marginTop: SPACING.md,
    fontSize: 25,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  subtitle: {
    marginTop: 4,
    fontSize: 13,
    color: COLORS.cyan,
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
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: RADIUS.full,
    borderWidth: 1,
    borderColor: 'rgba(6, 182, 212, 0.45)',
    backgroundColor: 'rgba(6, 182, 212, 0.1)',
    marginBottom: SPACING.md,
  },
  badgeText: {
    color: COLORS.cyan,
    fontSize: 13,
    fontWeight: '600',
  },
  desc: {
    color: COLORS.textSecondary,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 20,
  },
  emailText: {
    color: COLORS.textMuted,
    fontSize: 12,
    marginTop: 8,
    marginBottom: SPACING.md,
  },
  inputRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(6, 9, 19, 0.75)',
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    paddingHorizontal: 14,
    height: 50,
    gap: 10,
    marginBottom: SPACING.md,
  },
  input: {
    flex: 1,
    color: COLORS.textPrimary,
    fontSize: 14,
  },
  errorText: {
    color: COLORS.danger,
    fontSize: 12,
    marginBottom: 10,
    textAlign: 'center',
  },
  unlockBtn: {
    height: 48,
    borderRadius: RADIUS.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  unlockBtnText: {
    color: '#FFF',
    fontWeight: '700',
    fontSize: 15,
  },
  signOutBtn: {
    marginTop: 12,
    width: '100%',
    height: 46,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  signOutText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  pasteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(6, 182, 212, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(6, 182, 212, 0.4)',
    borderRadius: RADIUS.sm,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  pasteBtnText: {
    color: COLORS.cyan,
    fontSize: 12,
    fontWeight: '700',
  },
});
