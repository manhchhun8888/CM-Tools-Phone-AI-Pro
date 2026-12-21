from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Optional, Tuple


SRT_TIME_RE = re.compile(
    r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})"
)
GENDER_PREFIX_RE = re.compile(r"^\s*[\(\[]\s*([MFmf])\s*[\)\]]\s*(.*)$", re.DOTALL)


@dataclass
class SrtCue:
    index: int
    start_ms: int
    end_ms: int
    text: str


def _to_ms(h: str, m: str, s: str, ms: str) -> int:
    return (int(h) * 3600 + int(m) * 60 + int(s)) * 1000 + int(ms)


def ms_to_srt_time(total_ms: int) -> str:
    total_ms = max(0, int(total_ms))
    h = total_ms // 3_600_000
    rem = total_ms % 3_600_000
    m = rem // 60_000
    rem %= 60_000
    s = rem // 1000
    ms = rem % 1000
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def parse_srt(srt_content: str) -> list[SrtCue]:
    """Parse standard .srt subtitle text into millisecond-accurate cues."""
    blocks = re.split(r"\r?\n\s*\r?\n", srt_content.strip())
    cues: list[SrtCue] = []
    for block in blocks:
        lines = [ln.strip() for ln in block.splitlines() if ln.strip()]
        if not lines:
            continue
        time_line_idx = 0
        for idx, ln in enumerate(lines[:2]):
            if SRT_TIME_RE.search(ln):
                time_line_idx = idx
                break
        m = SRT_TIME_RE.search(lines[time_line_idx])
        if not m:
            continue
        start_ms = _to_ms(m.group(1), m.group(2), m.group(3), m.group(4))
        end_ms = _to_ms(m.group(5), m.group(6), m.group(7), m.group(8))
        text = " ".join(lines[time_line_idx + 1 :]).strip()
        if end_ms > start_ms and text:
            cues.append(SrtCue(index=len(cues) + 1, start_ms=start_ms, end_ms=end_ms, text=text))
    return cues


def extract_gender_and_clean_text(text: str, default_gender: str = "male") -> Tuple[str, str]:
    """
    Detect leading (M) or (F) tag and return (gender, clean_spoken_text).
    - (M) -> "male"
    - (F) -> "female"
    """
    match = GENDER_PREFIX_RE.match(text or "")
    if not match:
        return default_gender, (text or "").strip()
    tag = match.group(1).upper()
    clean = match.group(2).strip()
    gender = "female" if tag == "F" else "male"
    return gender, clean


def ensure_gender_prefix(text: str, gender: str) -> str:
    """Ensure text starts with (M) or (F) for display/SRT export."""
    _, clean = extract_gender_and_clean_text(text, gender)
    tag = "(F)" if gender == "female" else "(M)"
    return f"{tag} {clean}".strip()


def natural_sort_key(name: str) -> list:
    """Sort naturally by numbers inside names like ភាគ 1, ភាគទី 2, Part 10, EP03."""
    parts = re.split(r"(\d+)", (name or "").lower())
    return [int(p) if p.isdigit() else p for p in parts]


def format_hms(total_ms: int) -> str:
    total_sec = max(0, int(round(total_ms / 1000)))
    h = total_sec // 3600
    m = (total_sec % 3600) // 60
    s = total_sec % 60
    return f"{h:02d}:{m:02d}:{s:02d}"


def cues_to_srt(cues: list[SrtCue]) -> str:
    blocks = []
    for idx, c in enumerate(cues, start=1):
        blocks.append(f"{idx}\n{ms_to_srt_time(c.start_ms)} --> {ms_to_srt_time(c.end_ms)}\n{c.text}")
    return "\n\n".join(blocks) + ("\n" if blocks else "")


def split_srt_by_boundaries(srt_content: str, boundaries_ms: list[tuple[int, int]]) -> list[str]:
    """Slice SRT cues into exact part windows [(start_ms, end_ms), ...] and shift timestamps to 0."""
    cues = parse_srt(srt_content)
    outputs: list[str] = []
    for win_start, win_end in boundaries_ms:
        part_cues: list[SrtCue] = []
        for cue in cues:
            if cue.end_ms <= win_start or cue.start_ms >= win_end:
                continue
            clipped_start = max(cue.start_ms, win_start) - win_start
            clipped_end = min(cue.end_ms, win_end) - win_start
            if clipped_end > clipped_start:
                part_cues.append(
                    SrtCue(
                        index=len(part_cues) + 1,
                        start_ms=clipped_start,
                        end_ms=clipped_end,
                        text=cue.text,
                    )
                )
        outputs.append(cues_to_srt(part_cues))
    return outputs


def merge_srts_with_offsets(srt_items: list[tuple[str, Optional[int]]]) -> tuple[str, int]:
    """
    Merge multiple (srt_content, video_duration_ms_or_None) in order.
    If video_duration_ms is provided, the next SRT shifts by that exact video duration;
    otherwise shifts by the previous SRT's last cue end_ms.
    """
    merged: list[SrtCue] = []
    offset_ms = 0
    for srt_text, video_dur_ms in srt_items:
        cues = parse_srt(srt_text)
        max_end_in_part = 0
        for cue in cues:
            max_end_in_part = max(max_end_in_part, cue.end_ms)
            merged.append(
                SrtCue(
                    index=len(merged) + 1,
                    start_ms=offset_ms + cue.start_ms,
                    end_ms=offset_ms + cue.end_ms,
                    text=cue.text,
                )
            )
        offset_ms += video_dur_ms if (video_dur_ms and video_dur_ms > 0) else max_end_in_part
    return cues_to_srt(merged), offset_ms
