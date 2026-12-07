import os
import sys
import uuid
import fitz
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.main import app
from app.services.pdf_processor import PDFProcessor
from app.services.storage import StorageService
from app.services.embeddings import EmbeddingService
from app.services.llm import LLMService
import app.db as db
import app.routers.documents as doc_router
import app.routers.research as research_router


def make_academic_pdf() -> bytes:
    doc = fitz.open()
    p1 = doc.new_page()
    p1.insert_text(
        (72, 72),
        "A Study on Grounded Transformers\n"
        "Abstract\n"
        "We propose a retrieval-augmented transformer architecture.\n"
        "1. Introduction\n"
        "Large language models benefit from verifiable citations.\n"
        "2. Methodology\n"
        "We train on the HotpotQA dataset using cosine similarity.",
    )
    p2 = doc.new_page()
    p2.insert_text(
        (72, 72),
        "3. Results\n"
        "Our model improves F1 accuracy by 12.4% over baseline.\n"
        "4. Conclusion\n"
        "Future work includes multi-modal table parsing.\n"
        "References\n"
        "[1] Vaswani et al. Attention Is All You Need. 2017.\n"
        "[2] Lewis et al. Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks. 2020.",
    )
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


def test_pdf_processor_sections_references_crop_and_export():
    pdf_bytes = make_academic_pdf()

    sections = PDFProcessor.extract_sections(pdf_bytes)
    canonical_types = {s["canonical_type"] for s in sections}
    assert "abstract" in canonical_types
    assert "introduction" in canonical_types
    assert "methodology" in canonical_types
    assert "results" in canonical_types
    assert "conclusion" in canonical_types
    assert "references" in canonical_types

    refs = PDFProcessor.extract_references(pdf_bytes)
    assert len(refs) == 2
    assert refs[0]["year"] == 2017
    assert "Vaswani" in refs[0]["raw"]

    cropped = PDFProcessor.render_region_png(
        pdf_bytes, 1, {"x0": 0.05, "y0": 0.05, "x1": 0.9, "y1": 0.4}
    )
    assert cropped["png_bytes"].startswith(b"\x89PNG")
    assert "Abstract" in cropped["region_text"]

    exported = PDFProcessor.markdown_to_pdf_bytes(
        "Notebook Export", "## Findings\n- **Accuracy** improved by 12.4%."
    )
    assert exported.startswith(b"%PDF-")


