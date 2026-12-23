from __future__ import annotations

import os
import shutil
import uuid
from pathlib import Path
from typing import List, Optional

from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, Response
from pydantic import BaseModel

from .auth import (
    activate_key_for_device,
    admin_delete_key,
    admin_list_keys_and_logs,
    admin_revoke_key,
    admin_unbind_key,
    generate_admin_key,
    get_license_status,
    get_license_status_by_key,
    get_offline_public_key_b64,
    list_saved_accounts,
    remove_saved_account,
    sign_in_social,
    verify_admin,
    verify_device_access,
    verify_token,
)
from .config import settings
from .pipeline import (
    JOBS,
    SRTS,
    TOOL_TASKS,
    VIDEOS,
    merge_media_bundle,
    merge_videos,
    prepare_gemini_web_prompt,
    register_srt,
    register_video,
    split_media_bundle,
    split_video_segments,
    start_dubbing_job,
    start_tool_task,
)

app = FastAPI(title=settings.APP_NAME, version=settings.API_VERSION)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list(),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class SocialAuthRequest(BaseModel):
    email: str = ""
    name: str = ""
    provider: str = "google"
    avatar_url: str = ""
    google_access_token: str = ""
    device_id: str = ""


class ActivateKeyRequest(BaseModel):
    key: str
    device_id: str = "legacy-device"
    platform: str = "web"
    device_label: str = ""
    email: str = ""


class GenerateKeyRequest(BaseModel):
    hours_valid: int = 0
    days_valid: int = 0
    months_valid: int = 0
    years_valid: int = 0
    lifetime: bool = False
    plan: str = "CM Tools AI Pro"


class PreparePromptRequest(BaseModel):
    video_id: str
    mode: str = "dialogue"
    source_mode: str = "auto_video"
    srt_id: Optional[str] = None
    custom_prompt: str = ""


class StartDubbingRequest(BaseModel):
    video_id: str
    mode: str = "dialogue"  # "dialogue" | "narrator"
    source_mode: str = "auto_video"  # "auto_video" | "srt_translate" | "gemini_web"
    srt_id: Optional[str] = None
    custom_prompt: str = ""
    script_text: str = ""
    keep_bgm: bool = True
    bgm_volume: float = 0.28


class SplitRequest(BaseModel):
    video_id: str
    segment_seconds: int = 180


class MergeRequest(BaseModel):
    video_ids: List[str]
    output_name: str = "Merged_Cinema.mp4"


class ToolsSplitRequest(BaseModel):
    target: str = "video"  # "video" | "srt" | "both"
    video_id: Optional[str] = None
    srt_id: Optional[str] = None
    hours: int = 0
    minutes: int = 3
    seconds: int = 0
    output_dir: Optional[str] = None


class ToolsMergeRequest(BaseModel):
    target: str = "video"  # "video" | "srt" | "both"
    video_ids: List[str] = []
    srt_ids: List[str] = []
    auto_sort: bool = True
    output_name: str = "Merged_Cinema"
    output_dir: Optional[str] = None


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "app": settings.APP_NAME, "version": settings.API_VERSION}


@app.post("/api/auth/social")
def auth_social(body: SocialAuthRequest) -> dict:
    return sign_in_social(
        body.email,
        body.name,
        body.provider,
        body.avatar_url,
        body.google_access_token,
        body.device_id,
    )


@app.get("/api/auth/accounts")
def auth_list_accounts() -> dict:
    return {"accounts": list_saved_accounts()}


@app.delete("/api/auth/accounts/{email}")
def auth_remove_account(email: str) -> dict:
    return {"removed": remove_saved_account(email)}


@app.post("/api/keys/activate")
def keys_activate(body: ActivateKeyRequest, request: Request) -> dict:
    client_ip = request.client.host if request.client else ""
    return activate_key_for_device(
        key=body.key,
        device_id=body.device_id,
        platform=body.platform,
        device_label=body.device_label,
        email=body.email,
        client_ip=client_ip,
    )


@app.post("/api/license/activate")
def license_activate(body: ActivateKeyRequest, request: Request, user: dict = Depends(verify_token)) -> dict:
    client_ip = request.client.host if request.client else ""
    return activate_key_for_device(
        key=body.key,
        device_id=body.device_id,
        platform=body.platform,
        device_label=body.device_label,
        email=body.email or user.get("sub", ""),
        client_ip=client_ip,
    )


@app.get("/api/keys/public-key")
def keys_public_key() -> dict:
    return {"public_key": get_offline_public_key_b64()}


@app.get("/api/keys/status")
def keys_status(ctx: dict = Depends(verify_device_access)) -> dict:
    return get_license_status_by_key(ctx["key_id"])


