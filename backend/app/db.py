import json
from typing import List, Dict, Any, Optional
import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool
from app.config import settings

# Global pool variable. Initialized during main.py startup event.
pool: Optional[ConnectionPool] = None

DOCUMENT_COLUMNS = (
    "id, user_id, filename, storage_bucket, file_path, file_size, "
    "mime_type, processing_status, total_pages, processing_error, "
    "title, authors, publication_year, venue, doi, abstract, sections, structured_summary, "
    "created_at, updated_at"
)


def _decode_json_field(val: Any, default: Any) -> Any:
    if val is None:
        return default
    if isinstance(val, str):
        try:
            return json.loads(val)
        except Exception:
            return default
    return val


def _normalize_doc(doc: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not doc:
        return None
    doc["sections"] = _decode_json_field(doc.get("sections"), [])
    doc["structured_summary"] = _decode_json_field(doc.get("structured_summary"), None)
    if doc.get("authors") is None:
        doc["authors"] = []
    return doc


def init_db_pool():
    """
    Initializes the psycopg connection pool using the DATABASE_URL.
    """
    global pool
    if pool is None:
        pool = ConnectionPool(
            conninfo=settings.DATABASE_URL,
            min_size=1,
            max_size=10,
            open=True,
            name="PaperMindPool",
        )
    return pool


def close_db_pool():
    """
    Closes the connection pool on application shutdown.
    """
    global pool
    if pool is not None:
        pool.close()
        pool = None


class DatabaseConnection:
    def __enter__(self) -> psycopg.Connection:
        global pool
        if pool is None:
            init_db_pool()
        self.conn = pool.getconn()
        self.conn.row_factory = dict_row
        return self.conn

    def __exit__(self, exc_type, exc_val, exc_tb):
        global pool
        if pool is not None:
            if exc_type is None:
                self.conn.commit()
            else:
                self.conn.rollback()
            pool.putconn(self.conn)


# --- Database Operations ---

# 1. Documents Operations


def create_document(
    user_id: str,
    filename: str,
    file_path: str,
    file_size: int,
    document_id: Optional[str] = None,
    storage_bucket: Optional[str] = None,
    mime_type: str = "application/pdf",
    processing_status: str = "processing",
    total_pages: Optional[int] = None,
    processing_error: Optional[str] = None,
    title: Optional[str] = None,
    authors: Optional[List[str]] = None,
    publication_year: Optional[int] = None,
    doi: Optional[str] = None,
    sections: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    bucket = storage_bucket or settings.SUPABASE_STORAGE_BUCKET
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            if document_id:
                cur.execute(
                    f"""
                    INSERT INTO public.documents (
                        id, user_id, filename, storage_bucket, file_path, file_size,
                        mime_type, processing_status, total_pages, processing_error,
                        title, authors, publication_year, doi, sections
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    RETURNING {DOCUMENT_COLUMNS};
                    """,
                    (
                        document_id,
                        user_id,
                        filename,
                        bucket,
                        file_path,
                        file_size,
                        mime_type,
                        processing_status,
                        total_pages,
                        processing_error,
                        title,
                        authors or [],
                        publication_year,
                        doi,
                        json.dumps(sections or []),
                    ),
                )
            else:
                cur.execute(
                    f"""
                    INSERT INTO public.documents (
                        user_id, filename, storage_bucket, file_path, file_size,
                        mime_type, processing_status, total_pages, processing_error,
                        title, authors, publication_year, doi, sections
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    RETURNING {DOCUMENT_COLUMNS};
                    """,
                    (
                        user_id,
                        filename,
                        bucket,
                        file_path,
                        file_size,
                        mime_type,
                        processing_status,
                        total_pages,
                        processing_error,
                        title,
                        authors or [],
                        publication_year,
                        doi,
                        json.dumps(sections or []),
                    ),
                )
            return _normalize_doc(cur.fetchone())


def update_document_status(
    document_id: str,
    user_id: str,
    processing_status: str,
    total_pages: Optional[int] = None,
    processing_error: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                UPDATE public.documents
                SET processing_status = %s,
                    total_pages = COALESCE(%s, total_pages),
                    processing_error = %s,
                    updated_at = NOW()
                WHERE id = %s AND user_id = %s
                RETURNING {DOCUMENT_COLUMNS};
                """,
                (processing_status, total_pages, processing_error, document_id, user_id),
            )
            return _normalize_doc(cur.fetchone())


def get_documents_by_user(user_id: str) -> List[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT {DOCUMENT_COLUMNS}
                FROM public.documents
                WHERE user_id = %s
                ORDER BY created_at DESC;
                """,
                (user_id,),
            )
            return [_normalize_doc(row) for row in cur.fetchall() if row]


def get_document(document_id: str, user_id: str) -> Optional[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT {DOCUMENT_COLUMNS}
                FROM public.documents
                WHERE id = %s AND user_id = %s;
                """,
                (document_id, user_id),
            )
            return _normalize_doc(cur.fetchone())


def rename_document(
    document_id: str, user_id: str, new_filename: str
) -> Optional[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                UPDATE public.documents
                SET filename = %s, updated_at = NOW()
                WHERE id = %s AND user_id = %s
                RETURNING {DOCUMENT_COLUMNS};
                """,
                (new_filename, document_id, user_id),
            )
            return cur.fetchone()


def delete_document(document_id: str, user_id: str) -> bool:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM public.documents WHERE id = %s AND user_id = %s RETURNING id;",
                (document_id, user_id),
            )
            return cur.fetchone() is not None


# 2. Document Chunks Operations


def insert_document_chunks(
    document_id: str, chunks: List[Dict[str, Any]], embeddings: List[List[float]]
):
    """
    Inserts a list of document chunks and their corresponding embeddings into the database.
    """
    if len(chunks) != len(embeddings):
        raise ValueError("The number of chunks must match the number of embeddings.")

    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM public.document_chunks WHERE document_id = %s;",
                (document_id,),
            )
            args_list = []
            for idx, chunk in enumerate(chunks):
                args_list.append(
                    (
                        document_id,
                        chunk["page_number"],
                        chunk["chunk_index"],
                        chunk["content"],
                        embeddings[idx],
                    )
                )

            cur.executemany(
                """
                INSERT INTO public.document_chunks (document_id, page_number, chunk_index, content, embedding)
                VALUES (%s, %s, %s, %s, %s::vector);
                """,
                args_list,
            )


