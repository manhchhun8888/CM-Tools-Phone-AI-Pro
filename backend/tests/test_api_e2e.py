import time
from pathlib import Path
from fastapi.testclient import TestClient

from app.cinema_sync import run_cmd
from app.config import settings
from app.main import app


client = TestClient(app)


def test_full_end_to_end_api_workflow(tmp_path: Path):
    # 1. Social Auth
    auth_res = client.post(
        "/api/auth/social",
        json={"email": "e2e@cmtools.ai", "name": "E2E Tester", "provider": "google"},
    )
    assert auth_res.status_code == 200
    token = auth_res.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    # 2. Verify regular user CANNOT generate keys (403), only Admin with X-Admin-Secret can!
    unauth_gen = client.post("/api/license/generate", json={"days_valid": 30}, headers=headers)
    assert unauth_gen.status_code == 403

    admin_headers = {"X-Admin-Secret": settings.ADMIN_SECRET}
    gen_hours = client.post("/api/license/generate", json={"hours_valid": 5}, headers=admin_headers)
    assert gen_hours.status_code == 200 and gen_hours.json()["key"].endswith("-5H")

    gen_res = client.post("/api/license/generate", json={"lifetime": True}, headers=admin_headers)
    assert gen_res.status_code == 200
    key = gen_res.json()["key"]
    assert key.startswith("CM-") and key.endswith("-LIFE")

    act_res = client.post(
        "/api/keys/activate",
        json={
            "key": key,
            "device_id": "e2e-dev-1",
            "platform": "web",
            "device_label": "Pytest E2E",
            "email": "e2e@cmtools.ai",
        },
    )
    assert act_res.status_code == 200
    act_data = act_res.json()
    assert act_data["unlocked"] is True
    assert act_data["license"]["lifetime"] is True
    device_token = act_data["device_token"]
    headers = {"Authorization": f"Bearer {device_token}"}

    # 3. Create real synthetic MP4 with speech-like tone + silence, then Upload Video
    mp4_path = tmp_path / "sample_scene.mp4"
    run_cmd([
        settings.FFMPEG_BIN, "-y",
        "-f", "lavfi", "-i", "color=c=navy:s=360x640:d=10",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=10",
        "-c:v", "libx264", "-g", "25", "-t", "10", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-shortest", str(mp4_path),
    ])

    with mp4_path.open("rb") as f:
        up_res = client.post(
            "/api/videos/upload",
            files={"files": ("sample_scene.mp4", f, "video/mp4")},
            headers=headers,
        )
    assert up_res.status_code == 200
    video_id = up_res.json()["videos"][0]["video_id"]

    # 4. Upload SRT
    srt_bytes = (
        "1\n00:00:00,400 --> 00:00:01,800\n(F) សួស្តី!\n\n"
        "2\n00:00:02,500 --> 00:00:04,200\n(M) បាទ សួស្តី!\n"
    ).encode("utf-8")
    srt_res = client.post(
        "/api/srt/upload",
        files={"file": ("scene.srt", srt_bytes, "application/x-subrip")},
        headers=headers,
    )
    assert srt_res.status_code == 200
    srt_id = srt_res.json()["srt_id"]

    # 5. Split & Merge Video
    split_res = client.post(
        "/api/videos/split",
        json={"video_id": video_id, "segment_seconds": 5},
        headers=headers,
    )
    assert split_res.status_code == 200
    parts = split_res.json()["videos"]
    assert len(parts) >= 2

    merge_res = client.post(
        "/api/videos/merge",
        json={"video_ids": [parts[0]["video_id"], parts[1]["video_id"]], "output_name": "Merged.mp4"},
        headers=headers,
    )
    assert merge_res.status_code == 200

    # 6. Prepare Gemini Web Prompt
    prep_res = client.post(
        "/api/dubbing/prepare-prompt",
        json={"video_id": video_id, "mode": "dialogue", "source_mode": "srt_translate", "srt_id": srt_id},
        headers=headers,
    )
    assert prep_res.status_code == 200
    assert "(M)" in prep_res.json()["prompt"]

    # 7. Start Dubbing (SRT + Auto TTS + Cinema Mastering) and poll to completion
    start_res = client.post(
        "/api/dubbing/start",
        json={
            "video_id": video_id,
            "mode": "dialogue",
            "source_mode": "srt_translate",
            "srt_id": srt_id,
            "keep_bgm": True,
            "bgm_volume": 0.28,
        },
        headers=headers,
    )
    assert start_res.status_code == 200
    job_id = start_res.json()["job_id"]

    final_status = None
    for _ in range(45):
        st = client.get(f"/api/dubbing/status/{job_id}", headers=headers)
        assert st.status_code == 200
        data = st.json()
        if data["status"] in ("completed", "failed"):
            final_status = data
            break
        time.sleep(0.5)

    assert final_status is not None, "Dubbing job timed out"
    assert final_status["status"] == "completed", f"Job failed: {final_status.get('error')}"
    assert final_status["progress"] == 100

    # 8. Download Dubbed MP4 & (M)/(F) SRT
    dl_mp4 = client.get(f"/api/dubbing/download/{job_id}", headers=headers)
    assert dl_mp4.status_code == 200
    assert len(dl_mp4.content) > 1000

    dl_srt = client.get(f"/api/dubbing/srt/{job_id}", headers=headers)
    assert dl_srt.status_code == 200
    assert "(F)" in dl_srt.text and "(M)" in dl_srt.text

    # 9. Test Tools Split (Video + SRT) into new folder with ភាគXX_ prefix (NO ZIP)
    t_split = client.post(
        "/api/tools/split",
        json={"target": "both", "video_id": video_id, "srt_id": srt_id, "hours": 0, "minutes": 0, "seconds": 5},
        headers=headers,
    )
    assert t_split.status_code == 200
    sp = t_split.json()
    assert sp["total_parts"] >= 1
    assert sp["last_part_duration_hms"].count(":") == 2
    assert sp["output_folder_name"].startswith("Split_")
    assert sp["videos"][0]["name"].startswith("ភាគ01_")
    assert sp["srts"][0]["name"].startswith("ភាគ01_")

    # 10. Test Tools Merge (Video + SRT) with natural order sorting (ភាគទី 2 vs ភាគទី 1)
    with mp4_path.open("rb") as f1, mp4_path.open("rb") as f2:
        u2 = client.post("/api/videos/upload", files={"files": ("ភាគទី 2.mp4", f1, "video/mp4")}, headers=headers).json()["videos"][0]
        u1 = client.post("/api/videos/upload", files={"files": ("ភាគទី 1.mp4", f2, "video/mp4")}, headers=headers).json()["videos"][0]
    s2 = client.post("/api/srt/upload", files={"file": ("ភាគទី 2.srt", srt_bytes, "text/plain")}, headers=headers).json()
    s1 = client.post("/api/srt/upload", files={"file": ("ភាគទី 1.srt", srt_bytes, "text/plain")}, headers=headers).json()

    t_merge = client.post(
        "/api/tools/merge",
        json={
            "target": "both",
            "video_ids": [u2["video_id"], u1["video_id"]],
            "srt_ids": [s2["srt_id"], s1["srt_id"]],
            "auto_sort": True,
            "output_name": "Full_Series",
        },
        headers=headers,
    )
    assert t_merge.status_code == 200
    mg = t_merge.json()
    assert mg["total_parts"] == 2
    assert mg["output_folder_name"].startswith("Merge_")
    assert mg["video"] is not None and mg["srt"] is not None
