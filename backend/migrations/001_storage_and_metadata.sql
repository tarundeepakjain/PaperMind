-- Migration 001: Persistent PDF Storage, Document Metadata, Model Tracking, and RLS Policies
-- Safe to run multiple times (idempotent).

-- 1. Extend public.documents with storage & processing metadata
ALTER TABLE public.documents
    ADD COLUMN IF NOT EXISTS storage_bucket TEXT NOT NULL DEFAULT 'papermind-documents',
    ADD COLUMN IF NOT EXISTS mime_type TEXT NOT NULL DEFAULT 'application/pdf',
    ADD COLUMN IF NOT EXISTS processing_status TEXT NOT NULL DEFAULT 'ready',
    ADD COLUMN IF NOT EXISTS total_pages INTEGER,
    ADD COLUMN IF NOT EXISTS processing_error TEXT,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'documents_processing_status_check'
    ) THEN
        ALTER TABLE public.documents
            ADD CONSTRAINT documents_processing_status_check
            CHECK (processing_status IN ('uploading', 'processing', 'ready', 'failed'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_documents_user_created
    ON public.documents(user_id, created_at DESC);

-- 2. Extend public.chats and public.messages for centralized model tracking
ALTER TABLE public.chats
    ADD COLUMN IF NOT EXISTS preferred_model TEXT;

ALTER TABLE public.messages
    ADD COLUMN IF NOT EXISTS model TEXT;

-- 3. Enable Row Level Security (RLS) on application tables
ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'documents' AND policyname = 'documents_owner_all') THEN
        CREATE POLICY documents_owner_all ON public.documents
            FOR ALL
            USING (auth.uid() = user_id)
            WITH CHECK (auth.uid() = user_id);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'document_chunks' AND policyname = 'document_chunks_owner_all') THEN
        CREATE POLICY document_chunks_owner_all ON public.document_chunks
            FOR ALL
            USING (
                EXISTS (
                    SELECT 1 FROM public.documents d
                    WHERE d.id = document_chunks.document_id AND d.user_id = auth.uid()
                )
            )
            WITH CHECK (
                EXISTS (
                    SELECT 1 FROM public.documents d
                    WHERE d.id = document_chunks.document_id AND d.user_id = auth.uid()
                )
            );
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'chats' AND policyname = 'chats_owner_all') THEN
        CREATE POLICY chats_owner_all ON public.chats
            FOR ALL
            USING (auth.uid() = user_id)
            WITH CHECK (auth.uid() = user_id);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'messages' AND policyname = 'messages_owner_all') THEN
        CREATE POLICY messages_owner_all ON public.messages
            FOR ALL
            USING (
                EXISTS (
                    SELECT 1 FROM public.chats c
                    WHERE c.id = messages.chat_id AND c.user_id = auth.uid()
                )
            )
            WITH CHECK (
                EXISTS (
                    SELECT 1 FROM public.chats c
                    WHERE c.id = messages.chat_id AND c.user_id = auth.uid()
                )
            );
    END IF;
END $$;

-- 4. Create private Supabase Storage bucket 'papermind-documents'
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'papermind-documents',
    'papermind-documents',
    FALSE,
    52428800, -- 50 MB
    ARRAY['application/pdf']
)
ON CONFLICT (id) DO UPDATE SET
    public = FALSE,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- 5. Storage RLS policies: users may only access objects inside their own '{user_id}/...' folder
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'papermind_documents_select_own'
    ) THEN
        CREATE POLICY papermind_documents_select_own ON storage.objects
            FOR SELECT TO authenticated
            USING (
                bucket_id = 'papermind-documents'
                AND (storage.foldername(name))[1] = auth.uid()::text
            );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'papermind_documents_insert_own'
    ) THEN
        CREATE POLICY papermind_documents_insert_own ON storage.objects
            FOR INSERT TO authenticated
            WITH CHECK (
                bucket_id = 'papermind-documents'
                AND (storage.foldername(name))[1] = auth.uid()::text
            );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'papermind_documents_update_own'
    ) THEN
        CREATE POLICY papermind_documents_update_own ON storage.objects
            FOR UPDATE TO authenticated
            USING (
                bucket_id = 'papermind-documents'
                AND (storage.foldername(name))[1] = auth.uid()::text
            )
            WITH CHECK (
                bucket_id = 'papermind-documents'
                AND (storage.foldername(name))[1] = auth.uid()::text
            );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'papermind_documents_delete_own'
    ) THEN
        CREATE POLICY papermind_documents_delete_own ON storage.objects
            FOR DELETE TO authenticated
            USING (
                bucket_id = 'papermind-documents'
                AND (storage.foldername(name))[1] = auth.uid()::text
            );
    END IF;
END $$;
