import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { LinearGradient } from 'expo-linear-gradient';
import {
  CheckCircle2,
  Download,
  FileText,
  Folder,
  Merge,
  Plus,
  Scissors,
  Trash2,
  Video as VideoIcon,
  X,
} from 'lucide-react-native';
import { api } from '../api';
import { COLORS, RADIUS, SPACING } from '../theme';
import { MergeBundleResult, SplitBundleResult, SplitMergeTarget, SrtAttachment, VideoQueueItem } from '../types';

interface Props {
  visible: boolean;
  initialTab: 'split' | 'merge';
  onClose: () => void;
}

const naturalCompare = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

const formatHms = (totalSec: number) => {
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
};

export const SplitMergeModal: React.FC<Props> = ({ visible, initialTab, onClose }) => {
  const [target, setTarget] = useState<SplitMergeTarget>('both');
  const [hours, setHours] = useState('00');
  const [minutes, setMinutes] = useState('03');
  const [seconds, setSeconds] = useState('00');
  const [outputName, setOutputName] = useState('Merged_Cinema');
  const [outputDir, setOutputDir] = useState('');

  // Completely isolated local state (does NOT touch the main Dubbing/Translation queue)
  const [splitVideo, setSplitVideo] = useState<VideoQueueItem | null>(null);
  const [splitSrt, setSplitSrt] = useState<SrtAttachment | null>(null);
  const [mergeVideos, setMergeVideos] = useState<VideoQueueItem[]>([]);
  const [mergeSrts, setMergeSrts] = useState<SrtAttachment[]>([]);

  const [busy, setBusy] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [splitRes, setSplitRes] = useState<SplitBundleResult | null>(null);
  const [mergeRes, setMergeRes] = useState<MergeBundleResult | null>(null);

  const cancelledRef = useRef(false);
  const webMultiVideoRef = useRef<HTMLInputElement | null>(null);
  const webMultiSrtRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setSplitRes(null);
    setMergeRes(null);
    setStatusNote(null);
    setProgressPct(0);
    cancelledRef.current = false;
  }, [initialTab, visible]);

  const sortedMergeVideos = [...mergeVideos].sort((a, b) => naturalCompare(a.name, b.name));
  const sortedMergeSrts = [...mergeSrts].sort((a, b) => naturalCompare(a.name, b.name));

  const chunkSec =
    (parseInt(hours || '0', 10) || 0) * 3600 +
    (parseInt(minutes || '0', 10) || 0) * 60 +
    (parseInt(seconds || '0', 10) || 0);

  const sourceTotalSec =
    target === 'srt'
      ? Math.round((splitSrt?.duration_ms || 0) / 1000)
      : Math.round(splitVideo?.duration_sec || 0);

  const estParts = chunkSec >= 5 && sourceTotalSec > 0 ? Math.ceil(sourceTotalSec / chunkSec) : 0;
  const estLastSec =
    estParts > 0 ? (sourceTotalSec % chunkSec === 0 ? chunkSec : sourceTotalSec % chunkSec) : 0;

  const handleClear = () => {
    cancelledRef.current = true;
    setBusy(false);
    setProgressPct(0);
    setStatusNote(null);
    if (initialTab === 'split') {
      setSplitVideo(null);
      setSplitSrt(null);
      setSplitRes(null);
    } else {
      setMergeVideos([]);
      setMergeSrts([]);
      setMergeRes(null);
    }
  };

  const handleCancel = () => {
    cancelledRef.current = true;
    setBusy(false);
    setProgressPct(0);
    setStatusNote(null);
    onClose();
  };

  const handleUploadedVideos = (added: VideoQueueItem[]) => {
    if (cancelledRef.current || !added.length) return;
    if (initialTab === 'split') {
      setSplitVideo(added[0]);
      setSplitRes(null);
    } else {
      setMergeVideos((prev) => [...prev, ...added]);
      setMergeRes(null);
    }
  };

  const handleUploadedSrts = (added: SrtAttachment[]) => {
    if (cancelledRef.current || !added.length) return;
    if (initialTab === 'split') {
      setSplitSrt(added[0]);
      setSplitRes(null);
    } else {
      setMergeSrts((prev) => [...prev, ...added]);
      setMergeRes(null);
    }
  };

  const handlePickVideos = async () => {
    if (Platform.OS === 'web') {
      webMultiVideoRef.current?.click();
      return;
    }
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['videos'],
      allowsMultipleSelection: initialTab === 'merge',
      quality: 1,
    });
    if (res.canceled) return;
    cancelledRef.current = false;
    setBusy(true);
    setProgressPct(10);
    setStatusNote('កំពុង Upload វីដេអូ...');
    try {
      const added: VideoQueueItem[] = [];
      for (const a of res.assets) {
        if (cancelledRef.current) break;
        added.push(await api.uploadVideo(a.uri, a.fileName || 'video.mp4'));
      }
      handleUploadedVideos(added);
    } catch (e) {
      if (!cancelledRef.current) Alert.alert('Upload បរាជ័យ', (e as Error).message);
    } finally {
      setBusy(false);
      setProgressPct(0);
      setStatusNote(null);
    }
  };

  const handlePickSrts = async () => {
    if (Platform.OS === 'web') {
      webMultiSrtRef.current?.click();
      return;
    }
    const res = await DocumentPicker.getDocumentAsync({
      type: ['*/*'],
      multiple: initialTab === 'merge',
      copyToCacheDirectory: true,
    });
    if (res.canceled) return;
    cancelledRef.current = false;
    setBusy(true);
    setProgressPct(25);
    setStatusNote('កំពុង Upload SRT...');
    try {
      const added: SrtAttachment[] = [];
      for (const f of res.assets) {
        if (cancelledRef.current) break;
        added.push(await api.uploadSrt(f.uri, f.name || 'sub.srt'));
      }
      handleUploadedSrts(added);
    } catch (e) {
      if (!cancelledRef.current) Alert.alert('Upload SRT បរាជ័យ', (e as Error).message);
    } finally {
      setBusy(false);
      setProgressPct(0);
      setStatusNote(null);
    }
  };

  const pollToolTask = async (taskId: string, onDone: (res: SplitBundleResult | MergeBundleResult) => void) => {
    while (!cancelledRef.current) {
      const st = await api.getToolTaskStatus(taskId);
      setProgressPct(st.progress || 0);
      setStatusNote(st.status_label_km || 'កំពុងដំណើរការ...');
      if (st.status === 'completed' && st.result) {
        onDone(st.result);
        return;
      }
      if (st.status === 'failed') {
        throw new Error(st.error || 'ដំណើរការបរាជ័យ');
      }
      await new Promise((r) => setTimeout(r, 450));
    }
  };

  const handleRunSplit = async () => {
    if (chunkSec < 5) {
      Alert.alert('កំណត់រយៈពេល', 'សូមកំណត់រយៈពេលកាត់យ៉ាងតិច 5 វិនាទី');
      return;
    }
    cancelledRef.current = false;
    setBusy(true);
    setProgressPct(5);
    setStatusNote('កំពុងចាប់ផ្តើមកាត់ជាកង់...');
    setSplitRes(null);
    try {
      const taskId = await api.startSplitTask({
        target,
        videoId: splitVideo?.video_id,
        srtId: splitSrt?.srt_id,
        hours: parseInt(hours || '0', 10) || 0,
        minutes: parseInt(minutes || '0', 10) || 0,
        seconds: parseInt(seconds || '0', 10) || 0,
        outputDir: outputDir.trim() || undefined,
      });
      await pollToolTask(taskId, (res) => setSplitRes(res as SplitBundleResult));
    } catch (e) {
      if (!cancelledRef.current) Alert.alert('កាត់ជាកង់', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleRunMerge = async () => {
    cancelledRef.current = false;
    setBusy(true);
    setProgressPct(5);
    setStatusNote('កំពុងចាប់ផ្តើមផ្គុំចូលគ្នា...');
    setMergeRes(null);
    try {
      const taskId = await api.startMergeTask({
        target,
        videoIds: sortedMergeVideos.map((v) => v.video_id),
        srtIds: sortedMergeSrts.map((s) => s.srt_id),
        autoSort: true,
        outputName,
        outputDir: outputDir.trim() || undefined,
      });
      await pollToolTask(taskId, (res) => setMergeRes(res as MergeBundleResult));
    } catch (e) {
      if (!cancelledRef.current) Alert.alert('ផ្គុំចូលគ្នា', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadAllSplitFiles = async (res: SplitBundleResult) => {
    for (const v of res.videos) {
      await api.downloadVideoById(v.video_id, v.name);
    }
    for (const s of res.srts) {
      await api.downloadSrtById(s.srt_id, s.name);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={handleCancel}>
      <View style={styles.backdrop}>
        {Platform.OS === 'web' && (
          <>
            <input
              ref={webMultiVideoRef as unknown as React.RefObject<HTMLInputElement>}
              type="file"
              accept="video/*,.mp4,.mov,.mkv,.webm"
              multiple={initialTab === 'merge'}
              style={{ display: 'none' }}
              onChange={async (e) => {
                const files = Array.from(e.target.files || []);
                e.target.value = '';
                if (!files.length) return;
                cancelledRef.current = false;
                setBusy(true);
                setProgressPct(0);
                try {
                  let doneCount = 0;
                  const added: VideoQueueItem[] = [];
                  const queueFiles = [...files];
                  const workers = Array.from({ length: Math.min(4, queueFiles.length) }, async () => {
                    while (queueFiles.length > 0 && !cancelledRef.current) {
                      const f = queueFiles.shift();
                      if (!f) break;
                      setStatusNote(`កំពុង Upload ${doneCount + 1}/${files.length} ("${f.name}")...`);
                      const item = await api.uploadVideo(URL.createObjectURL(f), f.name, f, (pct) => {
                        const overall = Math.round(((doneCount + pct / 100) / files.length) * 100);
                        setProgressPct(overall);
                        setStatusNote(`កំពុង Upload ${doneCount + 1}/${files.length} (${overall}%)...`);
                      });
                      added.push(item);
                      doneCount += 1;
                    }
                  });
                  await Promise.all(workers);
                  handleUploadedVideos(added);
                } catch (err) {
                  if (!cancelledRef.current) Alert.alert('Upload បរាជ័យ', (err as Error).message);
                } finally {
                  setBusy(false);
                  setProgressPct(0);
                  setStatusNote(null);
                }
              }}
            />
            <input
              ref={webMultiSrtRef as unknown as React.RefObject<HTMLInputElement>}
              type="file"
              accept=".srt,.txt,text/plain"
              multiple={initialTab === 'merge'}
              style={{ display: 'none' }}
              onChange={async (e) => {
                const files = Array.from(e.target.files || []);
                e.target.value = '';
                if (!files.length) return;
                cancelledRef.current = false;
                setBusy(true);
                setProgressPct(30);
                setStatusNote('កំពុង Upload SRT...');
                try {
                  const added: SrtAttachment[] = [];
                  for (const f of files) {
                    if (cancelledRef.current) break;
                    added.push(await api.uploadSrt(URL.createObjectURL(f), f.name, f));
                  }
                  handleUploadedSrts(added);
                } catch (err) {
                  if (!cancelledRef.current) Alert.alert('Upload SRT បរាជ័យ', (err as Error).message);
                } finally {
                  setBusy(false);
                  setProgressPct(0);
                  setStatusNote(null);
                }
              }}
            />
          </>
        )}

        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              {initialTab === 'split' ? <Scissors size={18} color={COLORS.cyan} /> : <Merge size={18} color={COLORS.cyan} />}
              <Text style={styles.title}>
                {initialTab === 'split' ? 'កាត់ជាកង់ (Video / SRT)' : 'ផ្គុំចូលគ្នា (តាមលំដាប់ភាគ)'}
              </Text>
            </View>
            <TouchableOpacity onPress={handleCancel} style={styles.closeBtn}>
              <X size={20} color={COLORS.textSecondary} />
            </TouchableOpacity>
          </View>

          {/* Target Type Selector */}
          <View style={styles.targetRow}>
            {[
              { id: 'both' as const, label: 'Video + SRT' },
              { id: 'video' as const, label: 'Video តែប៉ុណ្ណោះ' },
              { id: 'srt' as const, label: 'SRT តែប៉ុណ្ណោះ' },
            ].map((opt) => (
              <TouchableOpacity
                key={opt.id}
                style={[styles.targetChip, target === opt.id && styles.targetChipActive]}
                onPress={() => setTarget(opt.id)}
              >
                <Text style={styles.targetChipText}>{opt.label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          {/* Live % Progress Bar */}
          {(busy || progressPct > 0) && statusNote && (
            <View style={styles.progressBox}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                  {busy && <ActivityIndicator size="small" color={COLORS.cyan} />}
                  <Text style={styles.statusText} numberOfLines={1}>{statusNote}</Text>
                </View>
                <Text style={styles.pctText}>{progressPct}%</Text>
              </View>
              <View style={styles.barTrack}>
                <View style={[styles.barFill, { width: `${progressPct}%` }]} />
              </View>
            </View>
          )}

          <ScrollView style={{ maxHeight: 410 }} showsVerticalScrollIndicator={false}>
            {initialTab === 'split' ? (
              <View style={{ gap: 12 }}>
                <Text style={styles.label}>កំណត់រយៈពេលកាត់ក្នុង ១ ភាគ (ម៉ោង : នាទី : វិនាទី)</Text>
                <View style={styles.hmsRow}>
                  <View style={styles.hmsBox}>
                    <Text style={styles.hmsLabel}>ម៉ោង</Text>
                    <TextInput value={hours} onChangeText={setHours} keyboardType="numeric" maxLength={2} style={styles.hmsInput} />
                  </View>
                  <Text style={styles.hmsColon}>:</Text>
                  <View style={styles.hmsBox}>
                    <Text style={styles.hmsLabel}>នាទី</Text>
                    <TextInput value={minutes} onChangeText={setMinutes} keyboardType="numeric" maxLength={2} style={styles.hmsInput} />
                  </View>
                  <Text style={styles.hmsColon}>:</Text>
                  <View style={styles.hmsBox}>
                    <Text style={styles.hmsLabel}>វិនាទី</Text>
                    <TextInput value={seconds} onChangeText={setSeconds} keyboardType="numeric" maxLength={2} style={styles.hmsInput} />
                  </View>
                </View>

                <View style={styles.infoBox}>
                  <Text style={styles.infoText}>
                    {target !== 'srt' ? `🎬 Video: ${splitVideo ? `${splitVideo.name} (${formatHms(splitVideo.duration_sec)})` : 'មិនទាន់មាន'}\n` : ''}
                    {target !== 'video' ? `📄 SRT: ${splitSrt ? `${splitSrt.name} (${splitSrt.duration_hms || ''})` : 'មិនទាន់មាន'}\n` : ''}
                    {estParts > 0
                      ? `📊 ប្រហែល៖ ${estParts} ភាគ • ភាគចុងក្រោយ ~${formatHms(estLastSec)}`
                      : 'សូមបញ្ចូល File និងកំណត់រយៈពេលកាត់'}
                  </Text>
                </View>

                <TextInput
                  value={outputDir}
                  onChangeText={setOutputDir}
                  placeholder="ទីតាំង Folder រក្សាទុក (ឧ. E:\Movies\1 — ទុកទទេបើរក្សាក្នុង Folder Default)"
                  placeholderTextColor={COLORS.textMuted}
                  style={styles.nameInput}
                />

                <View style={styles.pickRow}>
                  {target !== 'srt' && (
                    <TouchableOpacity style={styles.pickBtn} onPress={handlePickVideos} disabled={busy}>
                      <VideoIcon size={15} color={COLORS.cyan} />
                      <Text style={styles.pickBtnText}>ជ្រើស Video</Text>
                    </TouchableOpacity>
                  )}
                  {target !== 'video' && (
                    <TouchableOpacity style={styles.pickBtn} onPress={handlePickSrts} disabled={busy}>
                      <FileText size={15} color={COLORS.cyan} />
                      <Text style={styles.pickBtnText}>ជ្រើស SRT</Text>
                    </TouchableOpacity>
                  )}
                </View>

                <TouchableOpacity activeOpacity={0.85} onPress={handleRunSplit} disabled={busy}>
                  <LinearGradient colors={COLORS.gradientPrimary} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.runBtn}>
                    {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.runBtnText}>✂️ ចាប់ផ្តើមកាត់ជាកង់</Text>}
                  </LinearGradient>
                </TouchableOpacity>

                {splitRes && (
                  <View style={styles.resultCard}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <CheckCircle2 size={18} color={COLORS.emerald} />
                      <Text style={styles.resTitle}>កាត់បាន {splitRes.total_parts} ភាគរួចរាល់!</Text>
                    </View>
                    <Text style={styles.resSub}>⏱️ ភាគចុងក្រោយ៖ {splitRes.last_part_duration_hms}</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Folder size={14} color={COLORS.cyan} />
                      <Text style={styles.resFolder} numberOfLines={2}>Folder៖ {splitRes.output_folder}</Text>
                    </View>
                    <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                      <TouchableOpacity
                        style={[styles.zipBtn, { flex: 1 }]}
                        onPress={() => api.openOutputFolder(splitRes.output_folder)}
                      >
                        <Folder size={16} color="#FFF" />
                        <Text style={styles.zipBtnText}>បើក Folder</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.zipBtn, { flex: 1, backgroundColor: COLORS.violet }]}
                        onPress={() => handleDownloadAllSplitFiles(splitRes)}
                      >
                        <Download size={16} color="#FFF" />
                        <Text style={styles.zipBtnText}>ទាញយក Video & SRT</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}
              </View>
            ) : (
              <View style={{ gap: 12 }}>
                <View style={styles.pickRow}>
                  {target !== 'srt' && (
                    <TouchableOpacity style={styles.pickBtn} onPress={handlePickVideos} disabled={busy}>
                      <Plus size={15} color={COLORS.cyan} />
                      <Text style={styles.pickBtnText}>បន្ថែម Video ({sortedMergeVideos.length})</Text>
                    </TouchableOpacity>
                  )}
                  {target !== 'video' && (
                    <TouchableOpacity style={styles.pickBtn} onPress={handlePickSrts} disabled={busy}>
                      <Plus size={15} color={COLORS.cyan} />
                      <Text style={styles.pickBtnText}>បន្ថែម SRT ({sortedMergeSrts.length})</Text>
                    </TouchableOpacity>
                  )}
                </View>

                <View style={styles.infoBox}>
                  <Text style={styles.infoTitle}>តម្រៀបតាមលំដាប់ស្វ័យប្រវត្តិ (ភាគ, ភាគទី, Part...)៖</Text>
                  {sortedMergeVideos.length === 0 && sortedMergeSrts.length === 0 ? (
                    <Text style={styles.infoText}>មិនទាន់មាន File នៅឡើយទេ</Text>
                  ) : (
                    <>
                      {target !== 'srt' &&
                        sortedMergeVideos.map((v, i) => (
                          <Text key={v.video_id} style={styles.listItem} numberOfLines={1}>
                            {i + 1}. 🎬 {v.name} ({formatHms(v.duration_sec)})
                          </Text>
                        ))}
                      {target !== 'video' &&
                        sortedMergeSrts.map((s, i) => (
                          <Text key={s.srt_id} style={styles.listItem} numberOfLines={1}>
                            {i + 1}. 📄 {s.name} ({s.duration_hms || '00:00:00'})
                          </Text>
                        ))}
                    </>
                  )}
                </View>

                <TextInput
                  value={outputName}
                  onChangeText={setOutputName}
                  placeholder="ឈ្មោះ File ថ្មី (ឧ. Merged_Cinema)"
                  placeholderTextColor={COLORS.textMuted}
                  style={styles.nameInput}
                />

                <TextInput
                  value={outputDir}
                  onChangeText={setOutputDir}
                  placeholder="ទីតាំង Folder រក្សាទុក (ឧ. E:\Movies\1 — ទុកទទេបើរក្សាក្នុង Folder Default)"
                  placeholderTextColor={COLORS.textMuted}
                  style={styles.nameInput}
                />

                <TouchableOpacity activeOpacity={0.85} onPress={handleRunMerge} disabled={busy}>
                  <LinearGradient colors={COLORS.gradientPrimary} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.runBtn}>
                    {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.runBtnText}>🔀 ចាប់ផ្តើមផ្គុំចូលគ្នា</Text>}
                  </LinearGradient>
                </TouchableOpacity>

                {mergeRes && (
                  <View style={styles.resultCard}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <CheckCircle2 size={18} color={COLORS.emerald} />
                      <Text style={styles.resTitle}>ផ្គុំបាន {mergeRes.total_parts} ភាគរួចរាល់!</Text>
                    </View>
                    <Text style={styles.resSub}>⏱️ រយៈពេលសរុប៖ {mergeRes.total_duration_hms}</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Folder size={14} color={COLORS.cyan} />
                      <Text style={styles.resFolder} numberOfLines={2}>Folder៖ {mergeRes.output_folder}</Text>
                    </View>
                    <View style={{ flexDirection: 'row', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
                      <TouchableOpacity
                        style={[styles.zipBtn, { flex: 1 }]}
                        onPress={() => api.openOutputFolder(mergeRes.output_folder)}
                      >
                        <Folder size={16} color="#FFF" />
                        <Text style={styles.zipBtnText}>បើក Folder</Text>
                      </TouchableOpacity>
                      {mergeRes.video && (
                        <TouchableOpacity
                          style={[styles.zipBtn, { flex: 1 }]}
                          onPress={() => api.downloadVideoById(mergeRes.video!.video_id, mergeRes.video!.name)}
                        >
                          <Download size={16} color="#FFF" />
                          <Text style={styles.zipBtnText}>ទាញយក Video</Text>
                        </TouchableOpacity>
                      )}
                      {mergeRes.srt && (
                        <TouchableOpacity
                          style={[styles.zipBtn, { flex: 1, backgroundColor: COLORS.violet }]}
                          onPress={() => api.downloadSrtById(mergeRes.srt!.srt_id, mergeRes.srt!.name)}
                        >
                          <FileText size={16} color="#FFF" />
                          <Text style={styles.zipBtnText}>ទាញយក SRT</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                )}
              </View>
            )}
          </ScrollView>

          {/* Bottom Clear & Cancel Controls */}
          <View style={styles.footerRow}>
            <TouchableOpacity style={styles.clearBtn} onPress={handleClear}>
              <Trash2 size={15} color={COLORS.amber} />
              <Text style={styles.clearBtnText}>Clear ទាំងអស់</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.cancelBtn} onPress={handleCancel}>
              <X size={15} color={COLORS.danger} />
              <Text style={styles.cancelBtnText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'center',
    padding: SPACING.md,
  },
  sheet: {
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    padding: SPACING.lg,
    gap: 12,
  },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { color: COLORS.textPrimary, fontSize: 18, fontWeight: '700' },
  closeBtn: { padding: 4 },
  targetRow: { flexDirection: 'row', gap: 8 },
  targetChip: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: RADIUS.sm,
    backgroundColor: '#070B14',
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    alignItems: 'center',
  },
  targetChipActive: { borderColor: COLORS.cyan, backgroundColor: 'rgba(6,182,212,0.16)' },
  targetChipText: { color: COLORS.textPrimary, fontSize: 12, fontWeight: '700' },
  progressBox: {
    backgroundColor: '#0E172A',
    borderRadius: RADIUS.sm,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 6,
  },
  statusText: { color: COLORS.cyan, fontSize: 12, fontWeight: '600', flex: 1 },
  pctText: { color: COLORS.emerald, fontSize: 13, fontWeight: '800' },
  barTrack: {
    width: '100%',
    height: 6,
    borderRadius: 3,
    backgroundColor: 'rgba(148,163,184,0.2)',
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    backgroundColor: COLORS.cyan,
  },
  label: { color: COLORS.textSecondary, fontSize: 13, fontWeight: '600' },
  hmsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  hmsBox: { flex: 1, alignItems: 'center', gap: 4 },
  hmsLabel: { color: COLORS.textMuted, fontSize: 11 },
  hmsInput: {
    width: '100%',
    height: 46,
    backgroundColor: '#070B14',
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    color: COLORS.cyan,
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
  },
  hmsColon: { color: COLORS.textSecondary, fontSize: 20, fontWeight: '700', marginTop: 16 },
  infoBox: {
    backgroundColor: '#070B14',
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    padding: 12,
    gap: 4,
  },
  infoTitle: { color: COLORS.cyan, fontSize: 12, fontWeight: '700', marginBottom: 4 },
  infoText: { color: COLORS.textSecondary, fontSize: 12, lineHeight: 20 },
  listItem: { color: COLORS.textPrimary, fontSize: 12, lineHeight: 20 },
  pickRow: { flexDirection: 'row', gap: 8 },
  pickBtn: {
    flex: 1,
    height: 40,
    borderRadius: RADIUS.sm,
    backgroundColor: '#1E293B',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  pickBtnText: { color: COLORS.cyan, fontSize: 12, fontWeight: '700' },
  nameInput: {
    height: 44,
    backgroundColor: '#070B14',
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    color: COLORS.textPrimary,
    paddingHorizontal: 12,
    fontSize: 12,
  },
  runBtn: {
    height: 46,
    borderRadius: RADIUS.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  runBtnText: { color: '#FFF', fontSize: 14, fontWeight: '700' },
  resultCard: {
    backgroundColor: 'rgba(16,185,129,0.14)',
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.emerald,
    padding: 12,
    gap: 6,
  },
  resTitle: { color: '#FFF', fontSize: 14, fontWeight: '700' },
  resSub: { color: COLORS.textPrimary, fontSize: 13 },
  resFolder: { color: COLORS.cyan, fontSize: 12, flex: 1 },
  zipBtn: {
    height: 40,
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.emerald,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 8,
  },
  zipBtnText: { color: '#FFF', fontSize: 12, fontWeight: '700' },
  footerRow: {
    flexDirection: 'row',
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: COLORS.cardBorder,
    paddingTop: 10,
  },
  clearBtn: {
    flex: 1,
    height: 42,
    borderRadius: RADIUS.sm,
    backgroundColor: 'rgba(245,158,11,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(245,158,11,0.4)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  clearBtnText: { color: COLORS.amber, fontSize: 13, fontWeight: '700' },
  cancelBtn: {
    flex: 1,
    height: 42,
    borderRadius: RADIUS.sm,
    backgroundColor: 'rgba(239,68,68,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(239,68,68,0.4)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  cancelBtnText: { color: COLORS.danger, fontSize: 13, fontWeight: '700' },
});