def query_similar_chunks(
    user_id: str,
    query_embedding: List[float],
    match_threshold: float = 0.3,
    match_count: int = 5,
    filter_document_ids: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    """
    Queries similar chunks using vector cosine similarity.
    Integrates user-id filtering for RLS security and optional document-id filtering.
    """
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, document_id, page_number, chunk_index, content, similarity
                FROM match_chunks(%s::vector, %s, %s, %s, %s);
                """,
                (
                    query_embedding,
                    match_threshold,
                    match_count,
                    user_id,
                    filter_document_ids,
                ),
            )
            results = cur.fetchall()

            if results:
                doc_ids = list(set(r["document_id"] for r in results))
                cur.execute(
                    "SELECT id, filename FROM public.documents WHERE id = ANY(%s);",
                    (doc_ids,),
                )
                doc_map = {doc["id"]: doc["filename"] for doc in cur.fetchall()}

                for r in results:
                    r["filename"] = doc_map.get(r["document_id"], "Unknown Document")

            return results


# 3. Chat & Message Operations


def create_chat(
    user_id: str, title: str, preferred_model: Optional[str] = None
) -> Dict[str, Any]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO public.chats (user_id, title, preferred_model)
                VALUES (%s, %s, %s)
                RETURNING id, user_id, title, preferred_model, created_at;
                """,
                (user_id, title, preferred_model),
            )
            return cur.fetchone()


def get_chats_by_user(user_id: str) -> List[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, title, preferred_model, created_at
                FROM public.chats
                WHERE user_id = %s
                ORDER BY created_at DESC;
                """,
                (user_id,),
            )
            return cur.fetchall()


def get_chat(chat_id: str, user_id: str) -> Optional[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, title, preferred_model, created_at
                FROM public.chats
                WHERE id = %s AND user_id = %s;
                """,
                (chat_id, user_id),
            )
            return cur.fetchone()