def test_document_reading_annotations_progress_and_explain(client, monkeypatch):
    pdf_bytes = make_academic_pdf()
    active_user = {"id": "user-1"}
    monkeypatch.setattr(doc_router, "get_current_user", lambda _cred: active_user)

    doc_id = str(uuid.uuid4())
    other_doc_id = str(uuid.uuid4())
    doc_record = {
        "id": doc_id,
        "user_id": "user-1",
        "filename": "grounded_transformers.pdf",
        "storage_bucket": "papermind-documents",
        "file_path": f"user-1/{doc_id}/grounded_transformers.pdf",
        "file_size": len(pdf_bytes),
        "title": "A Study on Grounded Transformers",
        "authors": ["Alice Researcher", "Bob Scientist"],
        "publication_year": 2024,
        "venue": "NeurIPS",
        "doi": "10.1000/test",
        "sections": [],
        "structured_summary": None,
        "total_pages": 2,
    }
    other_doc = {
        "id": other_doc_id,
        "user_id": "user-1",
        "filename": "rag_2020.pdf",
        "title": "Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks",
        "authors": ["Lewis et al."],
        "publication_year": 2020,
    }

    annotations_store = []
    progress_store = {}

    async def mock_download(storage_path, user_token, bucket=None):
        return pdf_bytes

    monkeypatch.setattr(StorageService, "download_pdf", mock_download)
    monkeypatch.setattr(
        db,
        "get_document",
        lambda did, uid: doc_record if did == doc_id and uid == "user-1" else None,
    )
    monkeypatch.setattr(
        db, "get_documents_by_user", lambda uid: [doc_record, other_doc] if uid == "user-1" else []
    )
    monkeypatch.setattr(
        db,
        "update_document_sections",
        lambda did, uid, secs: doc_record.__setitem__("sections", secs) or doc_record,
    )
    monkeypatch.setattr(
        db,
        "get_reading_progress",
        lambda did, uid: progress_store.get(
            (uid, did),
            {
                "document_id": did,
                "last_page": 1,
                "visited_pages": [],
                "bookmarked_pages": [],
                "completed_sections": [],
            },
        ),
    )
    monkeypatch.setattr(
        db,
        "upsert_reading_progress",
        lambda **kw: progress_store.__setitem__(
            (kw["user_id"], kw["document_id"]),
            {
                "document_id": kw["document_id"],
                "last_page": kw["last_page"],
                "visited_pages": sorted(set(kw["visited_pages"])),
                "bookmarked_pages": sorted(set(kw["bookmarked_pages"])),
                "completed_sections": kw["completed_sections"],
            },
        )
        or progress_store[(kw["user_id"], kw["document_id"])],
    )
    monkeypatch.setattr(
        db,
        "list_annotations",
        lambda did, uid, source=None: [
            a
            for a in annotations_store
            if a["document_id"] == did
            and a["user_id"] == uid
            and (source is None or a["source"] == source)
        ],
    )
    monkeypatch.setattr(
        db,
        "create_annotation",
        lambda **kw: annotations_store.append(
            {
                "id": f"ann-{len(annotations_store)+1}",
                "document_id": kw["document_id"],
                "user_id": kw["user_id"],
                "page_number": kw["page_number"],
                "category": kw["category"],
                "quote_text": kw["quote_text"],
                "comment": kw["comment"],
                "rects": kw["rects"],
                "source": kw["source"],
            }
        )
        or annotations_store[-1],
    )
    monkeypatch.setattr(
        db,
        "replace_ai_smart_highlights",
        lambda did, uid, items: [
            {
                "id": f"ai-{idx}",
                "document_id": did,
                "page_number": it["page_number"],
                "category": it["category"],
                "quote_text": it["quote_text"],
                "comment": it["comment"],
                "rects": it["rects"],
                "source": "ai",
            }
            for idx, it in enumerate(items)
        ],
    )
    monkeypatch.setattr(
        db,
        "update_document_intelligence",
        lambda **kw: doc_record.__setitem__(
            "structured_summary", kw.get("structured_summary")
        )
        or doc_record,
    )

    headers = {"Authorization": "Bearer token-1"}

    # Sections
    sec_res = client.get(f"/api/documents/{doc_id}/sections", headers=headers)
    assert sec_res.status_code == 200
    assert len(sec_res.json()["sections"]) >= 5

    # Progress & bookmarks
    prog_res = client.put(
        f"/api/documents/{doc_id}/progress",
        headers=headers,
        json={
            "last_page": 2,
            "visited_pages": [1, 2],
            "bookmarked_pages": [2],
            "completed_sections": ["Abstract"],
        },
    )
    assert prog_res.status_code == 200
    assert prog_res.json()["bookmarked_pages"] == [2]

    # User annotations
    ann_res = client.post(
        f"/api/documents/{doc_id}/annotations",
        headers=headers,
        json={
            "page_number": 2,
            "category": "result",
            "quote_text": "Our model improves F1 accuracy by 12.4% over baseline.",
            "comment": "Strong empirical gain",
        },
    )
    assert ann_res.status_code == 201
    assert len(ann_res.json()["rects"]) > 0

    # Smart Highlights
    monkeypatch.setattr(
        LLMService,
        "extract_paper_intelligence",
        lambda **kw: {
            "metadata": {"title": "A Study on Grounded Transformers", "publication_year": 2024},
            "structured_summary": {
                "objectives": ["Grounded generation"],
                "methodology": "Retrieval-augmented transformer",
                "datasets": ["HotpotQA"],
                "algorithms": ["Transformer"],
                "evaluation_metrics": ["F1"],
                "findings": ["+12.4% F1"],
                "limitations": ["No OCR"],
                "future_work": ["Table parsing"],
            },
            "smart_highlights": [
                {
                    "category": "finding",
                    "page_number": 2,
                    "quote_text": "Our model improves F1 accuracy by 12.4% over baseline.",
                    "note": "Primary quantitative gain.",
                }
            ],
        },
    )
    hl_res = client.post(
        f"/api/documents/{doc_id}/smart-highlights",
        headers=headers,
        json={"refresh": True},
    )
    assert hl_res.status_code == 200
    assert hl_res.json()["highlights"][0]["source"] == "ai"
    assert len(hl_res.json()["highlights"][0]["rects"]) > 0

    # Citation Explorer cross-linking library paper
    refs_res = client.get(f"/api/documents/{doc_id}/references", headers=headers)
    assert refs_res.status_code == 200
    refs = refs_res.json()["references"]
    assert any(r["matched_document"] and r["matched_document"]["id"] == other_doc_id for r in refs)

    # Citation formats (BibTeX / APA / IEEE)
    bib_res = client.get(f"/api/documents/{doc_id}/citation?format=bibtex", headers=headers)
    assert bib_res.status_code == 200
    assert "@article{" in bib_res.json()["citation"]
    assert client.get(f"/api/documents/{doc_id}/citation?format=apa", headers=headers).status_code == 200
    assert client.get(f"/api/documents/{doc_id}/citation?format=ieee", headers=headers).status_code == 200

    # Contextual explain (text & cropped figure/table)
    captured_explain = []
    monkeypatch.setattr(
        LLMService,
        "explain_selection",
        lambda **kw: captured_explain.append(kw) or "Detailed grounded explanation.",
    )
    exp_res = client.post(
        f"/api/documents/{doc_id}/explain",
        headers=headers,
        json={
            "mode": "figure_table",
            "page_number": 1,
            "crop_rect": {"x0": 0.1, "y0": 0.1, "x1": 0.9, "y1": 0.4},
            "question": "What does this section show?",
        },
    )
    assert exp_res.status_code == 200
    assert captured_explain[0]["image_bytes"].startswith(b"\x89PNG")

    # Cross-user isolation
    active_user["id"] = "user-2"
    assert client.get(f"/api/documents/{doc_id}/progress", headers=headers).status_code == 404
    assert client.get(f"/api/documents/{doc_id}/annotations", headers=headers).status_code == 404


