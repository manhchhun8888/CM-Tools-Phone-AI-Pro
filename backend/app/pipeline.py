from __future__ import annotations

import os
import shutil
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Optional

from .cinema_sync import (
    analyze_and_translate_with_gemini,
    build_gemini_web_prompt,
    build_zero_drift_dubbed_track,
    detect_speech_windows,
    extract_audio_48k,
    extract_thumbnail,
    master_cinema_audio_and_mux,
    parse_gemini_web_script,
    probe_video,
    run_cmd,
    segments_to_srt,
    separate_stems,
    translate_srt_with_gemini,
)
from .config import settings
from .srt_utils import (
    format_hms,
    merge_srts_with_offsets,
    natural_sort_key,
    parse_srt,
    split_srt_by_boundaries,
)


@dataclass
class DubbingJob:
    job_id: str
    video_id: str
    filename: str
    input_path: Path
    mode: str = "dialogue"  # "dialogue" (ប្រុស/ស្រី) | "narrator" (សម្រាយ)
    source_mode: str = "auto_video"  # "auto_video" | "srt_translate" | "gemini_web"
    srt_content: str = ""
    script_text: str = ""
    custom_prompt: str = ""
    keep_bgm: bool = True
    bgm_volume: float = 0.28
    status: str = "queued"  # queued | running | completed | failed | cancelled
    step_index: int = 1     # 1..4
    progress: int = 0       # 0..100
    status_label_km: str = "រង់ចាំដំណើរការ..."
    error: Optional[str] = None
    output_path: Optional[Path] = None
    srt_output_path: Optional[Path] = None
    metadata: dict = field(default_factory=dict)
    segments_count: int = 0
    cancelled: bool = False


JOBS: dict[str, DubbingJob] = {}
VIDEOS: dict[str, dict] = {}
SRTS: dict[str, dict] = {}
TOOL_TASKS: dict[str, dict] = {}


def register_srt(content: str, filename: str) -> dict:
    srt_id = uuid.uuid4().hex[:12]
    cues = parse_srt(content)
    duration_ms = max((c.end_ms for c in cues), default=0)
    record = {
        "srt_id": srt_id,
        "name": filename,
        "content": content,
        "cues_count": len(cues),
        "duration_ms": duration_ms,
        "duration_hms": format_hms(duration_ms),
    }
    SRTS[srt_id] = record
    return {
        "srt_id": srt_id,
        "name": filename,
        "cues_count": len(cues),
        "duration_ms": duration_ms,
        "duration_hms": format_hms(duration_ms),
    }


def register_video(file_path: Path, original_name: str, skip_thumb: bool = True) -> dict:
    video_id = uuid.uuid4().hex[:12]
    info = probe_video(file_path)
    record = {
        "video_id": video_id,
        "name": original_name,
        "path": str(file_path),
        "thumb_path": "",
        **info,
    }
    VIDEOS[video_id] = record
    return record


