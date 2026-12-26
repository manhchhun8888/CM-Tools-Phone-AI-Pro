import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { ResizeMode, Video } from 'expo-av';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import * as MediaLibrary from 'expo-media-library';
import { LinearGradient } from 'expo-linear-gradient';
import {
  CheckCircle2,
  Download,
  FileText,
  Film,
  LogOut,
  Merge,
  Music,
  Pause,
  Play,
  Plus,
  Rocket,
  Scissors,
  Sparkles,
  Trash2,
  Upload,
  Users,
  Video as VideoIcon,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react-native';
import { CinemaLogo } from '../components/CinemaLogo';
import { SplitMergeModal } from '../components/SplitMergeModal';
import { ProcessingModal } from './ProcessingModal';
import { api } from '../api';
import { COLORS, RADIUS, SPACING } from '../theme';
import { DubbingMode, LicenseInfo, SourceMode, SrtAttachment, VideoQueueItem } from '../types';

interface Props {
  license: LicenseInfo;
  onSignOut: () => void;
}

const formatTime = (sec: number) => {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

export const DashboardScreen: React.FC<Props> = ({ license, onSignOut }) => {
  const [queue, setQueue] = useState<VideoQueueItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [keepBgm, setKeepBgm] = useState(true);
  const [bgmVolume, setBgmVolume] = useState(0.28);
  const [sourceMode, setSourceMode] = useState<SourceMode>('auto_video');
  const [srtFile, setSrtFile] = useState<SrtAttachment | null>(null);
  const [customPrompt, setCustomPrompt] = useState(
    'បកប្រែបែបភាសានិយាយធម្មជាតិក្នុងរោងភាពយន្ត ឱ្យខ្លីល្មមស៊ីនឹងរយៈពេលមាត់តួអង្គ ប្រើសព្វនាមត្រូវតាមអាយុ និងស្ថានភាពពិតក្នុងវីដេអូ ដាក់ (M)=ប្រុស (F)=ស្រី គ្រប់បន្ទាត់។',
  );
  const [waitingGeminiWeb, setWaitingGeminiWeb] = useState(false);
  const [pastedScript, setPastedScript] = useState('');
  const [previewDubbed, setPreviewDubbed] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [currentSec, setCurrentSec] = useState(0);
  const [uploadingLabel, setUploadingLabel] = useState<string | null>(null);
  const [uploadPct, setUploadPct] = useState<number>(0);
  const [preparingPrompt, setPreparingPrompt] = useState(false);
  const [srtRawText, setSrtRawText] = useState('');
  const [isDragOverSrt, setIsDragOverSrt] = useState(false);
  const [splitMergeOpen, setSplitMergeOpen] = useState(false);
  const [splitMergeTab, setSplitMergeTab] = useState<'split' | 'merge'>('split');
  const [modalJobId, setModalJobId] = useState<string | null>(null);
  const [exportToast, setExportToast] = useState<string | null>(null);

  const videoRef = useRef<Video | null>(null);
  const webVideoRef = useRef<HTMLVideoElement | null>(null);
  const webVideoInputRef = useRef<HTMLInputElement | null>(null);
  const webSrtInputRef = useRef<HTMLInputElement | null>(null);

  const selectedItem = queue.find((q) => q.video_id === selectedId) || queue[0] || null;
  const modalItem = queue.find((q) => q.job_id === modalJobId) || null;

  const [workspaceLoaded, setWorkspaceLoaded] = useState(false);
  const WORKSPACE_KEY = 'cm_active_workspace_v1';

  useEffect(() => {
    (async () => {
      try {
        let raw: string | null = null;
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
          raw = window.localStorage.getItem(WORKSPACE_KEY);
        } else if (FileSystem.documentDirectory) {
          const p = `${FileSystem.documentDirectory}${WORKSPACE_KEY}.json`;
          const info = await FileSystem.getInfoAsync(p);
          if (info.exists) raw = await FileSystem.readAsStringAsync(p);
        }
        if (raw) {
          const ws = JSON.parse(raw);
          if (Array.isArray(ws.queue) && ws.queue.length > 0) {
            setQueue(ws.queue);
          }
          if (ws.selectedId) setSelectedId(ws.selectedId);
          if (ws.srtFile) setSrtFile(ws.srtFile);
          if (typeof ws.pastedScript === 'string' && ws.pastedScript) setPastedScript(ws.pastedScript);
          if (typeof ws.keepBgm === 'boolean') setKeepBgm(ws.keepBgm);
          if (typeof ws.bgmVolume === 'number') setBgmVolume(ws.bgmVolume);
          if (ws.sourceMode === 'auto_video' || ws.sourceMode === 'srt_translate') {
            setSourceMode(ws.sourceMode);
          }
          if (ws.modalJobId) setModalJobId(ws.modalJobId);
        }
      } catch {}
      setWorkspaceLoaded(true);
    })();
  }, []);

  useEffect(() => {
    if (!workspaceLoaded) return;
    const saveWs = async () => {
      try {
        const cleanQueue = queue.map(({ localFile: _lf, ...rest }) => rest);
        const payload = JSON.stringify({
          queue: cleanQueue,
          selectedId,
          srtFile,
          pastedScript,
          keepBgm,
          bgmVolume,
          sourceMode,
          modalJobId,
        });
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
          window.localStorage.setItem(WORKSPACE_KEY, payload);
        } else if (FileSystem.documentDirectory) {
          await FileSystem.writeAsStringAsync(`${FileSystem.documentDirectory}${WORKSPACE_KEY}.json`, payload);
        }
      } catch {}
    };
    saveWs();
  }, [workspaceLoaded, queue, selectedId, srtFile, pastedScript, keepBgm, bgmVolume, sourceMode, modalJobId]);

  useEffect(() => {
    const running = queue.filter((q) => q.status === 'running' || q.status === 'queued');
    if (running.length === 0) return;

    let missCount = 0;
    const pollNow = async () => {
      for (const item of running) {
        if (!item.job_id) continue;
        try {
          const st = await api.getJobStatus(item.job_id);
          missCount = 0;
          let dubbedLocalUri = item.dubbedLocalUri;
          if (st.status === 'completed' && !dubbedLocalUri) {
            try {
              dubbedLocalUri = await api.downloadDubbedVideo(item.job_id, item.name);
              setPreviewDubbed(true);
            } catch {
              // Keep polling next tick until dubbed video file is downloaded
              continue;
            }
            if (st.srt_preview) setPastedScript(st.srt_preview);
            setTimeout(() => {
              setModalJobId((cur) => (cur === item.job_id ? null : cur));
            }, 600);
          }
          setQueue((prev) =>
            prev.map((q) =>
              q.video_id === item.video_id
                ? {
                    ...q,
                    status: st.status,
                    step_index: st.step_index,
                    progress: st.progress,
                    status_label_km: st.status === 'failed' && st.error ? `បរាជ័យ៖ ${st.error}` : st.status_label_km,
                    output_size_mb: st.metadata?.output_size_mb,
                    dubbedLocalUri,
                  }
                : q,
            ),
          );
        } catch (err) {
          const msg = (err as Error)?.message || '';
          if (msg.includes('404') || msg.includes('រកមិនឃើញ')) {
            missCount += 1;
            if (missCount >= 5) {
              setQueue((prev) =>
                prev.map((q) =>
                  q.video_id === item.video_id
                    ? {
                        ...q,
                        status: 'failed',
                        status_label_km: 'Server បាន Restart បណ្តោះអាសន្ន — សូមចុចដំណើរការម្តងទៀត',
                      }
                    : q,
                ),
              );
              setModalJobId((cur) => (cur === item.job_id ? null : cur));
            }
          }
        }
      }
    };

    const timer = setInterval(pollNow, 1000);
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') pollNow();
    });

    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [queue]);

  // Auto-detect (M)/(F) SRT script from Clipboard when returning from gemini.google.com
  useEffect(() => {
    if (!waitingGeminiWeb || !selectedItem) return;

    const tryAutoImportClipboard = async () => {
      if (Platform.OS === 'web' && typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      try {
        let clip = '';
        if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
          clip = (await navigator.clipboard.readText()).trim();
        } else {
          clip = (await Clipboard.getStringAsync()).trim();
        }
        const isOurOwnPrompt =
          clip.includes('STRICT CINEMA DUBBING RULES:') ||
          clip.includes('DETECTED SPEECH WINDOWS:') ||
          clip.includes('You are a professional Hollywood-to-Khmer');
        const isValidSrt = clip.includes('-->') && /\d{2}:\d{2}:\d{2}/.test(clip);
        if (isValidSrt && !isOurOwnPrompt) {
          setWaitingGeminiWeb(false);
          setPastedScript(clip);
          await handleStartDubbing(selectedItem, clip);
        }
      } catch {
        // Browser may require clicking inside the page if clipboard-read permission was denied
      }
    };

    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') tryAutoImportClipboard();
    });
    const poll = setInterval(tryAutoImportClipboard, 700);

    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.addEventListener('focus', tryAutoImportClipboard);
      document.addEventListener('visibilitychange', tryAutoImportClipboard);
    }
    return () => {
      sub.remove();
      clearInterval(poll);
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.removeEventListener('focus', tryAutoImportClipboard);
        document.removeEventListener('visibilitychange', tryAutoImportClipboard);
      }
    };
  }, [waitingGeminiWeb, selectedItem]);

  const uploadWebVideoFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    for (let i = 0; i < list.length; i++) {
      const file = list[i];
      const localUrl = URL.createObjectURL(file);
      try {
        setUploadPct(0);
        setUploadingLabel(`កំពុង Upload "${file.name}" (0%)...`);
        const uploaded = await api.uploadVideo(localUrl, file.name, file, (pct) => {
          setUploadPct(pct);
          setUploadingLabel(`កំពុង Upload "${file.name}" (${pct}%)...`);
        });
        setQueue((prev) => [...prev, { ...uploaded, localFile: file }]);
        setSelectedId((cur) => cur || uploaded.video_id);
      } catch (e) {
        Alert.alert('Upload បរាជ័យ', (e as Error).message);
      } finally {
        setUploadingLabel(null);
        setUploadPct(0);
      }
    }
  };

  const uploadWebSrtFile = async (file: File) => {
    const localUrl = URL.createObjectURL(file);
    try {
      setUploadingLabel(`កំពុងបញ្ចូល SRT "${file.name}"...`);
      try {
        setSrtRawText(await file.text());
      } catch {}
      const uploaded = await api.uploadSrt(localUrl, file.name, file);
      setSrtFile(uploaded);
    } catch (e) {
      Alert.alert('Upload SRT បរាជ័យ', (e as Error).message);
    } finally {
      setUploadingLabel(null);
    }
  };

  const handlePickVideos = async () => {
    if (Platform.OS === 'web') {
      webVideoInputRef.current?.click();
      return;
    }
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('ត្រូវការសិទ្ធិ', 'សូមអនុញ្ញាតឱ្យកម្មវិធីចូលប្រើ Gallery ដើម្បីជ្រើសរើសវីដេអូ');
      return;
    }
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['videos'],
      allowsMultipleSelection: true,
      quality: 1,
    });
    if (res.canceled) return;

    for (let i = 0; i < res.assets.length; i++) {
      const asset = res.assets[i];
      const fname = asset.fileName || `វីដេអូ ${String(queue.length + i + 1).padStart(2, '0')}.mp4`;
      try {
        setUploadPct(0);
        setUploadingLabel(`កំពុង Upload "${fname}" (0%)...`);
        const uploaded = await api.uploadVideo(asset.uri, fname, undefined, (pct) => {
          setUploadPct(pct);
          setUploadingLabel(`កំពុង Upload "${fname}" (${pct}%)...`);
        });
        setQueue((prev) => [...prev, uploaded]);
        setSelectedId((cur) => cur || uploaded.video_id);
      } catch (e) {
        Alert.alert('Upload បរាជ័យ', (e as Error).message);
      } finally {
        setUploadingLabel(null);
        setUploadPct(0);
      }
    }
  };

  const handlePickSrt = async () => {
    if (Platform.OS === 'web') {
      webSrtInputRef.current?.click();
      return;
    }
    const res = await DocumentPicker.getDocumentAsync({
      type: ['*/*'],
      copyToCacheDirectory: true,
    });
    if (res.canceled || !res.assets?.length) return;
    const file = res.assets[0];
    try {
      setUploadingLabel(`កំពុងបញ្ចូល SRT "${file.name}"...`);
      const uploaded = await api.uploadSrt(file.uri, file.name || 'subtitle.srt');
      setSrtFile(uploaded);
    } catch (e) {
      Alert.alert('Upload SRT បរាជ័យ', (e as Error).message);
    } finally {
      setUploadingLabel(null);
    }
  };

  const handleSplitSelected = () => {
    setSplitMergeTab('split');
    setSplitMergeOpen(true);
  };

  const handleMergeAll = () => {
    setSplitMergeTab('merge');
    setSplitMergeOpen(true);
  };

  const buildInstantGeminiPrompt = (item: VideoQueueItem) => {
    const speakerRule =
      item.mode === 'narrator'
        ? 'Prefix EVERY line with (N) for single cinema narrator.'
        : 'Detect speaker gender from the video/audio and prefix EVERY line with (M) for Male or (F) for Female.';
    const baseRules =
      `You are a professional Hollywood-to-Khmer cinema dubbing director.\n` +
      `STRICT CINEMA DUBBING RULES:\n` +
      `1. Output ONLY valid SRT blocks (index, timestamp, text). No markdown fences, no commentary.\n` +
      `2. ${speakerRule}\n` +
      `3. Match exact start/end timestamps; keep silent gaps completely silent.\n` +
      `4. ${customPrompt}\n`;

    if (sourceMode === 'srt_translate' && srtRawText.trim()) {
      return `${baseRules}\nTRANSLATE THIS SRT INTO NATURAL SPOKEN KHMER:\n\n${srtRawText.trim()}`;
    }
    return `${baseRules}\nWatch & listen to the attached video (${item.name}), transcribe the dialogue, and translate into natural spoken cinema Khmer.`;
  };

  const confirmRestartIfCompleted = async (item: VideoQueueItem): Promise<boolean> => {
    if (item.status !== 'completed') return true;
    const msg = `វីដេអូ "${item.name}" ត្រូវបានបញ្ចូលសម្លេងខ្មែរជោគជ័យរួចហើយ!\n\nតើអ្នកចង់ចាប់ផ្តើមបញ្ចូលសម្លេងម្តងទៀតទេ?`;
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      return window.confirm(msg);
    }
    return new Promise((resolve) => {
      Alert.alert('បានបញ្ចូលសម្លេងរួចរាល់', msg, [
        { text: 'បោះបង់', style: 'cancel', onPress: () => resolve(false) },
        { text: 'ចាប់ផ្តើមម្តងទៀត', onPress: () => resolve(true) },
      ]);
    });
  };

  const handleOpenGeminiWeb = async () => {
    if (!selectedItem) {
      Alert.alert('ត្រូវការវីដេអូ', 'សូមបញ្ចូលវីដេអូជាមុនសិន');
      return;
    }
    if (selectedItem.status === 'running' && selectedItem.job_id) {
      setModalJobId(selectedItem.job_id);
      return;
    }
    if (pastedScript.trim()) {
      const ok = await confirmRestartIfCompleted(selectedItem);
      if (!ok) return;
      setWaitingGeminiWeb(false);
      await handleStartDubbing(selectedItem, pastedScript.trim());
      return;
    }
    if (sourceMode === 'srt_translate' && !srtFile) {
      Alert.alert('ត្រូវការ File SRT', 'សូមជ្រើសរើស File .SRT ជាមុនសិន');
      return;
    }

    const prompt = buildInstantGeminiPrompt(selectedItem);
    setWaitingGeminiWeb(true);

    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      try {
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(prompt).catch(() => {});
        }
      } catch {}
      window.open('https://gemini.google.com/app', '_blank');
    } else {
      await Clipboard.setStringAsync(prompt);
      await Linking.openURL('https://gemini.google.com/app');
    }
  };

  const handleStartDubbing = async (item: VideoQueueItem, overrideScript = '') => {
    const scriptToUse = overrideScript || pastedScript;
    if (sourceMode === 'srt_translate' && !srtFile && !scriptToUse.trim()) {
      const msg = 'សូមទម្លាក់ ឬជ្រើសរើស File .SRT ជាមុនសិន';
      if (Platform.OS === 'web' && typeof window !== 'undefined') window.alert(msg);
      else Alert.alert('ត្រូវការ File SRT', msg);
      return;
    }
    let activeItem = item;
    try {
      let jobId: string;
      try {
        jobId = await api.startDubbing(
          activeItem.video_id,
          activeItem.mode,
          keepBgm,
          bgmVolume,
          sourceMode,
          srtFile?.srt_id,
          customPrompt,
          scriptToUse,
        );
      } catch (firstErr) {
        const emsg = (firstErr as Error).message || '';
        if ((emsg.includes('404') || emsg.includes('រកមិនឃើញ')) && activeItem.localFile) {
          const f = activeItem.localFile as File;
          const localUrl = activeItem.localUri || URL.createObjectURL(f);
          setUploadingLabel(`កំពុងភ្ជាប់វីដេអូ "${activeItem.name}" ឡើងវិញ...`);
          const reuploaded = await api.uploadVideo(localUrl, f.name, f, (pct) => {
            setUploadingLabel(`កំពុងភ្ជាប់វីដេអូ "${activeItem.name}" (${pct}%)...`);
          });
          setUploadingLabel(null);
          activeItem = { ...reuploaded, localFile: f, mode: activeItem.mode };
          setQueue((prev) => prev.map((q) => (q.video_id === item.video_id ? activeItem : q)));
          setSelectedId((cur) => (cur === item.video_id ? activeItem.video_id : cur));
          jobId = await api.startDubbing(
            activeItem.video_id,
            activeItem.mode,
            keepBgm,
            bgmVolume,
            sourceMode,
            srtFile?.srt_id,
            customPrompt,
            scriptToUse,
          );
        } else {
          throw firstErr;
        }
      }
      setQueue((prev) =>
        prev.map((q) =>
          q.video_id === activeItem.video_id
            ? {
                ...q,
                job_id: jobId,
                status: 'running',
                step_index: 1,
                progress: 5,
                status_label_km: 'កំពុងចាប់ផ្តើមដំណើរការ...',
                dubbedLocalUri: undefined,
              }
            : q,
        ),
      );
      setModalJobId(jobId);
    } catch (e) {
      setUploadingLabel(null);
      const errMsg = (e as Error).message || 'មិនអាចចាប់ផ្តើមបានទេ';
      if (Platform.OS === 'web' && typeof window !== 'undefined') window.alert(errMsg);
      else Alert.alert('មិនអាចចាប់ផ្តើមបានទេ', errMsg);
    }
  };

  const handleSaveToGallery = async (item: VideoQueueItem) => {
    if (!item.dubbedLocalUri) return;
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const a = document.createElement('a');
      a.href = item.dubbedLocalUri;
      a.download = `${item.name.replace(/\.[^.]+$/, '')}_Khmer_Cinema.mp4`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setExportToast(
        `បានទាញចេញវីដេអូ ${item.width}×${item.height} HD (${item.output_size_mb || item.size_mb}MB ដូចដើម 100%) រួចរាល់!`,
      );
      return;
    }
    const perm = await MediaLibrary.requestPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('ត្រូវការសិទ្ធិ', 'សូមអនុញ្ញាតសិទ្ធិរក្សាទុកវីដេអូទៅ Gallery');
      return;
    }
    await MediaLibrary.saveToLibraryAsync(item.dubbedLocalUri);
    setExportToast(
      `បានទាញចេញវីដេអូ ${item.width}×${item.height} HD (${item.output_size_mb || item.size_mb}MB ដូចដើម 100%) ទៅ Gallery`,
    );
  };

  const handleDownloadSrt = async (item: VideoQueueItem) => {
    if (!item.job_id) return;
    try {
      const srtText = await api.downloadDubbedSrt(item.job_id);
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const blob = new Blob([srtText], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${item.name.replace(/\.[^.]+$/, '')}_Khmer_MF.srt`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } else {
        await Clipboard.setStringAsync(srtText);
        Alert.alert('SRT (M)/(F)', 'បានចម្លង File SRT (M)/(F) ចូល Clipboard រួចរាល់!');
      }
    } catch (e) {
      Alert.alert('SRT', (e as Error).message);
    }
  };

  const togglePlay = () => {
    if (Platform.OS === 'web' && webVideoRef.current) {
      if (webVideoRef.current.paused) {
        webVideoRef.current.play();
        setIsPlaying(true);
      } else {
        webVideoRef.current.pause();
        setIsPlaying(false);
      }
    } else {
      setIsPlaying((p) => !p);
    }
  };

  const toggleMute = () => {
    if (Platform.OS === 'web' && webVideoRef.current) {
      webVideoRef.current.muted = !webVideoRef.current.muted;
      setIsMuted(webVideoRef.current.muted);
    } else {
      setIsMuted((m) => !m);
    }
  };

  const setItemMode = (videoId: string, mode: DubbingMode) => {
    setQueue((prev) => prev.map((q) => (q.video_id === videoId ? { ...q, mode } : q)));
  };

  const handleClearAll = async () => {
    const activeJobs = queue.filter((q) => (q.status === 'running' || q.status === 'queued') && q.job_id);
    for (const q of activeJobs) {
      if (q.job_id) api.cancelJob(q.job_id).catch(() => {});
    }
    setModalJobId(null);
    setUploadingLabel(null);
    setUploadPct(0);
    setQueue([]);
    setSelectedId(null);
    setSrtFile(null);
    setPastedScript('');
    setWaitingGeminiWeb(false);
    setExportToast(null);
    setIsPlaying(false);
    setCurrentSec(0);
    try {
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.localStorage.removeItem(WORKSPACE_KEY);
      } else if (FileSystem.documentDirectory) {
        await FileSystem.deleteAsync(`${FileSystem.documentDirectory}${WORKSPACE_KEY}.json`, { idempotent: true });
      }
    } catch {}
  };

  const activeSourceUri =
    selectedItem && selectedItem.status === 'completed' && previewDubbed && selectedItem.dubbedLocalUri
      ? selectedItem.dubbedLocalUri
      : selectedItem?.localUri || (selectedItem ? api.getOriginalVideoUrl(selectedItem.video_id) : undefined);

  return (
    <View style={styles.container}>
      {/* Hidden Web Native File Inputs */}
      {Platform.OS === 'web' && (
        <>
          <input
            ref={webVideoInputRef as unknown as React.RefObject<HTMLInputElement>}
            type="file"
            accept="video/*,.mp4,.mov,.mkv,.webm,.avi"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files?.length) uploadWebVideoFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={webSrtInputRef as unknown as React.RefObject<HTMLInputElement>}
            type="file"
            accept=".srt,.txt,text/plain"
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files?.[0]) uploadWebSrtFile(e.target.files[0]);
              e.target.value = '';
            }}
          />
        </>
      )}

      {/* Top Cinema Header */}
      <View style={styles.topBar}>
        <CinemaLogo size={42} />
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={styles.brandTitle}>CM Tools AI Pro</Text>
            {queue.length > 0 && (
              <View style={styles.countBadge}>
                <Text style={styles.countBadgeText}>{queue.length}</Text>
              </View>
            )}
          </View>
          <Text style={styles.keySub}>
            Key: {license.remaining_label || (license.lifetime ? 'ប្រើបានរៀងរហូត (Lifetime)' : `នៅសល់ ${license.remaining_days} ថ្ងៃ (${license.expires_at})`)}
          </Text>
        </View>
        {(queue.length > 0 || Boolean(srtFile) || pastedScript.length > 0) && (
          <TouchableOpacity onPress={handleClearAll} style={styles.iconBtn}>
            <Trash2 size={20} color={COLORS.textSecondary} />
          </TouchableOpacity>
        )}
      </View>

      {/* Live Upload / Processing Banner */}
      {uploadingLabel && (
        <View style={[styles.loadingBanner, { flexDirection: 'column', alignItems: 'stretch', gap: 6 }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <ActivityIndicator size="small" color={COLORS.cyan} />
            <Text style={[styles.loadingBannerText, { flex: 1 }]}>{uploadingLabel}</Text>
            {uploadPct > 0 && (
              <Text style={{ color: COLORS.cyan, fontSize: 13, fontWeight: '800' }}>{uploadPct}%</Text>
            )}
          </View>
          {uploadPct > 0 && (
            <View style={{ height: 5, borderRadius: 4, backgroundColor: 'rgba(148,163,184,0.2)', overflow: 'hidden' }}>
              <View style={{ width: `${uploadPct}%`, height: '100%', backgroundColor: COLORS.cyan }} />
            </View>
          )}
        </View>
      )}

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {/* Cinema Video Preview Player */}
        {selectedItem && activeSourceUri && (
          <View style={styles.playerCard}>
            <View style={styles.playerRow}>
              {Platform.OS === 'web' ? (
                <video
                  key={activeSourceUri}
                  ref={webVideoRef}
                  src={activeSourceUri}
                  preload="auto"
                  controls
                  playsInline
                  onError={(e) => {
                    const fallback = api.getOriginalVideoUrl(selectedItem.video_id);
                    if (e.currentTarget.src !== fallback) {
                      e.currentTarget.src = fallback;
                    }
                  }}
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onTimeUpdate={(e) => setCurrentSec(e.currentTarget.currentTime)}
                  style={{
                    width: 170,
                    height: 210,
                    borderRadius: 12,
                    backgroundColor: '#000',
                    objectFit: 'contain',
                  }}
                />
              ) : (
                <Video
                  key={activeSourceUri}
                  ref={videoRef}
                  source={{ uri: activeSourceUri }}
                  style={styles.videoBox}
                  resizeMode={ResizeMode.CONTAIN}
                  useNativeControls
                  isMuted={isMuted}
                  shouldPlay={isPlaying}
                  isLooping
                  onPlaybackStatusUpdate={(st) => {
                    if (st.isLoaded) {
                      setCurrentSec((st.positionMillis || 0) / 1000);
                      setIsPlaying(st.isPlaying);
                    }
                  }}
                />
              )}

              <View style={styles.playerControls}>
                <Text style={styles.playerTitle} numberOfLines={2}>
                  {selectedItem.name}
                </Text>
                <Text style={styles.playerTime}>
                  {formatTime(currentSec)} / {formatTime(selectedItem.duration_sec)} • {selectedItem.width}×{selectedItem.height}
                </Text>

                <View style={styles.playerBtnRow}>
                  <TouchableOpacity style={styles.roundBtn} onPress={togglePlay}>
                    {isPlaying ? <Pause size={18} color="#FFF" /> : <Play size={18} color="#FFF" />}
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.roundBtn} onPress={toggleMute}>
                    {isMuted ? <VolumeX size={18} color="#FFF" /> : <Volume2 size={18} color="#FFF" />}
                  </TouchableOpacity>
                  <View style={styles.boostBadge}>
                    <Text style={styles.boostBadgeText}>🔊 150%</Text>
                  </View>

                  {selectedItem.status === 'completed' && (
                    <View style={styles.abSwitch}>
                      <TouchableOpacity
                        style={[styles.abBtn, !previewDubbed && styles.abBtnActive]}
                        onPress={() => setPreviewDubbed(false)}
                      >
                        <Text style={styles.abText}>ដើម</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.abBtn, previewDubbed && styles.abBtnActive]}
                        onPress={() => setPreviewDubbed(true)}
                      >
                        <Text style={styles.abText}>Dubbed</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              </View>
            </View>
          </View>
        )}

        {/* Action Row: + បញ្ចូលវីដេអូ | កាត់ជាកង់ | ផ្តុំចូលគ្នា */}
        <View style={styles.actionRow}>
          <TouchableOpacity activeOpacity={0.85} onPress={handlePickVideos} style={{ flex: 1.4 }}>
            <LinearGradient colors={COLORS.gradientPrimary} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.primaryAction}>
              <Plus size={18} color="#FFF" />
              <Text style={styles.primaryActionText}>បញ្ចូលវីដេអូ</Text>
            </LinearGradient>
          </TouchableOpacity>
          <TouchableOpacity style={styles.secondaryAction} onPress={handleSplitSelected}>
            <Scissors size={16} color={COLORS.cyan} />
            <Text style={styles.secondaryActionText}>កាត់ជាកង់</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.secondaryAction} onPress={handleMergeAll}>
            <Merge size={16} color={COLORS.textSecondary} />
            <Text style={styles.secondaryActionText}>ផ្តុំចូលគ្នា</Text>
          </TouchableOpacity>
        </View>

        {/* Cinema Audio Mixing Settings */}
        <View style={styles.audioCard}>
          <View style={styles.audioTop}>
            <Music size={18} color={COLORS.emerald} />
            <Text style={styles.audioTitle}>ទុកភ្លេងដើម (ដកសម្លេងតួ)</Text>
            <View style={styles.readyBadge}>
              <Text style={styles.readyText}>រួចរាល់</Text>
            </View>
            <Switch
              value={keepBgm}
              onValueChange={setKeepBgm}
              trackColor={{ false: '#334155', true: COLORS.emerald }}
              thumbColor="#FFF"
            />
          </View>

          <View style={styles.sliderRow}>
            <Text style={styles.sliderLabel}>កម្រិតភ្លេងដើម</Text>
            <View style={styles.volPresets}>
              {[0.08, 0.18, 0.28, 0.45].map((v) => (
                <TouchableOpacity
                  key={v}
                  onPress={() => setBgmVolume(v)}
                  style={[styles.volChip, Math.abs(bgmVolume - v) < 0.02 && styles.volChipActive]}
                >
                  <Text style={styles.volChipText}>{Math.round(v * 100)}%</Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={styles.volValue}>{Math.round(bgmVolume * 100)}%</Text>
          </View>
        </View>

        {/* 2-Option Gemini Workflow + Auto (M)/(F) + SRT Drag & Drop + Translation Prompt */}
        <View style={styles.audioCard}>
          <View style={styles.audioTop}>
            <Sparkles size={18} color={COLORS.cyan} />
            <Text style={styles.audioTitle}>ជម្រើស Gemini AI & ចាប់សម្លេង (M)/(F)</Text>
            <View style={[styles.readyBadge, { backgroundColor: 'rgba(124,58,237,0.28)' }]}>
              <Text style={[styles.readyText, { color: '#DDD6FE' }]}>Auto (M)/(F)</Text>
            </View>
          </View>

          <View style={styles.sourceSwitchRow}>
            <TouchableOpacity
              style={[styles.sourceBtn, sourceMode === 'auto_video' && styles.sourceBtnActive]}
              onPress={() => setSourceMode('auto_video')}
            >
              <VideoIcon size={16} color="#FFF" />
              <Text style={styles.sourceBtnText}>១. Auto Transcript ពី Video</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.sourceBtn, sourceMode === 'srt_translate' && styles.sourceBtnActive]}
              onPress={() => setSourceMode('srt_translate')}
            >
              <FileText size={16} color="#FFF" />
              <Text style={styles.sourceBtnText}>២. បកប្រែ File SRT</Text>
            </TouchableOpacity>
          </View>

          {sourceMode === 'srt_translate' && (
            <View
              {...(Platform.OS === 'web'
                ? {
                    onDragOver: (e: React.DragEvent) => {
                      e.preventDefault();
                      setIsDragOverSrt(true);
                    },
                    onDragLeave: () => setIsDragOverSrt(false),
                    onDrop: (e: React.DragEvent) => {
                      e.preventDefault();
                      setIsDragOverSrt(false);
                      const f = e.dataTransfer?.files?.[0];
                      if (f) uploadWebSrtFile(f);
                    },
                  }
                : {})}
            >
              <TouchableOpacity
                style={[styles.srtDropZone, isDragOverSrt && { backgroundColor: 'rgba(6,182,212,0.22)' }]}
                onPress={handlePickSrt}
              >
                <Upload size={20} color={COLORS.cyan} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.srtDropTitle}>
                    {srtFile ? `📄 បានភ្ជាប់៖ ${srtFile.name}` : 'ទម្លាក់ File .SRT ទីនេះ ឬចុចដើម្បីជ្រើសរើស'}
                  </Text>
                  <Text style={styles.srtDropSub}>
                    ស្គាល់ File .SRT ទាំងអស់ • Gemini មើល Video ពិត + បកប្រែខ្មែរ & ដាក់ (M)/(F) ស្វ័យប្រវត្តិ
                  </Text>
                </View>
              </TouchableOpacity>
            </View>
          )}

          <TouchableOpacity activeOpacity={0.85} onPress={handleOpenGeminiWeb} disabled={preparingPrompt}>
            <LinearGradient
              colors={pastedScript.trim() ? COLORS.gradientEmerald : COLORS.gradientPrimary}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 0 }}
              style={styles.geminiWebBtn}
            >
              {preparingPrompt ? (
                <ActivityIndicator color="#FFF" />
              ) : (
                <>
                  {pastedScript.trim() ? <Rocket size={17} color="#FFF" /> : <Sparkles size={17} color="#FFF" />}
                  <Text style={styles.geminiWebBtnText}>
                    {pastedScript.trim()
                      ? 'ចាប់ផ្តើមបញ្ចូលសម្លេងខ្មែរ (តាម Script)'
                      : waitingGeminiWeb
                        ? 'កំពុងរង់ចាំ Script ពី Gemini — ចុចម្តងទៀតដើម្បីបើក Gemini'
                        : 'ចម្លង Prompt & បើក Gemini Web'}
                  </Text>
                </>
              )}
            </LinearGradient>
          </TouchableOpacity>

          {waitingGeminiWeb && Platform.OS === 'web' && (
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => {
                if (typeof window !== 'undefined') window.open('https://gemini.google.com/app', '_blank');
              }}
              style={{
                alignSelf: 'center',
                paddingVertical: 6,
                paddingHorizontal: 14,
                borderRadius: 8,
                backgroundColor: '#13203A',
                borderWidth: 1,
                borderColor: COLORS.cyan,
              }}
            >
              <Text style={{ color: COLORS.cyan, fontSize: 12, fontWeight: '600' }}>
                បើមិនទាន់លោតផ្ទាំង Gemini? ចុចបើក Gemini Web ទីនេះ ↗
              </Text>
            </TouchableOpacity>
          )}

          <TextInput
            value={pastedScript}
            onChangeText={(txt) => {
              setPastedScript(txt);
              if (waitingGeminiWeb && txt.includes('-->') && selectedItem) {
                setWaitingGeminiWeb(false);
              }
            }}
            multiline
            scrollEnabled
            placeholder="Script SRT (M)/(F) ពី Gemini (បើ Copy ហើយត្រឡប់មក App វានឹង Auto ដំណើរការ ឬ Paste នៅទីនេះ)..."
            placeholderTextColor={COLORS.textMuted}
            style={[styles.promptInput, { height: 84, maxHeight: 84 }]}
          />
        </View>

        {/* Empty State OR Video Queue Cards */}
        {queue.length === 0 ? (
          <View style={styles.emptyCard}>
            <View style={styles.emptyIcon}>
              <Film size={30} color={COLORS.cyan} />
            </View>
            <Text style={styles.emptyTitle}>មិនទាន់មានវីដេអូនៅឡើយទេ</Text>
            <Text style={styles.emptyDesc}>
              ចុច «+ បញ្ចូលវីដេអូ» ដើម្បីជ្រើសរើសវីដេអូភាគច្រើនក្នុងពេលតែមួយ ហើយបញ្ចូលសម្លេងខ្មែរយ៉ាងរលូន
            </Text>
            <TouchableOpacity activeOpacity={0.85} onPress={handlePickVideos}>
              <LinearGradient colors={COLORS.gradientPrimary} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.emptyBtn}>
                <Plus size={18} color="#FFF" />
                <Text style={styles.primaryActionText}>បញ្ចូលវីដេអូ</Text>
              </LinearGradient>
            </TouchableOpacity>
          </View>
        ) : (
          queue.map((item) => (
            <TouchableOpacity
              key={item.video_id}
              activeOpacity={0.9}
              onPress={() => setSelectedId(item.video_id)}
              style={[styles.queueCard, selectedItem?.video_id === item.video_id && styles.queueCardActive]}
            >
              <View style={styles.queueTop}>
                {Platform.OS === 'web' && (item.localUri || item.video_id) ? (
                  <video
                    src={item.localUri || api.getOriginalVideoUrl(item.video_id)}
                    muted
                    playsInline
                    preload="metadata"
                    onLoadedMetadata={(e) => {
                      if (e.currentTarget.duration > 2 && e.currentTarget.currentTime < 0.2) {
                        e.currentTarget.currentTime = 1.5;
                      }
                    }}
                    style={{
                      width: 56,
                      height: 72,
                      borderRadius: 10,
                      backgroundColor: '#000',
                      objectFit: 'cover',
                    }}
                  />
                ) : (
                  <View style={styles.thumbPlaceholder}>
                    <Film size={24} color={COLORS.cyan} />
                  </View>
                )}
                <View style={{ flex: 1 }}>
                  <Text style={styles.queueTitle} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={styles.queueMeta}>
                    {formatTime(item.duration_sec)} • {item.width}×{item.height}
                    {item.status === 'running' ? ' • កំពុងដំណើរការ...' : ''}
                  </Text>
                </View>
                <View style={styles.pctBadge}>
                  <Text style={styles.pctBadgeText}>{item.progress}%</Text>
                </View>

                {item.status === 'completed' ? (
                  <View style={{ flexDirection: 'row', gap: 6 }}>
                    <TouchableOpacity style={[styles.downloadBtn, { backgroundColor: COLORS.violet }]} onPress={() => handleDownloadSrt(item)}>
                      <FileText size={16} color="#FFF" />
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.downloadBtn} onPress={() => handleSaveToGallery(item)}>
                      <Download size={18} color="#FFF" />
                    </TouchableOpacity>
                  </View>
                ) : (
                  <TouchableOpacity
                    style={[styles.playStartBtn, !pastedScript.trim() && item.status !== 'running' && { opacity: 0.45 }]}
                    onPress={() => {
                      if (item.status === 'running' && item.job_id) {
                        setModalJobId(item.job_id);
                        return;
                      }
                      if (!pastedScript.trim()) {
                        Alert.alert(
                          'ត្រូវការ Script ពី Gemini ជាមុន',
                          'សូមចុចប៊ូតុង "ចម្លង Prompt & បើក Gemini Web" ខាងលើដើម្បីយក Script (M)/(F) មកដាក់ជាមុនសិន។',
                        );
                        return;
                      }
                      handleStartDubbing(item);
                    }}
                  >
                    <Play size={16} color="#FFF" />
                  </TouchableOpacity>
                )}

                <TouchableOpacity onPress={() => setQueue((prev) => prev.filter((q) => q.video_id !== item.video_id))}>
                  <X size={20} color={COLORS.textMuted} />
                </TouchableOpacity>
              </View>

              <View style={styles.pillRow}>
                <TouchableOpacity
                  style={[styles.pill, { backgroundColor: item.mode === 'dialogue' ? COLORS.violet : '#2E1065' }]}
                  onPress={() => setItemMode(item.video_id, 'dialogue')}
                >
                  <Users size={13} color="#FFF" />
                  <Text style={styles.pillText}>សម្លេង ប្រុស/ស្រី (M)/(F)</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.pill,
                    {
                      backgroundColor: item.mode === 'narrator' ? '#D97706' : '#78350F',
                      borderWidth: 1,
                      borderColor: item.mode === 'narrator' ? '#FBBF24' : '#B45309',
                    },
                  ]}
                  onPress={() => setItemMode(item.video_id, 'narrator')}
                >
                  <Sparkles size={13} color="#FFF" />
                  <Text style={styles.pillText}>សម្លេង សម្រាយ</Text>
                </TouchableOpacity>
                <View style={[styles.pill, { backgroundColor: '#059669' }]}>
                  <Text style={styles.pillText}>{item.status === 'completed' ? 'រួចរាល់ 100%' : `${item.progress}%`}</Text>
                </View>
              </View>
            </TouchableOpacity>
          ))
        )}

        {/* Export Toast */}
        {exportToast && (
          <View style={styles.toast}>
            <CheckCircle2 size={20} color={COLORS.emerald} />
            <Text style={styles.toastText}>{exportToast}</Text>
          </View>
        )}
      </ScrollView>

      <ProcessingModal
        visible={Boolean(modalJobId && modalItem)}
        item={modalItem}
        onClose={() => setModalJobId(null)}
        onCancel={async () => {
          const targetId = modalJobId;
          setModalJobId(null);
          if (targetId) {
            setQueue((prev) =>
              prev.map((q) =>
                q.job_id === targetId
                  ? {
                      ...q,
                      status: 'cancelled',
                      progress: 0,
                      status_label_km: 'បានបោះបង់ដំណើរការ',
                    }
                  : q,
              ),
            );
            try {
              await api.cancelJob(targetId);
            } catch {}
          }
        }}
      />

      <SplitMergeModal
        visible={splitMergeOpen}
        initialTab={splitMergeTab}
        onClose={() => setSplitMergeOpen(false)}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg, paddingTop: 28 },
  topBar: {
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
    paddingBottom: 12,
    gap: 12,
  },
  brandTitle: { color: COLORS.textPrimary, fontSize: 19, fontWeight: '700' },
  countBadge: {
    backgroundColor: COLORS.violet,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  countBadgeText: { color: '#FFF', fontSize: 12, fontWeight: '700' },
  keySub: { color: COLORS.textSecondary, fontSize: 12 },
  iconBtn: { padding: 8 },
  loadingBanner: {
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#1E293B',
    borderRadius: RADIUS.sm,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 8,
  },
  loadingBannerText: { color: COLORS.cyan, fontSize: 13, fontWeight: '600' },
  scrollContent: {
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    padding: SPACING.md,
    gap: 14,
    paddingBottom: 48,
  },
  playerCard: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    padding: 14,
  },
  playerRow: { flexDirection: 'row', gap: 14, alignItems: 'center' },
  videoBox: { width: 120, height: 170, borderRadius: RADIUS.md, backgroundColor: '#000' },
  playerControls: { flex: 1, gap: 8 },
  playerTitle: { color: COLORS.textPrimary, fontSize: 16, fontWeight: '700' },
  playerTime: { color: COLORS.cyan, fontSize: 13, fontWeight: '600' },
  playerBtnRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  roundBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#1E293B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  boostBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: RADIUS.full,
    backgroundColor: 'rgba(6, 182, 212, 0.18)',
    borderWidth: 1,
    borderColor: 'rgba(6, 182, 212, 0.45)',
  },
  boostBadgeText: {
    color: COLORS.cyan,
    fontSize: 12,
    fontWeight: '700',
  },
  abSwitch: {
    flexDirection: 'row',
    backgroundColor: '#070B14',
    borderRadius: RADIUS.full,
    padding: 3,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
  },
  abBtn: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: RADIUS.full },
  abBtnActive: { backgroundColor: COLORS.emerald },
  abText: { color: '#FFF', fontSize: 12, fontWeight: '700' },
  quickRunBtn: {
    height: 40,
    borderRadius: RADIUS.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 14,
  },
  quickRunText: { color: '#FFF', fontSize: 13, fontWeight: '700' },
  actionRow: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  primaryAction: {
    height: 48,
    borderRadius: RADIUS.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  primaryActionText: { color: '#FFF', fontWeight: '700', fontSize: 14 },
  secondaryAction: {
    flex: 1,
    height: 48,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  secondaryActionText: { color: COLORS.textSecondary, fontSize: 13, fontWeight: '600' },
  audioCard: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    padding: SPACING.md,
    gap: 12,
  },
  audioTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  audioTitle: { flex: 1, color: COLORS.textPrimary, fontSize: 15, fontWeight: '700' },
  readyBadge: {
    backgroundColor: 'rgba(16,185,129,0.2)',
    borderRadius: RADIUS.full,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  readyText: { color: COLORS.emerald, fontSize: 12, fontWeight: '700' },
  sliderRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sliderLabel: { color: COLORS.textSecondary, fontSize: 13 },
  volPresets: { flex: 1, flexDirection: 'row', gap: 8, justifyContent: 'center' },
  volChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#1E293B',
  },
  volChipActive: { backgroundColor: COLORS.emerald },
  volChipText: { color: '#FFF', fontSize: 12, fontWeight: '700' },
  volValue: { color: COLORS.cyan, fontSize: 14, fontWeight: '700' },
  sourceSwitchRow: { flexDirection: 'row', gap: 10 },
  sourceBtn: {
    flex: 1,
    minHeight: 46,
    borderRadius: RADIUS.sm,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 10,
  },
  sourceBtnActive: {
    backgroundColor: COLORS.violet,
    borderColor: COLORS.cyan,
  },
  sourceBtnText: { color: '#FFF', fontSize: 13, fontWeight: '700' },
  srtDropZone: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: RADIUS.md,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: COLORS.cyan,
    backgroundColor: 'rgba(6,182,212,0.1)',
  },
  srtDropTitle: { color: COLORS.textPrimary, fontSize: 14, fontWeight: '700' },
  srtDropSub: { color: COLORS.textSecondary, fontSize: 12, marginTop: 3 },
  promptLabel: { color: COLORS.textSecondary, fontSize: 13, fontWeight: '600' },
  promptInput: {
    backgroundColor: '#070B14',
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    color: COLORS.textPrimary,
    padding: 12,
    fontSize: 13,
    minHeight: 68,
    textAlignVertical: 'top',
  },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  presetChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: RADIUS.full,
    backgroundColor: '#1E293B',
  },
  presetChipText: { color: COLORS.cyan, fontSize: 12, fontWeight: '600' },
  geminiWebBtn: {
    height: 48,
    borderRadius: RADIUS.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 4,
  },
  geminiWebBtnText: { color: '#FFF', fontSize: 14, fontWeight: '700' },
  emptyCard: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    padding: SPACING.xl,
    alignItems: 'center',
    marginTop: 8,
    gap: 12,
  },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: 'rgba(6,182,212,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyTitle: { color: COLORS.textPrimary, fontSize: 19, fontWeight: '700' },
  emptyDesc: { color: COLORS.textSecondary, fontSize: 14, textAlign: 'center', lineHeight: 22 },
  emptyBtn: {
    marginTop: 6,
    height: 46,
    paddingHorizontal: 28,
    borderRadius: RADIUS.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  queueCard: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    padding: 14,
    gap: 12,
  },
  queueCardActive: { borderColor: COLORS.cyan, borderWidth: 1.5 },
  queueTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  thumbPlaceholder: {
    width: 56,
    height: 72,
    borderRadius: 10,
    backgroundColor: '#070B14',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
  },
  queueTitle: { color: COLORS.textPrimary, fontSize: 15, fontWeight: '700' },
  queueMeta: { color: COLORS.textSecondary, fontSize: 13, marginTop: 3 },
  pctBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: 'rgba(6,182,212,0.5)',
  },
  pctBadgeText: { color: COLORS.cyan, fontSize: 13, fontWeight: '700' },
  playStartBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#1E293B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  downloadBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: COLORS.cyan,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillRow: { flexDirection: 'row', gap: 8 },
  pill: {
    flex: 1,
    height: 36,
    borderRadius: RADIUS.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  pillText: { color: '#FFF', fontSize: 12, fontWeight: '700' },
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(16,185,129,0.18)',
    borderWidth: 1,
    borderColor: COLORS.emerald,
    borderRadius: RADIUS.md,
    padding: 14,
  },
  toastText: { flex: 1, color: COLORS.textPrimary, fontSize: 13 },
});
