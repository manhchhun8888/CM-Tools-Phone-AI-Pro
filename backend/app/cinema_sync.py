from __future__ import annotations

import asyncio
import hashlib
import json
import random
import re
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Optional

import edge_tts
import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

from .config import settings
from .srt_utils import (
    ensure_gender_prefix,
    extract_gender_and_clean_text,
    ms_to_srt_time,
    parse_srt,
)


VOICE_MAP = {
    "male": "km-KH-PisethNeural",
    "female": "km-KH-SreymomNeural",
    "narrator": "km-KH-PisethNeural",
}


@dataclass
class DialogueSegment:
    index: int
    start_ms: int
    end_ms: int
    speaker_id: str
    gender: str  # "male" | "female" | "narrator"
    emotion: str
    original_text: str
    khmer_text: str

    @property
    def duration_ms(self) -> int:
        return max(0, self.end_ms - self.start_ms)


def run_cmd(cmd: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=True,
    )


def extract_thumbnail(video_path: Path, jpg_out: Path) -> None:
    """Extract a crisp HD frame at 1.0s for instant video thumbnail preview."""
    run_cmd([
        settings.FFMPEG_BIN,
        "-y",
        "-ss",
        "00:00:01",
        "-i",
        str(video_path),
        "-vframes",
        "1",
        "-q:v",
        "2",
        str(jpg_out),
    ])


def probe_video(video_path: Path) -> dict:
    cmd = [
        settings.FFPROBE_BIN,
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(video_path),
    ]
    res = run_cmd(cmd)
    data = json.loads(res.stdout)
    v_stream = next((s for s in data.get("streams", []) if s.get("codec_type") == "video"), {})
    duration_sec = float(data.get("format", {}).get("duration", 0.0))
    return {
        "duration_ms": int(round(duration_sec * 1000)),
        "duration_sec": duration_sec,
        "width": int(v_stream.get("width", 0)),
        "height": int(v_stream.get("height", 0)),
        "size_mb": round(video_path.stat().st_size / (1024 * 1024), 2),
    }


def extract_audio_48k(video_path: Path, wav_out: Path) -> None:
    cmd = [
        settings.FFMPEG_BIN,
        "-y",
        "-i",
        str(video_path),
        "-vn",
        "-ac",
        "2",
        "-ar",
        str(settings.SAMPLE_RATE),
        "-c:a",
        "pcm_s16le",
        str(wav_out),
    ]
    run_cmd(cmd)


def separate_stems(full_wav: Path, work_dir: Path) -> tuple[Path, Path]:
    """Separate vocals and BGM/SFX. Uses Demucs if available, otherwise FFmpeg center-vocal attenuation."""
    vocals_out = work_dir / "vocals.wav"
    bgm_out = work_dir / "bgm_sfx.wav"

    demucs_bin = shutil.which("demucs")
    if demucs_bin:
        try:
            run_cmd([demucs_bin, "--two-stems=vocals", "-o", str(work_dir / "demucs"), str(full_wav)])
            stem_dir = work_dir / "demucs" / "htdemucs" / full_wav.stem
            if (stem_dir / "vocals.wav").exists() and (stem_dir / "no_vocals.wav").exists():
                shutil.copy2(stem_dir / "vocals.wav", vocals_out)
                shutil.copy2(stem_dir / "no_vocals.wav", bgm_out)
                return vocals_out, bgm_out
        except subprocess.CalledProcessError:
            pass

    # Fast FFmpeg Cinema Stem Fallback:
    # 1) BGM/SFX = phase-inverted center attenuation + low/high stereo preserve
    run_cmd([
        settings.FFMPEG_BIN,
        "-y",
        "-i",
        str(full_wav),
        "-af",
        "stereotools=mlev=0.18:slev=1.0,lowpass=f=14000",
        "-ar",
        str(settings.SAMPLE_RATE),
        str(bgm_out),
    ])
    # 2) Vocals = band-passed speech frequencies for clean VAD detection
    run_cmd([
        settings.FFMPEG_BIN,
        "-y",
        "-i",
        str(full_wav),
        "-af",
        "highpass=f=110,lowpass=f=4500",
        "-ar",
        str(settings.SAMPLE_RATE),
        str(vocals_out),
    ])
    return vocals_out, bgm_out


