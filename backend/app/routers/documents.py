import os
import re
import uuid
from typing import List, Dict, Any, Optional
from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    HTTPException,
    Query,
    UploadFile,
    status,
)
from fastapi.responses import Response
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field
from app.auth import security, get_current_user
from app.config import settings
from app.services.pdf_processor import PDFProcessor
from app.services.embeddings import EmbeddingService
from app.services.ai_errors import GeminiAPIError
from app.services.llm import LLMService, LLMGenerationError, UnsupportedModelError
from app.services.storage import StorageService, StorageError, StorageNotFoundError
import app.db as db

router = APIRouter(
    prefix="/documents",
    tags=["documents"],
)

ALLOWED_PDF_MIME_TYPES = {
    "",
    "application/pdf",
    "application/x-pdf",
    "application/octet-stream",
}

ALLOWED_ANNOTATION_CATEGORIES = {
    "finding",
    "methodology",
    "contribution",
    "limitation",
    "result",
    "future_work",
    "equation",
    "note",
    "question",
}


class HighlightRequest(BaseModel):
    page_number: int = Field(..., ge=1, description="1-indexed PDF page number")
    passage: str = Field(..., min_length=1, description="Citation passage to locate")


class ReadingProgressUpdate(BaseModel):
    last_page: int = Field(1, ge=1)
    visited_pages: List[int] = Field(default_factory=list)
    bookmarked_pages: List[int] = Field(default_factory=list)
    completed_sections: List[str] = Field(default_factory=list)


class CreateAnnotationRequest(BaseModel):
    page_number: int = Field(..., ge=1)
    category: str = Field(default="note")
    quote_text: str = Field(..., min_length=1)
    comment: str = Field(default="")
    rects: Optional[List[Dict[str, float]]] = None


class UpdateAnnotationRequest(BaseModel):
    category: Optional[str] = None
    comment: Optional[str] = None


class ExplainSelectionRequest(BaseModel):
    mode: str = Field(default="explain", description="explain | equation | figure_table")
    page_number: int = Field(..., ge=1)
    selected_text: str = Field(default="")
    question: Optional[str] = None
    crop_rect: Optional[Dict[str, float]] = None
    model: Optional[str] = None


class IntelligenceRefreshRequest(BaseModel):
    refresh: bool = False
    model: Optional[str] = None


def _validate_pdf_upload(file: UploadFile, file_bytes: bytes) -> None:
    filename = (file.filename or "").strip()
    if not filename.lower().endswith(".pdf"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only PDF documents (.pdf) are supported.",
        )

    content_type = (file.content_type or "").split(";")[0].strip().lower()
    if content_type not in ALLOWED_PDF_MIME_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported file type '{content_type}'. Only PDF documents are supported.",
        )

    file_size = len(file_bytes)
    if file_size == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is empty.",
        )

    if file_size > settings.MAX_PDF_FILE_SIZE_BYTES:
        max_mb = settings.MAX_PDF_FILE_SIZE_BYTES / (1024 * 1024)
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=(
                f"File is too large ({file_size / (1024 * 1024):.1f} MB). "
                f"Maximum allowed size is {max_mb:.0f} MB."
            ),
        )

    if b"%PDF-" not in file_bytes[:1024]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid PDF file signature. Please upload a valid PDF document.",
        )


def _require_owned_document(document_id: str, user_id: str) -> Dict[str, Any]:
    doc = db.get_document(document_id, user_id)
    if not doc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Document not found or does not belong to you.",
        )
    return doc


async def _download_doc_bytes(doc: Dict[str, Any], token: str) -> bytes:
    bucket = doc.get("storage_bucket") or settings.SUPABASE_STORAGE_BUCKET
    try:
        return await StorageService.download_pdf(
            storage_path=doc["file_path"],
            user_token=token,
            bucket=bucket,
        )
    except StorageNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Original PDF file is not available in storage.",
        )
    except StorageError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))


