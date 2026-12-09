import asyncio
import inspect
import re
from typing import List, Optional
from google import genai
from google.genai import types
from app.config import settings
from app.services.ai_errors import (
    classify_gemini_error,
    is_transient_rate_or_server_error,
)

_RETRY_IN_RE = re.compile(
    r"(?:retry\s+(?:in|after)\s+|\"retryDelay\"\s*:\s*\")(\d+(?:\.\d+)?)\s*s",
    re.IGNORECASE,
)


def extract_retry_delay_seconds(exc: Exception) -> Optional[float]:
    """
    Parses Gemini's server-suggested retry delay (e.g. 'Please retry in 23.4s')
    clamped safely to [2.0, 65.0] seconds.
    """
    match = _RETRY_IN_RE.search(str(exc))
    if not match:
        return None
    try:
        seconds = float(match.group(1))
    except ValueError:
        return None
    return min(65.0, max(2.0, seconds + 1.0))


class EmbeddingService:
    _clients: dict[str, genai.Client] = {}
    _indexing_locks: dict[int, asyncio.Lock] = {}
    # Free-tier TPM-safe batch caps (~3,000 tokens max per request)
    _BATCH_SIZE: int = 20
    _MAX_BATCH_CHARS: int = 12_000
    _INTER_BATCH_DELAY: float = 1.5
    _RETRY_DELAYS: tuple[float, ...] = (1.5, 3.5)
    _BACKGROUND_RETRY_DELAYS: tuple[float, ...] = (5.0, 15.0, 30.0, 45.0)

    @classmethod
    def _get_client(cls) -> genai.Client:
        """
        Returns a cached Gemini API client for the embedding task key
        (GEMINI_EMBEDDING_API_KEY or fallback GEMINI_API_KEY).
        """
        api_key = settings.get_gemini_api_key("embedding")
        client = cls._clients.get(api_key)
        if client is None:
            client = genai.Client(api_key=api_key)
            cls._clients[api_key] = client
        return client

    @classmethod
    def _get_indexing_lock(cls) -> asyncio.Lock:
        """
        Returns an event-loop-scoped lock so background PDF indexing jobs queue
        sequentially instead of tripping free-tier RPM/TPM limits in parallel,
        while foreground search queries remain unblocked.
        """
        loop_id = id(asyncio.get_running_loop())
        lock = cls._indexing_locks.get(loop_id)
        if lock is None:
            lock = asyncio.Lock()
            cls._indexing_locks[loop_id] = lock
        return lock

    @classmethod
    def _iter_batches(cls, texts: List[str]) -> List[List[str]]:
        """
        Groups texts into batches bounded by both _BATCH_SIZE and _MAX_BATCH_CHARS
        to stay comfortably within free-tier tokens-per-minute limits.
        """
        batches: List[List[str]] = []
        current: List[str] = []
        current_chars = 0

        for text in texts:
            text_len = len(text)
            would_exceed_count = len(current) >= cls._BATCH_SIZE
            would_exceed_chars = current and (current_chars + text_len > cls._MAX_BATCH_CHARS)
            if would_exceed_count or would_exceed_chars:
                batches.append(current)
                current = []
                current_chars = 0
            current.append(text)
            current_chars += text_len

        if current:
            batches.append(current)
        return batches

    @classmethod
    async def _embed_with_retry(
        cls,
        contents: str | List[str],
        retry_delays: Optional[tuple[float, ...]] = None,
    ):
        client = cls._get_client()
        delays = cls._RETRY_DELAYS if retry_delays is None else retry_delays
        attempts = len(delays) + 1
        last_exc: Exception | None = None

        for attempt in range(attempts):
            try:
                return await client.aio.models.embed_content(
                    model=settings.EMBEDDING_MODEL_NAME,
                    contents=contents,
                    config=types.EmbedContentConfig(output_dimensionality=384),
                )
            except Exception as exc:
                last_exc = exc
                if attempt < len(delays) and is_transient_rate_or_server_error(exc):
                    suggested = extract_retry_delay_seconds(exc)
                    wait_seconds = suggested if suggested is not None else delays[attempt]
                    await asyncio.sleep(wait_seconds)
                    continue
                raise classify_gemini_error(
                    exc,
                    operation="embedding",
                    model_id=settings.EMBEDDING_MODEL_NAME,
                ) from exc

        assert last_exc is not None
        raise classify_gemini_error(
            last_exc,
            operation="embedding",
            model_id=settings.EMBEDDING_MODEL_NAME,
        )

    @classmethod
    async def get_embedding(cls, text: str) -> List[float]:
        """
        Generates a 384-dimensional vector embedding for a single text query
        using Gemini's configured embedding model asynchronously (non-blocking).
        """
        response = await cls._embed_with_retry(text)
        return response.embeddings[0].values

    @classmethod
    async def get_embeddings(
        cls,
        texts: List[str],
        *,
        background: bool = False,
        retry_delays: Optional[tuple[float, ...]] = None,
        inter_batch_delay: Optional[float] = None,
    ) -> List[List[float]]:
        """
        Generates 384-dimensional vector embeddings for a list of text chunks in
        TPM-safe paced batches asynchronously. When background=True, serializes
        across concurrent PDF indexing jobs and uses longer 429 cooldown retries.
        """
        if not texts:
            return []

        batches = cls._iter_batches(texts)
        effective_delays = (
            retry_delays
            if retry_delays is not None
            else (cls._BACKGROUND_RETRY_DELAYS if background else cls._RETRY_DELAYS)
        )
        effective_pacing = (
            cls._INTER_BATCH_DELAY if inter_batch_delay is None else inter_batch_delay
        )

        async def _run_batches() -> List[List[float]]:
            all_embeddings: List[List[float]] = []
            for idx, batch in enumerate(batches):
                if idx > 0 and effective_pacing > 0:
                    await asyncio.sleep(effective_pacing)
                response = await cls._embed_with_retry(batch, retry_delays=effective_delays)
                all_embeddings.extend([emb.values for emb in response.embeddings])
            return all_embeddings

        if background:
            async with cls._get_indexing_lock():
                return await _run_batches()

        return await _run_batches()

    @classmethod
    async def get_embeddings_background(cls, texts: List[str]) -> List[List[float]]:
        """
        Delegates to get_embeddings with free-tier background pacing and cooldown
        retries, while remaining compatible with monkeypatched test doubles.
        """
        if not texts:
            return []
        try:
            sig = inspect.signature(cls.get_embeddings)
            if "background" in sig.parameters:
                return await cls.get_embeddings(texts, background=True)
        except (TypeError, ValueError):
            pass
        return await cls.get_embeddings(texts)
