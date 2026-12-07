-- Enable the pgvector extension to support vector datasets
CREATE EXTENSION IF NOT EXISTS vector;

-- Enable uuid-ossp for uuid generation if not already present
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Documents Table: Stores PDF file metadata, persistent storage references, and paper intelligence
CREATE TABLE IF NOT EXISTS public.documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL, -- References auth.users (managed by Supabase)
    filename TEXT NOT NULL,
    storage_bucket TEXT NOT NULL DEFAULT 'papermind-documents',
    file_path TEXT NOT NULL, -- Storage bucket object path: {user_id}/{document_id}/{filename}
    file_size BIGINT NOT NULL,
    mime_type TEXT NOT NULL DEFAULT 'application/pdf',
    processing_status TEXT NOT NULL DEFAULT 'ready'
        CHECK (processing_status IN ('uploading', 'processing', 'ready', 'failed')),
    total_pages INTEGER,
    processing_error TEXT,
    title TEXT,
    authors TEXT[] NOT NULL DEFAULT '{}',
    publication_year INTEGER,
    venue TEXT,
    doi TEXT,
    abstract TEXT,
    sections JSONB NOT NULL DEFAULT '[]'::jsonb,
    structured_summary JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_documents_user_id ON public.documents(user_id);
CREATE INDEX IF NOT EXISTS idx_documents_user_created ON public.documents(user_id, created_at DESC);

-- 2. Document Chunks Table: Stores extracted text chunks and their embeddings
CREATE TABLE IF NOT EXISTS public.document_chunks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
    page_number INTEGER NOT NULL,
    chunk_index INTEGER NOT NULL,
    content TEXT NOT NULL,
    embedding VECTOR(384) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chunks_document_id ON public.document_chunks(document_id);
CREATE INDEX IF NOT EXISTS idx_chunks_embedding_hnsw
ON public.document_chunks
USING hnsw (embedding vector_cosine_ops);

-- 3. Chats Table: Stores conversation headers
CREATE TABLE IF NOT EXISTS public.chats (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    title TEXT NOT NULL,
    preferred_model TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chats_user_id ON public.chats(user_id);

-- 4. Messages Table: Stores user/assistant chat history
CREATE TABLE IF NOT EXISTS public.messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    chat_id UUID NOT NULL REFERENCES public.chats(id) ON DELETE CASCADE,
    sender TEXT NOT NULL CHECK (sender IN ('user', 'assistant')),
    content TEXT NOT NULL,
    citations JSONB DEFAULT '[]'::jsonb,
    model TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_messages_chat_id ON public.messages(chat_id);

-- 5. Research Collections
CREATE TABLE IF NOT EXISTS public.collections (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_collections_user_id ON public.collections(user_id);

CREATE TABLE IF NOT EXISTS public.collection_documents (
    collection_id UUID NOT NULL REFERENCES public.collections(id) ON DELETE CASCADE,
    document_id UUID NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (collection_id, document_id)
);
CREATE INDEX IF NOT EXISTS idx_collection_docs_doc_id ON public.collection_documents(document_id);

-- 6. Persistent Annotations & Smart Highlights
CREATE TABLE IF NOT EXISTS public.document_annotations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
    user_id UUID NOT NULL,
    page_number INTEGER NOT NULL,
    category TEXT NOT NULL DEFAULT 'note'
        CHECK (category IN (
            'finding', 'methodology', 'contribution', 'limitation',
            'result', 'future_work', 'equation', 'note', 'question'
        )),
    quote_text TEXT NOT NULL,
    comment TEXT NOT NULL DEFAULT '',
    rects JSONB NOT NULL DEFAULT '[]'::jsonb,
    source TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'ai')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_annotations_doc_user_page
    ON public.document_annotations(document_id, user_id, page_number);

-- 7. Reading Progress
CREATE TABLE IF NOT EXISTS public.reading_progress (
    user_id UUID NOT NULL,
    document_id UUID NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
    last_page INTEGER NOT NULL DEFAULT 1,
    visited_pages INTEGER[] NOT NULL DEFAULT '{}',
    bookmarked_pages INTEGER[] NOT NULL DEFAULT '{}',
    completed_sections TEXT[] NOT NULL DEFAULT '{}',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, document_id)
);

-- 8. Research Notebook
CREATE TABLE IF NOT EXISTS public.research_notes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    document_id UUID REFERENCES public.documents(id) ON DELETE SET NULL,
    collection_id UUID REFERENCES public.collections(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    tags TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_research_notes_user_updated
    ON public.research_notes(user_id, updated_at DESC);

-- 9. Flashcards
CREATE TABLE IF NOT EXISTS public.flashcards (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    document_id UUID REFERENCES public.documents(id) ON DELETE CASCADE,
    front TEXT NOT NULL,
    back TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'concept',
    page_number INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_flashcards_user_doc
    ON public.flashcards(user_id, document_id);

-- 10. Literature Reviews
CREATE TABLE IF NOT EXISTS public.literature_reviews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    title TEXT NOT NULL,
    topic TEXT NOT NULL,
    document_ids UUID[] NOT NULL DEFAULT '{}',
    content TEXT NOT NULL,
    citations JSONB NOT NULL DEFAULT '[]'::jsonb,
    themes JSONB NOT NULL DEFAULT '[]'::jsonb,
    gaps JSONB NOT NULL DEFAULT '[]'::jsonb,
    contradictions JSONB NOT NULL DEFAULT '[]'::jsonb,
    model TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_lit_reviews_user_updated
    ON public.literature_reviews(user_id, updated_at DESC);

-- 11. Match Chunks SQL Function
CREATE OR REPLACE FUNCTION match_chunks (
  query_embedding VECTOR(384),
  match_threshold FLOAT,
  match_count INT,
  filter_user_id UUID,
  filter_document_ids UUID[] DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  document_id UUID,
  page_number INT,
  chunk_index INT,
  content TEXT,
  similarity FLOAT
)
LANGUAGE plpgsql
AS $$
BEGIN
  RETURN QUERY
  SELECT
    dc.id,
    dc.document_id,
    dc.page_number,
    dc.chunk_index,
    dc.content,
    1 - (dc.embedding <=> query_embedding) AS similarity
  FROM
    public.document_chunks dc
  JOIN
    public.documents d ON dc.document_id = d.id
  WHERE
    d.user_id = filter_user_id
    AND (filter_document_ids IS NULL OR dc.document_id = ANY(filter_document_ids))
    AND (1 - (dc.embedding <=> query_embedding)) >= match_threshold
  ORDER BY
    dc.embedding <=> query_embedding
  LIMIT
    match_count;
END;
$$;
