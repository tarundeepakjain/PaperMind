import io
import os
import sys
import uuid
import fitz
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.main import app
from app.services.pdf_processor import PDFProcessor
from app.services.storage import StorageService, StorageError, StorageNotFoundError
from app.services.llm import LLMService, LLMGenerationError
from app.services.embeddings import EmbeddingService
import app.db as db
import app.routers.documents as doc_router
import app.routers.chats as chat_router
import app.routers.models as models_router


def make_sample_pdf(text: str = "PaperMind enables grounded PDF research with exact citations.") -> bytes:
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 72), text)
    page2 = doc.new_page()
    page2.insert_text((72, 72), "Second page discusses vector search and retrieval accuracy.")
    data = doc.tobytes()
    doc.close()
    return data


@pytest.fixture
def client(monkeypatch):
    import app.main as main_mod
    monkeypatch.setattr(main_mod, "init_db_pool", lambda: None)
    monkeypatch.setattr(main_mod, "close_db_pool", lambda: None)
    with TestClient(app, raise_server_exceptions=False) as c:
        yield c


def test_build_storage_path_handles_duplicates_and_sanitizes():
    uid = "user-123"
    doc1 = str(uuid.uuid4())
    doc2 = str(uuid.uuid4())

    p1 = StorageService.build_storage_path(uid, doc1, "../../My Paper (v1).pdf")
    p2 = StorageService.build_storage_path(uid, doc2, "../../My Paper (v1).pdf")

    assert p1 != p2
    assert p1.startswith(f"{uid}/{doc1}/")
    assert p2.startswith(f"{uid}/{doc2}/")
    assert ".." not in p1
    assert p1.endswith(".pdf")


def test_pdf_processor_extract_and_find_passage_rects():
    sample_text = "Attention mechanisms allow models to focus on relevant document passages."
    pdf_bytes = make_sample_pdf(sample_text)

    extracted = PDFProcessor.extract_document_data(pdf_bytes)
    assert extracted["total_pages"] == 2
    assert len(extracted["chunks"]) >= 2
    assert extracted["chunks"][0]["page_number"] == 1

    highlights = PDFProcessor.find_passage_rects(pdf_bytes, 1, sample_text)
    assert highlights["matched"] is True
    assert highlights["page_number"] == 1
    assert len(highlights["rects"]) > 0
    for r in highlights["rects"]:
        assert 0.0 <= r["x0"] <= r["x1"] <= 1.0
        assert 0.0 <= r["y0"] <= r["y1"] <= 1.0

    no_match = PDFProcessor.find_passage_rects(pdf_bytes, 1, "completely unrelated nonexistent phrase xyz")
    assert no_match["matched"] is False
    assert no_match["rects"] == []


def test_upload_validation_rejects_invalid_files(client, monkeypatch):
    monkeypatch.setattr(doc_router, "get_current_user", lambda _cred: {"id": "user-1"})

    headers = {"Authorization": "Bearer test-token"}

    # Non-PDF extension
    res = client.post(
        "/api/documents/upload",
        headers=headers,
        files={"file": ("notes.txt", b"hello", "text/plain")},
    )
    assert res.status_code == 400

    # Empty PDF
    res = client.post(
        "/api/documents/upload",
        headers=headers,
        files={"file": ("empty.pdf", b"", "application/pdf")},
    )
    assert res.status_code == 400

    # Invalid magic header
    res = client.post(
        "/api/documents/upload",
        headers=headers,
        files={"file": ("fake.pdf", b"NOT_A_PDF_HEADER", "application/pdf")},
    )
    assert res.status_code == 400


