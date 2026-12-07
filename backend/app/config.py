import os
from typing import Dict, List, Optional
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # App Settings
    HOST: str = "0.0.0.0"
    PORT: int = 8000
    ENVIRONMENT: str = "production"

    # CORS — comma-separated list of allowed frontend origins
    # e.g. CORS_ORIGINS="http://localhost:3000,https://papermind.vercel.app"
    CORS_ORIGINS: str = "http://localhost:3000,https://*.vercel.app"

    # Supabase Settings
    DATABASE_URL: str
    SUPABASE_URL: str
    SUPABASE_ANON_KEY: str
    SUPABASE_JWT_SECRET: str
    SUPABASE_SERVICE_ROLE_KEY: Optional[str] = None
    SUPABASE_STORAGE_BUCKET: str = "papermind-documents"

    # PDF Upload & Storage Settings
    MAX_PDF_FILE_SIZE_BYTES: int = 50 * 1024 * 1024  # 50 MB
    PDF_SIGNED_URL_EXPIRES_IN: int = 300  # 5 minutes

    # AI Settings (centralized model & task-scoped API key configuration)
    GEMINI_API_KEY: str
    GEMINI_EMBEDDING_API_KEY: Optional[str] = None
    GEMINI_CHAT_API_KEY: Optional[str] = None
    GEMINI_READER_API_KEY: Optional[str] = None
    GEMINI_ANALYSIS_API_KEY: Optional[str] = None
    GEMINI_REVIEW_API_KEY: Optional[str] = None
    EMBEDDING_MODEL_NAME: str = "gemini-embedding-001"
    GEMINI_CHAT_MODEL: str = "gemini-3.8-flash"
    GEMINI_READER_MODEL: str = "gemini-3.5-flash-lite"
    GEMINI_ANALYSIS_MODEL: str = "gemini-3.8-flash"
    GEMINI_REVIEW_MODEL: str = "gemini-3.8-flash"
    GEMINI_FALLBACK_MODEL: str = "gemini-3.5-flash-lite"
    DEFAULT_LLM_MODEL: str = "gemini-3.8-flash"
    SUPPORTED_LLM_MODELS: str = (
        "gemini-3.8-flash:Gemini 3.8 Flash,"
        "gemini-3.5-flash-lite:Gemini 3.5 Flash-Lite,"
        "gemini-2.5-flash:Gemini 2.5 Flash"
    )

    def get_gemini_api_key(self, task: str = "default") -> str:
        """
        Resolves the Gemini API key for a given task ('embedding', 'chat', 'reader',
        'analysis', 'review', 'models', 'default'), falling back to GEMINI_API_KEY when unset.
        """
        task_key_map = {
            "embedding": self.GEMINI_EMBEDDING_API_KEY,
            "chat": self.GEMINI_CHAT_API_KEY,
            "reader": self.GEMINI_READER_API_KEY,
            "analysis": self.GEMINI_ANALYSIS_API_KEY,
            "review": self.GEMINI_REVIEW_API_KEY,
            "models": self.GEMINI_CHAT_API_KEY,
        }
        candidate = (task_key_map.get(task) or "").strip()
        return candidate if candidate else self.GEMINI_API_KEY

    def get_gemini_model(self, task: str = "default") -> str:
        """
        Resolves the designated Gemini model for a given task so each key uses its
        respective model, and falls back to GEMINI_FALLBACK_MODEL when using GEMINI_API_KEY.
        """
        if task == "embedding":
            return self.EMBEDDING_MODEL_NAME

        task_key_map = {
            "chat": self.GEMINI_CHAT_API_KEY,
            "reader": self.GEMINI_READER_API_KEY,
            "analysis": self.GEMINI_ANALYSIS_API_KEY,
            "review": self.GEMINI_REVIEW_API_KEY,
        }
        task_model_map = {
            "chat": self.GEMINI_CHAT_MODEL,
            "reader": self.GEMINI_READER_MODEL,
            "analysis": self.GEMINI_ANALYSIS_MODEL,
            "review": self.GEMINI_REVIEW_MODEL,
            "models": self.GEMINI_FALLBACK_MODEL,
            "default": self.GEMINI_FALLBACK_MODEL,
        }
        if task in task_key_map:
            dedicated_key = (task_key_map.get(task) or "").strip()
            if dedicated_key:
                return task_model_map[task]
            return self.GEMINI_FALLBACK_MODEL
        return task_model_map.get(task, self.GEMINI_FALLBACK_MODEL)

    @property
    def cors_origins_list(self) -> List[str]:
        """Parse CORS_ORIGINS env var into a list of origins."""
        return [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]

    @property
    def configured_llm_models(self) -> List[Dict[str, object]]:
        """Parse SUPPORTED_LLM_MODELS into structured model descriptors."""
        models: List[Dict[str, object]] = []
        seen: set[str] = set()
        for entry in self.SUPPORTED_LLM_MODELS.split(","):
            item = entry.strip()
            if not item:
                continue
            if ":" in item:
                model_id, display_name = item.split(":", 1)
                model_id = model_id.strip()
                display_name = display_name.strip()
            else:
                model_id = item
                display_name = item
            if not model_id or model_id in seen:
                continue
            seen.add(model_id)
            models.append(
                {
                    "id": model_id,
                    "name": display_name,
                    "is_default": model_id == self.DEFAULT_LLM_MODEL,
                }
            )

        if self.DEFAULT_LLM_MODEL and self.DEFAULT_LLM_MODEL not in seen:
            models.insert(
                0,
                {
                    "id": self.DEFAULT_LLM_MODEL,
                    "name": self.DEFAULT_LLM_MODEL,
                    "is_default": True,
                },
            )
            seen.add(self.DEFAULT_LLM_MODEL)
        elif models and not any(m["is_default"] for m in models):
            models[0]["is_default"] = True

        for extra_model in (
            self.GEMINI_CHAT_MODEL,
            self.GEMINI_READER_MODEL,
            self.GEMINI_ANALYSIS_MODEL,
            self.GEMINI_REVIEW_MODEL,
            self.GEMINI_FALLBACK_MODEL,
        ):
            mid = (extra_model or "").strip()
            if mid and mid not in seen:
                seen.add(mid)
                models.append(
                    {
                        "id": mid,
                        "name": mid,
                        "is_default": False,
                    }
                )

        return models

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


# Instantiate settings. We load them dynamically.
# For local dev or tests, we support fallback env loading
settings = Settings(
    _env_file=os.path.join(os.path.dirname(os.path.dirname(__file__)), ".env")
)