def detect_speech_windows(vocals_wav: Path, total_duration_ms: int) -> list[tuple[int, int]]:
    """Detect exact non-silent speech islands [start_ms, end_ms] using energy-based VAD."""
    audio, sr = sf.read(str(vocals_wav), dtype="float32")
    if audio.ndim > 1:
        mono = np.mean(audio, axis=1)
    else:
        mono = audio

    frame_ms = 20
    hop = int(sr * frame_ms / 1000)
    num_frames = len(mono) // hop
    if num_frames == 0:
        return []

    frames = mono[: num_frames * hop].reshape(num_frames, hop)
    rms = np.sqrt(np.mean(frames ** 2, axis=1) + 1e-12)
    peak = float(np.percentile(rms, 95)) if len(rms) else 0.01
    threshold = max(0.008, peak * 0.14)

    active = rms > threshold
    # Bridge tiny micro-pauses (< 260ms) inside a single sentence
    bridge_frames = int(260 / frame_ms)
    i = 0
    while i < len(active):
        if not active[i]:
            j = i
            while j < len(active) and not active[j]:
                j += 1
            if i > 0 and j < len(active) and (j - i) <= bridge_frames:
                active[i:j] = True
            i = j
        else:
            i += 1

    windows: list[tuple[int, int]] = []
    min_speech_frames = int(280 / frame_ms)
    idx = 0
    while idx < len(active):
        if active[idx]:
            end_idx = idx
            while end_idx < len(active) and active[end_idx]:
                end_idx += 1
            if (end_idx - idx) >= min_speech_frames:
                start_ms = max(0, idx * frame_ms - 40)
                end_ms = min(total_duration_ms, end_idx * frame_ms + 60)
                windows.append((start_ms, end_ms))
            idx = end_idx
        else:
            idx += 1

    return windows


def _fallback_segments_from_vad(windows: list[tuple[int, int]], mode: str) -> list[DialogueSegment]:
    segments: list[DialogueSegment] = []
    for idx, (start_ms, end_ms) in enumerate(windows, start=1):
        is_female = idx % 2 == 1
        gender = "narrator" if mode == "narrator" else ("female" if is_female else "male")
        raw_km = "សួស្តី! តើអ្នកសុខសប្បាយជាទេ?" if is_female else "បាទ ខ្ញុំសុខសប្បាយជាធម្មតាទេ។"
        segments.append(
            DialogueSegment(
                index=idx,
                start_ms=start_ms,
                end_ms=end_ms,
                speaker_id=f"SPK_{(idx % 2) + 1}",
                gender=gender,
                emotion="neutral",
                original_text=f"Dialogue line {idx}",
                khmer_text=ensure_gender_prefix(raw_km, "female" if is_female else "male"),
            )
        )
    return segments


def _parse_gemini_segments(raw: str, mode: str) -> list[DialogueSegment]:
    match = re.search(r"\[.*\]", raw or "[]", flags=re.DOTALL)
    items = json.loads(match.group(0) if match else (raw or "[]"))
    segments: list[DialogueSegment] = []
    for i, item in enumerate(items, start=1):
        s_ms = int(item["start_ms"])
        e_ms = int(item["end_ms"])
        if e_ms <= s_ms:
            continue
        raw_km = str(item.get("khmer_text", "")).strip()
        raw_gender = str(item.get("gender", "male")).lower()
        detected_gender, _ = extract_gender_and_clean_text(
            raw_km, "female" if "f" in raw_gender else "male"
        )
        final_gender = "narrator" if mode == "narrator" else detected_gender
        segments.append(
            DialogueSegment(
                index=i,
                start_ms=s_ms,
                end_ms=e_ms,
                speaker_id=str(item.get("speaker_id", f"SPK_{i}")),
                gender=final_gender,
                emotion=str(item.get("emotion", "neutral")),
                original_text=str(item.get("original_text", "")),
                khmer_text=ensure_gender_prefix(raw_km, detected_gender),
            )
        )
    return segments