def test_upload_rollback_on_storage_and_embedding_failure(client, monkeypatch):
    monkeypatch.setattr(doc_router, "get_current_user", lambda _cred: {"id": "user-1"})
    pdf_bytes = make_sample_pdf()
    headers = {"Authorization": "Bearer test-token"}

    # 1. Storage upload failure must not create DB rows
    created_docs = []
    monkeypatch.setattr(db, "create_document", lambda **kw: created_docs.append(kw) or kw)

    async def fail_upload(**_kw):
        raise StorageError("Storage unavailable", status_code=502)

    monkeypatch.setattr(StorageService, "upload_pdf", fail_upload)

    res = client.post(
        "/api/documents/upload",
        headers=headers,
        files={"file": ("paper.pdf", pdf_bytes, "application/pdf")},
    )
    assert res.status_code == 502
    assert created_docs == []

    # 2. Embedding failure after storage upload must clean up storage & DB row
    deleted_storage = []
    deleted_db = []

    async def ok_upload(**_kw):
        return None

    async def fail_embeddings(_texts):
        raise RuntimeError("Embedding quota exceeded")

    async def track_delete_pdf(storage_path, user_token, bucket=None):
        deleted_storage.append((storage_path, bucket))
        return True

    monkeypatch.setattr(StorageService, "upload_pdf", ok_upload)
    monkeypatch.setattr(EmbeddingService, "get_embeddings", fail_embeddings)
    monkeypatch.setattr(StorageService, "delete_pdf", track_delete_pdf)
    monkeypatch.setattr(
        db,
        "create_document",
        lambda **kw: {
            "id": kw["document_id"],
            "user_id": kw["user_id"],
            "filename": kw["filename"],
            "storage_bucket": kw["storage_bucket"],
            "file_path": kw["file_path"],
            "file_size": kw["file_size"],
            "mime_type": kw["mime_type"],
            "processing_status": kw["processing_status"],
            "total_pages": kw["total_pages"],
            "processing_error": None,
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z",
        },
    )
    monkeypatch.setattr(
        db, "delete_document", lambda doc_id, user_id: deleted_db.append((doc_id, user_id)) or True
    )

    res = client.post(
        "/api/documents/upload?async_index=false",
        headers=headers,
        files={"file": ("paper.pdf", pdf_bytes, "application/pdf")},
    )
    assert res.status_code == 500
    assert len(deleted_db) == 1
    assert len(deleted_storage) == 1


