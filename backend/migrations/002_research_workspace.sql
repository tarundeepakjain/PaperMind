-- Migration 002: Advanced Research Workspace Entities
-- Safe to run multiple times (idempotent).

-- 1. Extend public.documents with bibliographic metadata, sections, and structured research intelligence
ALTER TABLE public.documents
    ADD COLUMN IF NOT EXISTS title TEXT,
    ADD COLUMN IF NOT EXISTS authors TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS publication_year INTEGER,
    ADD COLUMN IF NOT EXISTS venue TEXT,
    ADD COLUMN IF NOT EXISTS doi TEXT,
    ADD COLUMN IF NOT EXISTS abstract TEXT,
    ADD COLUMN IF NOT EXISTS sections JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS structured_summary JSONB;

-- 2. Research Collections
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

-- 3. Persistent Annotations & Smart Highlights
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

-- 4. Reading Progress (last page, visited pages, bookmarks, completed sections)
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

-- 5. Research Notebook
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

-- 6. Flashcards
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

-- 7. Literature Reviews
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

-- 8. Row Level Security Policies
ALTER TABLE public.collections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.collection_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_annotations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reading_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.research_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.flashcards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.literature_reviews ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'collections' AND policyname = 'collections_owner_all') THEN
        CREATE POLICY collections_owner_all ON public.collections
            FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'collection_documents' AND policyname = 'collection_documents_owner_all') THEN
        CREATE POLICY collection_documents_owner_all ON public.collection_documents
            FOR ALL
            USING (
                EXISTS (SELECT 1 FROM public.collections c WHERE c.id = collection_documents.collection_id AND c.user_id = auth.uid())
            )
            WITH CHECK (
                EXISTS (SELECT 1 FROM public.collections c WHERE c.id = collection_documents.collection_id AND c.user_id = auth.uid())
            );
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'document_annotations' AND policyname = 'document_annotations_owner_all') THEN
        CREATE POLICY document_annotations_owner_all ON public.document_annotations
            FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'reading_progress' AND policyname = 'reading_progress_owner_all') THEN
        CREATE POLICY reading_progress_owner_all ON public.reading_progress
            FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'research_notes' AND policyname = 'research_notes_owner_all') THEN
        CREATE POLICY research_notes_owner_all ON public.research_notes
            FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'flashcards' AND policyname = 'flashcards_owner_all') THEN
        CREATE POLICY flashcards_owner_all ON public.flashcards
            FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'literature_reviews' AND policyname = 'literature_reviews_owner_all') THEN
        CREATE POLICY literature_reviews_owner_all ON public.literature_reviews
            FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
    END IF;
END $$;
