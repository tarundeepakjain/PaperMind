import { getToken, supabase } from "@/lib/supabaseClient";
import type {
  AnnotationCategory,
  ChatMeta,
  Citation,
  Collection,
  DocumentAnnotation,
  DocumentMeta,
  DocumentReference,
  DocumentSection,
  Flashcard,
  HighlightRect,
  LLMModel,
  LiteratureReview,
  Message,
  ReadingProgress,
  ResearchAnalysisMode,
  ResearchAnalysisResult,
  ResearchNote,
  StructuredPaperSummary,
  TimelinePaper,
} from "@/types";

const rawAPI = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";
export const API_BASE_URL = rawAPI.endsWith("/") ? rawAPI.slice(0, -1) : rawAPI;

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function sanitizeErrorMessage(detail: string, status: number): string {
  const lower = detail.toLowerCase();
  if (
    status === 429 ||
    lower.includes("resource_exhausted") ||
    lower.includes("429 ") ||
    lower.includes("exceeded your current quota")
  ) {
    if (lower.includes("embedding")) {
      return "Gemini embedding rate limit or quota reached. Please wait a minute before uploading or searching again.";
    }
    if (!lower.includes("rate limit") && !lower.includes("quota reached")) {
      return "Gemini API rate limit or quota reached for the selected model. Please wait a moment or switch to another model.";
    }
  }
  return detail;
}

async function parseErrorDetail(res: Response): Promise<string> {
  try {
    const data = await res.json();
    if (typeof data?.detail === "string") {
      return sanitizeErrorMessage(data.detail, res.status);
    }
    if (typeof data?.message === "string") {
      return sanitizeErrorMessage(data.message, res.status);
    }
  } catch {
    // ignore JSON parse failure
  }
  return sanitizeErrorMessage(`Request failed (${res.status})`, res.status);
}

async function apiFetch(
  path: string,
  init: RequestInit = {},
  retryOnUnauthorized = true
): Promise<Response> {
  const token = await getToken();
  if (!token) throw new ApiError("Not authenticated. Please sign in again.", 401);

  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);

  const res = await fetch(`${API_BASE_URL}${path}`, { ...init, headers });

  if (res.status === 401 && retryOnUnauthorized) {
    const { data } = await supabase.auth.refreshSession();
    const freshToken = data.session?.access_token;
    if (freshToken) {
      headers.set("Authorization", `Bearer ${freshToken}`);
      return fetch(`${API_BASE_URL}${path}`, { ...init, headers });
    }
  }

  return res;
}

