"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import {
  AlertCircle,
  Bookmark,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Crop,
  Expand,
  FileText,
  Highlighter,
  Layers,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  RefreshCw,
  Search,
  Shrink,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  ApiError,
  createAnnotation,
  createResearchNote,
  deleteAnnotation,
  explainDocumentSelection,
  extractDocumentMethodology,
  fetchAnnotations,
  fetchDocumentPdfBytes,
  fetchDocumentReferences,
  fetchDocumentSections,
  fetchFormattedCitation,
  fetchPassageHighlights,
  fetchReadingProgress,
  generateSmartHighlights,
  saveReadingProgress,
} from "@/lib/api";
import type {
  AnnotationCategory,
  DocumentAnnotation,
  DocumentMeta,
  DocumentReference,
  DocumentSection,
  HighlightRect,
  PdfSelectionQuote,
  PdfViewerTarget,
  ReadingProgress,
  StructuredPaperSummary,
} from "@/types";
import type {
  PDFDocumentProxy,
  RenderTask,
} from "pdfjs-dist/types/src/display/api";
import type { TextLayer } from "pdfjs-dist";
import { ErrorBanner } from "@/components/ErrorBanner";

interface PdfViewerProps {
  target: PdfViewerTarget;
  onClose: () => void;
  onClearCitation?: () => void;
  onAskSelection?: (quote: PdfSelectionQuote) => void;
  onOpenLibraryDocument?: (documentId: string, filename: string) => void;
  onProgressUpdated?: (progress: ReadingProgress) => void;
  onNoteCreated?: () => void;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
}

interface SearchMatch {
  pageNumber: number;
}

const CATEGORY_LABELS: Record<AnnotationCategory, string> = {
  finding: "Finding",
  methodology: "Method",
  contribution: "Contribution",
  limitation: "Limitation",
  result: "Result",
  future_work: "Future Work",
  equation: "Equation",
  note: "Note",
  question: "Question",
};

const CATEGORY_OVERLAY_CLASS: Record<AnnotationCategory, string> = {
  finding: "bg-amber-300/35 border-b-2 border-amber-500/80",
  methodology: "bg-sky-300/30 border-b-2 border-sky-500/75",
  contribution: "bg-emerald-300/30 border-b-2 border-emerald-500/75",
  limitation: "bg-rose-300/30 border-b-2 border-rose-500/75",
  result: "bg-violet-300/30 border-b-2 border-violet-500/75",
  future_work: "bg-teal-300/30 border-b-2 border-teal-500/75",
  equation: "bg-orange-300/35 border-b-2 border-orange-500/80",
  note: "bg-yellow-300/40 border-b-2 border-yellow-500/80",
  question: "bg-zinc-400/30 border-b-2 border-zinc-600/80",
};