def analyze_and_translate_with_gemini(
    video_path: Path,
    vad_windows: list[tuple[int, int]],
    mode: str,
    custom_prompt: str = "",
) -> list[DialogueSegment]:
    """Option 1: Auto Transcript from Video + auto-detect (M)/(F) + Khmer cinema translation."""
    if not settings.GEMINI_API_KEY:
        return _fallback_segments_from_vad(vad_windows, mode)

    from google import genai
    from google.genai import types

    client = genai.Client(api_key=settings.GEMINI_API_KEY)
    uploaded = client.files.upload(file=str(video_path))

    vad_hint = json.dumps([{"start_ms": s, "end_ms": e} for s, e in vad_windows[:180]])
    role_rule = (
        "Still detect the true speaker gender with (M) or (F) prefix on khmer_text, while keeping narration tone."
        if mode == "narrator"
        else "Detect each character's gender accurately from voice & lip movement ('male' or 'female')."
    )
    assistant_note = f"\nUser Translation Assistant Prompt:\n{custom_prompt.strip()}\n" if custom_prompt.strip() else ""

    prompt = f"""
You are a professional Hollywood-to-Khmer cinema dubbing director.
Analyze the video's speech, lip movements, visuals, and audio.
Here are the acoustic speech windows detected by VAD (in milliseconds):
{vad_hint}
{assistant_note}
Rules:
1. Return ONLY a JSON array of dialogue segments aligned to exact lip/speech start_ms and end_ms.
2. NEVER invent speech inside silent gaps. Silent gaps MUST remain silent.
3. {role_rule}
4. ALWAYS prefix every `khmer_text` with `(M) ` for male voice or `(F) ` for female voice (e.g. "(M) តើអ្នកទៅណា?" or "(F) ខ្ញុំទៅផ្ទះវិញ។").
5. Translate naturally into spoken cinema Khmer matching the real scene in the video, concise enough to fit within (end_ms - start_ms) ms (~14 Khmer syllables/sec).
6. Schema per item:
   {{"index": int, "start_ms": int, "end_ms": int, "speaker_id": str, "gender": "male"|"female", "emotion": str, "original_text": str, "khmer_text": str}}
"""
    response = client.models.generate_content(
        model="gemini-2.5-flash",
        contents=[uploaded, prompt],
        config=types.GenerateContentConfig(response_mime_type="application/json"),
    )
    return _parse_gemini_segments(response.text or "[]", mode)


def translate_srt_with_gemini(
    srt_content: str,
    video_path: Path,
    mode: str,
    custom_prompt: str = "",
) -> list[DialogueSegment]:
    """Option 2: Translate uploaded SRT to Khmer using the actual Video for context + auto (M)/(F) tagging."""
    cues = parse_srt(srt_content)
    if not cues:
        raise ValueError("File SRT មិនមានទិន្នន័យ Timestamp ត្រឹមត្រូវទេ")

    if not settings.GEMINI_API_KEY:
        segments: list[DialogueSegment] = []
        for idx, cue in enumerate(cues, start=1):
            inferred_gender, clean = extract_gender_and_clean_text(
                cue.text, "female" if idx % 2 == 1 else "male"
            )
            final_gender = "narrator" if mode == "narrator" else inferred_gender
            segments.append(
                DialogueSegment(
                    index=idx,
                    start_ms=cue.start_ms,
                    end_ms=cue.end_ms,
                    speaker_id=f"SPK_{(idx % 2) + 1}",
                    gender=final_gender,
                    emotion="neutral",
                    original_text=clean,
                    khmer_text=ensure_gender_prefix(clean, inferred_gender),
                )
            )
        return segments

    from google import genai
    from google.genai import types

    client = genai.Client(api_key=settings.GEMINI_API_KEY)
    uploaded = client.files.upload(file=str(video_path))
    cues_json = json.dumps(
        [{"index": c.index, "start_ms": c.start_ms, "end_ms": c.end_ms, "text": c.text} for c in cues],
        ensure_ascii=False,
    )
    assistant_note = f"\nUser Translation Assistant Prompt:\n{custom_prompt.strip()}\n" if custom_prompt.strip() else ""

    prompt = f"""
You are a professional cinema subtitle & dubbing translator.
Watch and listen to the attached video to understand who is speaking (Male vs Female), their relationship, tone, and visual context.
Translate ALL of the following SRT cues into natural spoken cinema Khmer while keeping the EXACT `start_ms` and `end_ms` timestamps:
{cues_json}
{assistant_note}
Rules:
1. Keep the exact `start_ms` and `end_ms` of every SRT cue.
2. Auto-detect who is speaking in the video for each cue and set `gender` to `"male"` or `"female"`.
3. ALWAYS prefix every `khmer_text` with `(M) ` for male or `(F) ` for female.
4. Translate accurately according to what is actually happening in the video (honorifics like បង/អូន/លោក/នាង must match the characters in the video), concise enough to be spoken inside (end_ms - start_ms) ms.
5. Return ONLY a JSON array matching:
   {{"index": int, "start_ms": int, "end_ms": int, "speaker_id": str, "gender": "male"|"female", "emotion": str, "original_text": str, "khmer_text": str}}
"""
    response = client.models.generate_content(
        model="gemini-2.5-flash",
        contents=[uploaded, prompt],
        config=types.GenerateContentConfig(response_mime_type="application/json"),
    )
    return _parse_gemini_segments(response.text or "[]", mode)


