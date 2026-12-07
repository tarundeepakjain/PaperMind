from fastapi import APIRouter, Depends
from fastapi.security import HTTPAuthorizationCredentials
from app.auth import security, get_current_user
from app.services.llm import LLMService
from app.config import settings

router = APIRouter(
    prefix="/models",
    tags=["models"],
)


@router.get("")
async def list_models(
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    """
    Returns Gemini models supported by the current backend configuration.
    """
    get_current_user(credentials)
    models = LLMService.get_available_models(verify_live=True)
    default_model = next(
        (m["id"] for m in models if m.get("is_default")),
        settings.DEFAULT_LLM_MODEL,
    )
    return {
        "default_model": default_model,
        "models": models,
    }