export function PdfViewer({
  target,
  onClose,
  onClearCitation,
  onAskSelection,
  onOpenLibraryDocument,
  onProgressUpdated,
  onNoteCreated,
  isFullscreen = false,
  onToggleFullscreen,
}: PdfViewerProps) {
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState<number>(0);

  const targetSyncKey = `${target.documentId}:${target.pageNumber ?? 1}:${target.citation?.source_number ?? ""}`;
  const [prevTargetSyncKey, setPrevTargetSyncKey] = useState(targetSyncKey);
  const [currentPage, setCurrentPage] = useState<number>(
    Math.max(1, target.pageNumber ?? 1)
  );
  const [pageInput, setPageInput] = useState<string>(
    String(Math.max(1, target.pageNumber ?? 1))
  );
  const [excerptExpanded, setExcerptExpanded] = useState<boolean>(false);

  if (targetSyncKey !== prevTargetSyncKey) {
    const nextPage = Math.max(1, target.pageNumber ?? 1);
    setPrevTargetSyncKey(targetSyncKey);
    setCurrentPage(nextPage);
    setPageInput(String(nextPage));
    setExcerptExpanded(false);
  }

  const [zoomMode, setZoomMode] = useState<"fit" | "manual">("fit");
  const [scale, setScale] = useState<number>(1.1);
  const [containerWidth, setContainerWidth] = useState<number>(600);

  const [docState, setDocState] = useState<{
    loadedDocId: string | null;
    error: string;
  }>({ loadedDocId: null, error: "" });
  const [reloadNonce, setReloadNonce] = useState<number>(0);
  const [renderedKey, setRenderedKey] = useState<string>("");

  // Citation highlights
  const [highlightState, setHighlightState] = useState<{
    key: string;
    matched: boolean;
    rects: HighlightRect[];
  } | null>(null);

  // Reading Progress & Sections
  const [sections, setSections] = useState<DocumentSection[]>([]);
  const [sectionsMenuOpen, setSectionsMenuOpen] = useState(false);
  const [progress, setProgress] = useState<ReadingProgress | null>(null);

  // Annotations & Smart Highlights
  const [annotations, setAnnotations] = useState<DocumentAnnotation[]>([]);
  const [showHighlightOverlays, setShowHighlightOverlays] = useState(true);
  const [loadingSmartHighlights, setLoadingSmartHighlights] = useState(false);

  // Reader Insights Drawer (inside PdfViewer)
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<"highlights" | "paper" | "explain">(
    "highlights"
  );
  const [annotationFilter, setAnnotationFilter] = useState<
    "all" | "user" | "ai"
  >("all");

  // Paper Summary, References & Citation Export
  const [summaryData, setSummaryData] =
    useState<StructuredPaperSummary | null>(null);
  const [summaryDocMeta, setSummaryDocMeta] = useState<DocumentMeta | null>(
    null
  );
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [references, setReferences] = useState<DocumentReference[]>([]);
  const [loadingRefs, setLoadingRefs] = useState(false);
  const [citationFmt, setCitationFmt] = useState<"bibtex" | "apa" | "ieee">(
    "bibtex"
  );
  const [formattedCitation, setFormattedCitation] = useState("");
  const [copiedCite, setCopiedCite] = useState(false);

  // Contextual Explain & Selection Tools
  const [selectionPopup, setSelectionPopup] = useState<{
    text: string;
    top: number;
    left: number;
  } | null>(null);
  const [highlightDraftOpen, setHighlightDraftOpen] = useState(false);
  const [highlightCategory, setHighlightCategory] =
    useState<AnnotationCategory>("note");
  const [highlightComment, setHighlightComment] = useState("");
  const [savingAnnotation, setSavingAnnotation] = useState(false);

  // Region Crop Selection (for Figures, Charts, Tables, Equations)
  const [regionMode, setRegionMode] = useState(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(
    null
  );
  const [dragRect, setDragRect] = useState<HighlightRect | null>(null);
  const [pendingRegionRect, setPendingRegionRect] =
    useState<HighlightRect | null>(null);

  // AI Explain result state
  const [explainLoading, setExplainLoading] = useState(false);
  const [explainResult, setExplainResult] = useState<{
    mode: string;
    pageNumber: number;
    quote: string;
    text: string;
  } | null>(null);
  const [readerError, setReaderError] = useState("");

  // In-document search
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([]);
  const [activeMatchIdx, setActiveMatchIdx] = useState<number>(0);
  const [searching, setSearching] = useState<boolean>(false);

  const pageWrapperRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const firstHighlightRef = useRef<HTMLDivElement>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const textLayerInstanceRef = useRef<TextLayer | null>(null);

  const clampedPage =
    numPages > 0 ? Math.max(1, Math.min(numPages, currentPage)) : currentPage;

  useEffect(() => {
    if (!isFullscreen || !onToggleFullscreen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onToggleFullscreen();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isFullscreen, onToggleFullscreen]);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width && width > 120) {
        setContainerWidth(width - 40);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Load PDF bytes + reading progress + sections + annotations when documentId changes
  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const [bytes, pdfjs, secs, prog, anns] = await Promise.all([
          fetchDocumentPdfBytes(target.documentId),
          import("pdfjs-dist"),
          fetchDocumentSections(target.documentId).catch(() => []),
          fetchReadingProgress(target.documentId).catch(() => null),
          fetchAnnotations(target.documentId).catch(() => []),
        ]);
        if (cancelled) return;
        pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

        const loadingTask = pdfjs.getDocument({ data: new Uint8Array(bytes) });
        const doc = await loadingTask.promise;
        if (cancelled) return;

        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setSections(secs);
        setProgress(prog);
        setAnnotations(anns);
        setSummaryData(null);
        setSummaryDocMeta(null);
        setReferences([]);
        setFormattedCitation("");
        setDocState({ loadedDocId: target.documentId, error: "" });
      } catch (err: unknown) {
        if (cancelled) return;
        const message =
          err instanceof ApiError && err.status === 404
            ? "Original PDF file is not available in storage (it may have been uploaded before persistent storage was enabled)."
            : err instanceof Error
            ? err.message
            : "Failed to load PDF document.";
        setPdfDoc(null);
        setNumPages(0);
        setDocState({ loadedDocId: target.documentId, error: message });
      }
    };

    load();

    return () => {
      cancelled = true;
    };
  }, [target.documentId, reloadNonce]);

  // Persist visited pages automatically when page changes
  useEffect(() => {
    if (!pdfDoc || !progress || docState.loadedDocId !== target.documentId) {
      return;
    }
    const alreadyVisited = progress.visited_pages.includes(clampedPage);
    if (alreadyVisited && progress.last_page === clampedPage) return;

    const nextVisited = alreadyVisited
      ? progress.visited_pages
      : [...progress.visited_pages, clampedPage].sort((a, b) => a - b);

    const timer = setTimeout(() => {
      saveReadingProgress(target.documentId, {
        last_page: clampedPage,
        visited_pages: nextVisited,
        bookmarked_pages: progress.bookmarked_pages,
        completed_sections: progress.completed_sections,
      })
        .then((saved) => {
          setProgress(saved);
          onProgressUpdated?.(saved);
        })
        .catch(() => {});
    }, 600);

    return () => clearTimeout(timer);
  }, [
    clampedPage,
    pdfDoc,
    progress,
    docState.loadedDocId,
    target.documentId,
    onProgressUpdated,
  ]);

  const activeCitationKey =
    target.citation &&
    target.citation.document_id === target.documentId &&
    target.citation.page_number === clampedPage
      ? `${target.documentId}:${clampedPage}:${target.citation.source_number}`
      : "";

  useEffect(() => {
    if (!activeCitationKey || !target.citation) return;
    let cancelled = false;
    const citation = target.citation;

    fetchPassageHighlights(
      target.documentId,
      citation.page_number,
      citation.content
    ).then((res) => {
      if (cancelled) return;
      setHighlightState({
        key: activeCitationKey,
        matched: Boolean(res.matched),
        rects: res.rects ?? [],
      });
    });

    return () => {
      cancelled = true;
    };
  }, [activeCitationKey, target.documentId, target.citation]);

  const highlightRects = useMemo(
    () =>
      highlightState && highlightState.key === activeCitationKey
        ? highlightState.rects
        : [],
    [highlightState, activeCitationKey]
  );
  const highlightMatched =
    highlightState && highlightState.key === activeCitationKey
      ? highlightState.matched
      : null;

  const applyTextSearchHighlights = useCallback((query: string) => {
    const container = textLayerRef.current;
    if (!container) return;
    const spans = container.querySelectorAll("span");
    const q = query.trim().toLowerCase();

    spans.forEach((span) => {
      if (!q) {
        span.style.backgroundColor = "";
        span.style.borderRadius = "";
        return;
      }
      const text = (span.textContent || "").toLowerCase();
      if (text.includes(q)) {
        span.style.backgroundColor = "rgba(245, 158, 11, 0.38)";
        span.style.borderRadius = "2px";
      } else {
        span.style.backgroundColor = "";
        span.style.borderRadius = "";
      }
    });
  }, []);

  const currentRenderKey = pdfDoc
    ? `${target.documentId}:${clampedPage}:${zoomMode}:${scale}:${Math.round(containerWidth)}`
    : "";

  useEffect(() => {
    if (!pdfDoc || clampedPage < 1 || clampedPage > pdfDoc.numPages) return;

    let cancelled = false;

    const renderPage = async () => {
      try {
        if (renderTaskRef.current) {
          renderTaskRef.current.cancel();
          renderTaskRef.current = null;
        }
        if (textLayerInstanceRef.current) {
          textLayerInstanceRef.current.cancel();
          textLayerInstanceRef.current = null;
        }

        const [page, pdfjs] = await Promise.all([
          pdfDoc.getPage(clampedPage),
          import("pdfjs-dist"),
        ]);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const effectiveScale =
          zoomMode === "fit"
            ? Math.max(0.5, Math.min(2.2, containerWidth / baseViewport.width))
            : scale;

        const viewport = page.getViewport({ scale: effectiveScale });
        const dpr = window.devicePixelRatio || 1;
        const canvas = canvasRef.current;
        const textLayerDiv = textLayerRef.current;
        if (!canvas || !textLayerDiv) return;

        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const task = page.render({
          canvas,
          canvasContext: ctx,
          viewport,
        });
        renderTaskRef.current = task;
        await task.promise;
        if (cancelled) return;

        textLayerDiv.innerHTML = "";
        textLayerDiv.style.width = `${Math.floor(viewport.width)}px`;
        textLayerDiv.style.height = `${Math.floor(viewport.height)}px`;

        const textContent = await page.getTextContent();
        if (cancelled) return;

        const textLayer = new pdfjs.TextLayer({
          textContentSource: textContent,
          container: textLayerDiv,
          viewport,
        });
        textLayerInstanceRef.current = textLayer;
        await textLayer.render();
        if (cancelled) return;

        if (searchQuery.trim()) {
          applyTextSearchHighlights(searchQuery);
        }

        setRenderedKey(currentRenderKey);

        if (firstHighlightRef.current) {
          firstHighlightRef.current.scrollIntoView({
            behavior: "smooth",
            block: "center",
          });
        }
      } catch (err: unknown) {
        const name = (err as { name?: string })?.name;
        if (name !== "RenderingCancelledException" && name !== "AbortException") {
          console.error("PDF page render error:", err);
        }
      }
    };

    renderPage();

    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
      textLayerInstanceRef.current?.cancel();
    };
  }, [
    pdfDoc,
    clampedPage,
    zoomMode,
    scale,
    containerWidth,
    currentRenderKey,
    searchQuery,
    applyTextSearchHighlights,
  ]);

  useEffect(() => {
    applyTextSearchHighlights(searchQuery);
  }, [searchQuery, applyTextSearchHighlights]);

  useEffect(() => {
    if (highlightRects.length > 0 && firstHighlightRef.current) {
      firstHighlightRef.current.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }
  }, [highlightRects]);

  const goToPage = (pageNum: number) => {
    if (numPages === 0) return;
    const clamped = Math.max(1, Math.min(numPages, pageNum));
    setSelectionPopup(null);
    setHighlightDraftOpen(false);
    setPendingRegionRect(null);
    setCurrentPage(clamped);
    setPageInput(String(clamped));
  };

  const toggleBookmark = async () => {
    const base = progress ?? {
      document_id: target.documentId,
      last_page: clampedPage,
      visited_pages: [clampedPage],
      bookmarked_pages: [],
      completed_sections: [],
    };
    const isBookmarked = base.bookmarked_pages.includes(clampedPage);
    const nextBookmarks = isBookmarked
      ? base.bookmarked_pages.filter((p) => p !== clampedPage)
      : [...base.bookmarked_pages, clampedPage].sort((a, b) => a - b);

    try {
      const saved = await saveReadingProgress(target.documentId, {
        last_page: clampedPage,
        visited_pages: base.visited_pages,
        bookmarked_pages: nextBookmarks,
        completed_sections: base.completed_sections,
      });
      setProgress(saved);
      onProgressUpdated?.(saved);
    } catch (err) {
      setReaderError(
        err instanceof Error ? err.message : "Failed to save bookmark."
      );
    }
  };

  const toggleSectionCompleted = async (sectionTitle: string) => {
    const base = progress ?? {
      document_id: target.documentId,
      last_page: clampedPage,
      visited_pages: [clampedPage],
      bookmarked_pages: [],
      completed_sections: [],
    };
    const completed = base.completed_sections.includes(sectionTitle);
    const nextSections = completed
      ? base.completed_sections.filter((s) => s !== sectionTitle)
      : [...base.completed_sections, sectionTitle];
    try {
      const saved = await saveReadingProgress(target.documentId, {
        last_page: clampedPage,
        visited_pages: base.visited_pages,
        bookmarked_pages: base.bookmarked_pages,
        completed_sections: nextSections,
      });
      setProgress(saved);
      onProgressUpdated?.(saved);
    } catch {
      // ignore
    }
  };

  const handleSmartHighlights = async (refresh = false) => {
    setLoadingSmartHighlights(true);
    setReaderError("");
    try {
      const res = await generateSmartHighlights(target.documentId, {
        refresh,
      });
      const userAnns = annotations.filter((a) => a.source === "user");
      setAnnotations([...userAnns, ...res.highlights]);
      setSummaryData(res.document.structured_summary ?? null);
      setSummaryDocMeta(res.document);
      setShowHighlightOverlays(true);
      setDrawerOpen(true);
      setDrawerTab("highlights");
    } catch (err) {
      setReaderError(
        err instanceof Error ? err.message : "Smart highlighting failed."
      );
    } finally {
      setLoadingSmartHighlights(false);
    }
  };

  const handleLoadPaperTab = async () => {
    setDrawerOpen(true);
    setDrawerTab("paper");

    if (!summaryData && !loadingSummary) {
      setLoadingSummary(true);
      extractDocumentMethodology(target.documentId)
        .then((res) => {
          setSummaryData(res.structured_summary);
          setSummaryDocMeta(res.document);
        })
        .catch(() => {})
        .finally(() => setLoadingSummary(false));
    }

    if (references.length === 0 && !loadingRefs) {
      setLoadingRefs(true);
      fetchDocumentReferences(target.documentId)
        .then(setReferences)
        .catch(() => {})
        .finally(() => setLoadingRefs(false));
    }

    if (!formattedCitation) {
      fetchFormattedCitation(target.documentId, citationFmt)
        .then(setFormattedCitation)
        .catch(() => {});
    }
  };

  const handleExplainAction = async (
    mode: "explain" | "equation" | "figure_table",
    options: { text?: string; cropRect?: HighlightRect }
  ) => {
    setDrawerOpen(true);
    setDrawerTab("explain");
    setExplainLoading(true);
    setReaderError("");
    setSelectionPopup(null);
    setPendingRegionRect(null);
    setRegionMode(false);
    window.getSelection()?.removeAllRanges();

    try {
      const res = await explainDocumentSelection(target.documentId, {
        mode,
        page_number: clampedPage,
        selected_text: options.text || "",
        crop_rect: options.cropRect,
      });
      setExplainResult({
        mode: res.mode,
        pageNumber: clampedPage,
        quote: res.citation.content,
        text: res.explanation,
      });
    } catch (err) {
      setReaderError(
        err instanceof Error ? err.message : "Failed to explain selection."
      );
    } finally {
      setExplainLoading(false);
    }
  };

  const handleSaveAnnotation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectionPopup) return;
    setSavingAnnotation(true);
    setReaderError("");
    try {
      const created = await createAnnotation(target.documentId, {
        page_number: clampedPage,
        category: highlightCategory,
        quote_text: selectionPopup.text,
        comment: highlightComment,
      });
      setAnnotations((prev) => [...prev, created]);
      setHighlightDraftOpen(false);
      setHighlightComment("");
      setSelectionPopup(null);
      setShowHighlightOverlays(true);
      window.getSelection()?.removeAllRanges();
    } catch (err) {
      setReaderError(
        err instanceof Error ? err.message : "Failed to save annotation."
      );
    } finally {
      setSavingAnnotation(false);
    }
  };

  const handleSelectionCheck = () => {
    if (regionMode || !textLayerRef.current || !pageWrapperRef.current) {
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionPopup(null);
      setHighlightDraftOpen(false);
      return;
    }

    const anchorInside = textLayerRef.current.contains(sel.anchorNode);
    const focusInside = textLayerRef.current.contains(sel.focusNode);
    if (!anchorInside && !focusInside) {
      setSelectionPopup(null);
      return;
    }

    const text = sel.toString().replace(/\s+/g, " ").trim();
    if (text.length < 2) {
      setSelectionPopup(null);
      return;
    }

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    const wrapperRect = pageWrapperRef.current.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelectionPopup(null);
      return;
    }

    const top = Math.max(8, rect.top - wrapperRect.top - 42);
    const left = Math.max(
      8,
      Math.min(wrapperRect.width - 310, rect.left - wrapperRect.left)
    );
    setSelectionPopup({ text, top, left });
  };

  // Region box drag handlers for Figures/Tables/Equations
  const handleRegionPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!regionMode || !pageWrapperRef.current) return;
    e.preventDefault();
    const bounds = pageWrapperRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - bounds.left) / bounds.width));
    const y = Math.max(0, Math.min(1, (e.clientY - bounds.top) / bounds.height));
    setPendingRegionRect(null);
    setDragStart({ x, y });
    setDragRect({ x0: x, y0: y, x1: x, y1: y });
  };

  const handleRegionPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!regionMode || !dragStart || !pageWrapperRef.current) return;
    const bounds = pageWrapperRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - bounds.left) / bounds.width));
    const y = Math.max(0, Math.min(1, (e.clientY - bounds.top) / bounds.height));
    setDragRect({
      x0: Math.min(dragStart.x, x),
      y0: Math.min(dragStart.y, y),
      x1: Math.max(dragStart.x, x),
      y1: Math.max(dragStart.y, y),
    });
  };

  const handleRegionPointerUp = () => {
    if (!regionMode || !dragStart) return;
    setDragStart(null);
    if (
      dragRect &&
      dragRect.x1 - dragRect.x0 > 0.03 &&
      dragRect.y1 - dragRect.y0 > 0.03
    ) {
      setPendingRegionRect(dragRect);
    }
    setDragRect(null);
  };

  const runDocumentSearch = async (query: string) => {
    const trimmed = query.trim().toLowerCase();
    if (!pdfDoc || !trimmed) {
      setSearchMatches([]);
      setActiveMatchIdx(0);
      return;
    }

    setSearching(true);
    try {
      const found: SearchMatch[] = [];
      for (let p = 1; p <= pdfDoc.numPages; p++) {
        const page = await pdfDoc.getPage(p);
        const content = await page.getTextContent();
        const pageText = content.items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" ")
          .toLowerCase();
        if (pageText.includes(trimmed)) {
          found.push({ pageNumber: p });
        }
      }
      setSearchMatches(found);
      setActiveMatchIdx(0);
      if (found.length > 0) {
        goToPage(found[0].pageNumber);
      }
    } finally {
      setSearching(false);
    }
  };

  const stepMatch = (delta: number) => {
    if (searchMatches.length === 0) return;
    const nextIdx =
      (activeMatchIdx + delta + searchMatches.length) % searchMatches.length;
    setActiveMatchIdx(nextIdx);
    goToPage(searchMatches[nextIdx].pageNumber);
  };

  const loadingDoc = docState.loadedDocId !== target.documentId;
  const docError = loadingDoc ? "" : docState.error;
  const renderingPage = Boolean(
    pdfDoc && !loadingDoc && renderedKey !== currentRenderKey
  );

  const activeCitationForPage =
    target.citation &&
    target.citation.document_id === target.documentId &&
    target.citation.page_number === clampedPage
      ? target.citation
      : null;

  const pageAnnotations = useMemo(
    () => annotations.filter((a) => a.page_number === clampedPage),
    [annotations, clampedPage]
  );

  const filteredDrawerAnnotations = useMemo(
    () =>
      annotations.filter((a) =>
        annotationFilter === "all" ? true : a.source === annotationFilter
      ),
    [annotations, annotationFilter]
  );

  const isCurrentPageBookmarked =
    progress?.bookmarked_pages.includes(clampedPage) ?? false;
  const progressPct =
    numPages > 0 && progress
      ? Math.min(100, Math.round((progress.visited_pages.length / numPages) * 100))
      : 0;

  const displayScalePercent =
    zoomMode === "fit" ? "Fit" : `${Math.round(scale * 100)}%`;

  return (
    <section className="flex flex-col h-full w-full bg-zinc-50 dark:bg-zinc-950 border-l border-zinc-200 dark:border-zinc-800 text-zinc-950 dark:text-zinc-50">
      {/* Top Toolbar */}
      <div className="h-14 px-3 border-b border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <FileText className="w-4 h-4 text-zinc-500 dark:text-zinc-400 shrink-0" />
          <span className="text-xs font-semibold truncate" title={target.filename}>
            {target.filename}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {numPages > 0 && (
            <div className="flex items-center gap-1 mr-1 border border-zinc-200 dark:border-zinc-800 rounded-md px-1 py-0.5 bg-zinc-50 dark:bg-zinc-900">
              <button
                type="button"
                disabled={clampedPage <= 1}
                onClick={() => goToPage(clampedPage - 1)}
                className="p-1 rounded text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-30 cursor-pointer"
                title="Previous page"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const parsed = parseInt(pageInput, 10);
                  if (!Number.isNaN(parsed)) goToPage(parsed);
                  else setPageInput(String(clampedPage));
                }}
                className="flex items-center gap-1 text-[11px] font-mono"
              >
                <input
                  type="text"
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  onBlur={() => {
                    const parsed = parseInt(pageInput, 10);
                    if (!Number.isNaN(parsed)) goToPage(parsed);
                    else setPageInput(String(clampedPage));
                  }}
                  aria-label="Page number"
                  className="w-8 text-center bg-transparent focus:outline-none focus:bg-white dark:focus:bg-zinc-950 rounded px-0.5"
                />
                <span className="text-zinc-400">/ {numPages}</span>
              </form>
              <button
                type="button"
                disabled={clampedPage >= numPages}
                onClick={() => goToPage(clampedPage + 1)}
                className="p-1 rounded text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-30 cursor-pointer"
                title="Next page"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {numPages > 0 && (
            <div className="hidden sm:flex items-center gap-0.5 border border-zinc-200 dark:border-zinc-800 rounded-md px-1 py-0.5 bg-zinc-50 dark:bg-zinc-900">
              <button
                type="button"
                onClick={() => {
                  setZoomMode("manual");
                  setScale((s) => Math.max(0.5, Number((s - 0.15).toFixed(2))));
                }}
                className="p-1 rounded text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 cursor-pointer"
                title="Zoom out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="px-1.5 text-[11px] font-mono text-zinc-700 dark:text-zinc-300 min-w-[38px] text-center">
                {displayScalePercent}
              </span>
              <button
                type="button"
                onClick={() => {
                  setZoomMode("manual");
                  setScale((s) => Math.min(2.5, Number((s + 0.15).toFixed(2))));
                }}
                className="p-1 rounded text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 cursor-pointer"
                title="Zoom in"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setZoomMode("fit")}
                className={`p-1 rounded cursor-pointer ${
                  zoomMode === "fit"
                    ? "bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950"
                    : "text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
                }`}
                title="Fit width"
              >
                <Maximize2 className="w-3 h-3" />
              </button>
            </div>
          )}

          {numPages > 0 && (
            <button
              type="button"
              onClick={() => setSearchOpen((v) => !v)}
              className={`p-1.5 rounded-md border transition-colors cursor-pointer ${
                searchOpen
                  ? "bg-zinc-950 text-white border-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100"
                  : "border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              }`}
              title="Search in document"
            >
              <Search className="w-3.5 h-3.5" />
            </button>
          )}

          {onToggleFullscreen && (
            <button
              type="button"
              onClick={onToggleFullscreen}
              className={`p-1.5 rounded-md border transition-colors cursor-pointer ${
                isFullscreen
                  ? "bg-zinc-950 text-white border-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100"
                  : "border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              }`}
              title={isFullscreen ? "Exit full screen (Esc)" : "Full screen"}
            >
              {isFullscreen ? (
                <Shrink className="w-3.5 h-3.5" />
              ) : (
                <Expand className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
            title="Close PDF viewer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Slim Reading Tools & Progress Bar */}
      {numPages > 0 && (
        <div className="border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/90 dark:bg-zinc-900/70 shrink-0">
          <div className="px-3 py-1.5 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5">
              {/* Sections Dropdown */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setSectionsMenuOpen((v) => !v)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-[11px] font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  <Layers className="w-3 h-3" />
                  <span>Sections</span>
                  <ChevronDown className="w-3 h-3 opacity-60" />
                </button>
                {sectionsMenuOpen && (
                  <div className="absolute left-0 top-full mt-1 w-64 max-h-72 overflow-y-auto rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-lg z-40 py-1">
                    {sections.length === 0 ? (
                      <p className="px-3 py-2 text-[11px] text-zinc-500">
                        No headings detected in this PDF.
                      </p>
                    ) : (
                      sections.map((sec, idx) => {
                        const done = progress?.completed_sections.includes(
                          sec.title
                        );
                        return (
                          <div
                            key={`${sec.title}-${idx}`}
                            className="flex items-center gap-1 px-2 py-1 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs"
                          >
                            <button
                              type="button"
                              onClick={() => toggleSectionCompleted(sec.title)}
                              title="Mark section read"
                              className={`p-0.5 rounded cursor-pointer ${
                                done
                                  ? "text-zinc-950 dark:text-zinc-100"
                                  : "text-zinc-300 dark:text-zinc-600 hover:text-zinc-600"
                              }`}
                            >
                              <Check className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                goToPage(sec.page_number);
                                setSectionsMenuOpen(false);
                              }}
                              className="flex-1 text-left truncate text-[11px] text-zinc-800 dark:text-zinc-200 cursor-pointer"
                            >
                              {sec.title}
                            </button>
                            <span className="text-[10px] font-mono text-zinc-400">
                              p.{sec.page_number}
                            </span>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              {/* Bookmark Page */}
              <button
                type="button"
                onClick={toggleBookmark}
                title={
                  isCurrentPageBookmarked
                    ? "Remove page bookmark"
                    : "Bookmark this page"
                }
                className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium cursor-pointer transition-colors ${
                  isCurrentPageBookmarked
                    ? "bg-zinc-950 text-white border-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100"
                    : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                }`}
              >
                <Bookmark className="w-3 h-3" />
                <span className="hidden sm:inline">
                  {isCurrentPageBookmarked ? "Saved" : "Bookmark"}
                </span>
              </button>

              {/* Figure/Table/Equation Region Selection */}
              <button
                type="button"
                onClick={() => {
                  setRegionMode((v) => !v);
                  setPendingRegionRect(null);
                  setSelectionPopup(null);
                }}
                title="Drag a box over a figure, table, or equation to explain it"
                className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium cursor-pointer transition-colors ${
                  regionMode
                    ? "bg-zinc-950 text-white border-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100"
                    : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                }`}
              >
                <Crop className="w-3 h-3" />
                <span className="hidden sm:inline">
                  {regionMode ? "Drag box..." : "Fig / Eq"}
                </span>
              </button>

              {/* AI Smart Highlights */}
              <button
                type="button"
                disabled={loadingSmartHighlights}
                onClick={() => handleSmartHighlights(false)}
                title="Identify key findings, methods, contributions, and limitations"
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-[11px] font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
              >
                {loadingSmartHighlights ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Sparkles className="w-3 h-3" />
                )}
                <span className="hidden sm:inline">Smart Highlights</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
                {progressPct}% read
              </span>
              <button
                type="button"
                onClick={() => {
                  if (!drawerOpen) handleLoadPaperTab();
                  else setDrawerOpen(false);
                }}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium cursor-pointer transition-colors ${
                  drawerOpen
                    ? "bg-zinc-950 text-white border-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100"
                    : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                }`}
              >
                <BookOpen className="w-3 h-3" />
                <span>Insights ({annotations.length})</span>
              </button>
            </div>
          </div>

          <div className="h-[2px] w-full bg-zinc-200 dark:bg-zinc-800">
            <div
              className="h-full bg-zinc-950 dark:bg-zinc-100 transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      )}

      {/* Search Bar */}
      {searchOpen && numPages > 0 && (
        <div className="px-3 py-2 border-b border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 flex items-center gap-2 shrink-0">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              runDocumentSearch(searchQuery);
            }}
            className="flex-1 flex items-center gap-1.5"
          >
            <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Find text across all pages (press Enter)..."
              className="flex-1 bg-transparent text-xs text-zinc-950 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none"
            />
            {searching ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-400" />
            ) : (
              searchMatches.length > 0 && (
                <span className="text-[11px] font-mono text-zinc-500">
                  {activeMatchIdx + 1}/{searchMatches.length} pp
                </span>
              )
            )}
          </form>
          {searchMatches.length > 0 && (
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => stepMatch(-1)}
                className="p-1 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => stepMatch(1)}
                className="p-1 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setSearchMatches([]);
              }}
              className="p-1 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Citation Banner */}
      {target.citation && target.citation.document_id === target.documentId && (
        <div className="px-3 py-2 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-100/80 dark:bg-zinc-900/80 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="px-1.5 py-0.5 rounded bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950 text-[10px] font-mono font-semibold shrink-0">
                [{target.citation.source_number}]
              </span>
              <span className="text-[11px] font-medium truncate">
                Cited Page {target.citation.page_number}
              </span>
              {activeCitationForPage && highlightMatched !== null && (
                <span className="text-[10px] px-1.5 py-0.5 rounded border border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 shrink-0">
                  {highlightMatched ? "Passage highlighted" : "Page-level match"}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {clampedPage !== target.citation.page_number && numPages > 0 && (
                <button
                  type="button"
                  onClick={() => goToPage(target.citation!.page_number)}
                  className="text-[10px] font-medium underline text-zinc-700 dark:text-zinc-300 cursor-pointer mr-1"
                >
                  Jump to p.{target.citation.page_number}
                </button>
              )}
              <button
                type="button"
                onClick={() => setExcerptExpanded((v) => !v)}
                className="text-[10px] px-1.5 py-0.5 rounded border border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-white dark:hover:bg-zinc-800 cursor-pointer"
              >
                {excerptExpanded ? "Hide excerpt" : "Excerpt"}
              </button>
              {onClearCitation && (
                <button
                  type="button"
                  onClick={onClearCitation}
                  className="p-0.5 text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          {excerptExpanded && (
            <p className="mt-2 p-2.5 rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-[11px] text-zinc-600 dark:text-zinc-300 leading-relaxed max-h-36 overflow-y-auto">
              &ldquo;{target.citation.content}&rdquo;
            </p>
          )}
        </div>
      )}

      {readerError && (
        <div className="px-3 py-2 border-b border-red-200 dark:border-red-900/60 shrink-0">
          <ErrorBanner
            compact
            message={readerError}
            onDismiss={() => setReaderError("")}
          />
        </div>
      )}

      {/* Main Viewer Body: PDF Canvas + Optional Internal Insights Drawer */}
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        <div
          ref={scrollContainerRef}
          className="flex-1 overflow-auto p-5 flex justify-center items-start bg-zinc-100 dark:bg-zinc-900/60 scrollbar-thin"
        >
          {loadingDoc ? (
            <div className="w-full max-w-lg py-16 flex flex-col items-center gap-3 text-zinc-500 dark:text-zinc-400">
              <Loader2 className="w-6 h-6 animate-spin" />
              <p className="text-xs font-medium">Loading original PDF...</p>
              <div className="w-full h-72 rounded-lg bg-zinc-200/70 dark:bg-zinc-800/70 animate-pulse mt-2" />
            </div>
          ) : docError ? (
            <div className="max-w-sm my-12 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-5 text-center space-y-3 shadow-xs">
              <AlertCircle className="w-6 h-6 mx-auto text-red-600 dark:text-red-400" />
              <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                Unable to render PDF
              </p>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                {docError}
              </p>
              <button
                type="button"
                onClick={() => {
                  setDocState({ loadedDocId: null, error: "" });
                  setReloadNonce((n) => n + 1);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-medium cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Retry
              </button>
            </div>
          ) : (
            <div
              ref={pageWrapperRef}
              onMouseUp={handleSelectionCheck}
              onKeyUp={handleSelectionCheck}
              className="relative bg-white shadow-md border border-zinc-200 dark:border-zinc-800"
            >
              <canvas ref={canvasRef} className="block" />
              <div ref={textLayerRef} className="papermind-pdf-text-layer" />

              {/* Persistent Annotation & Smart Highlight Overlays */}
              {showHighlightOverlays && pageAnnotations.length > 0 && (
                <div className="pointer-events-none absolute inset-0 z-15">
                  {pageAnnotations.map((ann) =>
                    (ann.rects ?? []).map((r, rIdx) => (
                      <div
                        key={`${ann.id}-${rIdx}`}
                        title={`${CATEGORY_LABELS[ann.category]}: ${ann.comment || ann.quote_text}`}
                        style={{
                          left: `${r.x0 * 100}%`,
                          top: `${r.y0 * 100}%`,
                          width: `${Math.max(0.5, (r.x1 - r.x0) * 100)}%`,
                          height: `${Math.max(0.8, (r.y1 - r.y0) * 100)}%`,
                        }}
                        className={`absolute rounded-[2px] ${
                          CATEGORY_OVERLAY_CLASS[ann.category] ||
                          CATEGORY_OVERLAY_CLASS.note
                        }`}
                      />
                    ))
                  )}
                </div>
              )}

              {/* Active Citation Highlights */}
              {activeCitationForPage && highlightRects.length > 0 && (
                <div className="pointer-events-none absolute inset-0 z-20">
                  {highlightRects.map((r, idx) => (
                    <div
                      key={idx}
                      ref={idx === 0 ? firstHighlightRef : undefined}
                      style={{
                        left: `${r.x0 * 100}%`,
                        top: `${r.y0 * 100}%`,
                        width: `${Math.max(0.5, (r.x1 - r.x0) * 100)}%`,
                        height: `${Math.max(0.8, (r.y1 - r.y0) * 100)}%`,
                      }}
                      className="absolute bg-amber-300/45 border-b-2 border-amber-500/80 rounded-[2px]"
                    />
                  ))}
                </div>
              )}

              {/* Region Selection Drag Overlay */}
              {regionMode && (
                <div
                  onPointerDown={handleRegionPointerDown}
                  onPointerMove={handleRegionPointerMove}
                  onPointerUp={handleRegionPointerUp}
                  className="absolute inset-0 z-25 cursor-crosshair bg-zinc-950/5"
                >
                  {(dragRect || pendingRegionRect) && (
                    <div
                      style={{
                        left: `${(dragRect || pendingRegionRect)!.x0 * 100}%`,
                        top: `${(dragRect || pendingRegionRect)!.y0 * 100}%`,
                        width: `${
                          ((dragRect || pendingRegionRect)!.x1 -
                            (dragRect || pendingRegionRect)!.x0) *
                          100
                        }%`,
                        height: `${
                          ((dragRect || pendingRegionRect)!.y1 -
                            (dragRect || pendingRegionRect)!.y0) *
                          100
                        }%`,
                      }}
                      className="absolute border-2 border-zinc-950 bg-zinc-950/10"
                    />
                  )}
                </div>
              )}

              {/* Pending Region Action Bar */}
              {pendingRegionRect && (
                <div
                  style={{
                    top: `${Math.max(2, pendingRegionRect.y0 * 100)}%`,
                    left: `${Math.min(60, pendingRegionRect.x0 * 100)}%`,
                  }}
                  className="absolute z-35 -translate-y-full mt-[-6px] flex items-center gap-1 rounded-lg bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950 p-1 shadow-lg border border-zinc-800 dark:border-zinc-300 text-[11px]"
                >
                  <button
                    type="button"
                    onClick={() =>
                      handleExplainAction("figure_table", {
                        cropRect: pendingRegionRect,
                      })
                    }
                    className="px-2 py-1 rounded hover:bg-zinc-800 dark:hover:bg-zinc-200 font-medium cursor-pointer"
                  >
                    Explain Fig/Table
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleExplainAction("equation", {
                        cropRect: pendingRegionRect,
                      })
                    }
                    className="px-2 py-1 rounded hover:bg-zinc-800 dark:hover:bg-zinc-200 font-medium cursor-pointer"
                  >
                    Equation
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingRegionRect(null)}
                    className="p-1 rounded hover:bg-zinc-800 dark:hover:bg-zinc-200 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}

              {/* Contextual Text Selection Action Bar */}
              {selectionPopup && !regionMode && (
                <div
                  style={{
                    top: `${selectionPopup.top}px`,
                    left: `${selectionPopup.left}px`,
                  }}
                  onMouseDown={(e) => e.preventDefault()}
                  className="absolute z-35 flex flex-col gap-1.5"
                >
                  <div className="flex items-center gap-1 rounded-lg bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950 p-1 shadow-lg border border-zinc-800 dark:border-zinc-300 text-[11px]">
                    {onAskSelection && (
                      <button
                        type="button"
                        onClick={() => {
                          onAskSelection({
                            documentId: target.documentId,
                            filename: target.filename,
                            pageNumber: clampedPage,
                            text: selectionPopup.text,
                          });
                          setSelectionPopup(null);
                          window.getSelection()?.removeAllRanges();
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded hover:bg-zinc-800 dark:hover:bg-zinc-200 font-medium cursor-pointer"
                      >
                        <MessageSquarePlus className="w-3 h-3" />
                        Ask chat
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        handleExplainAction("explain", {
                          text: selectionPopup.text,
                        })
                      }
                      className="px-2 py-1 rounded hover:bg-zinc-800 dark:hover:bg-zinc-200 font-medium cursor-pointer"
                    >
                      Explain
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleExplainAction("equation", {
                          text: selectionPopup.text,
                        })
                      }
                      className="px-2 py-1 rounded hover:bg-zinc-800 dark:hover:bg-zinc-200 font-medium cursor-pointer"
                    >
                      Equation
                    </button>
                    <button
                      type="button"
                      onClick={() => setHighlightDraftOpen((v) => !v)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded hover:bg-zinc-800 dark:hover:bg-zinc-200 font-medium cursor-pointer"
                    >
                      <Highlighter className="w-3 h-3" />
                      Highlight
                    </button>
                  </div>

                  {highlightDraftOpen && (
                    <form
                      onSubmit={handleSaveAnnotation}
                      onMouseDown={(e) => e.stopPropagation()}
                      className="w-72 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2.5 shadow-xl text-zinc-950 dark:text-zinc-100 space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                          Save Highlight
                        </span>
                        <select
                          value={highlightCategory}
                          onChange={(e) =>
                            setHighlightCategory(
                              e.target.value as AnnotationCategory
                            )
                          }
                          className="text-[11px] rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-1.5 py-0.5"
                        >
                          {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                            <option key={k} value={k}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <input
                        type="text"
                        value={highlightComment}
                        onChange={(e) => setHighlightComment(e.target.value)}
                        placeholder="Optional comment..."
                        className="w-full rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-2 py-1 text-xs focus:outline-none"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setHighlightDraftOpen(false)}
                          className="px-2 py-1 rounded text-[11px] text-zinc-500 cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={savingAnnotation}
                          className="px-2.5 py-1 rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[11px] font-medium cursor-pointer"
                        >
                          {savingAnnotation ? "Saving..." : "Save"}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              {renderingPage && (
                <div className="absolute top-2 right-2 z-30 px-2 py-1 rounded bg-zinc-950/80 text-white text-[10px] flex items-center gap-1.5">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Rendering
                </div>
              )}
            </div>
          )}
        </div>

        {/* Internal Reader Insights Drawer (Highlights, Summary/References, AI Explain) */}
        {drawerOpen && (
          <div className="h-64 border-t border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 flex flex-col shrink-0">
            <div className="px-3 py-1.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2 bg-zinc-50 dark:bg-zinc-900">
              <div className="flex items-center gap-1">
                {(
                  [
                    ["highlights", `Highlights (${annotations.length})`],
                    ["paper", "Summary & Refs"],
                    ["explain", "AI Explain"],
                  ] as const
                ).map(([tabId, label]) => (
                  <button
                    key={tabId}
                    type="button"
                    onClick={() => {
                      if (tabId === "paper") handleLoadPaperTab();
                      else setDrawerTab(tabId);
                    }}
                    className={`px-2 py-1 rounded text-[11px] font-medium cursor-pointer transition-colors ${
                      drawerTab === tabId
                        ? "bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950"
                        : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                {drawerTab === "highlights" && (
                  <label className="flex items-center gap-1 text-[10px] text-zinc-500 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showHighlightOverlays}
                      onChange={(e) =>
                        setShowHighlightOverlays(e.target.checked)
                      }
                    />
                    Show on PDF
                  </label>
                )}
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  className="p-1 text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 text-xs space-y-2 scrollbar-thin">
              {drawerTab === "highlights" && (
                <>
                  <div className="flex items-center justify-between gap-2 pb-1">
                    <div className="flex items-center gap-1">
                      {(["all", "user", "ai"] as const).map((f) => (
                        <button
                          key={f}
                          type="button"
                          onClick={() => setAnnotationFilter(f)}
                          className={`px-2 py-0.5 rounded text-[10px] font-medium border cursor-pointer ${
                            annotationFilter === f
                              ? "border-zinc-950 dark:border-zinc-200 bg-zinc-100 dark:bg-zinc-800"
                              : "border-zinc-200 dark:border-zinc-800 text-zinc-500"
                          }`}
                        >
                          {f === "all"
                            ? "All"
                            : f === "user"
                            ? "My Notes"
                            : "AI Smart"}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      disabled={loadingSmartHighlights}
                      onClick={() => handleSmartHighlights(true)}
                      className="text-[10px] text-zinc-600 dark:text-zinc-400 hover:underline cursor-pointer"
                    >
                      {loadingSmartHighlights
                        ? "Analyzing..."
                        : "Refresh AI highlights"}
                    </button>
                  </div>

                  {filteredDrawerAnnotations.length === 0 ? (
                    <p className="text-center py-6 text-[11px] text-zinc-500">
                      Select text on the PDF to highlight &amp; comment, or click
                      Smart Highlights.
                    </p>
                  ) : (
                    filteredDrawerAnnotations.map((ann) => (
                      <div
                        key={ann.id}
                        className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2.5 space-y-1 bg-zinc-50/50 dark:bg-zinc-900/40"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span className="px-1.5 py-0.5 rounded bg-zinc-200 dark:bg-zinc-800 text-[10px] font-semibold">
                              {CATEGORY_LABELS[ann.category]}
                            </span>
                            <span className="text-[10px] font-mono text-zinc-500">
                              p.{ann.page_number}
                            </span>
                            {ann.source === "ai" && (
                              <span className="text-[10px] text-zinc-400">
                                · AI
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => goToPage(ann.page_number)}
                              className="text-[10px] font-medium underline cursor-pointer"
                            >
                              Jump
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await deleteAnnotation(
                                  target.documentId,
                                  ann.id
                                );
                                setAnnotations((prev) =>
                                  prev.filter((x) => x.id !== ann.id)
                                );
                              }}
                              className="p-0.5 text-zinc-400 hover:text-red-600 cursor-pointer"
                              title="Delete"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                        <p className="text-[11px] text-zinc-700 dark:text-zinc-300 italic line-clamp-2">
                          &ldquo;{ann.quote_text}&rdquo;
                        </p>
                        {ann.comment && (
                          <p className="text-[11px] text-zinc-900 dark:text-zinc-100">
                            {ann.comment}
                          </p>
                        )}
                      </div>
                    ))
                  )}
                </>
              )}

              {drawerTab === "paper" && (
                <div className="space-y-4">
                  {/* Citation Export */}
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                        Export Citation
                      </span>
                      <div className="flex items-center gap-1">
                        {(["bibtex", "apa", "ieee"] as const).map((fmt) => (
                          <button
                            key={fmt}
                            type="button"
                            onClick={async () => {
                              setCitationFmt(fmt);
                              const c = await fetchFormattedCitation(
                                target.documentId,
                                fmt
                              );
                              setFormattedCitation(c);
                            }}
                            className={`px-1.5 py-0.5 rounded text-[10px] uppercase font-medium cursor-pointer ${
                              citationFmt === fmt
                                ? "bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950"
                                : "text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                            }`}
                          >
                            {fmt}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(formattedCitation);
                            setCopiedCite(true);
                            setTimeout(() => setCopiedCite(false), 1500);
                          }}
                          className="ml-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-zinc-200 dark:border-zinc-700 text-[10px] cursor-pointer"
                        >
                          <Copy className="w-2.5 h-2.5" />
                          {copiedCite ? "Copied" : "Copy"}
                        </button>
                      </div>
                    </div>
                    <pre className="text-[10px] font-mono whitespace-pre-wrap text-zinc-700 dark:text-zinc-300 bg-zinc-50 dark:bg-zinc-900 p-2 rounded">
                      {formattedCitation || "Loading citation..."}
                    </pre>
                  </div>

                  {/* Extracted Methodology & Findings */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                        Extracted Methodology &amp; Findings
                      </span>
                      {summaryDocMeta?.publication_year && (
                        <span className="text-[10px] font-mono text-zinc-500">
                          {summaryDocMeta.publication_year}
                        </span>
                      )}
                    </div>
                    {loadingSummary ? (
                      <p className="text-[11px] text-zinc-500">
                        Extracting methodology &amp; metadata...
                      </p>
                    ) : summaryData ? (
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2.5 space-y-1.5 text-[11px]">
                        {summaryData.methodology && (
                          <p>
                            <strong>Methodology:</strong>{" "}
                            {summaryData.methodology}
                          </p>
                        )}
                        {summaryData.datasets && summaryData.datasets.length > 0 && (
                          <p>
                            <strong>Datasets:</strong>{" "}
                            {summaryData.datasets.join(", ")}
                          </p>
                        )}
                        {summaryData.algorithms &&
                          summaryData.algorithms.length > 0 && (
                            <p>
                              <strong>Algorithms:</strong>{" "}
                              {summaryData.algorithms.join(", ")}
                            </p>
                          )}
                        {summaryData.findings && summaryData.findings.length > 0 && (
                          <p>
                            <strong>Findings:</strong>{" "}
                            {summaryData.findings.join(" · ")}
                          </p>
                        )}
                        {summaryData.limitations &&
                          summaryData.limitations.length > 0 && (
                            <p>
                              <strong>Limitations:</strong>{" "}
                              {summaryData.limitations.join(" · ")}
                            </p>
                          )}
                      </div>
                    ) : null}
                  </div>

                  {/* Citation Explorer (References) */}
                  <div className="space-y-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      Citation Explorer ({references.length} references)
                    </span>
                    {loadingRefs ? (
                      <p className="text-[11px] text-zinc-500">
                        Scanning bibliography...
                      </p>
                    ) : references.length === 0 ? (
                      <p className="text-[11px] text-zinc-500">
                        No structured references detected.
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        {references.slice(0, 30).map((ref) => (
                          <div
                            key={ref.index}
                            className="rounded border border-zinc-200 dark:border-zinc-800 p-2 text-[11px] flex items-start justify-between gap-2"
                          >
                            <p className="text-zinc-700 dark:text-zinc-300 leading-snug">
                              {ref.raw}
                            </p>
                            {ref.matched_document && onOpenLibraryDocument && (
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenLibraryDocument(
                                    ref.matched_document!.id,
                                    ref.matched_document!.filename
                                  )
                                }
                                className="shrink-0 px-2 py-0.5 rounded bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950 text-[10px] font-medium cursor-pointer"
                              >
                                Open in library
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {drawerTab === "explain" && (
                <>
                  {explainLoading ? (
                    <div className="flex items-center gap-2 py-6 justify-center text-zinc-500">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Generating contextual explanation...</span>
                    </div>
                  ) : explainResult ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                          {explainResult.mode} · Page {explainResult.pageNumber}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            await createResearchNote({
                              title: `${target.filename} (p.${explainResult.pageNumber}) — ${explainResult.mode}`,
                              content: `> ${explainResult.quote}\n\n${explainResult.text}`,
                              document_id: target.documentId,
                              tags: [explainResult.mode],
                            });
                            onNoteCreated?.();
                          }}
                          className="px-2 py-0.5 rounded border border-zinc-300 dark:border-zinc-700 text-[10px] font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                        >
                          Save to Notebook
                        </button>
                      </div>
                      <div className="text-xs leading-relaxed text-zinc-800 dark:text-zinc-200 space-y-1.5 [&_ul]:list-disc [&_ul]:pl-4 [&_code]:font-mono">
                        <ReactMarkdown>{explainResult.text}</ReactMarkdown>
                      </div>
                    </div>
                  ) : (
                    <p className="text-center py-6 text-[11px] text-zinc-500">
                      Highlight text and choose Explain / Equation, or use Fig/Eq
                      box selection to analyze charts and formulas.
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