def split_media_bundle(
    target: str = "video",  # "video" | "srt" | "both"
    video_id: Optional[str] = None,
    srt_id: Optional[str] = None,
    segment_seconds: int = 180,
    output_dir: Optional[str] = None,
    progress_cb: Optional[callable] = None,
) -> dict:
    """Split Video, SRT, or Video+SRT together into a new folder with ភាគXX_ prefix and NO ZIP."""
    segment_seconds = max(5, int(segment_seconds))
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    base_name = "Media"
    if video_id and video_id in VIDEOS:
        base_name = Path(VIDEOS[video_id]["name"]).stem[:30]
    elif srt_id and srt_id in SRTS:
        base_name = Path(SRTS[srt_id]["name"]).stem[:30]

    safe_base = "".join(c if c.isalnum() or c in "-_" else "_" for c in base_name) or "Media"
    parent_dir = Path(output_dir) if (output_dir and Path(output_dir).exists()) else settings.OUTPUT_DIR
    out_folder = parent_dir / f"Split_{safe_base}_{stamp}"
    out_folder.mkdir(parents=True, exist_ok=True)

    try:
        video_parts: list[dict] = []
        srt_parts: list[dict] = []
        boundaries_ms: list[tuple[int, int]] = []

        if target in ("video", "both"):
            rec = VIDEOS.get(video_id or "")
            if not rec:
                raise FileNotFoundError("សូមជ្រើសរើសវីដេអូជាមុនសិន")
            src = Path(rec["path"])
            est_parts = max(1, int((rec["duration_sec"] + segment_seconds - 1) // segment_seconds))
            out_pattern = out_folder / f"ភាគ_%03d{src.suffix}"

            import subprocess
            proc = subprocess.Popen(
                [
                    settings.FFMPEG_BIN, "-y", "-i", str(src), "-c", "copy", "-map", "0",
                    "-segment_time", str(segment_seconds), "-f", "segment", "-reset_timestamps", "1",
                    str(out_pattern),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            while proc.poll() is None:
                created = len(list(out_folder.glob(f"ភាគ_*{src.suffix}")))
                if progress_cb:
                    pct = min(75, 10 + int((created / est_parts) * 65))
                    progress_cb(pct, f"កំពុងកាត់វីដេអូ ({created}/{est_parts} ភាគ)...")
                time.sleep(0.35)
            if proc.returncode != 0:
                raise RuntimeError("FFmpeg split failed")

            files = sorted(out_folder.glob(f"ភាគ_*{src.suffix}"))
            cum_ms = 0
            for idx, p in enumerate(files, start=1):
                final_p = out_folder / f"ភាគ{idx:02d}_{safe_base}{src.suffix}"
                p.rename(final_p)
                v_rec = register_video(final_p, final_p.name, skip_thumb=True)
                video_parts.append(v_rec)
                part_ms = int(v_rec["duration_ms"])
                boundaries_ms.append((cum_ms, cum_ms + part_ms))
                cum_ms += part_ms
                if progress_cb:
                    progress_cb(75 + int((idx / max(1, len(files))) * 15), f"កំពុងផ្ទៀងផ្ទាត់ភាគ {idx}/{len(files)}...")

        if target in ("srt", "both"):
            s_rec = SRTS.get(srt_id or "")
            if not s_rec:
                raise FileNotFoundError("សូមជ្រើសរើស File .SRT ជាមុនសិន")
            if progress_cb:
                progress_cb(90, "កំពុងកាត់ File SRT តាមរយៈពេល...")
            srt_text = s_rec["content"]
            if not boundaries_ms:
                total_ms = max((c.end_ms for c in parse_srt(srt_text)), default=0)
                step_ms = segment_seconds * 1000
                cur = 0
                while cur < total_ms:
                    nxt = min(total_ms, cur + step_ms)
                    boundaries_ms.append((cur, nxt))
                    cur = nxt

            sliced_srts = split_srt_by_boundaries(srt_text, boundaries_ms)
            for idx, content_part in enumerate(sliced_srts, start=1):
                srt_file = out_folder / f"ភាគ{idx:02d}_{safe_base}.srt"
                srt_file.write_text(content_part, encoding="utf-8")
                s_info = register_srt(content_part, srt_file.name)
                s_info["part_duration_ms"] = boundaries_ms[idx - 1][1] - boundaries_ms[idx - 1][0]
                s_info["part_duration_hms"] = format_hms(s_info["part_duration_ms"])
                srt_parts.append(s_info)

        if progress_cb:
            progress_cb(100, "កាត់ជាកង់រួចរាល់ 100%!")

        total_parts = max(len(video_parts), len(srt_parts))
        last_ms = (boundaries_ms[-1][1] - boundaries_ms[-1][0]) if boundaries_ms else 0

        return {
            "output_folder": str(out_folder),
            "output_folder_name": out_folder.name,
            "total_parts": total_parts,
            "last_part_duration_ms": last_ms,
            "last_part_duration_hms": format_hms(last_ms),
            "videos": video_parts,
            "srts": srt_parts,
        }
    except Exception:
        shutil.rmtree(out_folder, ignore_errors=True)
        raise


def merge_media_bundle(
    target: str = "video",  # "video" | "srt" | "both"
    video_ids: Optional[list[str]] = None,
    srt_ids: Optional[list[str]] = None,
    auto_sort: bool = True,
    output_name: str = "Merged_Cinema",
    output_dir: Optional[str] = None,
    progress_cb: Optional[callable] = None,
) -> dict:
    """Merge multiple Videos, SRTs, or Video+SRT in natural episode order with NO ZIP."""
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    safe_out = "".join(c if c.isalnum() or c in "-_" else "_" for c in Path(output_name).stem) or "Merged_Cinema"
    parent_dir = Path(output_dir) if (output_dir and Path(output_dir).exists()) else settings.OUTPUT_DIR
    out_folder = parent_dir / f"Merge_{safe_out}_{stamp}"
    out_folder.mkdir(parents=True, exist_ok=True)
    list_file = settings.WORK_DIR / f"merge_{uuid.uuid4().hex[:8]}.txt"

    try:
        v_list = [VIDEOS[vid] for vid in (video_ids or []) if vid in VIDEOS]
        s_list = [SRTS[sid] for sid in (srt_ids or []) if sid in SRTS]

        if auto_sort:
            v_list.sort(key=lambda r: natural_sort_key(r["name"]))
            s_list.sort(key=lambda r: natural_sort_key(r["name"]))

        merged_video = None
        part_durations_ms: list[int] = []

        if target in ("video", "both"):
            if len(v_list) < 2:
                raise ValueError("ត្រូវការវីដេអូយ៉ាងតិច 2 ដើម្បីផ្គុំចូលគ្នា")
            lines = []
            total_input_bytes = 0
            for rec in v_list:
                part_durations_ms.append(int(rec["duration_ms"]))
                p_obj = Path(rec["path"]).resolve()
                total_input_bytes += p_obj.stat().st_size
                safe_path = str(p_obj).replace("'", "'\\''")
                lines.append(f"file '{safe_path}'")
            list_file.write_text("\n".join(lines), encoding="utf-8")

            out_mp4 = out_folder / f"{safe_out}.mp4"
            import subprocess
            proc = subprocess.Popen(
                [
                    settings.FFMPEG_BIN, "-y", "-fflags", "+genpts", "-f", "concat", "-safe", "0",
                    "-i", str(list_file), "-c", "copy", str(out_mp4),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            while proc.poll() is None:
                if out_mp4.exists() and total_input_bytes > 0 and progress_cb:
                    pct = min(88, 10 + int((out_mp4.stat().st_size / total_input_bytes) * 78))
                    progress_cb(pct, f"កំពុងផ្គុំវីដេអូ ({pct}%)...")
                time.sleep(0.35)
            if proc.returncode != 0:
                if progress_cb:
                    progress_cb(45, "កំពុងរៀបចំ Encode ឱ្យស៊ីគ្នា...")
                run_cmd([
                    settings.FFMPEG_BIN, "-y", "-f", "concat", "-safe", "0",
                    "-i", str(list_file), "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", str(out_mp4),
                ])
            merged_video = register_video(out_mp4, out_mp4.name, skip_thumb=True)

        merged_srt = None
        total_ms = int(merged_video["duration_ms"]) if merged_video else 0

        if target in ("srt", "both"):
            if len(s_list) < 2:
                raise ValueError("ត្រូវការ File .SRT យ៉ាងតិច 2 ដើម្បីផ្គុំចូលគ្នា")
            if progress_cb:
                progress_cb(92, "កំពុងផ្គុំ File SRT តាមលំដាប់...")
            pairs: list[tuple[str, Optional[int]]] = []
            for idx, s_rec in enumerate(s_list):
                v_dur = part_durations_ms[idx] if idx < len(part_durations_ms) else None
                pairs.append((s_rec["content"], v_dur))
            merged_srt_text, srt_total_ms = merge_srts_with_offsets(pairs)
            if not total_ms:
                total_ms = srt_total_ms
            out_srt = out_folder / f"{safe_out}.srt"
            out_srt.write_text(merged_srt_text, encoding="utf-8")
            merged_srt = register_srt(merged_srt_text, out_srt.name)

        if progress_cb:
            progress_cb(100, "ផ្គុំចូលគ្នារួចរាល់ 100%!")

        return {
            "output_folder": str(out_folder),
            "output_folder_name": out_folder.name,
            "total_parts": max(len(v_list), len(s_list)),
            "total_duration_ms": total_ms,
            "total_duration_hms": format_hms(total_ms),
            "video": merged_video,
            "srt": merged_srt,
        }
    except Exception:
        shutil.rmtree(out_folder, ignore_errors=True)
        raise
    finally:
        list_file.unlink(missing_ok=True)


def start_tool_task(kind: str, fn: callable, **kwargs) -> dict:
    task_id = uuid.uuid4().hex[:12]
    task = {
        "task_id": task_id,
        "kind": kind,
        "status": "running",
        "progress": 5,
        "status_label_km": "កំពុងចាប់ផ្តើម...",
        "result": None,
        "error": None,
    }
    TOOL_TASKS[task_id] = task

    def _progress(pct: int, label: str) -> None:
        task["progress"] = pct
        task["status_label_km"] = label

    def _worker() -> None:
        try:
            res = fn(**kwargs, progress_cb=_progress)
            task["result"] = res
            task["progress"] = 100
            task["status"] = "completed"
        except Exception as exc:
            task["status"] = "failed"
            task["error"] = str(exc)
            task["status_label_km"] = f"មានបញ្ហា៖ {exc}"

    threading.Thread(target=_worker, daemon=True).start()
    return {"task_id": task_id, "status": "running"}


def split_video_segments(video_id: str, segment_seconds: int = 180) -> list[dict]:
    """Legacy wrapper for backward compatibility."""
    return split_media_bundle(target="video", video_id=video_id, segment_seconds=segment_seconds)["videos"]


def merge_videos(video_ids: list[str], output_name: str = "Merged_Cinema.mp4") -> dict:
    """Legacy wrapper for backward compatibility."""
    return merge_media_bundle(target="video", video_ids=video_ids, output_name=output_name)["video"]


def _run_pipeline(job: DubbingJob) -> None:
    work_dir = settings.WORK_DIR / job.job_id
    work_dir.mkdir(parents=True, exist_ok=True)
    out_path = settings.OUTPUT_DIR / f"{job.job_id}_dubbed.mp4"
    try:
        job.status = "running"

        # Step 1: 1. រៀបចំឯកសារវីដេអូ
        job.step_index = 1
        job.progress = 8
        job.status_label_km = "កំពុងរៀបចំឯកសារវីដេអូ និងដកភ្លេងដើម..."
        meta = probe_video(job.input_path)
        job.metadata = meta

        full_wav = work_dir / "original_48k.wav"
        needs_vad = not (job.script_text.strip() or (job.source_mode == "srt_translate" and job.srt_content.strip()))
        needs_audio = job.keep_bgm or needs_vad

        if needs_audio:
            extract_audio_48k(job.input_path, full_wav)
        if job.cancelled:
            job.status = "cancelled"
            return

        if needs_vad:
            vocals_wav, bgm_sfx_wav = separate_stems(full_wav, work_dir)
            full_wav.unlink(missing_ok=True)
        elif job.keep_bgm:
            vocals_tmp, bgm_sfx_wav = separate_stems(full_wav, work_dir)
            full_wav.unlink(missing_ok=True)
            vocals_tmp.unlink(missing_ok=True)
            vocals_wav = None
        else:
            full_wav.unlink(missing_ok=True)
            vocals_wav = None
            bgm_sfx_wav = None
        job.progress = 22

        # Step 2: 2. បញ្ជូនវីដេអូទៅប្រព័ន្ធ AI
        job.step_index = 2
        job.progress = 32
        if not needs_vad:
            job.status_label_km = "កំពុងភ្ជាប់វីដេអូ និង Script ទៅប្រព័ន្ធ AI..."
            vad_windows = []
        else:
            job.status_label_km = "កំពុងភ្ជាប់វីដេអូទៅប្រព័ន្ធ AI និងចាប់ Timestamp មាត់តួ..."
            vad_windows = detect_speech_windows(vocals_wav, meta["duration_ms"])
            if vocals_wav:
                vocals_wav.unlink(missing_ok=True)
        if job.cancelled:
            job.status = "cancelled"
            return
        job.progress = 45

        # Step 3: 3. បកប្រែសាច់រឿងជាភាសាខ្មែរ
        job.step_index = 3
        job.progress = 55
        if job.script_text.strip():
            job.status_label_km = "កំពុងអាន Script (M)/(F) ពី Gemini Web និង Sync Timestamp..."
            segments = parse_gemini_web_script(job.script_text, job.mode)
        elif job.source_mode == "srt_translate" and job.srt_content.strip():
            job.status_label_km = "កំពុងបកប្រែ SRT ជាភាសាខ្មែរ & ចាប់ (M)/(F) តាម Video..."
            segments = translate_srt_with_gemini(
                srt_content=job.srt_content,
                video_path=job.input_path,
                mode=job.mode,
                custom_prompt=job.custom_prompt,
            )
        else:
            job.status_label_km = "កំពុងបង្កើត Auto Transcript & បកប្រែ (M)/(F) តាម Video..."
            segments = analyze_and_translate_with_gemini(
                video_path=job.input_path,
                vad_windows=vad_windows,
                mode=job.mode,
                custom_prompt=job.custom_prompt,
            )
        job.segments_count = len(segments)
        srt_out = work_dir / "khmer_dubbed_MF.srt"
        srt_out.write_text(segments_to_srt(segments), encoding="utf-8")
        job.srt_output_path = srt_out
        if job.cancelled:
            job.status = "cancelled"
            return
        job.progress = 68

        # Step 4: 4. បញ្ជូនទៅបញ្ចូលសម្លេងខ្មែរ
        job.step_index = 4
        job.status_label_km = "កំពុងបញ្ចូលសម្លេងខ្មែរ និងរៀបចំសម្លេងបែបរោងភាពយន្ត..."

        def on_tts_progress(pct: int) -> None:
            if not job.cancelled:
                job.progress = 68 + int(pct * 0.27)
                job.status_label_km = f"កំពុងបញ្ចូលសម្លេងខ្មែរ ({pct}%)..."

        voice_bus_wav, active_intervals = build_zero_drift_dubbed_track(
            segments=segments,
            total_duration_ms=meta["duration_ms"],
            work_dir=work_dir,
            progress_cb=on_tts_progress,
            should_cancel=lambda: job.cancelled,
        )
        if job.cancelled:
            job.status = "cancelled"
            return

        def on_mux_progress(pct: int) -> None:
            if not job.cancelled:
                job.progress = pct
                job.status_label_km = f"កំពុងរួមបញ្ចូលសម្លេងរោងភាពយន្ត & Render វីដេអូ HD ({pct}%)..."

        job.progress = 95
        job.status_label_km = "កំពុងរួមបញ្ចូលសម្លេងរោងភាពយន្ត & Render វីដេអូ HD (95%)..."
        master_cinema_audio_and_mux(
            video_path=job.input_path,
            voice_bus_wav=voice_bus_wav,
            bgm_sfx_wav=bgm_sfx_wav,
            active_intervals=active_intervals,
            keep_bgm=job.keep_bgm,
            bgm_volume=job.bgm_volume,
            output_video_path=out_path,
            progress_cb=on_mux_progress,
        )
        if job.cancelled:
            job.status = "cancelled"
            return

        # Keep final SRT next to output if needed, then clean up temporary work_dir
        final_srt = settings.OUTPUT_DIR / f"{job.job_id}_khmer_MF.srt"
        if job.srt_output_path and job.srt_output_path.exists():
            shutil.copy2(job.srt_output_path, final_srt)
            job.srt_output_path = final_srt

        job.output_path = out_path
        job.metadata["output_size_mb"] = round(out_path.stat().st_size / (1024 * 1024), 2)
        job.progress = 100
        job.status = "completed"
        job.status_label_km = "បញ្ចូលសម្លេងខ្មែររួចរាល់ 100%"
    except Exception as exc:
        out_path.unlink(missing_ok=True)
        job.status = "failed"
        job.error = str(exc)
        job.status_label_km = f"មានបញ្ហា៖ {exc}"
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
        if job.cancelled:
            out_path.unlink(missing_ok=True)


def prepare_gemini_web_prompt(
    video_id: str,
    mode: str = "dialogue",
    source_mode: str = "auto_video",
    srt_id: Optional[str] = None,
    custom_prompt: str = "",
) -> dict:
    rec = VIDEOS.get(video_id)
    if not rec:
        raise FileNotFoundError("រកមិនឃើញវីដេអូ")

    srt_content = ""
    vad_windows: list[tuple[int, int]] = []
    if source_mode == "srt_translate":
        if not srt_id or srt_id not in SRTS:
            raise FileNotFoundError("សូមបញ្ចូល File .SRT ជាមុនសិន")
        srt_content = SRTS[srt_id]["content"]
    else:
        tmp_dir = settings.WORK_DIR / f"prompt_{video_id}"
        tmp_dir.mkdir(parents=True, exist_ok=True)
        fast_wav = tmp_dir / "vad_fast_16k.wav"
        run_cmd([
            settings.FFMPEG_BIN, "-y", "-i", str(rec["path"]),
            "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(fast_wav),
        ])
        vad_windows = detect_speech_windows(fast_wav, rec["duration_ms"])

    prompt_text = build_gemini_web_prompt(
        vad_windows=vad_windows,
        srt_content=srt_content,
        mode=mode,
        custom_prompt=custom_prompt,
    )
    return {"prompt": prompt_text, "windows_count": len(vad_windows)}


def start_dubbing_job(
    video_id: str,
    mode: str = "dialogue",
    keep_bgm: bool = True,
    bgm_volume: float = 0.28,
    source_mode: str = "auto_video",
    srt_id: Optional[str] = None,
    custom_prompt: str = "",
    script_text: str = "",
) -> DubbingJob:
    rec = VIDEOS.get(video_id)
    if not rec:
        raise FileNotFoundError("រកមិនឃើញវីដេអូ")

    srt_content = ""
    if source_mode == "srt_translate" and not script_text.strip():
        if not srt_id or srt_id not in SRTS:
            raise FileNotFoundError("សូមបញ្ចូល File .SRT ជាមុនសិន")
        srt_content = SRTS[srt_id]["content"]

    job_id = uuid.uuid4().hex[:12]
    job = DubbingJob(
        job_id=job_id,
        video_id=video_id,
        filename=rec["name"],
        input_path=Path(rec["path"]),
        mode=mode,
        source_mode=source_mode,
        srt_content=srt_content,
        script_text=script_text,
        custom_prompt=custom_prompt,
        keep_bgm=keep_bgm,
        bgm_volume=bgm_volume,
    )
    JOBS[job_id] = job
    thread = threading.Thread(target=_run_pipeline, args=(job,), daemon=True)
    thread.start()
    return job