def test_upload_content_isolation_and_deletion(client, monkeypatch):
    pdf_bytes = make_sample_pdf()
    storage_store = {}
    docs_store = {}
    chunks_store = {}

    active_user = {"id": "user-a"}
    monkeypatch.setattr(doc_router, "get_current_user", lambda _cred: active_user)

    async def mock_upload(file_bytes, storage_path, user_token, bucket=None):
        storage_store[(bucket, storage_path)] = file_bytes

    async def mock_download(storage_path, user_token, bucket=None):
        key = (bucket, storage_path)
        if key not in storage_store:
            raise StorageNotFoundError()
        return storage_store[key]

    async def mock_signed_url(storage_path, user_token, bucket=None, expires_in=300):
        if (bucket, storage_path) not in storage_store:
            raise StorageNotFoundError()
        return f"https://example.supabase.co/storage/v1/object/sign/{bucket}/{storage_path}?token=abc"

    async def mock_delete(storage_path, user_token, bucket=None):
        return storage_store.pop((bucket, storage_path), None) is not None

    async def mock_embeddings(texts):
        return [[0.1] * 384 for _ in texts]

    def mock_create_doc(**kw):
        doc = {
            "id": kw["document_id"],
            "user_id": kw["user_id"],
            "filename": kw["filename"],
            "storage_bucket": kw["storage_bucket"],
            "file_path": kw["file_path"],
            "file_size": kw["file_size"],
            "mime_type": kw["mime_type"],
            "processing_status": kw["processing_status"],
            "total_pages": kw["total_pages"],
            "processing_error": None,
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z",
        }
        docs_store[doc["id"]] = doc
        return doc

    def mock_update_status(document_id, user_id, processing_status, total_pages=None, processing_error=None):
        doc = docs_store[document_id]
        doc["processing_status"] = processing_status
        doc["processing_error"] = processing_error
        return doc

    def mock_get_doc(document_id, user_id):
        doc = docs_store.get(document_id)
        if doc and doc["user_id"] == user_id:
            return doc
        return None

    def mock_delete_doc(document_id, user_id):
        doc = docs_store.get(document_id)
        if doc and doc["user_id"] == user_id:
            del docs_store[document_id]
            chunks_store.pop(document_id, None)
            return True
        return False

    monkeypatch.setattr(StorageService, "upload_pdf", mock_upload)
    monkeypatch.setattr(StorageService, "download_pdf", mock_download)
    monkeypatch.setattr(StorageService, "create_signed_url", mock_signed_url)
    monkeypatch.setattr(StorageService, "delete_pdf", mock_delete)
    monkeypatch.setattr(EmbeddingService, "get_embeddings", mock_embeddings)
    monkeypatch.setattr(db, "create_document", mock_create_doc)
    monkeypatch.setattr(db, "update_document_status", mock_update_status)
    monkeypatch.setattr(db, "insert_document_chunks", lambda document_id, chunks, embeddings: chunks_store.__setitem__(document_id, chunks))
    monkeypatch.setattr(db, "get_document", mock_get_doc)
    monkeypatch.setattr(db, "delete_document", mock_delete_doc)

    headers = {"Authorization": "Bearer token-a"}

    # Upload duplicate filenames safely
    res1 = client.post("/api/documents/upload", headers=headers, files={"file": ("study.pdf", pdf_bytes, "application/pdf")})
    res2 = client.post("/api/documents/upload", headers=headers, files={"file": ("study.pdf", pdf_bytes, "application/pdf")})
    assert res1.status_code == 201
    assert res2.status_code == 201
    doc1 = res1.json()["document"]
    doc2 = res2.json()["document"]
    assert doc1["id"] != doc2["id"]
    assert doc1["file_path"] != doc2["file_path"]
    assert doc1["processing_status"] == "processing"
    assert doc1["total_pages"] == 2
    # Background task finishes before TestClient returns; metadata endpoint reflects ready state
    refreshed = client.get(f"/api/documents/{doc1['id']}", headers=headers)
    assert refreshed.status_code == 200
    assert refreshed.json()["processing_status"] == "ready"
    assert doc1["id"] in chunks_store

    # Owner can stream original PDF & get signed URL & highlights
    content_res = client.get(f"/api/documents/{doc1['id']}/content", headers=headers)
    assert content_res.status_code == 200
    assert content_res.headers["content-type"].startswith("application/pdf")
    assert content_res.content == pdf_bytes

    url_res = client.get(f"/api/documents/{doc1['id']}/url", headers=headers)
    assert url_res.status_code == 200
    assert "/object/sign/" in url_res.json()["url"]

    hl_res = client.post(
        f"/api/documents/{doc1['id']}/highlights",
        headers=headers,
        json={"page_number": 1, "passage": "PaperMind enables grounded PDF research"},
    )
    assert hl_res.status_code == 200
    assert hl_res.json()["matched"] is True

    # Cross-user access isolation: user-b cannot access or delete user-a's doc
    active_user["id"] = "user-b"
    assert client.get(f"/api/documents/{doc1['id']}/content", headers=headers).status_code == 404
    assert client.get(f"/api/documents/{doc1['id']}/url", headers=headers).status_code == 404
    assert client.delete(f"/api/documents/{doc1['id']}", headers=headers).status_code == 404

    # Owner deletes doc1 -> storage object for doc1 removed, doc2 still intact
    active_user["id"] = "user-a"
    del_res = client.delete(f"/api/documents/{doc1['id']}", headers=headers)
    assert del_res.status_code == 200
    assert del_res.json()["storage_deleted"] is True
    assert client.get(f"/api/documents/{doc2['id']}/content", headers=headers).status_code == 200


