from typing import List, Dict, Any, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import Response
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field
from app.auth import security, get_current_user
from app.services.embeddings import EmbeddingService
from app.services.ai_errors import GeminiAPIError
from app.services.llm import LLMService, LLMGenerationError, UnsupportedModelError
from app.services.pdf_processor import PDFProcessor
import app.db as db

router = APIRouter(
    prefix="/research",
    tags=["research"],
)


class CreateCollectionRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    description: str = Field(default="", max_length=500)


class CreateNoteRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    content: str = Field(default="")
    document_id: Optional[str] = None
    collection_id: Optional[str] = None
    tags: List[str] = Field(default_factory=list)


class UpdateNoteRequest(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=200)
    content: Optional[str] = None
    tags: Optional[List[str]] = None


class GenerateFlashcardsRequest(BaseModel):
    document_id: str
    model: Optional[str] = None


class ResearchAnalyzeRequest(BaseModel):
    mode: str = Field(
        ...,
        description="compare | gaps | verify_claim | contradictions | related_work",
    )
    document_ids: Optional[List[str]] = None
    query_or_claim: str = Field(default="")
    model: Optional[str] = None


class GenerateLitReviewRequest(BaseModel):
    topic: str = Field(..., min_length=2, max_length=500)
    document_ids: Optional[List[str]] = None
    model: Optional[str] = None


class RefineLitReviewRequest(BaseModel):
    instruction: str = Field(..., min_length=2, max_length=1000)
    model: Optional[str] = None


