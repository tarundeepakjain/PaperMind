import os
import re
from typing import Optional
from urllib.parse import quote
import httpx
from app.config import settings


class StorageError(Exception):
    """Raised when a Supabase Storage operation fails."""

    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.status_code = status_code


class StorageNotFoundError(StorageError):
    """Raised when an object does not exist in Supabase Storage."""

    def __init__(self, message: str = "Document file not found in storage."):
        super().__init__(message, status_code=404)


class StorageService:
    """Client for private Supabase Storage bucket operations."""

    @staticmethod
    def build_storage_path(user_id: str, document_id: str, filename: str) -> str:
        """
        Builds a collision-free object key scoped to the user and document ID.
        Example: '{user_id}/{document_id}/research_paper.pdf'
        """
        base = os.path.basename(filename or "document.pdf").strip()
        sanitized = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._")
        if not sanitized:
            sanitized = "document.pdf"
        if not sanitized.lower().endswith(".pdf"):
            sanitized = f"{sanitized}.pdf"
        if len(sanitized) > 120:
            stem, ext = os.path.splitext(sanitized)
            sanitized = f"{stem[: 120 - len(ext)]}{ext}"
        return f"{user_id}/{document_id}/{sanitized}"

    @staticmethod
    def _headers(user_token: str, content_type: Optional[str] = None) -> dict[str, str]:
        """
        Builds Supabase Storage headers.
        Uses SUPABASE_SERVICE_ROLE_KEY if configured on the backend, otherwise uses
        the authenticated user's JWT so Storage RLS policies are enforced.
        """
        auth_token = settings.SUPABASE_SERVICE_ROLE_KEY or user_token
        api_key = settings.SUPABASE_SERVICE_ROLE_KEY or settings.SUPABASE_ANON_KEY
        headers = {
            "Authorization": f"Bearer {auth_token}",
            "apikey": api_key,
        }
        if content_type:
            headers["Content-Type"] = content_type
        return headers

    @staticmethod
    def _object_url(bucket: str, storage_path: str) -> str:
        encoded_path = quote(storage_path, safe="/")
        base_url = settings.SUPABASE_URL.rstrip("/")
        return f"{base_url}/storage/v1/object/{bucket}/{encoded_path}"

    @classmethod
    async def upload_pdf(
        cls,
        file_bytes: bytes,
        storage_path: str,
        user_token: str,
        bucket: Optional[str] = None,
    ) -> None:
        target_bucket = bucket or settings.SUPABASE_STORAGE_BUCKET
        url = cls._object_url(target_bucket, storage_path)
        headers = cls._headers(user_token, content_type="application/pdf")
        headers["x-upsert"] = "false"

        try:
            async with httpx.AsyncClient(timeout=60.0) as client:
                resp = await client.post(url, content=file_bytes, headers=headers)
        except httpx.TimeoutException as exc:
            raise StorageError("Timed out uploading PDF to storage.", status_code=504) from exc
        except httpx.HTTPError as exc:
            raise StorageError(f"Storage upload network error: {exc}", status_code=502) from exc

        if resp.status_code not in (200, 201):
            detail = _extract_error_message(resp)
            raise StorageError(
                f"Failed to store PDF in private storage ({resp.status_code}): {detail}",
                status_code=502,
            )

    @classmethod
    async def download_pdf(
        cls,
        storage_path: str,
        user_token: str,
        bucket: Optional[str] = None,
    ) -> bytes:
        target_bucket = bucket or settings.SUPABASE_STORAGE_BUCKET
        url = cls._object_url(target_bucket, storage_path)
        headers = cls._headers(user_token)

        try:
            async with httpx.AsyncClient(timeout=60.0) as client:
                resp = await client.get(url, headers=headers)
        except httpx.TimeoutException as exc:
            raise StorageError("Timed out retrieving PDF from storage.", status_code=504) from exc
        except httpx.HTTPError as exc:
            raise StorageError(f"Storage retrieval network error: {exc}", status_code=502) from exc

        if resp.status_code == 404 or (
            resp.status_code == 400 and "not found" in resp.text.lower()
        ):
            raise StorageNotFoundError("Original PDF file is missing from storage.")

        if resp.status_code != 200:
            detail = _extract_error_message(resp)
            raise StorageError(
                f"Failed to retrieve PDF from storage ({resp.status_code}): {detail}",
                status_code=502,
            )

        return resp.content

    @classmethod
    async def create_signed_url(
        cls,
        storage_path: str,
        user_token: str,
        bucket: Optional[str] = None,
        expires_in: Optional[int] = None,
    ) -> str:
        target_bucket = bucket or settings.SUPABASE_STORAGE_BUCKET
        ttl = expires_in or settings.PDF_SIGNED_URL_EXPIRES_IN
        encoded_path = quote(storage_path, safe="/")
        base_url = settings.SUPABASE_URL.rstrip("/")
        url = f"{base_url}/storage/v1/object/sign/{target_bucket}/{encoded_path}"
        headers = cls._headers(user_token, content_type="application/json")

        try:
            async with httpx.AsyncClient(timeout=20.0) as client:
                resp = await client.post(url, json={"expiresIn": ttl}, headers=headers)
        except httpx.TimeoutException as exc:
            raise StorageError("Timed out generating signed URL.", status_code=504) from exc
        except httpx.HTTPError as exc:
            raise StorageError(f"Signed URL network error: {exc}", status_code=502) from exc

        if resp.status_code == 404 or (
            resp.status_code == 400 and "not found" in resp.text.lower()
        ):
            raise StorageNotFoundError("Original PDF file is missing from storage.")

        if resp.status_code != 200:
            detail = _extract_error_message(resp)
            raise StorageError(
                f"Failed to create signed PDF URL ({resp.status_code}): {detail}",
                status_code=502,
            )

        data = resp.json()
        signed_path = data.get("signedURL") or data.get("signedUrl") or ""
        if not signed_path:
            raise StorageError("Storage service did not return a signed URL.", status_code=502)

        if signed_path.startswith("http://") or signed_path.startswith("https://"):
            return signed_path
        if signed_path.startswith("/storage/v1"):
            return f"{base_url}{signed_path}"
        if not signed_path.startswith("/"):
            signed_path = f"/{signed_path}"
        return f"{base_url}/storage/v1{signed_path}"

    @classmethod
    async def delete_pdf(
        cls,
        storage_path: str,
        user_token: str,
        bucket: Optional[str] = None,
    ) -> bool:
        target_bucket = bucket or settings.SUPABASE_STORAGE_BUCKET
        url = cls._object_url(target_bucket, storage_path)
        headers = cls._headers(user_token)

        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.delete(url, headers=headers)
        except httpx.TimeoutException as exc:
            raise StorageError("Timed out deleting PDF from storage.", status_code=504) from exc
        except httpx.HTTPError as exc:
            raise StorageError(f"Storage delete network error: {exc}", status_code=502) from exc

        if resp.status_code in (200, 204):
            return True
        if resp.status_code == 404 or (
            resp.status_code == 400 and "not found" in resp.text.lower()
        ):
            return False

        detail = _extract_error_message(resp)
        raise StorageError(
            f"Failed to delete PDF from storage ({resp.status_code}): {detail}",
            status_code=502,
        )


def _extract_error_message(resp: httpx.Response) -> str:
    try:
        payload = resp.json()
        if isinstance(payload, dict):
            return str(payload.get("message") or payload.get("error") or payload)
    except Exception:
        pass
    return resp.text[:300] if resp.text else "Unknown storage error"