def test_models_endpoint_and_chat_model_validation(client, monkeypatch):
    monkeypatch.setattr(models_router, "get_current_user", lambda _cred: {"id": "user-1"})
    monkeypatch.setattr(chat_router, "get_current_user", lambda _cred: {"id": "user-1"})
    monkeypatch.setattr(LLMService, "_fetch_live_generate_models", classmethod(lambda cls: None))

    headers = {"Authorization": "Bearer test-token"}
    res = client.get("/api/models", headers=headers)
    assert res.status_code == 200
    data = res.json()
    assert data["default_model"] == "gemini-3.8-flash"
    model_ids = [m["id"] for m in data["models"]]
    assert "gemini-3.8-flash" in model_ids
    assert "gemini-3.5-flash-lite" in model_ids

    monkeypatch.setattr(db, "get_chat", lambda cid, uid: {"id": cid, "title": "Test", "preferred_model": None})
    monkeypatch.setattr(db, "get_messages_by_chat", lambda cid, uid: [])

    # Unsupported model rejected cleanly
    bad_res = client.post(
        "/api/chats/chat-1/message",
        headers=headers,
        json={"message": "Hi", "model": "nonexistent-model-xyz"},
    )
    assert bad_res.status_code == 400

    # Valid model passed through and logged
    used_models = []

    async def mock_embed(_q):
        return [0.1] * 384

    def mock_answer(query, context_chunks, chat_history, model=None):
        used_models.append(model)
        return "Grounded answer [1]."

    monkeypatch.setattr(EmbeddingService, "get_embedding", mock_embed)
    monkeypatch.setattr(db, "query_similar_chunks", lambda **kw: [])
    monkeypatch.setattr(db, "update_chat_model", lambda cid, uid, m: None)
    monkeypatch.setattr(LLMService, "generate_answer", mock_answer)
    monkeypatch.setattr(
        db,
        "log_message",
        lambda chat_id, sender, content, citations=None, model=None: {
            "id": f"msg-{sender}",
            "chat_id": chat_id,
            "sender": sender,
            "content": content,
            "citations": citations or [],
            "model": model,
            "created_at": "2026-01-01T00:00:00Z",
        },
    )

    ok_res = client.post(
        "/api/chats/chat-1/message",
        headers=headers,
        json={"message": "Summarize", "model": "gemini-2.5-flash"},
    )
    assert ok_res.status_code == 200
    assert used_models == ["gemini-2.5-flash"]
    assert ok_res.json()["assistant_message"]["model"] == "gemini-2.5-flash"

    # Gemini API failure raises 502 instead of logging fake message
    monkeypatch.setattr(
        LLMService,
        "generate_answer",
        lambda **kw: (_ for _ in ()).throw(LLMGenerationError("Quota exhausted")),
    )
    err_res = client.post(
        "/api/chats/chat-1/message",
        headers=headers,
        json={"message": "Fail please", "model": "gemini-2.5-flash"},
    )
    assert err_res.status_code == 502


def test_rag_multidoc_citations_and_chat_isolation(client, monkeypatch):
    active_user = {"id": "user-a"}
    monkeypatch.setattr(chat_router, "get_current_user", lambda _cred: active_user)

    monkeypatch.setattr(
        db,
        "get_chat",
        lambda cid, uid: {"id": cid, "title": "Paper Review", "preferred_model": "gemini-2.5-flash"}
        if uid == "user-a"
        else None,
    )
    monkeypatch.setattr(db, "get_messages_by_chat", lambda cid, uid: [])

    captured_filter = []

    async def mock_embed(_q):
        return [0.2] * 384

    def mock_query_chunks(**kw):
        captured_filter.append((kw["user_id"], kw["filter_document_ids"]))
        return [
            {
                "id": "chunk-1",
                "document_id": "doc-1",
                "filename": "paper_a.pdf",
                "page_number": 3,
                "chunk_index": 4,
                "content": "Transformers rely on self-attention.",
                "similarity": 0.91,
            },
            {
                "id": "chunk-2",
                "document_id": "doc-2",
                "filename": "paper_b.pdf",
                "page_number": 7,
                "chunk_index": 2,
                "content": "Vector indexing accelerates nearest-neighbor retrieval.",
                "similarity": 0.87,
            },
        ]

    monkeypatch.setattr(EmbeddingService, "get_embedding", mock_embed)
    monkeypatch.setattr(db, "query_similar_chunks", mock_query_chunks)
    monkeypatch.setattr(
        LLMService,
        "generate_answer",
        lambda **kw: "Self-attention [1] pairs with vector indexing [2].",
    )
    monkeypatch.setattr(
        db,
        "log_message",
        lambda chat_id, sender, content, citations=None, model=None: {
            "id": f"msg-{sender}",
            "chat_id": chat_id,
            "sender": sender,
            "content": content,
            "citations": citations or [],
            "model": model,
            "created_at": "2026-01-01T00:00:00Z",
        },
    )

    headers = {"Authorization": "Bearer test-token"}
    res = client.post(
        "/api/chats/chat-a/message",
        headers=headers,
        json={"message": "Compare methods", "document_ids": ["doc-1", "doc-2"]},
    )
    assert res.status_code == 200
    assert captured_filter == [("user-a", ["doc-1", "doc-2"])]
    citations = res.json()["assistant_message"]["citations"]
    assert len(citations) == 2
    assert citations[0]["source_number"] == 1
    assert citations[0]["page_number"] == 3
    assert citations[1]["document_id"] == "doc-2"
    assert citations[1]["page_number"] == 7

    # Cross-user chat access denied
    active_user["id"] = "user-b"
    assert client.get("/api/chats/chat-a/messages", headers=headers).status_code == 404
    assert client.post("/api/chats/chat-a/message", headers=headers, json={"message": "Hi"}).status_code == 404
    assert client.delete("/api/chats/chat-a", headers=headers).status_code == 404