def _format_citation(doc: Dict[str, Any], fmt: str) -> str:
    title = (doc.get("title") or doc["filename"].removesuffix(".pdf")).strip()
    authors = [a.strip() for a in (doc.get("authors") or []) if a.strip()]
    year = doc.get("publication_year") or "n.d."
    venue = (doc.get("venue") or "").strip()
    doi = (doc.get("doi") or "").strip()

    fmt_lower = fmt.lower().strip()
    if fmt_lower == "bibtex":
        first_author_slug = (
            re.sub(r"[^a-zA-Z0-9]", "", authors[0].split()[-1]).lower()
            if authors
            else "paper"
        )
        cite_key = f"{first_author_slug}{year}"
        authors_bib = " and ".join(authors) if authors else "Unknown Author"
        lines = [
            f"@article{{{cite_key},",
            f"  title = {{{title}}},",
            f"  author = {{{authors_bib}}},",
            f"  year = {{{year}}},",
        ]
        if venue:
            lines.append(f"  journal = {{{venue}}},")
        if doi:
            lines.append(f"  doi = {{{doi}}},")
        lines.append("}")
        return "\n".join(lines)

    if fmt_lower == "ieee":
        authors_str = ", ".join(authors) if authors else "Unknown Author"
        parts = [f'{authors_str}, "{title},"']
        if venue:
            parts.append(f"{venue},")
        parts.append(f"{year}.")
        if doi:
            parts.append(f"doi: {doi}.")
        return " ".join(parts)

    # Default APA
    authors_str = ", ".join(authors) if authors else "Unknown Author"
    suffix = f" {venue}." if venue else ""
    doi_part = f" https://doi.org/{doi}" if doi else ""
    return f"{authors_str} ({year}). {title}.{suffix}{doi_part}".strip()


_ACTIVE_INDEXING_DOCS: set[str] = set()


async def _run_background_indexing(
    document_id: str,
    user_id: str,
    chunks: List[Dict[str, Any]],
    total_pages: int,
) -> None:
    """
    Embeds document chunks asynchronously using TPM-safe pacing and updates the
    document status to 'ready' or 'failed' without deleting the uploaded PDF.
    """
    _ACTIVE_INDEXING_DOCS.add(document_id)
    try:
        chunk_texts = [c["content"] for c in chunks]
        embeddings = await EmbeddingService.get_embeddings_background(chunk_texts)
        db.insert_document_chunks(
            document_id=document_id,
            chunks=chunks,
            embeddings=embeddings,
        )
        db.update_document_status(
            document_id=document_id,
            user_id=user_id,
            processing_status="ready",
            total_pages=total_pages,
            processing_error=None,
        )
    except GeminiAPIError as e:
        db.update_document_status(
            document_id=document_id,
            user_id=user_id,
            processing_status="failed",
            total_pages=total_pages,
            processing_error=str(e),
        )
    except Exception as e:
        db.update_document_status(
            document_id=document_id,
            user_id=user_id,
            processing_status="failed",
            total_pages=total_pages,
            processing_error=f"Failed to index document embeddings: {str(e)}",
        )
    finally:
        _ACTIVE_INDEXING_DOCS.discard(document_id)