@app.get("/api/license/status")
def license_status(user: dict = Depends(verify_token)) -> dict:
    return get_license_status(user["sub"])


@app.post("/api/license/generate")
def license_generate(body: GenerateKeyRequest, _admin: bool = Depends(verify_admin)) -> dict:
    key = generate_admin_key(
        hours_valid=body.hours_valid,
        days_valid=body.days_valid,
        months_valid=body.months_valid,
        years_valid=body.years_valid,
        lifetime=body.lifetime,
        plan=body.plan,
    )
    return {"key": key, "lifetime": body.lifetime, "plan": body.plan}


@app.get("/api/admin/keys")
def admin_list_keys(_admin: bool = Depends(verify_admin)) -> dict:
    return admin_list_keys_and_logs()


@app.post("/api/admin/keys/{key_id}/unbind")
def admin_unbind(key_id: str, request: Request, _admin: bool = Depends(verify_admin)) -> dict:
    client_ip = request.client.host if request.client else ""
    return admin_unbind_key(key_id, client_ip)


@app.post("/api/admin/keys/{key_id}/revoke")
def admin_revoke(key_id: str, request: Request, _admin: bool = Depends(verify_admin)) -> dict:
    client_ip = request.client.host if request.client else ""
    return admin_revoke_key(key_id, client_ip)


@app.delete("/api/admin/keys/{key_id}")
def admin_delete(key_id: str, request: Request, _admin: bool = Depends(verify_admin)) -> dict:
    client_ip = request.client.host if request.client else ""
    return admin_delete_key(key_id, client_ip)