async def _gather_multi_paper_evidence(
    user_id: str,
    query_text: str,
    document_ids: Optional[List[str]],
    per_paper_fallback: int = 3,
    vector_match_count: int = 12,
) -> tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Retrieves semantic matches plus balanced per-paper context chunks so every
    selected paper is fairly represented with traceable page-level citations.
    """
    papers = db.get_documents_by_ids(user_id, document_ids)
    if not papers:
        return [], []

    target_ids = [str(p["id"]) for p in papers]
    query_embedding = await EmbeddingService.get_embedding(query_text)
    vector_chunks = db.query_similar_chunks(
        user_id=user_id,
        query_embedding=query_embedding,
        match_threshold=0.2,
        match_count=vector_match_count,
        filter_document_ids=target_ids,
    )

    seen_chunk_keys: set[tuple[str, int, int]] = set()
    evidence: List[Dict[str, Any]] = []

    for c in vector_chunks:
        key = (str(c["document_id"]), int(c["page_number"]), int(c["chunk_index"]))
        if key not in seen_chunk_keys:
            seen_chunk_keys.add(key)
            evidence.append(c)

    # Ensure each target paper has baseline coverage even if vector top-K skewed to one paper
    for p in papers:
        doc_chunks = db.get_document_chunks(str(p["id"]), user_id, limit=per_paper_fallback)
        for c in doc_chunks:
            key = (str(c["document_id"]), int(c["page_number"]), int(c["chunk_index"]))
            if key not in seen_chunk_keys:
                seen_chunk_keys.add(key)
                evidence.append(c)

    return papers, evidence[:24]


def _format_citations_list(evidence: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [
        {
            "source_number": idx + 1,
            "document_id": str(chunk["document_id"]),
            "filename": chunk["filename"],
            "page_number": chunk["page_number"],
            "content": chunk["content"],
        }
        for idx, chunk in enumerate(evidence)
    ]


# ── Collections ───────────────────────────────────────────────────────────────


@router.get("/collections")
async def list_collections(credentials: HTTPAuthorizationCredentials = Depends(security)):
    user = get_current_user(credentials)
    return db.list_collections(user["id"])


@router.post("/collections", status_code=status.HTTP_201_CREATED)
async def create_collection(
    req: CreateCollectionRequest,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    return db.create_collection(user["id"], req.name, req.description)


@router.delete("/collections/{collection_id}")
async def delete_collection(
    collection_id: str,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    if not db.delete_collection(collection_id, user["id"]):
        raise HTTPException(status_code=404, detail="Collection not found.")
    return {"message": "Collection deleted.", "id": collection_id}


@router.post("/collections/{collection_id}/documents/{document_id}")
async def add_doc_to_collection(
    collection_id: str,
    document_id: str,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    if not db.add_document_to_collection(collection_id, document_id, user["id"]):
        raise HTTPException(status_code=404, detail="Collection or document not found.")
    return {"message": "Document added to collection."}


@router.delete("/collections/{collection_id}/documents/{document_id}")
async def remove_doc_from_collection(
    collection_id: str,
    document_id: str,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    if not db.remove_document_from_collection(collection_id, document_id, user["id"]):
        raise HTTPException(status_code=404, detail="Collection link not found.")
    return {"message": "Document removed from collection."}


# ── Reading Progress Overview ─────────────────────────────────────────────────


@router.get("/progress")
async def list_user_reading_progress(
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    return db.list_reading_progress_for_user(user["id"])


# ── Research Notes & Export ───────────────────────────────────────────────────


@router.get("/notes")
async def list_notes(credentials: HTTPAuthorizationCredentials = Depends(security)):
    user = get_current_user(credentials)
    return db.list_research_notes(user["id"])


@router.post("/notes", status_code=status.HTTP_201_CREATED)
async def create_note(
    req: CreateNoteRequest,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    if req.document_id and not db.get_document(req.document_id, user["id"]):
        raise HTTPException(status_code=404, detail="Referenced document not found.")
    return db.create_research_note(
        user_id=user["id"],
        title=req.title,
        content=req.content,
        document_id=req.document_id,
        collection_id=req.collection_id,
        tags=req.tags,
    )


@router.patch("/notes/{note_id}")
async def update_note(
    note_id: str,
    req: UpdateNoteRequest,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    updated = db.update_research_note(
        note_id=note_id,
        user_id=user["id"],
        title=req.title,
        content=req.content,
        tags=req.tags,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Note not found.")
    return updated


@router.delete("/notes/{note_id}")
async def delete_note(
    note_id: str,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    if not db.delete_research_note(note_id, user["id"]):
        raise HTTPException(status_code=404, detail="Note not found.")
    return {"message": "Note deleted.", "id": note_id}


@router.get("/notes/export")
async def export_research_notebook(
    format: str = Query(default="markdown", pattern="^(markdown|pdf)$"),
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    """
    Exports all research notes and annotations as Markdown or PDF.
    """
    user = get_current_user(credentials)
    notes = db.list_research_notes(user["id"])
    annotations = db.list_all_user_annotations(user["id"])

    sections: List[str] = ["# PaperMind Research Notebook", ""]
    sections.append("## Research Notes")
    if not notes:
        sections.append("_No research notes recorded yet._")
    else:
        for n in notes:
            doc_label = f" ({n['filename']})" if n.get("filename") else ""
            sections.append(f"### {n['title']}{doc_label}")
            if n.get("tags"):
                sections.append(f"**Tags:** {', '.join(n['tags'])}")
            sections.append(n.get("content") or "")
            sections.append("")

    sections.append("## Paper Annotations & Highlights")
    if not annotations:
        sections.append("_No annotations recorded yet._")
    else:
        for a in annotations:
            sections.append(
                f"- **[{a['category'].upper()}] {a['filename']} (p.{a['page_number']})**: \"{a['quote_text']}\""
            )
            if a.get("comment"):
                sections.append(f"  Note: {a['comment']}")

    markdown_body = "\n".join(sections)

    if format == "pdf":
        pdf_bytes = PDFProcessor.markdown_to_pdf_bytes(
            "PaperMind Research Notebook", markdown_body
        )
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={
                "Content-Disposition": 'attachment; filename="papermind-notebook.pdf"'
            },
        )

    return Response(
        content=markdown_body,
        media_type="text/markdown; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="papermind-notebook.md"'
        },
    )


# ── Flashcards ────────────────────────────────────────────────────────────────


@router.get("/flashcards")
async def list_flashcards(
    document_id: Optional[str] = Query(default=None),
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    return db.list_flashcards(user["id"], document_id=document_id)


@router.post("/flashcards/generate", status_code=status.HTTP_201_CREATED)
async def generate_flashcards(
    req: GenerateFlashcardsRequest,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    doc = db.get_document(req.document_id, user["id"])
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")

    try:
        resolved_model = LLMService.resolve_model(req.model, task="default")
    except UnsupportedModelError as e:
        raise HTTPException(status_code=400, detail=str(e))

    chunks = db.get_document_chunks(req.document_id, user["id"], limit=30)
    if not chunks:
        raise HTTPException(status_code=400, detail="Document has no indexed text chunks.")

    try:
        cards = LLMService.generate_flashcards(
            filename=doc["filename"], chunks=chunks, model=resolved_model
        )
    except LLMGenerationError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))

    valid_cards = [
        {
            "front": str(c.get("front", "")).strip(),
            "back": str(c.get("back", "")).strip(),
            "category": str(c.get("category", "concept")).strip() or "concept",
            "page_number": int(c["page_number"]) if c.get("page_number") else None,
        }
        for c in cards
        if str(c.get("front", "")).strip() and str(c.get("back", "")).strip()
    ]
    if not valid_cards:
        raise HTTPException(status_code=502, detail="No valid flashcards generated.")

    return db.insert_flashcards(user["id"], req.document_id, valid_cards)


@router.delete("/flashcards/{card_id}")
async def delete_flashcard(
    card_id: str,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    if not db.delete_flashcard(card_id, user["id"]):
        raise HTTPException(status_code=404, detail="Flashcard not found.")
    return {"message": "Flashcard deleted.", "id": card_id}


# ── Research Intelligence & Timeline ──────────────────────────────────────────


@router.post("/analyze")
async def analyze_research_papers(
    req: ResearchAnalyzeRequest,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    """
    Runs Multi-Paper Comparison, Research Gap Detection, Claim Verification,
    Contradiction Detection, or Related Work Synthesis with traceable citations.
    """
    user = get_current_user(credentials)
    mode = req.mode.strip().lower()
    if mode not in {"compare", "gaps", "verify_claim", "contradictions", "related_work"}:
        raise HTTPException(status_code=400, detail=f"Unsupported analysis mode '{mode}'.")

    if mode == "verify_claim" and not req.query_or_claim.strip():
        raise HTTPException(status_code=400, detail="Provide a claim to verify.")

    analysis_task = "review" if mode in {"compare", "related_work"} else "analysis"
    try:
        resolved_model = LLMService.resolve_model(req.model, task=analysis_task)
    except UnsupportedModelError as e:
        raise HTTPException(status_code=400, detail=str(e))

    default_queries = {
        "compare": "research objectives methodology datasets algorithms evaluation metrics results limitations",
        "gaps": "limitations future work challenges open problems unexplored areas",
        "contradictions": "results conclusions assumptions differences limitations experimental findings",
        "related_work": "background introduction contributions proposed method results",
    }
    search_query = req.query_or_claim.strip() or default_queries.get(mode, "research findings")

    try:
        papers, evidence = await _gather_multi_paper_evidence(
            user_id=user["id"],
            query_text=search_query,
            document_ids=req.document_ids,
        )
    except GeminiAPIError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Failed to retrieve research evidence: {e}")

    if not papers:
        raise HTTPException(
            status_code=400,
            detail="Upload at least one PDF document before running research analysis.",
        )

    try:
        analysis_markdown = LLMService.run_research_analysis(
            mode=mode,
            query_or_claim=req.query_or_claim.strip(),
            evidence_chunks=evidence,
            paper_summaries=papers,
            model=resolved_model,
            task=analysis_task,
        )
    except LLMGenerationError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))

    return {
        "mode": mode,
        "model": resolved_model,
        "content": analysis_markdown,
        "citations": _format_citations_list(evidence),
        "papers": [
            {
                "id": str(p["id"]),
                "filename": p["filename"],
                "title": p.get("title"),
                "publication_year": p.get("publication_year"),
            }
            for p in papers
        ],
    }


@router.get("/timeline")
async def get_research_timeline(
    document_ids: Optional[str] = Query(default=None),
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    """
    Organizes uploaded papers chronologically with extracted objectives, methods, and findings.
    """
    user = get_current_user(credentials)
    id_list = (
        [x.strip() for x in document_ids.split(",") if x.strip()]
        if document_ids
        else None
    )
    papers = db.get_documents_by_ids(user["id"], id_list)
    return [
        {
            "id": str(p["id"]),
            "filename": p["filename"],
            "title": p.get("title") or p["filename"].removesuffix(".pdf"),
            "authors": p.get("authors") or [],
            "publication_year": p.get("publication_year"),
            "venue": p.get("venue"),
            "structured_summary": p.get("structured_summary"),
            "created_at": p["created_at"],
        }
        for p in papers
    ]


# ── Literature Review Generator ───────────────────────────────────────────────


@router.get("/reviews")
async def list_literature_reviews(
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    return db.list_literature_reviews(user["id"])


@router.post("/reviews/generate", status_code=status.HTTP_201_CREATED)
async def generate_literature_review(
    req: GenerateLitReviewRequest,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    try:
        resolved_model = LLMService.resolve_model(req.model, task="review")
    except UnsupportedModelError as e:
        raise HTTPException(status_code=400, detail=str(e))

    try:
        target_ids = req.document_ids
        if not target_ids:
            topic_emb = await EmbeddingService.get_embedding(req.topic)
            top_matches = db.query_similar_chunks(
                user_id=user["id"],
                query_embedding=topic_emb,
                match_threshold=0.2,
                match_count=15,
                filter_document_ids=None,
            )
            matched_doc_ids = list(dict.fromkeys(str(c["document_id"]) for c in top_matches))
            target_ids = matched_doc_ids or None

        papers, evidence = await _gather_multi_paper_evidence(
            user_id=user["id"],
            query_text=req.topic,
            document_ids=target_ids,
            per_paper_fallback=3,
            vector_match_count=16,
        )
    except GeminiAPIError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))
    if not papers:
        raise HTTPException(
            status_code=400,
            detail="No uploaded papers available to synthesize a literature review.",
        )

    try:
        review_data = LLMService.generate_literature_review(
            topic=req.topic,
            paper_records=papers,
            evidence_chunks=evidence,
            model=resolved_model,
        )
    except LLMGenerationError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))

    citations = _format_citations_list(evidence)
    saved = db.create_literature_review(
        user_id=user["id"],
        title=str(review_data.get("title") or f"Literature Review: {req.topic}").strip(),
        topic=req.topic.strip(),
        document_ids=[str(p["id"]) for p in papers],
        content=str(review_data.get("content") or "").strip(),
        citations=citations,
        themes=review_data.get("themes") or [],
        gaps=review_data.get("gaps") or [],
        contradictions=review_data.get("contradictions") or [],
        model=resolved_model,
    )
    return saved


@router.post("/reviews/{review_id}/refine")
async def refine_literature_review(
    review_id: str,
    req: RefineLitReviewRequest,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    existing = db.get_literature_review(review_id, user["id"])
    if not existing:
        raise HTTPException(status_code=404, detail="Literature review not found.")

    try:
        resolved_model = LLMService.resolve_model(req.model or existing.get("model"), task="review")
    except UnsupportedModelError as e:
        raise HTTPException(status_code=400, detail=str(e))

    evidence = existing.get("citations") or []
    try:
        refined_content = LLMService.refine_literature_review(
            topic=existing["topic"],
            current_content=existing["content"],
            instruction=req.instruction,
            evidence_chunks=evidence,
            model=resolved_model,
        )
    except LLMGenerationError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))

    updated = db.update_literature_review(
        review_id=review_id,
        user_id=user["id"],
        content=refined_content,
    )
    return updated


@router.delete("/reviews/{review_id}")
async def delete_literature_review(
    review_id: str,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    if not db.delete_literature_review(review_id, user["id"]):
        raise HTTPException(status_code=404, detail="Literature review not found.")
    return {"message": "Literature review deleted.", "id": review_id}


@router.get("/reviews/{review_id}/export")
async def export_literature_review(
    review_id: str,
    format: str = Query(default="markdown", pattern="^(markdown|pdf)$"),
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    user = get_current_user(credentials)
    review = db.get_literature_review(review_id, user["id"])
    if not review:
        raise HTTPException(status_code=404, detail="Literature review not found.")

    citations_block = "\n".join(
        f"- [{c['source_number']}] {c['filename']} (Page {c['page_number']})"
        for c in (review.get("citations") or [])
    )
    full_markdown = (
        f"# {review['title']}\n\n"
        f"**Topic:** {review['topic']}\n\n"
        f"{review['content']}\n\n"
        f"## Traceable Sources\n{citations_block}"
    )

    if format == "pdf":
        pdf_bytes = PDFProcessor.markdown_to_pdf_bytes(
            review["title"], full_markdown
        )
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={
                "Content-Disposition": 'attachment; filename="literature-review.pdf"'
            },
        )

    return Response(
        content=full_markdown,
        media_type="text/markdown; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="literature-review.md"'
        },
    )
