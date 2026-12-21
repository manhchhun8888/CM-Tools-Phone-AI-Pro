# CM Tools AI Pro — Cinema-Grade Mobile Dubbing (iOS & Android)

## 1. Architecture Overview
- **`backend/` (Python FastAPI + FFmpeg + Gemini + Edge-TTS)**:
  - **Zero-Drift Lip/Speech Timestamp Engine (`app/cinema_sync.py`)**:
    - Separates **Vocals** vs **BGM + SFX** (`demucs` when installed, or FFmpeg stereo center-attenuation fallback).
    - Detects exact speech islands `[start_ms, end_ms]` and silent gaps via energy VAD.
    - Uses **Gemini Multimodal** to transcribe, diarize (`male` / `female` / `narrator`), and translate into natural spoken Khmer constrained to the exact syllable budget of `(end_ms - start_ms)`.
    - Synthesizes Khmer neural voices (`km-KH-PisethNeural` / `km-KH-SreymomNeural`), trims leading/trailing silence, pitch-preservingly fits duration (`atempo`), and places each segment at its **exact absolute `start_ms` sample index** on a zeroed 48kHz stereo buffer—guaranteeing **0ms cumulative drift** and **100% pure silence in silent gaps**.
    - Masters audio in **Cinema Style**: smooth sidechain auto-ducking of BGM during dialogue, cinema vocal EQ, `-14 LUFS` loudness normalization, and lossless `-c:v copy` HD video muxing.
  - **1-Key-1-Account License Security (`app/auth.py`)**:
    - Demo Keys included out of the box: `CM-PRO-2026` (30 days) and `CM-VIP-007` (7 days).

- **`mobile/` (React Native + Expo + Production PWA)**:
  - Sequential Cinema UI matching all screens:
    1. Google Sign-In (+ Sign in with Apple for iOS App Store compliance)
    2. License Key Activation Gate (Strict 1-Key = 1-Device binding + Ed25519 offline grace token)
    3. Main Cinema Dashboard: Video Preview Player with live **`[ដើម | Dubbed]`** A/B toggle, Batch Video Import, Split (`កាត់ជាកង់`), Merge (`ផ្តុំចូលគ្នា`), Keep Original BGM + Volume Presets, 4-Step Processing Modal (`ប្រុស/ស្រី` vs `សម្រាយ`), and HD Gallery Export.

## 2. Running Locally (Development Only)
> **Note:** `start_app.bat` is strictly for local PC development and is not needed in production.

### Backend
```powershell
cd backend
.\.venv\Scripts\activate
copy .env.example .env   # Add your GEMINI_API_KEY, ADMIN_SECRET, DEVICE_PEPPER
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

### Mobile / Web App (Dev)
```powershell
cd mobile
npx expo start
```
Scan the QR code with **Expo Go** on iPhone or Android (set `EXPO_PUBLIC_API_URL` in `mobile/.env` or use the Server URL modal).

## 3. Production PWA Build & Deploy (No Local PC Required)

### A. Deploy Backend (HTTPS — Railway / Render / Fly.io / VPS)
1. Set environment variables on your backend host (see `backend/.env.example`):
   - `GEMINI_API_KEY=<your-gemini-key>`
   - `SECRET_KEY=<strong-random-jwt-secret>`
   - `ADMIN_SECRET=<strong-admin-secret>`
   - `DEVICE_PEPPER=<strong-random-device-pepper>`
   - `CORS_ORIGINS=https://your-pwa-domain.com`
2. Ensure `ffmpeg` is installed on the host and start FastAPI behind HTTPS:
   ```bash
   uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 2
   ```
3. Manage license keys & bound devices at `https://your-api-domain.com/admin` (enter `X-Admin-Secret`).

### B. Build & Export Static PWA (`mobile/dist/`)
1. Create `mobile/.env` from `mobile/.env.example`:
   ```env
   EXPO_PUBLIC_API_URL=https://your-api-domain.com
   EXPO_PUBLIC_OFFLINE_PUBLIC_KEY=<base64-ed25519-public-key-from-/api/keys/public-key>
   ```
2. Export the production static PWA bundle:
   ```powershell
   cd mobile
   npm install
   npx tsc --noEmit
   npm run export:web
   ```
3. Deploy the generated `mobile/dist/` folder to any HTTPS static host (Cloudflare Pages, Vercel, Netlify, or Nginx).
   - `manifest.json`, `sw.js`, and `icons/icon-192.png` / `icon-512.png` are automatically bundled into `mobile/dist/`.
   - The Service Worker caches static UI assets only and **never** caches `/admin`, `/api/`, `/keys/`, or auth responses.

## 4. "Add to Home Screen" Verification Checklist (Android & iOS)
- [ ] **HTTPS Active**: Both PWA frontend and FastAPI backend are served over valid `https://` URLs.
- [ ] **Manifest & Icons**: In Chrome DevTools -> Application -> Manifest, verify `CM Tools AI Pro`, `display: "standalone"`, `#060913` theme color, and `192x192` / `512x512` icons load without errors.
- [ ] **Service Worker**: Verify `sw.js` is activated and `/admin` or `/api/keys/*` requests always hit the network.
- [ ] **Android Chrome**: Open the PWA URL -> tap menu (`⋮`) -> **Install app** / **Add to Home screen** -> launch from Home Screen and confirm no browser address bar appears.
- [ ] **iOS Safari**: Open the PWA URL in Safari -> tap **Share** -> **Add to Home Screen** -> launch from Home Screen and confirm `apple-mobile-web-app-capable` standalone mode and `Logo Ph.png` icon.
- [ ] **1-Key = 1-Device Check**: Activate a key on Device A -> attempt same key on Device B (must show Khmer `409 DEVICE_MISMATCH` error) -> Admin clicks **Unbind** in `/admin` -> Device B can activate.

## 5. Building Native App Store (.ipa) & Play Store (.aab)
```powershell
cd mobile
npm install -g eas-cli
eas login
eas build --platform ios --profile production      # App Store .ipa
eas build --platform android --profile production  # Play Store .aab
```