@router.post("/upload", status_code=status.HTTP_201_CREATED)
async def upload_document(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    async_index: bool = Query(
        default=True,
        description="Index embeddings asynchronously in the background (recommended for free-tier rate limits).",
    ),
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    """
    Validates a PDF document, stores the original file in private Supabase Storage,
    extracts text, sections, basic metadata, & chunks via PyMuPDF, and schedules
    asynchronous background embedding (or runs inline when async_index=false).
    """
    user = get_current_user(credentials)
    token = credentials.credentials

    file_bytes = await file.read()
    _validate_pdf_upload(file, file_bytes)

    file_size = len(file_bytes)
    original_filename = os.path.basename((file.filename or "document.pdf").strip()) or "document.pdf"

    try:
        extracted = PDFProcessor.extract_document_data(file_bytes)
        chunks = extracted["chunks"]
        total_pages = extracted["total_pages"]
        basic_meta = PDFProcessor.extract_basic_metadata(file_bytes)
        sections = PDFProcessor.extract_sections(file_bytes)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Failed to parse PDF document: {str(e)}",
        )

    if not chunks:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No readable text found in the PDF.",
        )

    document_id = str(uuid.uuid4())
    storage_bucket = settings.SUPABASE_STORAGE_BUCKET
    storage_path = StorageService.build_storage_path(
        user["id"], document_id, original_filename
    )

    try:
        await StorageService.upload_pdf(
            file_bytes=file_bytes,
            storage_path=storage_path,
            user_token=token,
            bucket=storage_bucket,
        )
    except StorageError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))

    try:
        doc = db.create_document(
            document_id=document_id,
            user_id=user["id"],
            filename=original_filename,
            file_path=storage_path,
            file_size=file_size,
            storage_bucket=storage_bucket,
            mime_type="application/pdf",
            processing_status="processing",
            total_pages=total_pages,
            title=basic_meta.get("title"),
            authors=basic_meta.get("authors") or [],
            publication_year=basic_meta.get("publication_year"),
            doi=basic_meta.get("doi"),
            sections=sections,
        )
    except Exception as e:
        try:
            await StorageService.delete_pdf(storage_path, token, bucket=storage_bucket)
        except StorageError:
            pass
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to save document metadata: {str(e)}",
        )

    if async_index:
        background_tasks.add_task(
            _run_background_indexing,
            document_id=doc["id"],
            user_id=user["id"],
            chunks=chunks,
            total_pages=total_pages,
        )
        return {
            "message": "Document uploaded. Indexing embeddings in the background.",
            "document": doc,
            "chunks_count": len(chunks),
            "storage_uploaded": True,
        }

    try:
        chunk_texts = [c["content"] for c in chunks]
        embeddings = await EmbeddingService.get_embeddings_background(chunk_texts)
        db.insert_document_chunks(
            document_id=doc["id"],
            chunks=chunks,
            embeddings=embeddings,
        )
        updated_doc = db.update_document_status(
            document_id=doc["id"],
            user_id=user["id"],
            processing_status="ready",
            total_pages=total_pages,
            processing_error=None,
        )
        final_doc = updated_doc or doc
    except GeminiAPIError as e:
        db.delete_document(doc["id"], user["id"])
        try:
            await StorageService.delete_pdf(storage_path, token, bucket=storage_bucket)
        except StorageError:
            pass
        raise HTTPException(
            status_code=e.status_code,
            detail=str(e),
        )
    except Exception as e:
        db.delete_document(doc["id"], user["id"])
        try:
            await StorageService.delete_pdf(storage_path, token, bucket=storage_bucket)
        except StorageError:
            pass
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to index document embeddings: {str(e)}",
        )

    return {
        "message": "Document uploaded and processed successfully.",
        "document": final_doc,
        "chunks_count": len(chunks),
        "storage_uploaded": True,
    }


@router.post("/{document_id}/reindex")
async def reindex_document(
    document_id: str,
    background_tasks: BackgroundTasks,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    """
    Retries asynchronous chunk embedding for a document whose background indexing
    failed or was interrupted by free-tier rate limits.
    """
    user = get_current_user(credentials)
    token = credentials.credentials
    doc = _require_owned_document(document_id, user["id"])

    if document_id in _ACTIVE_INDEXING_DOCS:
        return {
            "message": "Document indexing is already in progress.",
            "document": doc,
        }

    pdf_bytes = await _download_doc_bytes(doc, token)
    try:
        extracted = PDFProcessor.extract_document_data(pdf_bytes)
        chunks = extracted["chunks"]
        total_pages = extracted["total_pages"]
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Failed to parse stored PDF: {str(e)}",
        )

    if not chunks:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No readable text found in the PDF.",
        )

    updated = db.update_document_status(
        document_id=document_id,
        user_id=user["id"],
        processing_status="processing",
        total_pages=total_pages,
        processing_error=None,
    )
    background_tasks.add_task(
        _run_background_indexing,
        document_id=document_id,
        user_id=user["id"],
        chunks=chunks,
        total_pages=total_pages,
    )
    return {
        "message": "Re-indexing started in the background.",
        "document": updated or doc,
        "chunks_count": len(chunks),
    }


@router.get("", response_model=List[Dict[str, Any]])
async def list_documents(
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    try:
        return db.get_documents_by_user(user["id"])
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to retrieve documents: {str(e)}",
        )


@router.get("/{document_id}", response_model=Dict[str, Any])
async def get_document_metadata(
    document_id: str,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    return _require_owned_document(document_id, user["id"])


@router.get("/{document_id}/content")
async def get_document_content(
    document_id: str,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    token = credentials.credentials
    doc = _require_owned_document(document_id, user["id"])
    pdf_bytes = await _download_doc_bytes(doc, token)

    safe_name = os.path.basename(doc["filename"]).replace('"', "")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'inline; filename="{safe_name}"',
            "Cache-Control": "private, no-store",
        },
    )