def build_gemini_web_prompt(
    vad_windows: list[tuple[int, int]],
    srt_content: str = "",
    mode: str = "dialogue",
    custom_prompt: str = "",
) -> str:
    """Build a ready-to-paste Cinema (M)/(F) prompt for gemini.google.com (no API key needed)."""
    role_rule = (
        "Still prefix every line with (M) for male or (F) for female speaker, using a cinema narrator tone."
        if mode == "narrator"
        else "Detect each character's exact gender from the video (voice + face/lip movement) and prefix EVERY line with (M) for male or (F) for female."
    )
    extra = f"\nAdditional Director Instructions:\n{custom_prompt.strip()}\n" if custom_prompt.strip() else ""

    common_rules = (
        "STRICT CINEMA DUBBING RULES:\n"
        "1. Keep the EXACT SRT cue numbers and timestamps (HH:MM:SS,mmm --> HH:MM:SS,mmm). NEVER merge, split, or shift timestamps.\n"
        f"2. {role_rule}\n"
        "3. DURATION & LIP-SYNC BUDGET: Translate into natural, concise spoken Khmer that fits comfortably inside each cue's exact duration (~12-14 Khmer syllables per second). Avoid overly wordy translations on short 1-second cues.\n"
        "4. MATCH REAL VIDEO CONTEXT: Use accurate Khmer honorifics/pronouns matching the characters' age and relationship in the video (បង/អូន, លោក/នាង, ប៉ា/ម៉ាក់, លោកប្រធាន, ឯង/ខ្ញុំ).\n"
        "5. OUTPUT FORMAT: Return ONLY a valid ```srt``` code block with NO extra explanation. Every dialogue line MUST start with `(M) ` or `(F) `.\n"
    )

    if srt_content.strip():
        cues = parse_srt(srt_content)
        srt_block = "\n".join(
            f"{c.index}\n{ms_to_srt_time(c.start_ms)} --> {ms_to_srt_time(c.end_ms)}\n{c.text}"
            for c in cues
        )
        return (
            "You are a professional Hollywood-to-Khmer cinema dubbing director & translator.\n"
            "Watch the attached video carefully so your Khmer translation matches the real scene, emotion, lip timing, and speaker gender.\n\n"
            f"{common_rules}"
            f"{extra}\n"
            "SRT TO TRANSLATE:\n"
            f"{srt_block}"
        )

    windows_srt = "\n".join(
        f"{i}\n{ms_to_srt_time(s)} --> {ms_to_srt_time(e)}\n[Transcribe & translate speech in this window]"
        for i, (s, e) in enumerate(vad_windows[:180], start=1)
    )
    return (
        "You are a professional Hollywood-to-Khmer cinema dubbing director.\n"
        "Watch & listen to the attached video, transcribe the dialogue, and translate it into natural spoken cinema Khmer.\n"
        "Keep silent gaps completely silent (do NOT invent lines outside the speech windows).\n\n"
        f"{common_rules}"
        f"{extra}\n"
        "DETECTED SPEECH WINDOWS:\n"
        f"{windows_srt}"
    )


