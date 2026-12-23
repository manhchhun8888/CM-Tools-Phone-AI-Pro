from pathlib import Path
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    APP_NAME: str = "CM Tools AI Pro"
    API_VERSION: str = "1.0.0"
    SECRET_KEY: str = "cm-tools-ai-pro-secret-change-in-prod"
    ADMIN_SECRET: str = "cm-admin-secret-2026"
    DEVICE_PEPPER: str = "cm-device-pepper-change-in-prod"
    CORS_ORIGINS: str = "http://localhost:8081,http://127.0.0.1:8081"
    DATABASE_URL: str = ""

    GEMINI_API_KEY: str = ""
    ELEVENLABS_API_KEY: str = ""

    DEVICE_TOKEN_TTL_SECONDS: int = 86400
    OFFLINE_GRACE_TTL_SECONDS: int = 43200

    BASE_DIR: Path = Path(__file__).resolve().parent.parent
    STORAGE_DIR: Path = BASE_DIR / "storage"
    UPLOAD_DIR: Path = STORAGE_DIR / "uploads"
    WORK_DIR: Path = STORAGE_DIR / "work"
    OUTPUT_DIR: Path = STORAGE_DIR / "outputs"
    DB_FILE: Path = STORAGE_DIR / "licenses.json"
    SQLITE_DB_FILE: Path = STORAGE_DIR / "cm_tools.db"
    ED25519_PRIVATE_KEY_FILE: Path = STORAGE_DIR / "ed25519_private.pem"

    FFMPEG_BIN: str = "ffmpeg"
    FFPROBE_BIN: str = "ffprobe"

    SAMPLE_RATE: int = 48000
    TARGET_LUFS: float = -14.0
    MAX_TEMPO_SPEEDUP: float = 2.20

    model_config = {"env_file": ".env", "extra": "ignore"}

    def cors_origin_list(self) -> list[str]:
        origins = [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]
        return origins or ["*"]


settings = Settings()
for _d in (settings.STORAGE_DIR, settings.UPLOAD_DIR, settings.WORK_DIR, settings.OUTPUT_DIR):
    _d.mkdir(parents=True, exist_ok=True)