@app.get("/admin", response_class=HTMLResponse)
def admin_panel() -> str:
    db_warn = (
        ""
        if settings.DATABASE_URL.strip()
        else '<div style="background:#451A03;border:1px solid #F59E0B;color:#FDE68A;padding:10px 14px;border-radius:10px;margin-bottom:12px;font-size:13px;">'
        '⚠️ <b>មិនទាន់ភ្ជាប់ PostgreSQL (DATABASE_URL) ទេ!</b> Key នឹងបាត់ពេល Render Sleep ឬ Restart — សូមដាក់ <code>DATABASE_URL</code> ក្នុង Render Environment។</div>'
    )
    html = """<!doctype html>
<html lang="km">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>CM Tools AI Pro — Admin Key & Device Manager</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#070B14; color:#fff; padding:24px; }
    .box { max-width:980px; margin:0 auto; background:#11192C; border:1px solid #24324D; border-radius:16px; padding:24px; }
    h1 { margin:0 0 6px; font-size:22px; color:#38BDF8; }
    p { color:#94A3B8; font-size:13px; margin:0 0 18px; }
    input, select { background:#070B14; border:1px solid #24324D; color:#fff; border-radius:10px; padding:10px 12px; font-size:14px; }
    .row { display:flex; gap:10px; flex-wrap:wrap; margin-bottom:14px; align-items:center; }
    button { background:linear-gradient(90deg,#7C3AED,#06B6D4); color:#fff; border:none; border-radius:10px; padding:9px 14px; font-weight:700; cursor:pointer; font-size:12px; }
    button.sec { background:#1E293B; }
    button.warn { background:#B45309; }
    button.danger { background:#B91C1C; }
    .badge { display:inline-block; padding:3px 8px; border-radius:999px; font-size:11px; font-weight:700; }
    .b-bound { background:rgba(16,185,129,0.2); color:#34D399; }
    .b-unbound { background:rgba(148,163,184,0.18); color:#CBD5E1; }
    .b-revoked { background:rgba(239,68,68,0.2); color:#F87171; }
    .keybox { background:#064E3B; border:1px solid #10B981; padding:14px; border-radius:12px; margin-bottom:16px; display:none; justify-content:space-between; align-items:center; }
    table { width:100%; border-collapse:collapse; font-size:13px; margin-top:12px; }
    th, td { text-align:left; padding:10px 8px; border-bottom:1px solid #1E293B; vertical-align:middle; }
    th { color:#38BDF8; }
  </style>
</head>
<body>
  <div class="box">
    <h1>CM Tools AI Pro — Admin Key &amp; Device Manager (1 Key = 1 Device)</h1>
    <p>មានតែ Admin ប៉ុណ្ណោះដែលអាចបង្កើត, Unbind, ឬ Revoke Key បាន</p>
    __DB_WARNING__
    <div class="row">
      <input id="secret" type="password" placeholder="Admin Secret" value="cm-admin-secret-2026" style="flex:1;min-width:220px;" />
      <button class="sec" onclick="loadKeys()">🔄 ផ្ទុកបញ្ជី Key</button>
    </div>
    <div class="row">
      <select id="unit">
        <option value="hours">ម៉ោង (Hours)</option>
        <option value="days" selected>ថ្ងៃ (Days)</option>
        <option value="months">ខែ (Months)</option>
        <option value="years">ឆ្នាំ (Years)</option>
        <option value="lifetime">រៀងរហូត (Lifetime)</option>
      </select>
      <input id="amount" type="number" value="30" min="1" style="width:90px;" />
      <button onclick="genKey()">🔑 បង្កើត Key ថ្មី</button>
    </div>
    <div id="newKeyBox" class="keybox">
      <div><strong>Key ថ្មី៖</strong> <span id="newKeyText" style="font-size:18px;letter-spacing:1px;"></span></div>
      <button onclick="copyNewKey()">📋 Copy Key</button>
    </div>
    <table>
      <thead><tr><th>Key</th><th>Status</th><th>Device</th><th>Platform / Label</th><th>Last Seen</th><th>Gmail</th><th>Actions</th></tr></thead>
      <tbody id="rows"></tbody>
    </table>
  </div>
  <script>
    const secretEl = document.getElementById('secret');
    const savedSecret = localStorage.getItem('cm_admin_secret_input');
    if (savedSecret) secretEl.value = savedSecret;
    secretEl.addEventListener('input', () => localStorage.setItem('cm_admin_secret_input', secretEl.value));
    function sec() { return secretEl.value.trim(); }
    async function genKey() {
      const unit = document.getElementById('unit').value;
      const amt = parseInt(document.getElementById('amount').value || '1', 10);
      const body = {
        hours_valid: unit==='hours'?amt:0,
        days_valid: unit==='days'?amt:0,
        months_valid: unit==='months'?amt:0,
        years_valid: unit==='years'?amt:0,
        lifetime: unit==='lifetime'
      };
      const r = await fetch('/api/license/generate', {
        method:'POST',
        headers:{'Content-Type':'application/json','X-Admin-Secret':sec()},
        body:JSON.stringify(body)
      });
      const d = await r.json();
      if(!r.ok) return alert(d.detail || 'Error');
      document.getElementById('newKeyText').textContent = d.key;
      document.getElementById('newKeyBox').style.display = 'flex';
      loadKeys();
    }
    function copyNewKey() {
      navigator.clipboard.writeText(document.getElementById('newKeyText').textContent);
      alert('បាន Copy Key រួចរាល់!');
    }
    async function unbindKey(k) {
      if (!confirm('Reset device binding for ' + k + '?')) return;
      const r = await fetch('/api/admin/keys/' + encodeURIComponent(k) + '/unbind', {
        method:'POST', headers:{'X-Admin-Secret':sec()}
      });
      if(!r.ok) return alert('Unbind failed');
      loadKeys();
    }
    async function revokeKey(k) {
      if (!confirm('Revoke key ' + k + ' permanently?')) return;
      const r = await fetch('/api/admin/keys/' + encodeURIComponent(k) + '/revoke', {
        method:'POST', headers:{'X-Admin-Secret':sec()}
      });
      if(!r.ok) return alert('Revoke failed');
      loadKeys();
    }
    async function deleteKey(k) {
      if (!confirm('តើអ្នកពិតជាចង់លុប Key ' + k + ' ចេញជារៀងរហូតមែនទេ?')) return;
      const r = await fetch('/api/admin/keys/' + encodeURIComponent(k), {
        method:'DELETE', headers:{'X-Admin-Secret':sec()}
      });
      if(!r.ok) return alert('Delete failed');
      loadKeys();
    }
    async function loadKeys() {
      const r = await fetch('/api/admin/keys', { headers:{'X-Admin-Secret':sec()} });
      const d = await r.json();
      if(!r.ok) return alert(d.detail || 'Error');
      const tb = document.getElementById('rows');
      tb.innerHTML = '';
      for (const [k, v] of Object.entries(d.keys || {})) {
        const stBadge = v.status === 'revoked' ? '<span class="badge b-revoked">revoked</span>' : '<span class="badge b-bound">' + (v.status||'active') + '</span>';
        const devBadge = v.bound ? '<span class="badge b-bound">Bound</span>' : '<span class="badge b-unbound">Unbound</span>';
        const devInfo = [v.device_platform, v.device_label].filter(Boolean).join(' • ') || '-';
        const seen = v.last_seen_at ? v.last_seen_at.slice(0,19).replace('T',' ') : '-';
        tb.innerHTML += `<tr>
          <td><b>${k}</b><br><small style="color:#94A3B8">${v.plan||''}</small></td>
          <td>${stBadge}</td>
          <td>${devBadge}</td>
          <td>${devInfo}</td>
          <td>${seen}</td>
          <td>${v.bound_email||'-'}</td>
          <td style="display:flex;gap:6px;">
            <button class="warn" onclick="unbindKey('${k}')">Unbind</button>
            <button class="danger" onclick="revokeKey('${k}')">Revoke</button>
            <button class="sec" style="border:1px solid #EF4444;color:#FCA5A5;" onclick="deleteKey('${k}')">លុប</button>
          </td>
        </tr>`;
      }
    }
    loadKeys();
  </script>
</body>
</html>"""
    return html.replace("__DB_WARNING__", db_warn)