def test_gemini_rate_limit_and_unavailable_errors_are_clean(client, monkeypatch):
    from app.services.ai_errors import classify_gemini_error

    monkeypatch.setattr(EmbeddingService, "_RETRY_DELAYS", ())
    monkeypatch.setattr(doc_router, "get_current_user", lambda _cred: {"id": "user-1"})
    monkeypatch.setattr(chat_router, "get_current_user", lambda _cred: {"id": "user-1"})

    # 1. Raw 429 RESOURCE_EXHAUSTED error on embedding -> clean 429 message
    emb_err = classify_gemini_error(
        RuntimeError("429 RESOURCE_EXHAUSTED. {'error': {'code': 429, 'message': 'Quota exceeded'}}"),
        operation="embedding",
        model_id="gemini-embedding-001",
    )
    assert emb_err.status_code == 429
    assert "RESOURCE_EXHAUSTED" not in str(emb_err)
    assert "quota" in str(emb_err).lower()

    # 2. Raw 404 model unavailable error on generation -> clean 400 message
    model_err = classify_gemini_error(
        RuntimeError("404 NOT_FOUND. models/gemini-2.5-pro is not found for API version v1beta"),
        operation="generation",
        model_id="gemini-2.5-pro",
    )
    assert model_err.status_code == 400
    assert "unavailable" in str(model_err).lower()

    # 3. Upload embedding 429 rolls back storage/DB and returns HTTP 429
    deleted_storage = []
    deleted_db = []

    async def ok_upload(**_kw):
        return None

    async def quota_embeddings(_texts):
        raise emb_err

    async def track_del(storage_path, user_token, bucket=None):
        deleted_storage.append(storage_path)
        return True

    monkeypatch.setattr(StorageService, "upload_pdf", ok_upload)
    monkeypatch.setattr(StorageService, "delete_pdf", track_del)
    monkeypatch.setattr(EmbeddingService, "get_embeddings", quota_embeddings)
    monkeypatch.setattr(
        db,
        "create_document",
        lambda **kw: {
            "id": kw["document_id"],
            "user_id": kw["user_id"],
            "filename": kw["filename"],
            "storage_bucket": kw["storage_bucket"],
            "file_path": kw["file_path"],
            "file_size": kw["file_size"],
        },
    )
    monkeypatch.setattr(
        db, "delete_document", lambda did, uid: deleted_db.append(did) or True
    )

    res = client.post(
        "/api/documents/upload?async_index=false",
        headers={"Authorization": "Bearer test-token"},
        files={"file": ("paper.pdf", make_sample_pdf(), "application/pdf")},
    )
    assert res.status_code == 429
    assert len(deleted_db) == 1
    assert len(deleted_storage) == 1