def delete_chat(chat_id: str, user_id: str) -> bool:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM public.chats WHERE id = %s AND user_id = %s RETURNING id;",
                (chat_id, user_id),
            )
            return cur.fetchone() is not None


def rename_chat(
    chat_id: str, user_id: str, new_title: str
) -> Optional[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public.chats
                SET title = %s
                WHERE id = %s AND user_id = %s
                RETURNING id, title, preferred_model, created_at;
                """,
                (new_title.strip(), chat_id, user_id),
            )
            return cur.fetchone()


def update_chat_model(
    chat_id: str, user_id: str, model: str
) -> Optional[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public.chats
                SET preferred_model = %s
                WHERE id = %s AND user_id = %s
                RETURNING id, title, preferred_model, created_at;
                """,
                (model, chat_id, user_id),
            )
            return cur.fetchone()


def log_message(
    chat_id: str,
    sender: str,
    content: str,
    citations: Optional[List[Dict[str, Any]]] = None,
    model: Optional[str] = None,
) -> Dict[str, Any]:
    if citations is None:
        citations = []
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO public.messages (chat_id, sender, content, citations, model)
                VALUES (%s, %s, %s, %s, %s)
                RETURNING id, chat_id, sender, content, citations, model, created_at;
                """,
                (chat_id, sender, content, json.dumps(citations), model),
            )
            res = cur.fetchone()
            if res and isinstance(res["citations"], str):
                res["citations"] = json.loads(res["citations"])
            return res


def get_messages_by_chat(chat_id: str, user_id: str) -> List[Dict[str, Any]]:
    """
    Returns messages for a chat session, verifying first that the chat belongs to the user.
    """
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id FROM public.chats WHERE id = %s AND user_id = %s;",
                (chat_id, user_id),
            )
            if not cur.fetchone():
                return []

            cur.execute(
                """
                SELECT id, sender, content, citations, model, created_at
                FROM public.messages
                WHERE chat_id = %s
                ORDER BY created_at ASC;
                """,
                (chat_id,),
            )
            results = cur.fetchall()
            for r in results:
                if isinstance(r["citations"], str):
                    r["citations"] = json.loads(r["citations"])
            return results


# 4. Document Research Metadata & Chunks Helpers


def update_document_sections(
    document_id: str, user_id: str, sections: List[Dict[str, Any]]
) -> Optional[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                UPDATE public.documents
                SET sections = %s, updated_at = NOW()
                WHERE id = %s AND user_id = %s
                RETURNING {DOCUMENT_COLUMNS};
                """,
                (json.dumps(sections), document_id, user_id),
            )
            return _normalize_doc(cur.fetchone())


def update_document_intelligence(
    document_id: str,
    user_id: str,
    title: Optional[str] = None,
    authors: Optional[List[str]] = None,
    publication_year: Optional[int] = None,
    venue: Optional[str] = None,
    doi: Optional[str] = None,
    abstract: Optional[str] = None,
    sections: Optional[List[Dict[str, Any]]] = None,
    structured_summary: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                UPDATE public.documents
                SET title = COALESCE(%s, title),
                    authors = COALESCE(%s, authors),
                    publication_year = COALESCE(%s, publication_year),
                    venue = COALESCE(%s, venue),
                    doi = COALESCE(%s, doi),
                    abstract = COALESCE(%s, abstract),
                    sections = COALESCE(%s, sections),
                    structured_summary = COALESCE(%s, structured_summary),
                    updated_at = NOW()
                WHERE id = %s AND user_id = %s
                RETURNING {DOCUMENT_COLUMNS};
                """,
                (
                    title,
                    authors,
                    publication_year,
                    venue,
                    doi,
                    abstract,
                    json.dumps(sections) if sections is not None else None,
                    json.dumps(structured_summary)
                    if structured_summary is not None
                    else None,
                    document_id,
                    user_id,
                ),
            )
            return _normalize_doc(cur.fetchone())


def get_documents_by_ids(
    user_id: str, document_ids: Optional[List[str]] = None
) -> List[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            if document_ids:
                cur.execute(
                    f"""
                    SELECT {DOCUMENT_COLUMNS}
                    FROM public.documents
                    WHERE user_id = %s AND id = ANY(%s)
                    ORDER BY publication_year ASC NULLS LAST, created_at ASC;
                    """,
                    (user_id, document_ids),
                )
            else:
                cur.execute(
                    f"""
                    SELECT {DOCUMENT_COLUMNS}
                    FROM public.documents
                    WHERE user_id = %s
                    ORDER BY publication_year ASC NULLS LAST, created_at ASC;
                    """,
                    (user_id,),
                )
            return [_normalize_doc(row) for row in cur.fetchall() if row]


def get_document_chunks(
    document_id: str, user_id: str, limit: int = 40
) -> List[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT dc.id, dc.document_id, dc.page_number, dc.chunk_index, dc.content, d.filename
                FROM public.document_chunks dc
                JOIN public.documents d ON dc.document_id = d.id
                WHERE dc.document_id = %s AND d.user_id = %s
                ORDER BY dc.chunk_index ASC
                LIMIT %s;
                """,
                (document_id, user_id, limit),
            )
            return cur.fetchall()


