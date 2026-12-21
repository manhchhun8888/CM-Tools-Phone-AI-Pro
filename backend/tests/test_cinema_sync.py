from pathlib import Path
import numpy as np
import soundfile as sf

from app.cinema_sync import (
    DialogueSegment,
    build_gemini_web_prompt,
    build_zero_drift_dubbed_track,
    detect_speech_windows,
    master_cinema_audio_and_mux,
    parse_gemini_web_script,
    probe_video,
    run_cmd,
    segments_to_srt,
    translate_srt_with_gemini,
)
from app.config import settings
from app.srt_utils import extract_gender_and_clean_text, parse_srt


def test_zero_drift_and_silence_preservation(tmp_path: Path):
    """Verify silent gaps stay silent and later segments suffer 0ms cumulative drift."""
    sr = settings.SAMPLE_RATE
    total_ms = 12000  # 12 seconds

    # Create a synthetic test video with 12s duration using FFmpeg
    test_video = tmp_path / "test_movie.mp4"
    run_cmd([
        settings.FFMPEG_BIN, "-y",
        "-f", "lavfi", "-i", "color=c=black:s=720x1280:d=12",
        "-f", "lavfi", "-i", "sine=frequency=220:duration=12",
        "-c:v", "libx264", "-t", "12", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-shortest", str(test_video),
    ])

    # Three dialogue segments with large silent gaps in between:
    # [500..2200], silent [2200..5000], [5000..7000], silent [7000..9000], [9000..11000]
    segments = [
        DialogueSegment(1, 500, 2200, "SPK_1", "female", "neutral", "Hello", "សួស្តី!"),
        DialogueSegment(2, 5000, 7000, "SPK_2", "male", "neutral", "How are you?", "តើអ្នកសុខសប្បាយជាទេ?"),
        DialogueSegment(3, 9000, 11000, "SPK_1", "female", "neutral", "I am fine", "ខ្ញុំសុខសប្បាយជាធម្មតាទេ។"),
    ]

    def fake_tts(text: str, voice: str, out_wav: Path) -> None:
        # Generate 2.4s audio with 150ms leading/trailing silence to test trimming + atempo fitting
        dur = 2.4 if "សុខសប្បាយ" in text else 1.4
        t_seg = np.linspace(0, dur, int(dur * sr), endpoint=False, dtype="float32")
        freq = 330.0 if "Sreymom" in voice else 180.0
        tone = 0.35 * np.sin(2 * np.pi * freq * t_seg)
        pad = np.zeros(int(0.15 * sr), dtype="float32")
        mono = np.concatenate([pad, tone, pad])
        stereo = np.column_stack([mono, mono])
        sf.write(str(out_wav), stereo, sr, subtype="PCM_16")

    work_dir = tmp_path / "work"
    work_dir.mkdir()
    voice_bus_wav, active_intervals = build_zero_drift_dubbed_track(
        segments=segments,
        total_duration_ms=total_ms,
        work_dir=work_dir,
        tts_fn=fake_tts,
    )

    voice_data, read_sr = sf.read(str(voice_bus_wav), dtype="float32")
    assert read_sr == sr
    assert len(active_intervals) == 3

    # Verify silent gaps are strictly zero (0.0)
    gap_1 = voice_data[int(2.25 * sr) : int(4.95 * sr)]
    gap_2 = voice_data[int(7.05 * sr) : int(8.95 * sr)]
    assert np.max(np.abs(gap_1)) == 0.0, "Silent gap 1 must remain completely silent!"
    assert np.max(np.abs(gap_2)) == 0.0, "Silent gap 2 must remain completely silent!"

    # Verify segment 3 at 9000ms has audio right inside [9000ms, 11000ms]
    seg3_audio = voice_data[int(9.0 * sr) : int(11.0 * sr)]
    assert np.max(np.abs(seg3_audio)) > 0.01, "Segment 3 must start at exact 9000ms!"

    # Create a dummy BGM track & run cinema mastering + muxing
    bgm_wav = work_dir / "bgm.wav"
    t = np.linspace(0, 12, int(12 * sr), endpoint=False, dtype="float32")
    bgm = np.column_stack([0.2 * np.sin(2 * np.pi * 110 * t), 0.2 * np.sin(2 * np.pi * 110 * t)])
    sf.write(str(bgm_wav), bgm, sr)

    out_mp4 = tmp_path / "dubbed_out.mp4"
    master_cinema_audio_and_mux(
        video_path=test_video,
        voice_bus_wav=voice_bus_wav,
        bgm_sfx_wav=bgm_wav,
        active_intervals=active_intervals,
        keep_bgm=True,
        bgm_volume=0.28,
        output_video_path=out_mp4,
    )
    assert out_mp4.exists()
    info = probe_video(out_mp4)
    assert info["width"] == 720 and info["height"] == 1280
    assert abs(info["duration_sec"] - 12.0) < 0.3


