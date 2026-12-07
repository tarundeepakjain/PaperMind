from typing import Optional


class GeminiAPIError(RuntimeError):
    """Normalized, user-safe exception for Gemini generation and embedding failures."""

    def __init__(
        self,
        message: str,
        status_code: int = 502,
        error_type: str = "ai_error",
    ):
        super().__init__(message)
        self.status_code = status_code
        self.error_type = error_type


def is_transient_rate_or_server_error(exc: Exception) -> bool:
    code = getattr(exc, "code", None)
    if code in (429, 503, 504):
        return True
    raw = str(exc).lower()
    return (
        "429" in raw
        or "resource_exhausted" in raw
        or "rate limit" in raw
        or "503" in raw
        or "unavailable" in raw
    )


def classify_gemini_error(
    exc: Exception,
    operation: str = "generation",
    model_id: Optional[str] = None,
) -> GeminiAPIError:
    if isinstance(exc, GeminiAPIError):
        return exc

    code = getattr(exc, "code", None)
    raw = str(exc)
    raw_lower = raw.lower()
    model_label = model_id or "the selected Gemini model"

    if (
        code == 429
        or "429" in raw_lower
        or "resource_exhausted" in raw_lower
        or "quota" in raw_lower
        or "rate limit" in raw_lower
    ):
        if operation == "embedding":
            return GeminiAPIError(
                "Gemini embedding rate limit or quota reached. Please wait a minute before uploading or searching again.",
                status_code=429,
                error_type="embedding_quota",
            )
        return GeminiAPIError(
            f"Rate limit or quota reached for {model_label}. Please wait a moment or switch to another model.",
            status_code=429,
            error_type="llm_quota",
        )

    if (
        code == 404
        or "404" in raw_lower
        or "not_found" in raw_lower
        or "is not found" in raw_lower
        or "not supported for generatecontent" in raw_lower
    ):
        return GeminiAPIError(
            f"Model '{model_label}' is unavailable for your Gemini API key. Please select another model.",
            status_code=400,
            error_type="model_unavailable",
        )

    if (
        code in (401, 403)
        or "api_key_invalid" in raw_lower
        or "permission_denied" in raw_lower
        or "unauthorized" in raw_lower
    ):
        return GeminiAPIError(
            "Gemini API authentication failed. Please check your backend GEMINI_API_KEY (or task-specific Gemini key) configuration.",
            status_code=502,
            error_type="auth_error",
        )

    if (
        code in (503, 504)
        or "503" in raw_lower
        or "504" in raw_lower
        or "overloaded" in raw_lower
        or "timed out" in raw_lower
        or "timeout" in raw_lower
    ):
        return GeminiAPIError(
            f"Gemini model '{model_label}' is temporarily busy or overloaded. Please try again in a few seconds or switch to another model.",
            status_code=503,
            error_type="service_unavailable",
        )

    if operation == "embedding":
        return GeminiAPIError(
            "Failed to generate document embeddings via Gemini API. Please try again.",
            status_code=502,
            error_type="embedding_error",
        )

    return GeminiAPIError(
        f"Gemini request failed for {model_label}. Please try again.",
        status_code=502,
        error_type="ai_error",
    )