# 5. Collections Operations


def list_collections(user_id: str) -> List[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT c.id, c.name, c.description, c.created_at,
                       COALESCE(array_agg(cd.document_id) FILTER (WHERE cd.document_id IS NOT NULL), '{}') AS document_ids
                FROM public.collections c
                LEFT JOIN public.collection_documents cd ON c.id = cd.collection_id
                WHERE c.user_id = %s
                GROUP BY c.id
                ORDER BY c.created_at DESC;
                """,
                (user_id,),
            )
            rows = cur.fetchall()
            for r in rows:
                r["document_ids"] = [str(d) for d in (r.get("document_ids") or [])]
            return rows


def create_collection(
    user_id: str, name: str, description: str = ""
) -> Dict[str, Any]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO public.collections (user_id, name, description)
                VALUES (%s, %s, %s)
                RETURNING id, name, description, created_at;
                """,
                (user_id, name.strip(), description.strip()),
            )
            row = cur.fetchone()
            row["document_ids"] = []
            return row


def delete_collection(collection_id: str, user_id: str) -> bool:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM public.collections WHERE id = %s AND user_id = %s RETURNING id;",
                (collection_id, user_id),
            )
            return cur.fetchone() is not None


def add_document_to_collection(
    collection_id: str, document_id: str, user_id: str
) -> bool:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT 1 FROM public.collections c, public.documents d
                WHERE c.id = %s AND c.user_id = %s AND d.id = %s AND d.user_id = %s;
                """,
                (collection_id, user_id, document_id, user_id),
            )
            if not cur.fetchone():
                return False
            cur.execute(
                """
                INSERT INTO public.collection_documents (collection_id, document_id)
                VALUES (%s, %s)
                ON CONFLICT DO NOTHING;
                """,
                (collection_id, document_id),
            )
            return True


def remove_document_from_collection(
    collection_id: str, document_id: str, user_id: str
) -> bool:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                DELETE FROM public.collection_documents cd
                USING public.collections c
                WHERE cd.collection_id = c.id
                  AND cd.collection_id = %s
                  AND cd.document_id = %s
                  AND c.user_id = %s
                RETURNING cd.document_id;
                """,
                (collection_id, document_id, user_id),
            )
            return cur.fetchone() is not None


# 6. Persistent Annotations & Smart Highlights


