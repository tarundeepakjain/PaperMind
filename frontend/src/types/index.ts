export type ProcessingStatus = "uploading" | "processing" | "ready" | "failed";

export interface DocumentSection {
  title: string;
  canonical_type: string;
  page_number: number;
  level: number;
}

export interface StructuredPaperSummary {
  objectives?: string[];
  methodology?: string;
  datasets?: string[];
  algorithms?: string[];
  evaluation_metrics?: string[];
  findings?: string[];
  limitations?: string[];
  future_work?: string[];
}

export interface DocumentMeta {
  id: string;
  filename: string;
  storage_bucket?: string;
  file_path: string;
  file_size: number;
  mime_type?: string;
  processing_status?: ProcessingStatus;
  total_pages?: number | null;
  processing_error?: string | null;
  title?: string | null;
  authors?: string[];
  publication_year?: number | null;
  venue?: string | null;
  doi?: string | null;
  abstract?: string | null;
  sections?: DocumentSection[];
  structured_summary?: StructuredPaperSummary | null;
  created_at: string;
  updated_at?: string;
}

export interface ChatMeta {
  id: string;
  title: string;
  preferred_model?: string | null;
  created_at: string;
}

export interface Citation {
  source_number: number;
  document_id: string;
  filename: string;
  page_number: number;
  content: string;
}

export interface Message {
  id: string;
  sender: "user" | "assistant";
  content: string;
  citations?: Citation[];
  model?: string | null;
  created_at: string;
}

export interface LLMModel {
  id: string;
  name: string;
  is_default: boolean;
}

export interface HighlightRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface PdfViewerTarget {
  documentId: string;
  filename: string;
  pageNumber?: number;
  citation?: Citation | null;
}

export interface PdfSelectionQuote {
  documentId: string;
  filename: string;
  pageNumber: number;
  text: string;
}

export type AnnotationCategory =
  | "finding"
  | "methodology"
  | "contribution"
  | "limitation"
  | "result"
  | "future_work"
  | "equation"
  | "note"
  | "question";

export interface DocumentAnnotation {
  id: string;
  document_id: string;
  filename?: string;
  page_number: number;
  category: AnnotationCategory;
  quote_text: string;
  comment: string;
  rects?: HighlightRect[];
  source: "user" | "ai";
  created_at: string;
  updated_at?: string;
}

export interface ReadingProgress {
  document_id: string;
  last_page: number;
  visited_pages: number[];
  bookmarked_pages: number[];
  completed_sections: string[];
  updated_at?: string;
}

export interface DocumentReference {
  index: number;
  raw: string;
  title_guess: string;
  year: number | null;
  page_number: number;
  matched_document: {
    id: string;
    filename: string;
    title?: string | null;
  } | null;
}

export interface Collection {
  id: string;
  name: string;
  description: string;
  document_ids: string[];
  created_at: string;
}

export interface ResearchNote {
  id: string;
  document_id: string | null;
  filename?: string | null;
  collection_id: string | null;
  title: string;
  content: string;
  tags: string[];
  created_at: string;
  updated_at: string;
}

export interface Flashcard {
  id: string;
  document_id: string | null;
  filename?: string | null;
  front: string;
  back: string;
  category: string;
  page_number: number | null;
  created_at: string;
}

export type ResearchAnalysisMode =
  | "compare"
  | "gaps"
  | "verify_claim"
  | "contradictions"
  | "related_work";

export interface ResearchAnalysisResult {
  mode: ResearchAnalysisMode;
  model: string;
  content: string;
  citations: Citation[];
  papers: {
    id: string;
    filename: string;
    title?: string | null;
    publication_year?: number | null;
  }[];
}

export interface TimelinePaper {
  id: string;
  filename: string;
  title: string;
  authors: string[];
  publication_year: number | null;
  venue: string | null;
  structured_summary: StructuredPaperSummary | null;
  created_at: string;
}

export interface LiteratureReview {
  id: string;
  title: string;
  topic: string;
  document_ids: string[];
  content: string;
  citations: Citation[];
  themes: {
    name: string;
    paper_filenames: string[];
    summary: string;
  }[];
  gaps: string[];
  contradictions: string[];
  model?: string | null;
  created_at: string;
  updated_at: string;
}

export type CenterWorkspaceMode = "chat" | "analyze" | "lit_review" | "notebook";

export type ThemePreference = "light" | "dark" | "system";