@router.get("/{document_id}/url")
async def get_document_signed_url(
    document_id: str,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    token = credentials.credentials
    doc = _require_owned_document(document_id, user["id"])

    bucket = doc.get("storage_bucket") or settings.SUPABASE_STORAGE_BUCKET
    try:
        signed_url = await StorageService.create_signed_url(
            storage_path=doc["file_path"],
            user_token=token,
            bucket=bucket,
            expires_in=settings.PDF_SIGNED_URL_EXPIRES_IN,
        )
    except StorageNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Original PDF file is not available in storage.",
        )
    except StorageError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))

    return {
        "url": signed_url,
        "expires_in": settings.PDF_SIGNED_URL_EXPIRES_IN,
    }


@router.post("/{document_id}/highlights")
async def locate_passage_highlights(
    document_id: str,
    req: HighlightRequest,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    token = credentials.credentials
    doc = _require_owned_document(document_id, user["id"])

    bucket = doc.get("storage_bucket") or settings.SUPABASE_STORAGE_BUCKET
    try:
        pdf_bytes = await StorageService.download_pdf(
            storage_path=doc["file_path"],
            user_token=token,
            bucket=bucket,
        )
    except StorageNotFoundError:
        return {"matched": False, "page_number": req.page_number, "rects": []}
    except StorageError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))

    try:
        return PDFProcessor.find_passage_rects(
            file_bytes=pdf_bytes,
            page_number=req.page_number,
            passage=req.passage,
        )
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to locate passage highlights: {str(e)}",
        )


