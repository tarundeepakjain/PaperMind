import asyncio
from typing import List
from google import genai
from google.genai import types
from app.config import settings
from app.services.ai_errors import (
    classify_gemini_error,
    is_transient_rate_or_server_error,
)


class EmbeddingService:
    _clients: dict[str, genai.Client] = {}
    _BATCH_SIZE: int = 100
    _RETRY_DELAYS: tuple[float, ...] = (1.5, 3.5)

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
    async def _embed_with_retry(cls, contents: str | List[str]):
        client = cls._get_client()
        attempts = len(cls._RETRY_DELAYS) + 1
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
                if attempt < len(cls._RETRY_DELAYS) and is_transient_rate_or_server_error(exc):
                    await asyncio.sleep(cls._RETRY_DELAYS[attempt])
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
    async def get_embeddings(cls, texts: List[str]) -> List[List[float]]:
        """
        Generates 384-dimensional vector embeddings for a list of text chunks in batches asynchronously.
        """
        if not texts:
            return []

        all_embeddings: List[List[float]] = []
        for start in range(0, len(texts), cls._BATCH_SIZE):
            batch = texts[start : start + cls._BATCH_SIZE]
            response = await cls._embed_with_retry(batch)
            all_embeddings.extend([emb.values for emb in response.embeddings])
        return all_embeddings