def list_annotations(
    document_id: str, user_id: str, source: Optional[str] = None
) -> List[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            if source:
                cur.execute(
                    """
                    SELECT id, document_id, page_number, category, quote_text, comment, rects, source, created_at, updated_at
                    FROM public.document_annotations
                    WHERE document_id = %s AND user_id = %s AND source = %s
                    ORDER BY page_number ASC, created_at ASC;
                    """,
                    (document_id, user_id, source),
                )
            else:
                cur.execute(
                    """
                    SELECT id, document_id, page_number, category, quote_text, comment, rects, source, created_at, updated_at
                    FROM public.document_annotations
                    WHERE document_id = %s AND user_id = %s
                    ORDER BY page_number ASC, created_at ASC;
                    """,
                    (document_id, user_id),
                )
            rows = cur.fetchall()
            for r in rows:
                r["rects"] = _decode_json_field(r.get("rects"), [])
            return rows


def list_all_user_annotations(user_id: str) -> List[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT a.id, a.document_id, d.filename, a.page_number, a.category, a.quote_text, a.comment, a.source, a.created_at
                FROM public.document_annotations a
                JOIN public.documents d ON a.document_id = d.id
                WHERE a.user_id = %s
                ORDER BY a.created_at DESC;
                """,
                (user_id,),
            )
            return cur.fetchall()


def create_annotation(
    document_id: str,
    user_id: str,
    page_number: int,
    category: str,
    quote_text: str,
    comment: str = "",
    rects: Optional[List[Dict[str, float]]] = None,
    source: str = "user",
) -> Dict[str, Any]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO public.document_annotations (
                    document_id, user_id, page_number, category, quote_text, comment, rects, source
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id, document_id, page_number, category, quote_text, comment, rects, source, created_at, updated_at;
                """,
                (
                    document_id,
                    user_id,
                    page_number,
                    category,
                    quote_text,
                    comment,
                    json.dumps(rects or []),
                    source,
                ),
            )
            row = cur.fetchone()
            row["rects"] = _decode_json_field(row.get("rects"), [])
            return row


def replace_ai_smart_highlights(
    document_id: str,
    user_id: str,
    items: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                DELETE FROM public.document_annotations
                WHERE document_id = %s AND user_id = %s AND source = 'ai';
                """,
                (document_id, user_id),
            )
            inserted: List[Dict[str, Any]] = []
            for item in items:
                cur.execute(
                    """
                    INSERT INTO public.document_annotations (
                        document_id, user_id, page_number, category, quote_text, comment, rects, source
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, 'ai')
                    RETURNING id, document_id, page_number, category, quote_text, comment, rects, source, created_at, updated_at;
                    """,
                    (
                        document_id,
                        user_id,
                        item["page_number"],
                        item["category"],
                        item["quote_text"],
                        item.get("comment", ""),
                        json.dumps(item.get("rects") or []),
                    ),
                )
                row = cur.fetchone()
                row["rects"] = _decode_json_field(row.get("rects"), [])
                inserted.append(row)
            return inserted


def update_annotation(
    annotation_id: str,
    document_id: str,
    user_id: str,
    category: Optional[str] = None,
    comment: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public.document_annotations
                SET category = COALESCE(%s, category),
                    comment = COALESCE(%s, comment),
                    updated_at = NOW()
                WHERE id = %s AND document_id = %s AND user_id = %s
                RETURNING id, document_id, page_number, category, quote_text, comment, rects, source, created_at, updated_at;
                """,
                (category, comment, annotation_id, document_id, user_id),
            )
            row = cur.fetchone()
            if row:
                row["rects"] = _decode_json_field(row.get("rects"), [])
            return row


def delete_annotation(annotation_id: str, document_id: str, user_id: str) -> bool:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                DELETE FROM public.document_annotations
                WHERE id = %s AND document_id = %s AND user_id = %s
                RETURNING id;
                """,
                (annotation_id, document_id, user_id),
            )
            return cur.fetchone() is not None


# 7. Reading Progress Operations


def get_reading_progress(document_id: str, user_id: str) -> Dict[str, Any]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT user_id, document_id, last_page, visited_pages, bookmarked_pages, completed_sections, updated_at
                FROM public.reading_progress
                WHERE document_id = %s AND user_id = %s;
                """,
                (document_id, user_id),
            )
            row = cur.fetchone()
            if row:
                return row
            return {
                "document_id": document_id,
                "last_page": 1,
                "visited_pages": [],
                "bookmarked_pages": [],
                "completed_sections": [],
            }