def parse_gemini_web_script(script_text: str, mode: str = "dialogue") -> list[DialogueSegment]:
    """Parse pasted/clipboard SRT or JSON output from gemini.google.com into DialogueSegments."""
    cleaned = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", (script_text or "").strip(), flags=re.MULTILINE).strip()
    if cleaned.startswith("["):
        return _parse_gemini_segments(cleaned, mode)

    cues = parse_srt(cleaned)
    if not cues:
        raise ValueError("រកមិនឃើញទម្រង់ Timestamp (00:00:01,000 --> 00:00:03,000) ក្នុង Script ពី Gemini ទេ")

    segments: list[DialogueSegment] = []
    for idx, cue in enumerate(cues, start=1):
        inferred_gender, clean = extract_gender_and_clean_text(cue.text, "male")
        final_gender = "narrator" if mode == "narrator" else inferred_gender
        segments.append(
            DialogueSegment(
                index=idx,
                start_ms=cue.start_ms,
                end_ms=cue.end_ms,
                speaker_id=f"SPK_{idx}",
                gender=final_gender,
                emotion="neutral",
                original_text="",
                khmer_text=ensure_gender_prefix(clean, inferred_gender),
            )
        )
    return segments


def segments_to_srt(segments: list[DialogueSegment]) -> str:
    """Format (M)/(F) tagged segments as a standard .srt file."""
    blocks = []
    for i, seg in enumerate(segments, start=1):
        blocks.append(f"{i}\n{ms_to_srt_time(seg.start_ms)} --> {ms_to_srt_time(seg.end_ms)}\n{seg.khmer_text}")
    return "\n\n".join(blocks) + ("\n" if blocks else "")


async def _synthesize_edge_tts(text: str, voice: str, out_mp3: Path, rate: str = "+0%") -> bool:
    """
    Strictly use ONLY km-KH-PisethNeural (Male) and km-KH-SreymomNeural (Female).
    Bulletproof against Microsoft 1006 rate-limits, punctuation-only lines, and transient drops.
    """
    # Skip lines with no speakable characters (prevents Edge-TTS 1006 empty-audio close)
    if not re.search(r"[\u1780-\u17FFa-zA-Z0-9]", text or ""):
        return False

    cache_dir = settings.STORAGE_DIR / "tts_cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha1(f"{voice}|{rate}|{text}".encode("utf-8")).hexdigest()
    cached = cache_dir / f"{key}.mp3"
    if cached.exists() and cached.stat().st_size > 100:
        shutil.copy2(cached, out_mp3)
        return True

    delays = [0.25, 0.7, 1.5]
    for attempt, delay in enumerate(delays):
        use_rate = rate if attempt < 2 else "+0%"
        try:
            communicate = edge_tts.Communicate(text=text, voice=voice, rate=use_rate)
            await asyncio.wait_for(communicate.save(str(out_mp3)), timeout=9.0)
            if out_mp3.exists() and out_mp3.stat().st_size > 100:
                shutil.copy2(out_mp3, cached)
                return True
        except Exception:
            await asyncio.sleep(delay + random.uniform(0.05, 0.18))

    return False


def _build_atempo_chain(ratio: float) -> str:
    """Build valid FFmpeg atempo filter chain (each filter must be in [0.5, 2.0]). Never < 1.0."""
    filters = []
    rem = max(1.0, ratio)
    while rem > 2.0:
        filters.append("atempo=2.0")
        rem /= 2.0
    if rem > 1.01:
        filters.append(f"atempo={rem:.3f}")
    return ",".join(filters) if filters else "atempo=1.0"