@router.get("/{document_id}/sections")
async def get_document_sections(
    document_id: str,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    """
    Returns extracted academic section structure for navigation; extracts on demand if empty.
    """
    user = get_current_user(credentials)
    token = credentials.credentials
    doc = _require_owned_document(document_id, user["id"])

    sections = doc.get("sections") or []
    if not sections:
        try:
            pdf_bytes = await _download_doc_bytes(doc, token)
            sections = PDFProcessor.extract_sections(pdf_bytes)
            if sections:
                db.update_document_sections(document_id, user["id"], sections)
        except HTTPException:
            sections = []

    return {"document_id": document_id, "sections": sections}


@router.get("/{document_id}/progress")
async def get_reading_progress(
    document_id: str,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    _require_owned_document(document_id, user["id"])
    return db.get_reading_progress(document_id, user["id"])


@router.put("/{document_id}/progress")
async def update_reading_progress(
    document_id: str,
    req: ReadingProgressUpdate,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    _require_owned_document(document_id, user["id"])
    return db.upsert_reading_progress(
        document_id=document_id,
        user_id=user["id"],
        last_page=req.last_page,
        visited_pages=req.visited_pages,
        bookmarked_pages=req.bookmarked_pages,
        completed_sections=req.completed_sections,
    )


@router.get("/{document_id}/annotations")
async def list_document_annotations(
    document_id: str,
    source: Optional[str] = Query(default=None),
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    _require_owned_document(document_id, user["id"])
    return db.list_annotations(document_id, user["id"], source=source)


@router.post("/{document_id}/annotations", status_code=status.HTTP_201_CREATED)
async def create_document_annotation(
    document_id: str,
    req: CreateAnnotationRequest,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    token = credentials.credentials
    doc = _require_owned_document(document_id, user["id"])

    category = req.category.strip().lower()
    if category not in ALLOWED_ANNOTATION_CATEGORIES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid annotation category '{category}'.",
        )

    rects = req.rects
    if rects is None:
        try:
            pdf_bytes = await _download_doc_bytes(doc, token)
            located = PDFProcessor.find_passage_rects(
                pdf_bytes, req.page_number, req.quote_text
            )
            rects = located.get("rects", [])
        except Exception:
            rects = []

    return db.create_annotation(
        document_id=document_id,
        user_id=user["id"],
        page_number=req.page_number,
        category=category,
        quote_text=req.quote_text.strip(),
        comment=req.comment.strip(),
        rects=rects,
        source="user",
    )


@router.patch("/{document_id}/annotations/{annotation_id}")
async def update_document_annotation(
    document_id: str,
    annotation_id: str,
    req: UpdateAnnotationRequest,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    _require_owned_document(document_id, user["id"])
    if req.category is not None and req.category.strip().lower() not in ALLOWED_ANNOTATION_CATEGORIES:
        raise HTTPException(status_code=400, detail="Invalid annotation category.")

    updated = db.update_annotation(
        annotation_id=annotation_id,
        document_id=document_id,
        user_id=user["id"],
        category=req.category.strip().lower() if req.category is not None else None,
        comment=req.comment.strip() if req.comment is not None else None,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Annotation not found.")
    return updated


@router.delete("/{document_id}/annotations/{annotation_id}")
async def delete_document_annotation(
    document_id: str,
    annotation_id: str,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    _require_owned_document(document_id, user["id"])
    deleted = db.delete_annotation(annotation_id, document_id, user["id"])
    if not deleted:
        raise HTTPException(status_code=404, detail="Annotation not found.")
    return {"message": "Annotation deleted.", "id": annotation_id}


@router.post("/{document_id}/smart-highlights")
async def generate_smart_highlights(
    document_id: str,
    req: IntelligenceRefreshRequest,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    """
    Runs AI Smart Highlighting + paper intelligence extraction and maps verbatim quotes
    to exact PDF bounding boxes on the document pages.
    """
    user = get_current_user(credentials)
    token = credentials.credentials
    doc = _require_owned_document(document_id, user["id"])

    existing_ai = db.list_annotations(document_id, user["id"], source="ai")
    if existing_ai and not req.refresh and doc.get("structured_summary"):
        return {
            "document": doc,
            "highlights": existing_ai,
            "cached": True,
        }

    try:
        resolved_model = LLMService.resolve_model(req.model, task="reader")
    except UnsupportedModelError as e:
        raise HTTPException(status_code=400, detail=str(e))

    pdf_bytes = await _download_doc_bytes(doc, token)
    pages = PDFProcessor.extract_pages_text(pdf_bytes)

    try:
        intel = LLMService.extract_paper_intelligence(
            filename=doc["filename"],
            pages=pages,
            model=resolved_model,
        )
    except LLMGenerationError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))

    meta = intel.get("metadata") or {}
    summary = intel.get("structured_summary") or {}
    updated_doc = db.update_document_intelligence(
        document_id=document_id,
        user_id=user["id"],
        title=meta.get("title") or doc.get("title"),
        authors=meta.get("authors") or doc.get("authors") or [],
        publication_year=meta.get("publication_year") or doc.get("publication_year"),
        venue=meta.get("venue") or doc.get("venue"),
        abstract=meta.get("abstract") or doc.get("abstract"),
        structured_summary=summary,
    )

    ai_items = []
    for item in intel.get("smart_highlights") or []:
        cat = str(item.get("category", "finding")).lower()
        if cat not in ALLOWED_ANNOTATION_CATEGORIES:
            cat = "finding"
        quote = str(item.get("quote_text", "")).strip()
        if not quote:
            continue
        page_num = max(1, min(doc.get("total_pages") or 9999, int(item.get("page_number") or 1)))
        located = PDFProcessor.find_passage_rects(pdf_bytes, page_num, quote)
        ai_items.append(
            {
                "page_number": page_num,
                "category": cat,
                "quote_text": quote,
                "comment": str(item.get("note", "")).strip(),
                "rects": located.get("rects", []),
            }
        )

    saved = db.replace_ai_smart_highlights(document_id, user["id"], ai_items)
    return {
        "document": updated_doc or doc,
        "highlights": saved,
        "cached": False,
    }


@router.post("/{document_id}/methodology")
async def get_or_extract_methodology(
    document_id: str,
    req: IntelligenceRefreshRequest,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    doc = _require_owned_document(document_id, user["id"])
    if doc.get("structured_summary") and not req.refresh:
        return {"document": doc, "structured_summary": doc["structured_summary"], "cached": True}

    result = await generate_smart_highlights(document_id, req, credentials)
    return {
        "document": result["document"],
        "structured_summary": result["document"].get("structured_summary") or {},
        "cached": False,
    }


@router.get("/{document_id}/references")
async def explore_document_references(
    document_id: str,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    """
    Citation Explorer: extracts references from the paper and cross-links any matching
    documents already in the user's research library.
    """
    user = get_current_user(credentials)
    token = credentials.credentials
    doc = _require_owned_document(document_id, user["id"])
    pdf_bytes = await _download_doc_bytes(doc, token)

    refs = PDFProcessor.extract_references(pdf_bytes)
    library_docs = db.get_documents_by_user(user["id"])

    for ref in refs:
        raw_lower = ref["raw"].lower()
        matched_doc = None
        for other in library_docs:
            if str(other["id"]) == str(document_id):
                continue
            other_title = (other.get("title") or "").strip().lower()
            other_doi = (other.get("doi") or "").strip().lower()
            if other_doi and other_doi in raw_lower:
                matched_doc = other
                break
            if len(other_title) >= 18 and other_title[:40] in raw_lower:
                matched_doc = other
                break
        ref["matched_document"] = (
            {"id": str(matched_doc["id"]), "filename": matched_doc["filename"], "title": matched_doc.get("title")}
            if matched_doc
            else None
        )

    return {"document_id": document_id, "references": refs}


@router.get("/{document_id}/citation")
async def export_document_citation(
    document_id: str,
    format: str = Query(default="bibtex", pattern="^(bibtex|apa|ieee)$"),
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    doc = _require_owned_document(document_id, user["id"])
    return {
        "document_id": document_id,
        "format": format,
        "citation": _format_citation(doc, format),
    }


@router.post("/{document_id}/explain")
async def explain_document_selection(
    document_id: str,
    req: ExplainSelectionRequest,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    """
    Contextual Explain Selection, Equation Explainer, and Figure/Table Understanding.
    """
    user = get_current_user(credentials)
    token = credentials.credentials
    doc = _require_owned_document(document_id, user["id"])

    try:
        resolved_model = LLMService.resolve_model(req.model, task="reader")
    except UnsupportedModelError as e:
        raise HTTPException(status_code=400, detail=str(e))

    mode = req.mode.strip().lower()
    if mode not in {"explain", "equation", "figure_table"}:
        raise HTTPException(status_code=400, detail="Unsupported explanation mode.")

    image_bytes: Optional[bytes] = None
    selected_text = req.selected_text.strip()
    page_context = ""

    try:
        pdf_bytes = await _download_doc_bytes(doc, token)
        if req.crop_rect:
            cropped = PDFProcessor.render_region_png(
                pdf_bytes, req.page_number, req.crop_rect
            )
            image_bytes = cropped["png_bytes"]
            if not selected_text:
                selected_text = cropped["region_text"]
            page_context = cropped["page_text"]
        else:
            pages = PDFProcessor.extract_pages_text(pdf_bytes)
            target_page = next(
                (p for p in pages if p["page_number"] == req.page_number), None
            )
            page_context = target_page["text"] if target_page else ""
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=422, detail=f"Failed to read selection from PDF: {e}")

    if not selected_text and not image_bytes:
        raise HTTPException(
            status_code=400,
            detail="Provide selected text or a region crop rectangle to explain.",
        )

    try:
        explanation = LLMService.explain_selection(
            mode=mode,
            selected_text=selected_text,
            page_context=page_context,
            filename=doc["filename"],
            page_number=req.page_number,
            question=req.question,
            image_bytes=image_bytes,
            model=resolved_model,
        )
    except LLMGenerationError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))

    return {
        "document_id": document_id,
        "filename": doc["filename"],
        "page_number": req.page_number,
        "mode": mode,
        "model": resolved_model,
        "explanation": explanation,
        "citation": {
            "source_number": 1,
            "document_id": str(doc["id"]),
            "filename": doc["filename"],
            "page_number": req.page_number,
            "content": selected_text or f"Region on page {req.page_number}",
        },
    }


@router.delete("/{document_id}")
async def delete_document(
    document_id: str,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    token = credentials.credentials

    try:
        doc = db.get_document(document_id, user["id"])
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database query failed: {str(e)}",
        )

    if not doc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Document not found or does not belong to you.",
        )

    bucket = doc.get("storage_bucket") or settings.SUPABASE_STORAGE_BUCKET
    try:
        storage_deleted = await StorageService.delete_pdf(
            storage_path=doc["file_path"],
            user_token=token,
            bucket=bucket,
        )
    except StorageError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))

    try:
        deleted = db.delete_document(document_id, user["id"])
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to delete document metadata: {str(e)}",
        )

    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Could not delete document from database.",
        )

    return {
        "message": "Document deleted successfully.",
        "document_id": document_id,
        "storage_deleted": storage_deleted,
    }