def list_reading_progress_for_user(user_id: str) -> List[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT document_id, last_page, visited_pages, bookmarked_pages, completed_sections, updated_at
                FROM public.reading_progress
                WHERE user_id = %s;
                """,
                (user_id,),
            )
            return cur.fetchall()


def upsert_reading_progress(
    document_id: str,
    user_id: str,
    last_page: int,
    visited_pages: List[int],
    bookmarked_pages: List[int],
    completed_sections: List[str],
) -> Dict[str, Any]:
    clean_visited = sorted({int(p) for p in visited_pages if int(p) >= 1})
    clean_bookmarks = sorted({int(p) for p in bookmarked_pages if int(p) >= 1})
    clean_sections = list(dict.fromkeys(s for s in completed_sections if s))
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO public.reading_progress (
                    user_id, document_id, last_page, visited_pages, bookmarked_pages, completed_sections
                )
                VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT (user_id, document_id)
                DO UPDATE SET
                    last_page = EXCLUDED.last_page,
                    visited_pages = EXCLUDED.visited_pages,
                    bookmarked_pages = EXCLUDED.bookmarked_pages,
                    completed_sections = EXCLUDED.completed_sections,
                    updated_at = NOW()
                RETURNING document_id, last_page, visited_pages, bookmarked_pages, completed_sections, updated_at;
                """,
                (
                    user_id,
                    document_id,
                    max(1, int(last_page)),
                    clean_visited,
                    clean_bookmarks,
                    clean_sections,
                ),
            )
            return cur.fetchone()


# 8. Research Notes Operations


def list_research_notes(user_id: str) -> List[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT n.id, n.document_id, d.filename, n.collection_id, n.title, n.content, n.tags, n.created_at, n.updated_at
                FROM public.research_notes n
                LEFT JOIN public.documents d ON n.document_id = d.id
                WHERE n.user_id = %s
                ORDER BY n.updated_at DESC;
                """,
                (user_id,),
            )
            return cur.fetchall()


def create_research_note(
    user_id: str,
    title: str,
    content: str = "",
    document_id: Optional[str] = None,
    collection_id: Optional[str] = None,
    tags: Optional[List[str]] = None,
) -> Dict[str, Any]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO public.research_notes (user_id, document_id, collection_id, title, content, tags)
                VALUES (%s, %s, %s, %s, %s, %s)
                RETURNING id, document_id, collection_id, title, content, tags, created_at, updated_at;
                """,
                (
                    user_id,
                    document_id or None,
                    collection_id or None,
                    title.strip(),
                    content,
                    tags or [],
                ),
            )
            return cur.fetchone()


def update_research_note(
    note_id: str,
    user_id: str,
    title: Optional[str] = None,
    content: Optional[str] = None,
    tags: Optional[List[str]] = None,
) -> Optional[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public.research_notes
                SET title = COALESCE(%s, title),
                    content = COALESCE(%s, content),
                    tags = COALESCE(%s, tags),
                    updated_at = NOW()
                WHERE id = %s AND user_id = %s
                RETURNING id, document_id, collection_id, title, content, tags, created_at, updated_at;
                """,
                (
                    title.strip() if title is not None else None,
                    content,
                    tags,
                    note_id,
                    user_id,
                ),
            )
            return cur.fetchone()


def delete_research_note(note_id: str, user_id: str) -> bool:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM public.research_notes WHERE id = %s AND user_id = %s RETURNING id;",
                (note_id, user_id),
            )
            return cur.fetchone() is not None


# 9. Flashcards Operations


def list_flashcards(
    user_id: str, document_id: Optional[str] = None
) -> List[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            if document_id:
                cur.execute(
                    """
                    SELECT f.id, f.document_id, d.filename, f.front, f.back, f.category, f.page_number, f.created_at
                    FROM public.flashcards f
                    LEFT JOIN public.documents d ON f.document_id = d.id
                    WHERE f.user_id = %s AND f.document_id = %s
                    ORDER BY f.created_at DESC;
                    """,
                    (user_id, document_id),
                )
            else:
                cur.execute(
                    """
                    SELECT f.id, f.document_id, d.filename, f.front, f.back, f.category, f.page_number, f.created_at
                    FROM public.flashcards f
                    LEFT JOIN public.documents d ON f.document_id = d.id
                    WHERE f.user_id = %s
                    ORDER BY f.created_at DESC;
                    """,
                    (user_id,),
                )
            return cur.fetchall()


def insert_flashcards(
    user_id: str, document_id: str, cards: List[Dict[str, Any]]
) -> List[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            created: List[Dict[str, Any]] = []
            for card in cards:
                cur.execute(
                    """
                    INSERT INTO public.flashcards (user_id, document_id, front, back, category, page_number)
                    VALUES (%s, %s, %s, %s, %s, %s)
                    RETURNING id, document_id, front, back, category, page_number, created_at;
                    """,
                    (
                        user_id,
                        document_id,
                        card["front"],
                        card["back"],
                        card.get("category", "concept"),
                        card.get("page_number"),
                    ),
                )
                created.append(cur.fetchone())
            return created


def delete_flashcard(card_id: str, user_id: str) -> bool:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM public.flashcards WHERE id = %s AND user_id = %s RETURNING id;",
                (card_id, user_id),
            )
            return cur.fetchone() is not None


# 10. Literature Reviews Operations


def list_literature_reviews(user_id: str) -> List[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, title, topic, document_ids, content, citations, themes, gaps, contradictions, model, created_at, updated_at
                FROM public.literature_reviews
                WHERE user_id = %s
                ORDER BY updated_at DESC;
                """,
                (user_id,),
            )
            rows = cur.fetchall()
            for r in rows:
                r["document_ids"] = [str(d) for d in (r.get("document_ids") or [])]
                r["citations"] = _decode_json_field(r.get("citations"), [])
                r["themes"] = _decode_json_field(r.get("themes"), [])
                r["gaps"] = _decode_json_field(r.get("gaps"), [])
                r["contradictions"] = _decode_json_field(r.get("contradictions"), [])
            return rows


