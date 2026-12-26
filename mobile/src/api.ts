import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system';
import { getOrCreateDeviceId } from './device';
import {
  DubbingMode,
  LicenseInfo,
  MergeBundleResult,
  SourceMode,
  SplitBundleResult,
  SplitMergeTarget,
  SrtAttachment,
  UserProfile,
  VideoQueueItem,
} from './types';

function resolveDefaultApiUrl(): string {
  const envUrl = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (envUrl) return envUrl.replace(/\/+$/, '');
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.origin) {
    const origin = window.location.origin;
    if (!origin.includes('localhost:8081') && !origin.includes('127.0.0.1:8081')) {
      return origin.replace(/\/+$/, '');
    }
  }
  return 'http://127.0.0.1:8000';
}

export const DEFAULT_API_BASE = resolveDefaultApiUrl();

export class DeviceMismatchError extends Error {
  code = 'DEVICE_MISMATCH';
  constructor(message: string) {
    super(message);
    this.name = 'DeviceMismatchError';
  }
}

class ApiClient {
  private baseUrl = DEFAULT_API_BASE;
  private token = '';

  setBaseUrl(url: string) {
    this.baseUrl = url.replace(/\/+$/, '');
  }

  getBaseUrl() {
    return this.baseUrl;
  }

  setToken(token: string) {
    this.token = token;
  }

  private headers(extra: Record<string, string> = {}) {
    return {
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
      ...extra,
    };
  }

  private async readJsonSafe(res: Response): Promise<Record<string, any> | null> {
    const text = await res.text();
    if (!text || !text.trim()) return null;
    try {
      return JSON.parse(text) as Record<string, any>;
    } catch {
      return null;
    }
  }