def test_research_collections_notes_analyze_and_lit_review(client, monkeypatch):
    monkeypatch.setattr(research_router, "get_current_user", lambda _cred: {"id": "user-1"})

    p1 = {
        "id": "doc-1",
        "filename": "paper1.pdf",
        "title": "Paper One",
        "publication_year": 2021,
        "structured_summary": {"methodology": "CNN"},
        "created_at": "2026-01-01T00:00:00Z",
    }
    p2 = {
        "id": "doc-2",
        "filename": "paper2.pdf",
        "title": "Paper Two",
        "publication_year": 2024,
        "structured_summary": {"methodology": "ViT"},
        "created_at": "2026-01-02T00:00:00Z",
    }

    async def mock_embed(_q):
        return [0.1] * 384

    monkeypatch.setattr(EmbeddingService, "get_embedding", mock_embed)
    monkeypatch.setattr(db, "get_documents_by_ids", lambda uid, ids=None: [p1, p2])
    monkeypatch.setattr(
        db,
        "query_similar_chunks",
        lambda **kw: [
            {
                "document_id": "doc-1",
                "filename": "paper1.pdf",
                "page_number": 2,
                "chunk_index": 0,
                "content": "CNNs rely on local receptive fields.",
            },
            {
                "document_id": "doc-2",
                "filename": "paper2.pdf",
                "page_number": 4,
                "chunk_index": 1,
                "content": "ViTs outperform CNNs on large datasets.",
            },
        ],
    )
    monkeypatch.setattr(db, "get_document_chunks", lambda did, uid, limit=3: [])
    monkeypatch.setattr(
        LLMService,
        "run_research_analysis",
        lambda **kw: "Paper One [1] uses CNNs, whereas Paper Two [2] uses ViTs.",
    )

    headers = {"Authorization": "Bearer token-1"}

    # Analyze
    analyze_res = client.post(
        "/api/research/analyze",
        headers=headers,
        json={"mode": "compare", "document_ids": ["doc-1", "doc-2"]},
    )
    assert analyze_res.status_code == 200
    body = analyze_res.json()
    assert len(body["citations"]) == 2
    assert body["citations"][0]["page_number"] == 2

    # Timeline
    tl_res = client.get("/api/research/timeline", headers=headers)
    assert tl_res.status_code == 200
    assert [p["publication_year"] for p in tl_res.json()] == [2021, 2024]

    # Notes Export (Markdown + PDF)
    monkeypatch.setattr(
        db,
        "list_research_notes",
        lambda uid: [
            {
                "id": "n-1",
                "title": "Vision Comparison",
                "filename": "paper2.pdf",
                "content": "ViT scales better with data.",
                "tags": ["vision"],
            }
        ],
    )
    monkeypatch.setattr(db, "list_all_user_annotations", lambda uid: [])
    md_export = client.get("/api/research/notes/export?format=markdown", headers=headers)
    assert md_export.status_code == 200
    assert "Vision Comparison" in md_export.text
    pdf_export = client.get("/api/research/notes/export?format=pdf", headers=headers)
    assert pdf_export.status_code == 200
    assert pdf_export.content.startswith(b"%PDF-")

    # Literature Review Generate + Refine + Export
    reviews_store = {}
    monkeypatch.setattr(
        LLMService,
        "generate_literature_review",
        lambda **kw: {
            "title": "Vision Architectures Review",
            "themes": [{"name": "Backbones", "paper_filenames": ["paper1.pdf", "paper2.pdf"], "summary": "CNN vs ViT"}],
            "gaps": ["Small-data ViT efficiency [2]"],
            "contradictions": [],
            "content": "## Overview\nCNNs [1] and ViTs [2] differ in inductive bias.",
        },
    )
    monkeypatch.setattr(
        db,
        "create_literature_review",
        lambda **kw: reviews_store.__setitem__(
            "rev-1", {"id": "rev-1", **kw}
        )
        or reviews_store["rev-1"],
    )
    monkeypatch.setattr(
        db, "get_literature_review", lambda rid, uid: reviews_store.get(rid)
    )
    monkeypatch.setattr(
        LLMService,
        "refine_literature_review",
        lambda **kw: "## Overview\nRefined comparison of CNNs [1] and ViTs [2].",
    )
    monkeypatch.setattr(
        db,
        "update_literature_review",
        lambda review_id, user_id, content, title=None: reviews_store[review_id].__setitem__(
            "content", content
        )
        or reviews_store[review_id],
    )

    gen_res = client.post(
        "/api/research/reviews/generate",
        headers=headers,
        json={"topic": "CNN vs Vision Transformers"},
    )
    assert gen_res.status_code == 201
    assert gen_res.json()["title"] == "Vision Architectures Review"

    ref_res = client.post(
        "/api/research/reviews/rev-1/refine",
        headers=headers,
        json={"instruction": "Make the overview more concise."},
    )
    assert ref_res.status_code == 200
    assert "Refined comparison" in ref_res.json()["content"]

    rev_pdf = client.get("/api/research/reviews/rev-1/export?format=pdf", headers=headers)
    assert rev_pdf.status_code == 200
    assert rev_pdf.content.startswith(b"%PDF-")