def get_literature_review(review_id: str, user_id: str) -> Optional[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, title, topic, document_ids, content, citations, themes, gaps, contradictions, model, created_at, updated_at
                FROM public.literature_reviews
                WHERE id = %s AND user_id = %s;
                """,
                (review_id, user_id),
            )
            r = cur.fetchone()
            if not r:
                return None
            r["document_ids"] = [str(d) for d in (r.get("document_ids") or [])]
            r["citations"] = _decode_json_field(r.get("citations"), [])
            r["themes"] = _decode_json_field(r.get("themes"), [])
            r["gaps"] = _decode_json_field(r.get("gaps"), [])
            r["contradictions"] = _decode_json_field(r.get("contradictions"), [])
            return r


def create_literature_review(
    user_id: str,
    title: str,
    topic: str,
    document_ids: List[str],
    content: str,
    citations: List[Dict[str, Any]],
    themes: List[Dict[str, Any]],
    gaps: List[str],
    contradictions: List[str],
    model: Optional[str] = None,
) -> Dict[str, Any]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO public.literature_reviews (
                    user_id, title, topic, document_ids, content, citations, themes, gaps, contradictions, model
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id, title, topic, document_ids, content, citations, themes, gaps, contradictions, model, created_at, updated_at;
                """,
                (
                    user_id,
                    title,
                    topic,
                    document_ids,
                    content,
                    json.dumps(citations),
                    json.dumps(themes),
                    json.dumps(gaps),
                    json.dumps(contradictions),
                    model,
                ),
            )
            r = cur.fetchone()
            r["document_ids"] = [str(d) for d in (r.get("document_ids") or [])]
            r["citations"] = _decode_json_field(r.get("citations"), [])
            r["themes"] = _decode_json_field(r.get("themes"), [])
            r["gaps"] = _decode_json_field(r.get("gaps"), [])
            r["contradictions"] = _decode_json_field(r.get("contradictions"), [])
            return r


def update_literature_review(
    review_id: str,
    user_id: str,
    content: str,
    title: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public.literature_reviews
                SET content = %s,
                    title = COALESCE(%s, title),
                    updated_at = NOW()
                WHERE id = %s AND user_id = %s
                RETURNING id, title, topic, document_ids, content, citations, themes, gaps, contradictions, model, created_at, updated_at;
                """,
                (content, title, review_id, user_id),
            )
            r = cur.fetchone()
            if not r:
                return None
            r["document_ids"] = [str(d) for d in (r.get("document_ids") or [])]
            r["citations"] = _decode_json_field(r.get("citations"), [])
            r["themes"] = _decode_json_field(r.get("themes"), [])
            r["gaps"] = _decode_json_field(r.get("gaps"), [])
            r["contradictions"] = _decode_json_field(r.get("contradictions"), [])
            return r


def delete_literature_review(review_id: str, user_id: str) -> bool:
    with DatabaseConnection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM public.literature_reviews WHERE id = %s AND user_id = %s RETURNING id;",
                (review_id, user_id),
            )
            return cur.fetchone() is not None