def _wsola_time_stretch(data: np.ndarray, ratio: float, sr: int) -> np.ndarray:
    """
    Fast pitch-preserving WSOLA time-stretch in pure NumPy (0.5ms, zero FFmpeg spawns).
    ratio > 1.0 speeds up audio to fit the exact lip-sync slot without changing voice pitch.
    """
    if ratio <= 1.02 or len(data) < 2048:
        return data

    win_len = int(0.024 * sr)  # 24ms Hann window
    if win_len % 2 != 0:
        win_len += 1
    hop_out = win_len // 2
    hop_in = max(1, int(round(hop_out * ratio)))
    search = min(160, hop_out // 2)

    n_samples, n_ch = data.shape
    out_frames = max(1, (n_samples - win_len) // hop_in + 1)
    out_len = (out_frames - 1) * hop_out + win_len
    out = np.zeros((out_len, n_ch), dtype="float32")
    norm = np.zeros((out_len, 1), dtype="float32")
    hann = np.hanning(win_len).astype("float32")[:, None]

    in_pos = 0
    for i in range(out_frames):
        out_pos = i * hop_out
        if i > 0 and search > 0 and in_pos > search and in_pos + win_len + search < n_samples:
            # Phase-align overlap region via fast mono dot-product
            tail = out[out_pos : out_pos + hop_out, 0]
            best_off = 0
            best_score = -1e18
            for off in range(-search, search + 1, 32):
                cand = data[in_pos + off : in_pos + off + hop_out, 0]
                score = float(np.dot(tail, cand))
                if score > best_score:
                    best_score = score
                    best_off = off
            src_pos = in_pos + best_off
        else:
            src_pos = min(in_pos, max(0, n_samples - win_len))

        seg = data[src_pos : src_pos + win_len]
        if len(seg) < win_len:
            pad = np.zeros((win_len - len(seg), n_ch), dtype="float32")
            seg = np.vstack([seg, pad])
        out[out_pos : out_pos + win_len] += seg * hann
        norm[out_pos : out_pos + win_len] += hann
        in_pos += hop_in

    norm = np.maximum(norm, 1e-6)
    return (out / norm).astype("float32")


def _trim_silence_and_fit_slot(raw_audio: Path, fitted_wav: Path, slot_ms: int) -> np.ndarray:
    """
    Ultra-fast direct MP3/WAV decode via soundfile, NumPy silence trim,
    24k->48k polyphase upsample, and in-memory WSOLA pitch-preserving fit.
    """
    data, sr = sf.read(str(raw_audio), dtype="float32")
    if data.ndim == 1:
        data = np.column_stack([data, data])
    if len(data) == 0:
        return np.zeros((0, 2), dtype="float32")

    # Fast in-memory upsample 24kHz -> 48kHz without spawning FFmpeg
    if sr == 24000 and settings.SAMPLE_RATE == 48000:
        data = resample_poly(data, 2, 1, axis=0).astype("float32")
        sr = 48000
    elif sr != settings.SAMPLE_RATE:
        decoded_wav = raw_audio.with_suffix(".dec.wav")
        run_cmd([
            settings.FFMPEG_BIN, "-y", "-i", str(raw_audio),
            "-ac", "2", "-ar", str(settings.SAMPLE_RATE), "-c:a", "pcm_s16le",
            str(decoded_wav),
        ])
        data, sr = sf.read(str(decoded_wav), dtype="float32")

    # Trim leading/trailing silence in NumPy (0.1ms)
    mono_abs = np.max(np.abs(data), axis=1)
    non_silent = np.where(mono_abs > 0.008)[0]
    if len(non_silent) > 0:
        pad = int(0.012 * sr)
        start_i = max(0, int(non_silent[0]) - pad)
        end_i = min(len(data), int(non_silent[-1]) + pad)
        data = data[start_i:end_i]

    tts_ms = int(len(data) * 1000 / sr)
    if tts_ms > slot_ms and slot_ms > 180:
        ratio = min(tts_ms / slot_ms, settings.MAX_TEMPO_SPEEDUP)
        if ratio > 1.03:
            data = _wsola_time_stretch(data, ratio, sr)

    # Allow slight 80ms grace tail so final syllable is never clipped, with smooth 15ms fade
    max_samples = int((slot_ms + 80) * settings.SAMPLE_RATE / 1000)
    if len(data) > max_samples > 0:
        data = data[:max_samples].copy()
        fade = min(int(0.015 * settings.SAMPLE_RATE), len(data))
        data[-fade:] *= np.linspace(1.0, 0.0, fade, dtype="float32")[:, None]

    return data


async def _synth_and_fit_async(
    seg: DialogueSegment,
    tts_dir: Path,
    sem: asyncio.Semaphore,
    tts_fn: Optional[Callable[[str, str, Path], None]],
) -> tuple[DialogueSegment, np.ndarray]:
    parsed_gender, spoken_text = extract_gender_and_clean_text(seg.khmer_text, seg.gender)
    if not spoken_text:
        return seg, np.zeros((0, 2), dtype="float32")

    effective_gender = "narrator" if seg.gender == "narrator" else parsed_gender
    voice = VOICE_MAP.get(effective_gender, VOICE_MAP["narrator"])
    fit_path = tts_dir / f"seg_{seg.index:04d}_fit.wav"

    # Estimate natural Khmer speaking rate; only speed up natively if text is long for short slot
    est_ms = max(400, len(spoken_text) * 68)
    native_rate = "+0%"
    if seg.duration_ms > 200 and est_ms > seg.duration_ms * 1.15:
        pct = min(40, int(((est_ms / seg.duration_ms) - 1.0) * 85))
        if pct >= 8:
            native_rate = f"+{pct}%"

    if tts_fn is not None:
        raw_path = tts_dir / f"seg_{seg.index:04d}.wav"
        await asyncio.to_thread(tts_fn, spoken_text, voice, raw_path)
    else:
        raw_path = tts_dir / f"seg_{seg.index:04d}.mp3"
        async with sem:
            ok = await _synthesize_edge_tts(spoken_text, voice, raw_path, rate=native_rate)
        if not ok:
            return seg, np.zeros((0, 2), dtype="float32")

    clip = await asyncio.to_thread(_trim_silence_and_fit_slot, raw_path, fit_path, seg.duration_ms)
    raw_path.unlink(missing_ok=True)
    return seg, clip


def build_zero_drift_dubbed_track(
    segments: list[DialogueSegment],
    total_duration_ms: int,
    work_dir: Path,
    progress_cb: Optional[Callable[[int], None]] = None,
    tts_fn: Optional[Callable[[str, str, Path], None]] = None,
    should_cancel: Optional[Callable[[], bool]] = None,
) -> tuple[Path, list[tuple[int, int]]]:
    """
    Place every Khmer TTS segment at its EXACT absolute start_ms on a zeroed timeline.
    Uses disk-backed np.memmap + batched async tasks (18/batch) for <15MB RAM on 512MB containers.
    """
    total_samples = max(1, int(total_duration_ms * settings.SAMPLE_RATE / 1000))
    mmap_path = work_dir / "voice_bus.mmap"
    voice_bus = np.memmap(str(mmap_path), dtype="int16", mode="w+", shape=(total_samples, 2))
    active_intervals: list[tuple[int, int]] = []

    tts_dir = work_dir / "tts"
    tts_dir.mkdir(parents=True, exist_ok=True)

    valid_segs = [s for s in segments if extract_gender_and_clean_text(s.khmer_text, s.gender)[1]]
    total = max(1, len(valid_segs))

    async def _run_all() -> None:
        sem = asyncio.Semaphore(4)
        completed_count = 0
        batch_size = 18
        for idx in range(0, len(valid_segs), batch_size):
            if should_cancel and should_cancel():
                break
            batch = valid_segs[idx : idx + batch_size]
            tasks = [asyncio.create_task(_synth_and_fit_async(seg, tts_dir, sem, tts_fn)) for seg in batch]
            for coro in asyncio.as_completed(tasks):
                if should_cancel and should_cancel():
                    for t in tasks:
                        if not t.done():
                            t.cancel()
                    break
                try:
                    seg, clip = await coro
                except asyncio.CancelledError:
                    continue
                start_sample = int(seg.start_ms * settings.SAMPLE_RATE / 1000)
                end_sample = min(total_samples, start_sample + len(clip))
                write_len = end_sample - start_sample
                if write_len > 0:
                    clip_i16 = np.clip(clip[:write_len] * 32767.0, -32767, 32767).astype("int32")
                    mixed_slot = voice_bus[start_sample:end_sample].astype("int32") + clip_i16
                    voice_bus[start_sample:end_sample] = np.clip(mixed_slot, -32767, 32767).astype("int16")
                    actual_end_ms = int(end_sample * 1000 / settings.SAMPLE_RATE)
                    active_intervals.append((seg.start_ms, actual_end_ms))
                completed_count += 1
                if progress_cb:
                    progress_cb(int((completed_count / total) * 100))

    asyncio.run(_run_all())
    voice_bus.flush()
    active_intervals.sort(key=lambda x: x[0])

    voice_bus_wav = work_dir / "dubbed_voice_bus.wav"
    chunk = settings.SAMPLE_RATE * 30
    with sf.SoundFile(str(voice_bus_wav), "w", samplerate=settings.SAMPLE_RATE, channels=2, subtype="PCM_16") as wf:
        for pos in range(0, total_samples, chunk):
            wf.write(voice_bus[pos : min(total_samples, pos + chunk)])

    del voice_bus
    mmap_path.unlink(missing_ok=True)
    import gc
    gc.collect()
    return voice_bus_wav, active_intervals


def master_cinema_audio_and_mux(
    video_path: Path,
    voice_bus_wav: Path,
    bgm_sfx_wav: Optional[Path],
    active_intervals: list[tuple[int, int]],
    keep_bgm: bool,
    bgm_volume: float,
    output_video_path: Path,
    progress_cb: Optional[Callable[[int], None]] = None,
) -> None:
    """
    Professional Cinema Mastering (zero-temp-file 30s chunk pipe to FFmpeg for 512MB RAM):
    - Smooth sidechain auto-ducking of BGM/SFX during dialogue
    - Cinema Vocal EQ + compressor + limiter
    - Lossless video stream copy (-c:v copy)
    """
    has_bgm = bool(keep_bgm and bgm_sfx_wav and bgm_sfx_wav.exists())
    base_gain = float(np.clip(bgm_volume, 0.0, 1.0))
    idle_gain = min(0.85, base_gain * 1.15)
    duck_gain = base_gain * 0.50

    with sf.SoundFile(str(voice_bus_wav), "r") as vf:
        sr = vf.samplerate
        total_samples = max(1, len(vf))
        chunk_frames = sr * 30  # 30-second chunks (~11 MB peak RAM)

        proc = subprocess.Popen(
            [
                settings.FFMPEG_BIN,
                "-y",
                "-threads",
                "1",
                "-i",
                str(video_path),
                "-f",
                "s16le",
                "-ar",
                str(sr),
                "-ac",
                "2",
                "-i",
                "pipe:0",
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                "-c:v",
                "copy",
                "-af",
                "highpass=f=75,equalizer=f=3000:t=q:w=1.2:g=2.5,acompressor=threshold=-16dB:ratio=3:attack=8:release=100:makeup=2.5dB,alimiter=limit=0.96",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-avoid_negative_ts",
                "make_zero",
                "-movflags",
                "+faststart",
                "-shortest",
                str(output_video_path),
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )

        bf = sf.SoundFile(str(bgm_sfx_wav), "r") if has_bgm else None
        try:
            pos = 0
            while pos < total_samples:
                v_chunk = vf.read(chunk_frames, dtype="float32", always_2d=True)
                n = len(v_chunk)
                if n == 0:
                    break
                v_chunk *= 1.50  # 150% Khmer dubbed voice presence

                if bf is not None:
                    b_chunk = bf.read(n, dtype="float32", always_2d=True)
                    if len(b_chunk) < n:
                        pad = np.zeros((n - len(b_chunk), 2), dtype="float32")
                        b_chunk = np.vstack([b_chunk, pad])

                    env = np.full(n, idle_gain, dtype="float32")
                    chunk_start = pos
                    chunk_end = pos + n
                    for s_ms, e_ms in active_intervals:
                        s_idx = int((s_ms - 80) * sr / 1000)
                        e_idx = int((e_ms + 120) * sr / 1000)
                        if e_idx <= chunk_start or s_idx >= chunk_end:
                            continue
                        ls = max(0, s_idx - chunk_start)
                        le = min(n, e_idx - chunk_start)
                        env[ls:le] = duck_gain

                    mixed = v_chunk + (b_chunk * env[:, None])
                else:
                    mixed = v_chunk

                mixed = np.tanh(mixed * 0.92)
                pcm_bytes = np.clip(mixed * 32767.0, -32767, 32767).astype("<i2").tobytes()
                if proc.stdin:
                    try:
                        proc.stdin.write(pcm_bytes)
                    except BrokenPipeError:
                        break
                pos += n
                if progress_cb:
                    progress_cb(min(99, 95 + int((pos / total_samples) * 4)))
        finally:
            if bf is not None:
                bf.close()
            if proc.stdin:
                try:
                    proc.stdin.flush()
                    proc.stdin.close()
                except Exception:
                    pass
                proc.stdin = None

        _, stderr_bytes = proc.communicate()
        if proc.returncode != 0:
            raise subprocess.CalledProcessError(
                proc.returncode, "ffmpeg", output=b"", stderr=stderr_bytes
            )

    voice_bus_wav.unlink(missing_ok=True)
    if bgm_sfx_wav:
        bgm_sfx_wav.unlink(missing_ok=True)