@app.post("/api/videos/upload")
async def upload_videos(files: List[UploadFile] = File(...), ctx: dict = Depends(verify_device_access)) -> dict:
    uploaded = []
    for file in files:
        ext = Path(file.filename or "video.mp4").suffix or ".mp4"
        dest = settings.UPLOAD_DIR / f"{uuid.uuid4().hex[:12]}{ext}"
        with dest.open("wb") as buffer:
            shutil.copyfileobj(file.file, buffer, length=4 * 1024 * 1024)
        uploaded.append(register_video(dest, file.filename or dest.name))
    return {"videos": uploaded}


@app.post("/api/videos/split")
def split_video(body: SplitRequest, ctx: dict = Depends(verify_device_access)) -> dict:
    try:
        parts = split_video_segments(body.video_id, body.segment_seconds)
        return {"videos": parts}
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/videos/merge")
def merge_video_list(body: MergeRequest, ctx: dict = Depends(verify_device_access)) -> dict:
    try:
        merged = merge_videos(body.video_ids, body.output_name)
        return {"video": merged}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/tools/split/start")
def tools_split_start(body: ToolsSplitRequest, ctx: dict = Depends(verify_device_access)) -> dict:
    total_sec = (max(0, body.hours) * 3600) + (max(0, body.minutes) * 60) + max(0, body.seconds)
    if total_sec < 5:
        raise HTTPException(status_code=400, detail="សូមកំណត់រយៈពេលកាត់យ៉ាងតិច 5 វិនាទី")
    return start_tool_task(
        "split",
        split_media_bundle,
        target=body.target,
        video_id=body.video_id,
        srt_id=body.srt_id,
        segment_seconds=total_sec,
        output_dir=body.output_dir,
    )


@app.post("/api/tools/merge/start")
def tools_merge_start(body: ToolsMergeRequest, ctx: dict = Depends(verify_device_access)) -> dict:
    return start_tool_task(
        "merge",
        merge_media_bundle,
        target=body.target,
        video_ids=body.video_ids,
        srt_ids=body.srt_ids,
        auto_sort=body.auto_sort,
        output_name=body.output_name,
        output_dir=body.output_dir,
    )


@app.get("/api/tools/status/{task_id}")
def tools_task_status(task_id: str, ctx: dict = Depends(verify_device_access)) -> dict:
    t = TOOL_TASKS.get(task_id)
    if not t:
        raise HTTPException(status_code=404, detail="រកមិនឃើញកិច្ចការនេះទេ")
    return t


@app.post("/api/tools/open-folder")
def tools_open_folder(folder_path: str, ctx: dict = Depends(verify_device_access)) -> dict:
    p = Path(folder_path)
    if p.exists() and os.name == "nt":
        os.startfile(str(p))
        return {"opened": True}
    return {"opened": False}


@app.post("/api/tools/split")
def tools_split(body: ToolsSplitRequest, ctx: dict = Depends(verify_device_access)) -> dict:
    total_sec = (max(0, body.hours) * 3600) + (max(0, body.minutes) * 60) + max(0, body.seconds)
    if total_sec < 5:
        raise HTTPException(status_code=400, detail="សូមកំណត់រយៈពេលកាត់យ៉ាងតិច 5 វិនាទី")
    try:
        return split_media_bundle(
            target=body.target,
            video_id=body.video_id,
            srt_id=body.srt_id,
            segment_seconds=total_sec,
            output_dir=body.output_dir,
        )
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/tools/merge")
def tools_merge(body: ToolsMergeRequest, ctx: dict = Depends(verify_device_access)) -> dict:
    try:
        return merge_media_bundle(
            target=body.target,
            video_ids=body.video_ids,
            srt_ids=body.srt_ids,
            auto_sort=body.auto_sort,
            output_name=body.output_name,
            output_dir=body.output_dir,
        )
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/srt/download/{srt_id}")
def srt_download(srt_id: str, ctx: dict = Depends(verify_device_access)):
    rec = SRTS.get(srt_id)
    if not rec:
        raise HTTPException(status_code=404, detail="រកមិនឃើញ File SRT")
    return Response(
        content=rec["content"],
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{rec["name"]}"'},
    )