def test_srt_parse_and_mf_gender_routing(tmp_path: Path):
    """Verify SRT parsing, (M)/(F) voice routing, and stripping (M)/(F) before TTS."""
    sample_srt = """1
00:00:01,000 --> 00:00:02,500
(F) សួស្តីបងប្រុស!

2
00:00:04,000 --> 00:00:05,800
(M) បាទ អូនស្រីទៅណា?
"""
    cues = parse_srt(sample_srt)
    assert len(cues) == 2
    assert cues[0].start_ms == 1000 and cues[0].end_ms == 2500

    g1, t1 = extract_gender_and_clean_text(cues[0].text)
    g2, t2 = extract_gender_and_clean_text(cues[1].text)
    assert g1 == "female" and t1 == "សួស្តីបងប្រុស!"
    assert g2 == "male" and t2 == "បាទ អូនស្រីទៅណា?"

    segments = translate_srt_with_gemini(sample_srt, tmp_path / "dummy.mp4", mode="dialogue")
    assert segments[0].khmer_text.startswith("(F)")
    assert segments[1].khmer_text.startswith("(M)")

    seen_calls: list[tuple[str, str]] = []
    sr = settings.SAMPLE_RATE

    def capture_tts(text: str, voice: str, out_wav: Path) -> None:
        seen_calls.append((text, voice))
        t_seg = np.linspace(0, 0.8, int(0.8 * sr), endpoint=False, dtype="float32")
        tone = 0.25 * np.sin(2 * np.pi * 220 * t_seg)
        sf.write(str(out_wav), np.column_stack([tone, tone]), sr, subtype="PCM_16")

    build_zero_drift_dubbed_track(segments, total_duration_ms=7000, work_dir=tmp_path, tts_fn=capture_tts)
    assert seen_calls == [
        ("សួស្តីបងប្រុស!", "km-KH-SreymomNeural"),
        ("បាទ អូនស្រីទៅណា?", "km-KH-PisethNeural"),
    ]
    exported = segments_to_srt(segments)
    assert "(F) សួស្តីបងប្រុស!" in exported
    assert "(M) បាទ អូនស្រីទៅណា?" in exported


def test_gemini_web_prompt_and_script_import():
    prompt = build_gemini_web_prompt(vad_windows=[(500, 2200), (4000, 6000)], mode="dialogue", custom_prompt="សុភាព")
    assert "00:00:00,500 --> 00:00:02,200" in prompt
    assert "(M)" in prompt and "(F)" in prompt

    gemini_reply = """```srt
1
00:00:00,500 --> 00:00:02,200
(F) តើបងមកដល់យូរហើយឬនៅ?

2
00:00:04,000 --> 00:00:06,000
(M) បាទ បងទើបតែមកដល់មុននេះទេ។
```"""
    parsed = parse_gemini_web_script(gemini_reply, mode="dialogue")
    assert len(parsed) == 2
    assert parsed[0].gender == "female" and parsed[0].start_ms == 500
    assert parsed[1].gender == "male" and parsed[1].start_ms == 4000
