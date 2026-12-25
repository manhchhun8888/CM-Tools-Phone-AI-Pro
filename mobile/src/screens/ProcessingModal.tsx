import React, { useEffect, useState } from 'react';
import { Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { CheckCircle2, Sparkles, Users, X } from 'lucide-react-native';
import { CinemaLogo } from '../components/CinemaLogo';
import { COLORS, RADIUS, SPACING } from '../theme';
import { VideoQueueItem } from '../types';

interface Props {
  visible: boolean;
  item: VideoQueueItem | null;
  onClose: () => void;
  onCancel: () => void;
}

const STEPS = [
  { id: 1, label: '1. រៀបចំឯកសារវីដេអូ' },
  { id: 2, label: '2. បញ្ជូនវីដេអូទៅប្រព័ន្ធ AI' },
  { id: 3, label: '3. បកប្រែសាច់រឿងជាភាសាខ្មែរ' },
  { id: 4, label: '4. បញ្ជូនទៅបញ្ចូលសម្លេងខ្មែរ' },
];

const formatDuration = (sec: number) => {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

export const ProcessingModal: React.FC<Props> = ({ visible, item, onClose, onCancel }) => {
  const serverPct = item?.progress || 0;
  const [displayPct, setDisplayPct] = useState(serverPct);

  useEffect(() => {
    setDisplayPct(item?.progress || 0);
  }, [visible, item?.job_id]);

  useEffect(() => {
    if (!visible || !item) return;
    if (serverPct >= 100 || item.status === 'completed') {
      setDisplayPct(100);
      return;
    }
    if (serverPct <= 5) {
      setDisplayPct(serverPct);
      return;
    }
    if (displayPct < serverPct) {
      const t = setTimeout(() => setDisplayPct((p) => Math.min(serverPct, p + 1)), 45);
      return () => clearTimeout(t);
    }
    if (item.status === 'running' && displayPct < Math.min(98, serverPct + 4)) {
      const t = setTimeout(() => setDisplayPct((p) => p + 1), 1600);
      return () => clearTimeout(t);
    }
  }, [visible, item?.status, serverPct, displayPct]);

  if (!item) return null;

  const pct = item.status === 'completed' ? 100 : Math.min(99, displayPct);
  const radius = 64;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (circumference * pct) / 100;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={styles.container}>
        <View style={styles.header}>
          <CinemaLogo size={38} />
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle}>CM Tools AI Pro</Text>
            <Text style={styles.headerSub}>
              {item.name} • {formatDuration(item.duration_sec)}
            </Text>
          </View>
          <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
            <X size={20} color={COLORS.textSecondary} />
          </TouchableOpacity>
        </View>

        <View style={styles.ringWrap}>
          <Svg width={152} height={152} viewBox="0 0 152 152" style={{ transform: [{ rotate: '-90deg' }] }}>
            <Circle cx="76" cy="76" r={radius} stroke="rgba(148,163,184,0.16)" strokeWidth="6" fill="none" />
            <Circle
              cx="76"
              cy="76"
              r={radius}
              stroke={COLORS.cyan}
              strokeWidth="6"
              fill="none"
              strokeDasharray={`${circumference} ${circumference}`}
              strokeDashoffset={strokeDashoffset}
              strokeLinecap="round"
            />
          </Svg>
          <View style={styles.ringCenter}>
            <CinemaLogo size={94} />
          </View>
        </View>

        <Text style={styles.pctText}>{pct}%</Text>
        <Text style={styles.statusTitle}>{item.status_label_km || 'កំពុងភ្ជាប់វីដេអូទៅប្រព័ន្ធ AI...'}</Text>
        <Text style={styles.statusSub}>កំពុងបញ្ជូនវីដេអូចូលប្រព័ន្ធស្វ័យប្រវត្តិ (Zero-Drift Cinema Sync)...</Text>

        <View style={styles.barTrack}>
          <View style={[styles.barFill, { width: `${pct}%` }]} />
        </View>

        <View style={styles.stepsCard}>
          {STEPS.map((st) => {
            const done = item.step_index > st.id || item.status === 'completed';
            const active = item.step_index === st.id && item.status === 'running';
            return (
              <View key={st.id} style={styles.stepRow}>
                {done ? (
                  <CheckCircle2 size={18} color={COLORS.emerald} />
                ) : (
                  <View style={[styles.dot, active && styles.dotActive]} />
                )}
                <Text style={[styles.stepLabel, (done || active) && { color: COLORS.textPrimary }]}>{st.label}</Text>
                <Text style={[styles.stepState, done ? { color: COLORS.emerald } : { color: COLORS.cyan }]}>
                  {done ? 'រួចរាល់' : active ? `${pct}%` : ''}
                </Text>
              </View>
            );
          })}
        </View>

        <View style={styles.modeRow}>
          <Text style={styles.modeTitle}>របៀប៖</Text>
          <View style={[styles.modePill, item.mode === 'dialogue' && styles.modePillActiveViolet]}>
            <Users size={14} color="#FFF" />
            <Text style={styles.modePillText}>ប្រុស/ស្រី</Text>
          </View>
          <View style={[styles.modePill, item.mode === 'narrator' && styles.modePillActiveAmber]}>
            <Sparkles size={14} color="#FFF" />
            <Text style={styles.modePillText}>សម្រាយ</Text>
          </View>
        </View>

        <Text style={styles.note}>សូមរក្សាកម្មវិធីឱ្យនៅបើក — ប្រព័ន្ធកំពុងដំណើរការដោយស្វ័យប្រវត្តិពេញលេញ</Text>

        {item.status === 'completed' ? (
          <TouchableOpacity style={styles.doneBtn} onPress={onClose}>
            <Text style={styles.doneBtnText}>✅ រួចរាល់ 100% — មើល & ទាញយកវីដេអូ</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity style={styles.cancelBtn} onPress={onCancel}>
            <Text style={styles.cancelText}>បោះបង់</Text>
          </TouchableOpacity>
        )}
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.bg,
    padding: SPACING.lg,
    paddingTop: 52,
    alignItems: 'center',
  },
  header: {
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: SPACING.lg,
  },
  headerTitle: {
    color: COLORS.textPrimary,
    fontSize: 17,
    fontWeight: '700',
  },
  headerSub: {
    color: COLORS.textSecondary,
    fontSize: 12,
  },
  closeBtn: {
    padding: 6,
  },
  ringWrap: {
    width: 152,
    height: 152,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  ringCenter: {
    position: 'absolute',
  },
  pctText: {
    fontSize: 38,
    fontWeight: '800',
    color: COLORS.cyan,
    marginTop: 12,
  },
  statusTitle: {
    color: COLORS.textPrimary,
    fontSize: 16,
    fontWeight: '700',
    marginTop: 4,
    textAlign: 'center',
  },
  statusSub: {
    color: COLORS.textSecondary,
    fontSize: 12,
    marginTop: 4,
    textAlign: 'center',
  },
  barTrack: {
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    height: 7,
    borderRadius: 4,
    backgroundColor: 'rgba(148,163,184,0.16)',
    marginTop: 14,
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    backgroundColor: COLORS.cyan,
  },
  stepsCard: {
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    padding: SPACING.md,
    marginTop: SPACING.lg,
    gap: 14,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  dot: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: COLORS.textMuted,
  },
  dotActive: {
    borderColor: COLORS.cyan,
  },
  stepLabel: {
    flex: 1,
    color: COLORS.textSecondary,
    fontSize: 14,
    fontWeight: '600',
  },
  stepState: {
    fontSize: 12,
    fontWeight: '700',
  },
  modeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: SPACING.lg,
  },
  modeTitle: {
    color: COLORS.textSecondary,
    fontSize: 13,
  },
  modePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: RADIUS.md,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#475569',
  },
  modePillActiveViolet: {
    backgroundColor: COLORS.violet,
    borderColor: '#A78BFA',
  },
  modePillActiveAmber: {
    backgroundColor: '#D97706',
    borderColor: '#FBBF24',
  },
  modePillText: {
    color: '#FFF',
    fontWeight: '700',
    fontSize: 13,
  },
  note: {
    color: COLORS.textMuted,
    fontSize: 11,
    textAlign: 'center',
    marginTop: 14,
  },
  cancelBtn: {
    marginTop: 'auto',
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    height: 46,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: {
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  doneBtn: {
    marginTop: 'auto',
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    height: 48,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.emerald,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneBtnText: {
    color: '#FFF',
    fontWeight: '700',
    fontSize: 14,
  },
});
