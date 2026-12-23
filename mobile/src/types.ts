export type DubbingMode = 'dialogue' | 'narrator';
export type SourceMode = 'auto_video' | 'srt_translate';

export interface SrtAttachment {
  srt_id: string;
  name: string;
  cues_count?: number;
  duration_ms?: number;
  duration_hms?: string;
}

export type SplitMergeTarget = 'video' | 'srt' | 'both';

export interface SplitBundleResult {
  output_folder: string;
  output_folder_name?: string;
  total_parts: number;
  last_part_duration_ms: number;
  last_part_duration_hms: string;
  videos: VideoQueueItem[];
  srts: SrtAttachment[];
}

export interface MergeBundleResult {
  output_folder: string;
  output_folder_name?: string;
  total_parts: number;
  total_duration_ms: number;
  total_duration_hms: string;
  video: VideoQueueItem | null;
  srt: SrtAttachment | null;
}

export interface UserProfile {
  email: string;
  name: string;
  provider: 'google' | 'apple';
  avatar_url?: string;
}

export interface LicenseInfo {
  unlocked: boolean;
  lifetime?: boolean;
  remaining_days: number;
  remaining_label?: string;
  expires_at: string | null;
  key: string | null;
  plan?: string;
}

export interface VideoQueueItem {
  video_id: string;
  name: string;
  localUri?: string;
  localFile?: unknown;
  duration_ms: number;
  duration_sec: number;
  width: number;
  height: number;
  size_mb: number;
  mode: DubbingMode;
  job_id?: string;
  status: 'idle' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  step_index: number;
  progress: number;
  status_label_km?: string;
  dubbedLocalUri?: string;
  output_size_mb?: number;
}