  private async fetchWithWakeup(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const res = await fetch(input, init);
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      await new Promise((r) => setTimeout(r, 2500));
      return fetch(input, init);
    }
    return res;
  }

  async socialSignIn(
    email: string,
    name: string,
    provider: 'google' | 'apple' = 'google',
    googleAccessToken: string = '',
  ): Promise<{
    access_token: string;
    user: UserProfile;
    license: LicenseInfo;
    device_token?: string;
    offline_grace_token?: string;
    public_key?: string;
  }> {
    const deviceId = await getOrCreateDeviceId();
    const res = await this.fetchWithWakeup(`${this.baseUrl}/api/auth/social`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        name,
        provider,
        google_access_token: googleAccessToken,
        device_id: deviceId,
      }),
    });
    const data = await this.readJsonSafe(res);
    if (!res.ok) {
      const detail = typeof data?.detail === 'string' ? data.detail : data?.message;
      throw new Error(detail || `មិនអាចភ្ជាប់ Server បានទេ (HTTP ${res.status}) — សូមសាកល្បងម្តងទៀត`);
    }
    if (!data || !data.access_token) {
      throw new Error('Server កំពុងដំណើរការឡើងវិញ សូមរង់ចាំ ១០ វិនាទី រួចចុចម្តងទៀត');
    }
    this.token = (data.device_token as string) || (data.access_token as string);
    return data as {
      access_token: string;
      user: UserProfile;
      license: LicenseInfo;
      device_token?: string;
      offline_grace_token?: string;
      public_key?: string;
    };
  }

  getToken() {
    return this.token;
  }

  async listSavedAccounts(): Promise<Array<UserProfile & { unlocked?: boolean; remaining_label?: string }>> {
    const res = await this.fetchWithWakeup(`${this.baseUrl}/api/auth/accounts`);
    if (!res.ok) return [];
    const data = await this.readJsonSafe(res);
    return (data?.accounts as Array<UserProfile & { unlocked?: boolean; remaining_label?: string }>) || [];
  }

  async deleteSavedAccount(email: string): Promise<void> {
    await fetch(`${this.baseUrl}/api/auth/accounts/${encodeURIComponent(email)}`, {
      method: 'DELETE',
    });
  }

  async getLicenseStatus(): Promise<LicenseInfo> {
    const res = await fetch(`${this.baseUrl}/api/license/status`, {
      headers: this.headers(),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Failed to check license');
    return data;
  }

  async checkDeviceKeyStatus(): Promise<LicenseInfo> {
    const res = await fetch(`${this.baseUrl}/api/keys/status`, {
      headers: this.headers(),
    });
    const data = await res.json();
    if (!res.ok) {
      const err = new Error(data.detail || 'Key revoked or expired') as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async activateDeviceKey(params: {
    key: string;
    deviceId: string;
    platform: string;
    deviceLabel: string;
    email?: string;
  }): Promise<{
    unlocked: boolean;
    key_id: string;
    device_token: string;
    offline_grace_token: string;
    public_key: string;
    license: LicenseInfo;
  }> {
    const res = await fetch(`${this.baseUrl}/api/keys/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        key: params.key,
        device_id: params.deviceId,
        platform: params.platform,
        device_label: params.deviceLabel,
        email: params.email || '',
      }),
    });
    const data = await res.json();
    if (res.status === 409) {
      const detail = data.detail || data;
      if (detail?.error === 'DEVICE_MISMATCH') {
        throw new DeviceMismatchError(detail.message || 'Key is already bound to another device.');
      }
    }
    if (!res.ok) {
      const msg = typeof data.detail === 'string' ? data.detail : data.detail?.message || 'Activation failed';
      throw new Error(msg);
    }
    this.token = data.device_token;
    return data;
  }

  async activateLicense(key: string): Promise<LicenseInfo> {
    const res = await fetch(`${this.baseUrl}/api/license/activate`, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ key }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Activation failed');
    return data;
  }

  getThumbnailUrl(videoId: string): string {
    return `${this.baseUrl}/api/videos/thumbnail/${videoId}`;
  }

  getOriginalVideoUrl(videoId: string): string {
    return `${this.baseUrl}/api/videos/original/${videoId}`;
  }

  async uploadVideo(
    uri: string,
    filename: string,
    webFile?: File,
    onProgress?: (pct: number) => void,
  ): Promise<VideoQueueItem> {
    const form = new FormData();
    if (Platform.OS === 'web') {
      const filePart = webFile ?? (await (await fetch(uri)).blob());
      form.append('files', filePart, filename);

      const data = await new Promise<{ videos: VideoQueueItem[] }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${this.baseUrl}/api/videos/upload`);
        if (this.token) xhr.setRequestHeader('Authorization', `Bearer ${this.token}`);
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && onProgress) {
            onProgress(Math.round((ev.loaded / ev.total) * 100));
          }
        };
        xhr.onload = () => {
          try {
            const parsed = JSON.parse(xhr.responseText);
            if (xhr.status >= 200 && xhr.status < 300) resolve(parsed);
            else reject(new Error(parsed.detail || 'Upload failed'));
          } catch {
            reject(new Error('Upload failed'));
          }
        };
        xhr.onerror = () => reject(new Error('Network error during upload'));
        xhr.send(form);
      });

      const v = data.videos[0];
      return {
        ...v,
        localUri: uri,
        mode: 'dialogue',
        status: 'idle',
        step_index: 1,
        progress: 0,
      };
    }

    let data: { videos: VideoQueueItem[] };
    if (onProgress && FileSystem.createUploadTask) {
      const task = FileSystem.createUploadTask(
        `${this.baseUrl}/api/videos/upload`,
        uri,
        {
          httpMethod: 'POST',
          uploadType: FileSystem.FileSystemUploadType.MULTIPART,
          fieldName: 'files',
          mimeType: 'video/mp4',
          headers: this.headers(),
        },
        (progress) => {
          if (progress.totalBytesExpectedToSend > 0) {
            onProgress(Math.round((progress.totalBytesSent / progress.totalBytesExpectedToSend) * 100));
          }
        },
      );
      const result = await task.uploadAsync();
      if (!result || result.status < 200 || result.status >= 300) {
        throw new Error('Upload failed');
      }
      data = JSON.parse(result.body);
    } else {
      form.append('files', {
        uri,
        name: filename,
        type: 'video/mp4',
      } as unknown as Blob);

      const res = await fetch(`${this.baseUrl}/api/videos/upload`, {
        method: 'POST',
        headers: this.headers(),
        body: form,
      });
      const parsed = await res.json();
      if (!res.ok) throw new Error(parsed.detail || 'Upload failed');
      data = parsed;
    }

    const v = data.videos[0];
    return {
      ...v,
      localUri: uri,
      mode: 'dialogue',
      status: 'idle',
      step_index: 1,
      progress: 0,
    };
  }

  async startSplitTask(params: {
    target: SplitMergeTarget;
    videoId?: string;
    srtId?: string;
    hours: number;
    minutes: number;
    seconds: number;
    outputDir?: string;
  }): Promise<string> {
    const res = await fetch(`${this.baseUrl}/api/tools/split/start`, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        target: params.target,
        video_id: params.videoId || null,
        srt_id: params.srtId || null,
        hours: params.hours,
        minutes: params.minutes,
        seconds: params.seconds,
        output_dir: params.outputDir || null,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Split failed');
    return data.task_id;
  }

  async startMergeTask(params: {
    target: SplitMergeTarget;
    videoIds: string[];
    srtIds: string[];
    autoSort?: boolean;
    outputName?: string;
    outputDir?: string;
  }): Promise<string> {
    const res = await fetch(`${this.baseUrl}/api/tools/merge/start`, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        target: params.target,
        video_ids: params.videoIds,
        srt_ids: params.srtIds,
        auto_sort: params.autoSort ?? true,
        output_name: params.outputName || 'Merged_Cinema',
        output_dir: params.outputDir || null,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Merge failed');
    return data.task_id;
  }

  async getToolTaskStatus(taskId: string): Promise<{
    task_id: string;
    status: string;
    progress: number;
    status_label_km: string;
    result: SplitBundleResult | MergeBundleResult | null;
    error: string | null;
  }> {
    const res = await fetch(`${this.baseUrl}/api/tools/status/${taskId}`, {
      headers: this.headers(),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Status check failed');
    return data;
  }

  async openOutputFolder(folderPath: string): Promise<void> {
    await fetch(`${this.baseUrl}/api/tools/open-folder?folder_path=${encodeURIComponent(folderPath)}`, {
      method: 'POST',
      headers: this.headers(),
    });
  }

  async downloadVideoById(videoId: string, filename: string): Promise<void> {
    const res = await fetch(`${this.baseUrl}/api/videos/original/${videoId}`, {
      headers: this.headers(),
    });
    if (!res.ok) throw new Error('Video download failed');
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
  }

  async downloadSrtById(srtId: string, filename: string): Promise<void> {
    const res = await fetch(`${this.baseUrl}/api/srt/download/${srtId}`, {
      headers: this.headers(),
    });
    if (!res.ok) throw new Error('SRT download failed');
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
  }

  async mergeVideos(videoIds: string[]): Promise<VideoQueueItem> {
    const res = await fetch(`${this.baseUrl}/api/videos/merge`, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ video_ids: videoIds }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Merge failed');
    return {
      ...data.video,
      mode: 'dialogue',
      status: 'idle',
      step_index: 1,
      progress: 0,
    };
  }

  async uploadSrt(uri: string, filename: string, webFile?: File): Promise<SrtAttachment> {
    const form = new FormData();
    if (Platform.OS === 'web') {
      const filePart = webFile ?? (await (await fetch(uri)).blob());
      form.append('file', filePart, filename);
    } else {
      form.append('file', {
        uri,
        name: filename,
        type: 'application/x-subrip',
      } as unknown as Blob);
    }

    const res = await fetch(`${this.baseUrl}/api/srt/upload`, {
      method: 'POST',
      headers: this.headers(),
      body: form,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'SRT upload failed');
    return data;
  }

  async prepareGeminiPrompt(
    videoId: string,
    mode: DubbingMode,
    sourceMode: SourceMode,
    srtId?: string,
    customPrompt: string = '',
  ): Promise<{ prompt: string; windows_count: number }> {
    const res = await fetch(`${this.baseUrl}/api/dubbing/prepare-prompt`, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        video_id: videoId,
        mode,
        source_mode: sourceMode,
        srt_id: srtId || null,
        custom_prompt: customPrompt,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Failed to prepare prompt');
    return data;
  }

  async startDubbing(
    videoId: string,
    mode: DubbingMode,
    keepBgm: boolean,
    bgmVolume: number,
    sourceMode: SourceMode = 'auto_video',
    srtId?: string,
    customPrompt: string = '',
    scriptText: string = '',
  ): Promise<string> {
    const res = await fetch(`${this.baseUrl}/api/dubbing/start`, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        video_id: videoId,
        mode,
        source_mode: sourceMode,
        srt_id: srtId || null,
        custom_prompt: customPrompt,
        script_text: scriptText,
        keep_bgm: keepBgm,
        bgm_volume: bgmVolume,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Failed to start dubbing');
    return data.job_id;
  }

  async getJobStatus(jobId: string) {
    const res = await fetch(`${this.baseUrl}/api/dubbing/status/${jobId}`, {
      headers: this.headers(),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Failed to get status');
    return data;
  }

  async cancelJob(jobId: string) {
    await fetch(`${this.baseUrl}/api/dubbing/cancel/${jobId}`, {
      method: 'POST',
      headers: this.headers(),
    });
  }

  async downloadDubbedVideo(jobId: string, filename: string): Promise<string> {
    if (Platform.OS === 'web') {
      const res = await this.fetchWithWakeup(`${this.baseUrl}/api/dubbing/download/${jobId}`, {
        headers: this.headers(),
      });
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      const blob = await res.blob();
      if (!blob || blob.size < 1024) throw new Error('Downloaded video is empty');
      return URL.createObjectURL(blob);
    }
    const target = `${FileSystem.documentDirectory}${jobId}_${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await FileSystem.downloadAsync(
          `${this.baseUrl}/api/dubbing/download/${jobId}`,
          target,
          { headers: this.headers() },
        );
        if (result.status >= 200 && result.status < 300) {
          const info = await FileSystem.getInfoAsync(result.uri);
          if (info.exists && (!('size' in info) || (info.size ?? 0) > 1024)) {
            return result.uri;
          }
        }
        lastErr = new Error(`Download status ${result.status}`);
      } catch (e) {
        lastErr = e;
      }
      await new Promise((r) => setTimeout(r, 1200));
    }
    throw (lastErr instanceof Error ? lastErr : new Error('Download failed'));
  }

  async downloadDubbedSrt(jobId: string): Promise<string> {
    const res = await fetch(`${this.baseUrl}/api/dubbing/srt/${jobId}`, {
      headers: this.headers(),
    });
    if (!res.ok) throw new Error('SRT download failed');
    return res.text();
  }
}

export const api = new ApiClient();