async function downloadBlob(path: string, fallbackFilename: string): Promise<void> {
  const res = await apiFetch(path);
  if (!res.ok) {
    throw new ApiError(await parseErrorDetail(res), res.status);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fallbackFilename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

// ── Models ────────────────────────────────────────────────────────────────────

export async function fetchSupportedModels(): Promise<{
  default_model: string;
  models: LLMModel[];
}> {
  const res = await apiFetch("/api/models");
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

// ── Documents ─────────────────────────────────────────────────────────────────

export async function fetchDocuments(): Promise<DocumentMeta[]> {
  const res = await apiFetch("/api/documents");
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function uploadDocument(
  file: File,
  onProgress?: (percent: number, stage: "uploading" | "processing") => void
): Promise<{
  message: string;
  document: DocumentMeta;
  chunks_count: number;
  storage_uploaded: boolean;
}> {
  const token = await getToken();
  if (!token) throw new ApiError("Not authenticated. Please sign in again.", 401);

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE_URL}/api/documents/upload`);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const pct = Math.min(99, Math.round((event.loaded / event.total) * 100));
      onProgress?.(pct, "uploading");
    };

    xhr.upload.onload = () => {
      onProgress?.(100, "processing");
    };

    xhr.onload = () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(xhr.responseText || "{}");
      } catch {
        // ignore
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(
          body as {
            message: string;
            document: DocumentMeta;
            chunks_count: number;
            storage_uploaded: boolean;
          }
        );
      } else {
        const rawDetail =
          typeof body.detail === "string"
            ? body.detail
            : `Upload failed (${xhr.status})`;
        reject(new ApiError(sanitizeErrorMessage(rawDetail, xhr.status), xhr.status));
      }
    };

    xhr.onerror = () => {
      reject(new ApiError("Network error while uploading PDF.", 0));
    };

    const formData = new FormData();
    formData.append("file", file);
    xhr.send(formData);
  });
}

export async function deleteDocument(documentId: string): Promise<void> {
  const res = await apiFetch(`/api/documents/${documentId}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
}

export async function reindexDocument(documentId: string): Promise<{
  message: string;
  document: DocumentMeta;
  chunks_count?: number;
}> {
  const res = await apiFetch(`/api/documents/${documentId}/reindex`, {
    method: "POST",
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function fetchDocumentPdfBytes(
  documentId: string
): Promise<ArrayBuffer> {
  const res = await apiFetch(`/api/documents/${documentId}/content`);
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.arrayBuffer();
}

export async function fetchPassageHighlights(
  documentId: string,
  pageNumber: number,
  passage: string
): Promise<{ matched: boolean; page_number: number; rects: HighlightRect[] }> {
  const res = await apiFetch(`/api/documents/${documentId}/highlights`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ page_number: pageNumber, passage }),
  });
  if (!res.ok) {
    return { matched: false, page_number: pageNumber, rects: [] };
  }
  return res.json();
}

export async function fetchDocumentSections(
  documentId: string
): Promise<DocumentSection[]> {
  const res = await apiFetch(`/api/documents/${documentId}/sections`);
  if (!res.ok) return [];
  const data = await res.json();
  return data.sections ?? [];
}

export async function fetchReadingProgress(
  documentId: string
): Promise<ReadingProgress> {
  const res = await apiFetch(`/api/documents/${documentId}/progress`);
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function saveReadingProgress(
  documentId: string,
  progress: Omit<ReadingProgress, "document_id" | "updated_at">
): Promise<ReadingProgress> {
  const res = await apiFetch(`/api/documents/${documentId}/progress`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(progress),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function fetchAllReadingProgress(): Promise<ReadingProgress[]> {
  const res = await apiFetch("/api/research/progress");
  if (!res.ok) return [];
  return res.json();
}

export async function fetchAnnotations(
  documentId: string
): Promise<DocumentAnnotation[]> {
  const res = await apiFetch(`/api/documents/${documentId}/annotations`);
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function createAnnotation(
  documentId: string,
  payload: {
    page_number: number;
    category: AnnotationCategory;
    quote_text: string;
    comment?: string;
  }
): Promise<DocumentAnnotation> {
  const res = await apiFetch(`/api/documents/${documentId}/annotations`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function updateAnnotation(
  documentId: string,
  annotationId: string,
  payload: { category?: AnnotationCategory; comment?: string }
): Promise<DocumentAnnotation> {
  const res = await apiFetch(
    `/api/documents/${documentId}/annotations/${annotationId}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function deleteAnnotation(
  documentId: string,
  annotationId: string
): Promise<void> {
  const res = await apiFetch(
    `/api/documents/${documentId}/annotations/${annotationId}`,
    { method: "DELETE" }
  );
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
}

export async function generateSmartHighlights(
  documentId: string,
  options: { refresh?: boolean; model?: string | null } = {}
): Promise<{
  document: DocumentMeta;
  highlights: DocumentAnnotation[];
  cached: boolean;
}> {
  const res = await apiFetch(`/api/documents/${documentId}/smart-highlights`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      refresh: Boolean(options.refresh),
      ...(options.model ? { model: options.model } : {}),
    }),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function extractDocumentMethodology(
  documentId: string,
  options: { refresh?: boolean; model?: string | null } = {}
): Promise<{
  document: DocumentMeta;
  structured_summary: StructuredPaperSummary;
}> {
  const res = await apiFetch(`/api/documents/${documentId}/methodology`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      refresh: Boolean(options.refresh),
      ...(options.model ? { model: options.model } : {}),
    }),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function fetchDocumentReferences(
  documentId: string
): Promise<DocumentReference[]> {
  const res = await apiFetch(`/api/documents/${documentId}/references`);
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  const data = await res.json();
  return data.references ?? [];
}

export async function fetchFormattedCitation(
  documentId: string,
  format: "bibtex" | "apa" | "ieee"
): Promise<string> {
  const res = await apiFetch(
    `/api/documents/${documentId}/citation?format=${format}`
  );
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  const data = await res.json();
  return data.citation;
}

export async function explainDocumentSelection(
  documentId: string,
  payload: {
    mode: "explain" | "equation" | "figure_table";
    page_number: number;
    selected_text?: string;
    question?: string;
    crop_rect?: HighlightRect;
    model?: string | null;
  }
): Promise<{
  mode: string;
  explanation: string;
  citation: Citation;
  model: string;
}> {
  const res = await apiFetch(`/api/documents/${documentId}/explain`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

// ── Chats & Messages ──────────────────────────────────────────────────────────

export async function fetchChats(): Promise<ChatMeta[]> {
  const res = await apiFetch("/api/chats");
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function createChat(
  title: string,
  preferredModel?: string | null
): Promise<ChatMeta> {
  const res = await apiFetch("/api/chats", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title,
      ...(preferredModel ? { preferred_model: preferredModel } : {}),
    }),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function renameChat(
  chatId: string,
  title: string
): Promise<ChatMeta> {
  const res = await apiFetch(`/api/chats/${chatId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function updateChatModel(
  chatId: string,
  preferredModel: string
): Promise<ChatMeta> {
  const res = await apiFetch(`/api/chats/${chatId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ preferred_model: preferredModel }),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function deleteChat(chatId: string): Promise<void> {
  const res = await apiFetch(`/api/chats/${chatId}`, { method: "DELETE" });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
}

export async function fetchMessages(chatId: string): Promise<Message[]> {
  const res = await apiFetch(`/api/chats/${chatId}/messages`);
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function sendChatMessage(
  chatId: string,
  payload: {
    message: string;
    document_ids: string[] | null;
    model?: string | null;
  }
): Promise<{ user_message: Message; assistant_message: Message }> {
  const res = await apiFetch(`/api/chats/${chatId}/message`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

// ── Collections ───────────────────────────────────────────────────────────────

export async function fetchCollections(): Promise<Collection[]> {
  const res = await apiFetch("/api/research/collections");
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function createCollection(
  name: string,
  description = ""
): Promise<Collection> {
  const res = await apiFetch("/api/research/collections", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, description }),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function deleteCollection(collectionId: string): Promise<void> {
  const res = await apiFetch(`/api/research/collections/${collectionId}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
}

export async function addDocumentToCollection(
  collectionId: string,
  documentId: string
): Promise<void> {
  const res = await apiFetch(
    `/api/research/collections/${collectionId}/documents/${documentId}`,
    { method: "POST" }
  );
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
}

export async function removeDocumentFromCollection(
  collectionId: string,
  documentId: string
): Promise<void> {
  const res = await apiFetch(
    `/api/research/collections/${collectionId}/documents/${documentId}`,
    { method: "DELETE" }
  );
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
}

// ── Research Notes & Flashcards ───────────────────────────────────────────────

export async function fetchResearchNotes(): Promise<ResearchNote[]> {
  const res = await apiFetch("/api/research/notes");
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function createResearchNote(payload: {
  title: string;
  content: string;
  document_id?: string | null;
  collection_id?: string | null;
  tags?: string[];
}): Promise<ResearchNote> {
  const res = await apiFetch("/api/research/notes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function updateResearchNote(
  noteId: string,
  payload: { title?: string; content?: string; tags?: string[] }
): Promise<ResearchNote> {
  const res = await apiFetch(`/api/research/notes/${noteId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function deleteResearchNote(noteId: string): Promise<void> {
  const res = await apiFetch(`/api/research/notes/${noteId}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
}

export async function downloadNotebookExport(
  format: "markdown" | "pdf"
): Promise<void> {
  await downloadBlob(
    `/api/research/notes/export?format=${format}`,
    format === "pdf" ? "papermind-notebook.pdf" : "papermind-notebook.md"
  );
}

export async function fetchFlashcards(
  documentId?: string
): Promise<Flashcard[]> {
  const query = documentId ? `?document_id=${encodeURIComponent(documentId)}` : "";
  const res = await apiFetch(`/api/research/flashcards${query}`);
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function generateFlashcards(
  documentId: string,
  model?: string | null
): Promise<Flashcard[]> {
  const res = await apiFetch("/api/research/flashcards/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      document_id: documentId,
      ...(model ? { model } : {}),
    }),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function deleteFlashcard(cardId: string): Promise<void> {
  const res = await apiFetch(`/api/research/flashcards/${cardId}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
}

// ── Research Intelligence & Literature Reviews ────────────────────────────────

export async function runResearchAnalysis(payload: {
  mode: ResearchAnalysisMode;
  document_ids?: string[] | null;
  query_or_claim?: string;
  model?: string | null;
}): Promise<ResearchAnalysisResult> {
  const res = await apiFetch("/api/research/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function fetchResearchTimeline(
  documentIds?: string[]
): Promise<TimelinePaper[]> {
  const query =
    documentIds && documentIds.length > 0
      ? `?document_ids=${encodeURIComponent(documentIds.join(","))}`
      : "";
  const res = await apiFetch(`/api/research/timeline${query}`);
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function fetchLiteratureReviews(): Promise<LiteratureReview[]> {
  const res = await apiFetch("/api/research/reviews");
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function generateLiteratureReview(payload: {
  topic: string;
  document_ids?: string[] | null;
  model?: string | null;
}): Promise<LiteratureReview> {
  const res = await apiFetch("/api/research/reviews/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function refineLiteratureReview(
  reviewId: string,
  instruction: string,
  model?: string | null
): Promise<LiteratureReview> {
  const res = await apiFetch(`/api/research/reviews/${reviewId}/refine`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      instruction,
      ...(model ? { model } : {}),
    }),
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
  return res.json();
}

export async function deleteLiteratureReview(reviewId: string): Promise<void> {
  const res = await apiFetch(`/api/research/reviews/${reviewId}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new ApiError(await parseErrorDetail(res), res.status);
}

export async function downloadLiteratureReviewExport(
  reviewId: string,
  format: "markdown" | "pdf"
): Promise<void> {
  await downloadBlob(
    `/api/research/reviews/${reviewId}/export?format=${format}`,
    format === "pdf" ? "literature-review.pdf" : "literature-review.md"
  );
}