def test_task_scoped_gemini_api_keys_and_fallback(monkeypatch):
    from google import genai
    from app.config import settings
    from app.services.embeddings import EmbeddingService
    from app.services.llm import LLMService

    monkeypatch.setattr(settings, "GEMINI_API_KEY", "default-key")
    monkeypatch.setattr(settings, "GEMINI_EMBEDDING_API_KEY", "embed-key")
    monkeypatch.setattr(settings, "GEMINI_CHAT_API_KEY", "chat-key")
    monkeypatch.setattr(settings, "GEMINI_READER_API_KEY", "   ")
    monkeypatch.setattr(settings, "GEMINI_ANALYSIS_API_KEY", "analysis-key")
    monkeypatch.setattr(settings, "GEMINI_REVIEW_API_KEY", None)

    assert settings.get_gemini_api_key("embedding") == "embed-key"
    assert settings.get_gemini_api_key("chat") == "chat-key"
    assert settings.get_gemini_api_key("models") == "chat-key"
    assert settings.get_gemini_api_key("reader") == "default-key"
    assert settings.get_gemini_api_key("analysis") == "analysis-key"
    assert settings.get_gemini_api_key("review") == "default-key"
    assert settings.get_gemini_api_key("unknown") == "default-key"

    # When dedicated keys are set, each task resolves to its respective assigned model
    assert settings.get_gemini_model("embedding") == "gemini-embedding-001"
    assert settings.get_gemini_model("chat") == "gemini-3.8-flash"
    assert settings.get_gemini_model("analysis") == "gemini-3.8-flash"
    assert settings.get_gemini_model("default") == "gemini-3.5-flash-lite"
    # Unset/blank keys fall back to GEMINI_API_KEY -> gemini-3.5-flash-lite
    assert settings.get_gemini_model("reader") == "gemini-3.5-flash-lite"
    assert settings.get_gemini_model("review") == "gemini-3.5-flash-lite"

    monkeypatch.setattr(settings, "GEMINI_READER_API_KEY", "reader-key")
    monkeypatch.setattr(settings, "GEMINI_REVIEW_API_KEY", "review-key")
    assert LLMService.resolve_model(None, task="chat") == "gemini-3.8-flash"
    assert LLMService.resolve_model(None, task="reader") == "gemini-3.5-flash-lite"
    assert LLMService.resolve_model(None, task="analysis") == "gemini-3.8-flash"
    assert LLMService.resolve_model(None, task="review") == "gemini-3.8-flash"
    assert LLMService.resolve_model(None, task="default") == "gemini-3.5-flash-lite"

    monkeypatch.setattr(settings, "GEMINI_READER_API_KEY", "   ")
    monkeypatch.setattr(settings, "GEMINI_REVIEW_API_KEY", None)

    created_keys = []

    class FakeClient:
        def __init__(self, api_key: str):
            self.api_key = api_key
            created_keys.append(api_key)

    monkeypatch.setattr(genai, "Client", FakeClient)
    monkeypatch.setattr(EmbeddingService, "_clients", {})
    monkeypatch.setattr(LLMService, "_clients", {})

    embed_client = EmbeddingService._get_client()
    chat_client = LLMService._get_client("chat")
    reader_client = LLMService._get_client("reader")
    analysis_client = LLMService._get_client("analysis")
    review_client = LLMService._get_client("review")

    assert embed_client.api_key == "embed-key"
    assert chat_client.api_key == "chat-key"
    assert reader_client.api_key == "default-key"
    assert analysis_client.api_key == "analysis-key"
    assert review_client is reader_client
    assert created_keys == ["embed-key", "chat-key", "default-key", "analysis-key"]