@app.post("/api/srt/upload")
async def upload_srt(file: UploadFile = File(...), ctx: dict = Depends(verify_device_access)) -> dict:
    raw_bytes = await file.read()
    content = raw_bytes.decode("utf-8-sig", errors="replace")
    return register_srt(content, file.filename or "subtitle.srt")


@app.post("/api/dubbing/prepare-prompt")
def dubbing_prepare_prompt(body: PreparePromptRequest, ctx: dict = Depends(verify_device_access)) -> dict:
    try:
        return prepare_gemini_web_prompt(
            video_id=body.video_id,
            mode=body.mode,
            source_mode=body.source_mode,
            srt_id=body.srt_id,
            custom_prompt=body.custom_prompt,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/dubbing/start")
def dubbing_start(body: StartDubbingRequest, ctx: dict = Depends(verify_device_access)) -> dict:
    try:
        job = start_dubbing_job(
            video_id=body.video_id,
            mode=body.mode,
            keep_bgm=body.keep_bgm,
            bgm_volume=body.bgm_volume,
            source_mode=body.source_mode,
            srt_id=body.srt_id,
            custom_prompt=body.custom_prompt,
            script_text=body.script_text,
        )
        return {"job_id": job.job_id, "status": job.status}
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/dubbing/status/{job_id}")
def dubbing_status(job_id: str, ctx: dict = Depends(verify_device_access)) -> dict:
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="រកមិនឃើញកិច្ចការនេះទេ")
    srt_preview = ""
    if job.srt_output_path and job.srt_output_path.exists():
        srt_preview = job.srt_output_path.read_text(encoding="utf-8")
    return {
        "job_id": job.job_id,
        "video_id": job.video_id,
        "filename": job.filename,
        "mode": job.mode,
        "status": job.status,
        "step_index": job.step_index,
        "progress": job.progress,
        "status_label_km": job.status_label_km,
        "segments_count": job.segments_count,
        "srt_preview": srt_preview,
        "metadata": job.metadata,
        "error": job.error,
    }


@app.post("/api/dubbing/cancel/{job_id}")
def dubbing_cancel(job_id: str, ctx: dict = Depends(verify_device_access)) -> dict:
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="រកមិនឃើញកិច្ចការនេះទេ")
    job.cancelled = True
    job.status = "cancelled"
    job.progress = 0
    job.status_label_km = "បានបោះបង់ដំណើរការ"
    return {"job_id": job.job_id, "cancelled": True}


@app.get("/api/dubbing/download/{job_id}")
def dubbing_download(job_id: str, ctx: dict = Depends(verify_device_access)):
    job = JOBS.get(job_id)
    if not job or not job.output_path or not job.output_path.exists():
        raise HTTPException(status_code=404, detail="វីដេអូមិនទាន់រួចរាល់ទេ")
    return FileResponse(
        path=str(job.output_path),
        media_type="video/mp4",
        filename=f"{Path(job.filename).stem}_Khmer_Cinema.mp4",
    )


@app.get("/api/dubbing/srt/{job_id}")
def dubbing_srt_download(job_id: str, ctx: dict = Depends(verify_device_access)):
    job = JOBS.get(job_id)
    if not job or not job.srt_output_path or not job.srt_output_path.exists():
        raise HTTPException(status_code=404, detail="File SRT មិនទាន់រួចរាល់ទេ")
    return FileResponse(
        path=str(job.srt_output_path),
        media_type="text/plain; charset=utf-8",
        filename=f"{Path(job.filename).stem}_Khmer_MF.srt",
    )


@app.get("/api/videos/thumbnail/{video_id}")
def video_thumbnail(video_id: str):
    rec = VIDEOS.get(video_id)
    if not rec or not rec.get("thumb_path") or not Path(rec["thumb_path"]).exists():
        raise HTTPException(status_code=404, detail="រកមិនឃើញរូបភាព")
    return FileResponse(path=rec["thumb_path"], media_type="image/jpeg")


@app.get("/api/videos/original/{video_id}")
def original_stream(video_id: str, ctx: dict = Depends(verify_device_access)):
    rec = VIDEOS.get(video_id)
    if not rec or not Path(rec["path"]).exists():
        raise HTTPException(status_code=404, detail="រកមិនឃើញវីដេអូ")
    return FileResponse(path=rec["path"], media_type="video/mp4")