def test_async_background_indexing_failure_and_reindex_recovery(client, monkeypatch):
    from app.services.ai_errors import GeminiAPIError

    pdf_bytes = make_sample_pdf()
    storage_store = {}
    docs_store = {}
    chunks_store = {}
    should_fail = {"value": True}

    monkeypatch.setattr(doc_router, "get_current_user", lambda _cred: {"id": "user-1"})

    async def mock_upload(file_bytes, storage_path, user_token, bucket=None):
        storage_store[(bucket, storage_path)] = file_bytes

    async def mock_download(storage_path, user_token, bucket=None):
        return storage_store[(bucket, storage_path)]

    async def mock_embeddings(texts):
        if should_fail["value"]:
            raise GeminiAPIError(
                "Gemini embedding rate limit reached.",
                status_code=429,
                error_type="embedding_quota",
            )
        return [[0.2] * 384 for _ in texts]

    def mock_create_doc(**kw):
        doc = {
            "id": kw["document_id"],
            "user_id": kw["user_id"],
            "filename": kw["filename"],
            "storage_bucket": kw["storage_bucket"],
            "file_path": kw["file_path"],
            "file_size": kw["file_size"],
            "mime_type": kw["mime_type"],
            "processing_status": kw["processing_status"],
            "total_pages": kw["total_pages"],
            "processing_error": None,
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z",
        }
        docs_store[doc["id"]] = doc
        return doc

    def mock_update_status(document_id, user_id, processing_status, total_pages=None, processing_error=None):
        doc = docs_store[document_id]
        doc["processing_status"] = processing_status
        doc["processing_error"] = processing_error
        return doc

    monkeypatch.setattr(StorageService, "upload_pdf", mock_upload)
    monkeypatch.setattr(StorageService, "download_pdf", mock_download)
    monkeypatch.setattr(EmbeddingService, "get_embeddings", mock_embeddings)
    monkeypatch.setattr(db, "create_document", mock_create_doc)
    monkeypatch.setattr(db, "update_document_status", mock_update_status)
    monkeypatch.setattr(db, "get_document", lambda did, uid: docs_store.get(did))
    monkeypatch.setattr(db, "insert_document_chunks", lambda document_id, chunks, embeddings: chunks_store.__setitem__(document_id, chunks))

    headers = {"Authorization": "Bearer test-token"}
    res = client.post(
        "/api/documents/upload",
        headers=headers,
        files={"file": ("paper.pdf", pdf_bytes, "application/pdf")},
    )
    assert res.status_code == 201
    doc_id = res.json()["document"]["id"]
    assert res.json()["document"]["processing_status"] == "processing"

    # Background task hit 429 -> document kept in storage & DB marked failed with message
    failed_doc = client.get(f"/api/documents/{doc_id}", headers=headers).json()
    assert failed_doc["processing_status"] == "failed"
    assert "rate limit" in failed_doc["processing_error"].lower()
    assert len(storage_store) == 1

    # Retry succeeds once quota clears
    should_fail["value"] = False
    retry_res = client.post(f"/api/documents/{doc_id}/reindex", headers=headers)
    assert retry_res.status_code == 200
    ready_doc = client.get(f"/api/documents/{doc_id}", headers=headers).json()
    assert ready_doc["processing_status"] == "ready"
    assert ready_doc["processing_error"] is None
    assert doc_id in chunks_store


def test_embedding_rate_limit_retry_delay_and_batching(monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from app.services.embeddings import extract_retry_delay_seconds

    assert extract_retry_delay_seconds(RuntimeError("Please retry in 14.2s.")) == 15.2
    assert extract_retry_delay_seconds(RuntimeError('"retryDelay": "40s"')) == 41.0
    assert extract_retry_delay_seconds(RuntimeError("no delay hint")) is None

    # Verify character & count-bounded batching
    monkeypatch.setattr(EmbeddingService, "_BATCH_SIZE", 3)
    monkeypatch.setattr(EmbeddingService, "_MAX_BATCH_CHARS", 10)
    batches = EmbeddingService._iter_batches(["aaaa", "bbbb", "cccc", "d", "e"])
    assert batches == [["aaaa", "bbbb"], ["cccc", "d", "e"]]

    # Verify async 429 retry recovers on second attempt with server retry hint
    calls = {"count": 0}
    sleeps = []

    async def fake_sleep(seconds):
        sleeps.append(seconds)

    class FakeAioModels:
        async def embed_content(self, model, contents, config):
            calls["count"] += 1
            if calls["count"] == 1:
                raise RuntimeError("429 RESOURCE_EXHAUSTED. Please retry in 3.0s.")
            return SimpleNamespace(
                embeddings=[SimpleNamespace(values=[0.1] * 384) for _ in contents]
            )

    fake_client = SimpleNamespace(aio=SimpleNamespace(models=FakeAioModels()))
    monkeypatch.setattr(EmbeddingService, "_get_client", classmethod(lambda cls: fake_client))
    monkeypatch.setattr(asyncio, "sleep", fake_sleep)

    result = asyncio.run(
        EmbeddingService.get_embeddings(["a", "b", "c"], background=True, inter_batch_delay=0.5)
    )
    assert len(result) == 3
    assert calls["count"] == 2
    assert sleeps == [4.0]

