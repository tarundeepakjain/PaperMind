"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { GripVertical } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import {
  ApiError,
  addDocumentToCollection,
  createChat,
  createCollection,
  deleteChat,
  deleteCollection,
  deleteDocument,
  fetchAllReadingProgress,
  fetchChats,
  fetchCollections,
  fetchDocuments,
  fetchMessages,
  fetchSupportedModels,
  reindexDocument,
  removeDocumentFromCollection,
  renameChat,
  sendChatMessage,
  updateChatModel,
  uploadDocument,
} from "@/lib/api";
import { Sidebar } from "@/components/Sidebar";
import { ChatWorkspace } from "@/components/ChatWorkspace";
import { PdfViewer } from "@/components/PdfViewer";
import { SettingsModal } from "@/components/SettingsModal";
import type {
  CenterWorkspaceMode,
  ChatMeta,
  Citation,
  Collection,
  DocumentMeta,
  LLMModel,
  Message,
  PdfSelectionQuote,
  PdfViewerTarget,
  ReadingProgress,
} from "@/types";

const MODEL_STORAGE_KEY = "papermind-chat-model-v2";
const VIEWER_WIDTH_STORAGE_KEY = "papermind-viewer-width-pct";
const DEFAULT_VIEWER_WIDTH_PCT = 48;

export default function DashboardPage() {
  const { user, signOut } = useAuth();

  // Workspace data
  const [documents, setDocuments] = useState<DocumentMeta[]>([]);
  const [docsLoaded, setDocsLoaded] = useState(false);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);

  const [chats, setChats] = useState<ChatMeta[]>([]);
  const [chatsLoaded, setChatsLoaded] = useState(false);
  const [currentChatId, setCurrentChatId] = useState<string | null>(null);

  const [messages, setMessages] = useState<Message[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [sendingMessage, setSendingMessage] = useState(false);
  const [inputText, setInputText] = useState("");
  const [chatError, setChatError] = useState("");

  // Models (centrally configured by backend)
  const [models, setModels] = useState<LLMModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [modelsError, setModelsError] = useState("");
  const [selectedModel, setSelectedModel] = useState<string>("");

  // Upload state (non-blocking)
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadStage, setUploadStage] = useState<
    "idle" | "uploading" | "processing"
  >("idle");
  const [uploadError, setUploadError] = useState("");
  const [uploadSuccess, setUploadSuccess] = useState("");

  // PDF viewer, citation, and text-selection quote state
  const [viewerTarget, setViewerTarget] = useState<PdfViewerTarget | null>(null);
  const [activeCitation, setActiveCitation] = useState<Citation | null>(null);
  const [quotedSelection, setQuotedSelection] =
    useState<PdfSelectionQuote | null>(null);

  // Collections, reading progress, and workspace center mode
  const [collections, setCollections] = useState<Collection[]>([]);
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(
    null
  );
  const [progressByDocId, setProgressByDocId] = useState<
    Record<string, ReadingProgress>
  >({});
  const [centerMode, setCenterMode] = useState<CenterWorkspaceMode>("chat");
  const [notebookRefreshSignal, setNotebookRefreshSignal] = useState(0);

  // Responsive, resizable split, fullscreen, & modal UI state
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobilePane, setMobilePane] = useState<"chat" | "paper">("chat");
  const [viewerWidthPct, setViewerWidthPct] = useState<number>(
    DEFAULT_VIEWER_WIDTH_PCT
  );
  const [canSplit, setCanSplit] = useState<boolean>(true);
  const [isResizing, setIsResizing] = useState(false);
  const [viewerFullscreen, setViewerFullscreen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const mainWorkspaceRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 640px)");
    const syncSplit = () => setCanSplit(mq.matches);
    const raf = requestAnimationFrame(() => {
      syncSplit();
      try {
        const raw = window.localStorage.getItem(VIEWER_WIDTH_STORAGE_KEY);
        if (raw) {
          const parsed = Number(raw);
          if (!Number.isNaN(parsed) && parsed >= 25 && parsed <= 75) {
            setViewerWidthPct(parsed);
          }
        }
      } catch {
        // ignore storage access issues
      }
    });
    mq.addEventListener("change", syncSplit);
    return () => {
      cancelAnimationFrame(raf);
      mq.removeEventListener("change", syncSplit);
    };
  }, []);

  const handleStartResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const container = mainWorkspaceRef.current;
    if (!container) return;

    setIsResizing(true);
    let latestPct = viewerWidthPct;

    const handleMove = (moveEvent: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((rect.right - moveEvent.clientX) / rect.width) * 100;
      latestPct = Math.max(28, Math.min(75, Math.round(pct * 10) / 10));
      setViewerWidthPct(latestPct);
    };

    const handleUp = () => {
      setIsResizing(false);
      try {
        window.localStorage.setItem(
          VIEWER_WIDTH_STORAGE_KEY,
          String(latestPct)
        );
      } catch {
        // ignore
      }
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
  };

  const loadModels = useCallback(async () => {
    setModelsLoading(true);
    setModelsError("");
    try {
      const data = await fetchSupportedModels();
      setModels(data.models);

      const saved =
        typeof window !== "undefined"
          ? window.localStorage.getItem(MODEL_STORAGE_KEY)
          : null;
      const savedIsSupported =
        saved && data.models.some((m) => m.id === saved);
      const initial = savedIsSupported ? saved : data.default_model;
      setSelectedModel(initial);
    } catch (err: unknown) {
      setModelsError(
        err instanceof Error ? err.message : "Failed to load models."
      );
    } finally {
      setModelsLoading(false);
    }
  }, []);

  const refreshDocuments = useCallback(async () => {
    try {
      const docs = await fetchDocuments();
      setDocuments(docs);
    } catch (err) {
      console.error("Failed to load documents:", err);
    } finally {
      setDocsLoaded(true);
    }
  }, []);

  const refreshChats = useCallback(async () => {
    try {
      const list = await fetchChats();
      setChats(list);
      setCurrentChatId((prev) => prev ?? list[0]?.id ?? null);
    } catch (err) {
      console.error("Failed to load chats:", err);
    } finally {
      setChatsLoaded(true);
    }
  }, []);

  const refreshCollectionsAndProgress = useCallback(async () => {
    try {
      const [cols, progList] = await Promise.all([
        fetchCollections().catch(() => []),
        fetchAllReadingProgress().catch(() => []),
      ]);
      setCollections(cols);
      const map: Record<string, ReadingProgress> = {};
      for (const p of progList) {
        map[p.document_id] = p;
      }
      setProgressByDocId(map);
    } catch {
      // ignore
    }
  }, []);

  // Initial load via async effect callbacks
  useEffect(() => {
    let active = true;
    (async () => {
      if (!active) return;
      await Promise.all([
        refreshDocuments(),
        refreshChats(),
        loadModels(),
        refreshCollectionsAndProgress(),
      ]);
    })();
    return () => {
      active = false;
    };
  }, [
    refreshDocuments,
    refreshChats,
    loadModels,
    refreshCollectionsAndProgress,
  ]);

  // Poll documents while any document is indexing asynchronously in the background
  const hasProcessingDocs = documents.some(
    (d) => d.processing_status === "processing" || d.processing_status === "uploading"
  );
  useEffect(() => {
    if (!hasProcessingDocs) return;
    const timer = window.setInterval(() => {
      refreshDocuments();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasProcessingDocs, refreshDocuments]);

  // Load messages when active conversation changes
  useEffect(() => {
    let active = true;

    if (!currentChatId) {
      return () => {
        active = false;
      };
    }

    (async () => {
      setChatLoading(true);
      setChatError("");
      try {
        const list = await fetchMessages(currentChatId);
        if (active) setMessages(list);
      } catch (err: unknown) {
        if (active) {
          setChatError(
            err instanceof Error
              ? err.message
              : "Failed to load conversation history."
          );
        }
      } finally {
        if (active) setChatLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [currentChatId]);

  const handleSelectChat = (chatId: string) => {
    setCurrentChatId(chatId);
    setMobileSidebarOpen(false);
    setChatError("");
    if (!chatId) {
      setMessages([]);
      return;
    }

    const targetChat = chats.find((c) => c.id === chatId);
    if (
      targetChat?.preferred_model &&
      models.some((m) => m.id === targetChat.preferred_model)
    ) {
      setSelectedModel(targetChat.preferred_model);
    }
  };

  const handleCreateChat = async () => {
    setChatError("");
    try {
      const title = `Research ${chats.length + 1}`;
      const newChat = await createChat(title, selectedModel || null);
      setChats((prev) => [newChat, ...prev]);
      setCurrentChatId(newChat.id);
      setMessages([]);
      setMobileSidebarOpen(false);
    } catch (err: unknown) {
      setChatError(
        err instanceof Error ? err.message : "Failed to create conversation."
      );
    }
  };

  const handleRenameChat = async (chatId: string, title: string) => {
    try {
      const updated = await renameChat(chatId, title);
      setChats((prev) =>
        prev.map((c) => (c.id === chatId ? { ...c, title: updated.title } : c))
      );
    } catch (err: unknown) {
      setChatError(
        err instanceof Error ? err.message : "Failed to rename conversation."
      );
    }
  };

  const handleDeleteChat = async (chatId: string) => {
    try {
      await deleteChat(chatId);
      setChats((prev) => {
        const remaining = prev.filter((c) => c.id !== chatId);
        if (currentChatId === chatId) {
          const nextId = remaining[0]?.id ?? null;
          setCurrentChatId(nextId);
          if (!nextId) setMessages([]);
        }
        return remaining;
      });
    } catch (err: unknown) {
      setChatError(
        err instanceof Error ? err.message : "Failed to delete conversation."
      );
    }
  };

  const handleSelectModel = async (modelId: string) => {
    setSelectedModel(modelId);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(MODEL_STORAGE_KEY, modelId);
    }
    if (currentChatId) {
      try {
        const updated = await updateChatModel(currentChatId, modelId);
        setChats((prev) =>
          prev.map((c) =>
            c.id === currentChatId
              ? { ...c, preferred_model: updated.preferred_model }
              : c
          )
        );
      } catch {
        // Non-fatal if chat preference sync fails
      }
    }
  };

  const handleUploadFile = async (file: File) => {
    setUploadError("");
    setUploadSuccess("");

    if (!file.name.toLowerCase().endsWith(".pdf")) {
      setUploadError("Only PDF files (.pdf) are supported.");
      return;
    }

    setUploading(true);
    setUploadProgress(5);
    setUploadStage("uploading");

    try {
      const res = await uploadDocument(file, (percent, stage) => {
        setUploadProgress(percent);
        setUploadStage(stage);
      });
      setUploadSuccess(
        res.document.processing_status === "processing"
          ? `Uploaded "${file.name}" — indexing ${res.chunks_count} chunks in the background.`
          : `Stored "${file.name}" (${res.chunks_count} chunks indexed).`
      );
      await refreshDocuments();
      setTimeout(() => setUploadSuccess(""), 5000);
    } catch (err: unknown) {
      setUploadError(
        err instanceof Error ? err.message : "Failed to upload PDF."
      );
    } finally {
      setUploading(false);
      setUploadProgress(0);
      setUploadStage("idle");
    }
  };

  const handleDeleteDocument = async (docId: string) => {
    try {
      await deleteDocument(docId);
      setDocuments((prev) => prev.filter((d) => d.id !== docId));
      setSelectedDocIds((prev) => prev.filter((id) => id !== docId));
      if (viewerTarget?.documentId === docId) {
        setViewerTarget(null);
      }
      if (activeCitation?.document_id === docId) {
        setActiveCitation(null);
      }
    } catch (err: unknown) {
      setUploadError(
        err instanceof Error ? err.message : "Failed to delete document."
      );
    }
  };

  const handleReindexDocument = async (docId: string) => {
    setUploadError("");
    try {
      await reindexDocument(docId);
      await refreshDocuments();
    } catch (err: unknown) {
      setUploadError(
        err instanceof Error ? err.message : "Failed to retry indexing."
      );
    }
  };

  const handleOpenDocument = (doc: DocumentMeta) => {
    setActiveCitation(null);
    setViewerTarget({
      documentId: doc.id,
      filename: doc.filename,
      pageNumber: 1,
      citation: null,
    });
    setMobilePane("paper");
    setMobileSidebarOpen(false);
  };

  const handleCitationClick = (citation: Citation) => {
    setActiveCitation(citation);
    setViewerTarget({
      documentId: citation.document_id,
      filename: citation.filename,
      pageNumber: citation.page_number,
      citation,
    });
    setMobilePane("paper");
  };

  const handleAskSelection = (quote: PdfSelectionQuote) => {
    setQuotedSelection(quote);
    setCenterMode("chat");
    setViewerFullscreen(false);
    setMobilePane("chat");
  };

  const handleCreateCollection = async (name: string) => {
    try {
      const created = await createCollection(name);
      setCollections((prev) => [created, ...prev]);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : "Failed to create collection."
      );
    }
  };

  const handleDeleteCollection = async (collectionId: string) => {
    try {
      await deleteCollection(collectionId);
      setCollections((prev) => prev.filter((c) => c.id !== collectionId));
      if (activeCollectionId === collectionId) setActiveCollectionId(null);
    } catch {
      // ignore
    }
  };

  const handleToggleDocCollection = async (
    collectionId: string,
    documentId: string,
    inCollection: boolean
  ) => {
    try {
      if (inCollection) {
        await removeDocumentFromCollection(collectionId, documentId);
      } else {
        await addDocumentToCollection(collectionId, documentId);
      }
      setCollections((prev) =>
        prev.map((c) => {
          if (c.id !== collectionId) return c;
          const nextIds = inCollection
            ? c.document_ids.filter((id) => id !== documentId)
            : [...c.document_ids, documentId];
          return { ...c, document_ids: nextIds };
        })
      );
    } catch {
      // ignore
    }
  };

  const handleToggleViewer = () => {
    if (viewerTarget) {
      setViewerTarget(null);
      setViewerFullscreen(false);
      setMobilePane("chat");
      return;
    }
    const preferredDoc =
      documents.find((d) => selectedDocIds.includes(d.id)) ?? documents[0];
    if (preferredDoc) {
      handleOpenDocument(preferredDoc);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!inputText.trim() && !quotedSelection) || !currentChatId || sendingMessage) {
      return;
    }

    const rawText = inputText.trim();
    const activeQuote = quotedSelection;
    const composedMessage = activeQuote
      ? `Regarding "${activeQuote.text}" (${activeQuote.filename}, page ${activeQuote.pageNumber}):\n\n${
          rawText || "Please explain this passage."
        }`
      : rawText;

    const scopedIds =
      selectedDocIds.length > 0
        ? selectedDocIds
        : activeQuote
        ? [activeQuote.documentId]
        : null;

    setInputText("");
    setQuotedSelection(null);
    setChatError("");
    setSendingMessage(true);

    const tempId = `temp-${Date.now()}`;
    const optimistic: Message = {
      id: tempId,
      sender: "user",
      content: composedMessage,
      citations: [],
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimistic]);

    try {
      const data = await sendChatMessage(currentChatId, {
        message: composedMessage,
        document_ids: scopedIds,
        model: selectedModel || null,
      });

      setMessages((prev) =>
        prev
          .filter((m) => m.id !== tempId)
          .concat([data.user_message, data.assistant_message])
      );
    } catch (err: unknown) {
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      setInputText(rawText);
      if (activeQuote) setQuotedSelection(activeQuote);
      if (err instanceof ApiError) {
        setChatError(err.message);
      } else {
        setChatError("Failed to generate a response. Please try again.");
      }
    } finally {
      setSendingMessage(false);
    }
  };

  const currentChat = chats.find((c) => c.id === currentChatId);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-white dark:bg-zinc-950 text-zinc-950 dark:text-zinc-50 font-sans">
      {/* Mobile Sidebar Backdrop */}
      {mobileSidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/50 lg:hidden"
          onClick={() => setMobileSidebarOpen(false)}
        />
      )}

      {/* Left Sidebar (Collapsible on desktop, slide-over drawer on mobile/tablet) */}
      <div
        className={`fixed inset-y-0 left-0 z-40 w-64 shrink-0 transition-transform duration-200 ${
          desktopSidebarOpen ? "lg:static lg:translate-x-0" : "lg:hidden"
        } ${mobileSidebarOpen ? "translate-x-0" : "-translate-x-full"}`}
      >
        <Sidebar
          chats={chats}
          chatsLoaded={chatsLoaded}
          currentChatId={currentChatId}
          onSelectChat={handleSelectChat}
          onCreateChat={handleCreateChat}
          onRenameChat={handleRenameChat}
          onDeleteChat={handleDeleteChat}
          documents={documents}
          docsLoaded={docsLoaded}
          selectedDocIds={selectedDocIds}
          activeViewerDocId={viewerTarget?.documentId ?? null}
          onToggleDocScope={(docId) =>
            setSelectedDocIds((prev) =>
              prev.includes(docId)
                ? prev.filter((id) => id !== docId)
                : [...prev, docId]
            )
          }
          onClearDocScope={() => setSelectedDocIds([])}
          onOpenDocument={handleOpenDocument}
          onDeleteDocument={handleDeleteDocument}
          onReindexDocument={handleReindexDocument}
          onUploadFile={handleUploadFile}
          collections={collections}
          activeCollectionId={activeCollectionId}
          onSelectCollection={setActiveCollectionId}
          onCreateCollection={handleCreateCollection}
          onDeleteCollection={handleDeleteCollection}
          onToggleDocCollection={handleToggleDocCollection}
          progressByDocId={progressByDocId}
          uploading={uploading}
          uploadProgress={uploadProgress}
          uploadStage={uploadStage}
          uploadError={uploadError}
          uploadSuccess={uploadSuccess}
          onDismissUploadNotice={() => {
            setUploadError("");
            setUploadSuccess("");
          }}
          userEmail={user?.email ?? ""}
          onOpenSettings={() => setSettingsOpen(true)}
          onSignOut={signOut}
          onCloseMobile={() => setMobileSidebarOpen(false)}
        />
      </div>

      {/* Main Workspace (Side-by-side resizable Chat + Document Viewer on >=640px, Tabbed on small screens) */}
      <main
        ref={mainWorkspaceRef}
        className={`flex-1 flex flex-col sm:flex-row min-w-0 h-full relative ${
          isResizing ? "select-none" : ""
        }`}
      >
        {/* Small-screen Chat/Paper switcher when a paper is open */}
        {viewerTarget && !viewerFullscreen && !canSplit && (
          <div className="px-3 py-2 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setMobilePane("chat")}
              className={`flex-1 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                mobilePane === "chat"
                  ? "bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950"
                  : "text-zinc-600 dark:text-zinc-400"
              }`}
            >
              Chat
            </button>
            <button
              type="button"
              onClick={() => setMobilePane("paper")}
              className={`flex-1 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                mobilePane === "paper"
                  ? "bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950"
                  : "text-zinc-600 dark:text-zinc-400"
              }`}
            >
              Paper
            </button>
          </div>
        )}

        <div
          className={`flex-1 min-w-0 h-full ${
            viewerTarget && !canSplit && mobilePane === "paper"
              ? "hidden"
              : "block"
          }`}
        >
          <ChatWorkspace
            currentChat={currentChat}
            messages={messages}
            chatLoading={chatLoading}
            sendingMessage={sendingMessage}
            chatError={chatError}
            onDismissChatError={() => setChatError("")}
            inputText={inputText}
            onInputChange={setInputText}
            onSendMessage={handleSendMessage}
            onCreateChat={handleCreateChat}
            documents={documents}
            selectedDocIds={selectedDocIds}
            onClearDocScope={() => setSelectedDocIds([])}
            models={models}
            modelsLoading={modelsLoading}
            modelsError={modelsError}
            onRetryModels={loadModels}
            selectedModel={selectedModel}
            onSelectModel={handleSelectModel}
            activeCitation={activeCitation}
            onCitationClick={handleCitationClick}
            quotedSelection={quotedSelection}
            onClearQuotedSelection={() => setQuotedSelection(null)}
            centerMode={centerMode}
            onSelectCenterMode={setCenterMode}
            onOpenDocument={handleOpenDocument}
            notebookRefreshSignal={notebookRefreshSignal}
            desktopSidebarOpen={desktopSidebarOpen}
            onToggleDesktopSidebar={() => setDesktopSidebarOpen((v) => !v)}
            isViewerOpen={Boolean(viewerTarget)}
            onToggleViewer={handleToggleViewer}
            onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
          />
        </div>

        {/* Draggable split-pane divider */}
        {viewerTarget && !viewerFullscreen && canSplit && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize chat and paper panes"
            onPointerDown={handleStartResize}
            onDoubleClick={() => {
              setViewerWidthPct(DEFAULT_VIEWER_WIDTH_PCT);
              try {
                window.localStorage.setItem(
                  VIEWER_WIDTH_STORAGE_KEY,
                  String(DEFAULT_VIEWER_WIDTH_PCT)
                );
              } catch {
                // ignore
              }
            }}
            title="Drag to resize (double-click to reset)"
            className={`flex items-center justify-center w-2 shrink-0 cursor-col-resize group transition-colors border-l border-zinc-200 dark:border-zinc-800 ${
              isResizing
                ? "bg-zinc-200 dark:bg-zinc-800"
                : "bg-zinc-50 dark:bg-zinc-950 hover:bg-zinc-200/70 dark:hover:bg-zinc-800/70"
            }`}
          >
            <GripVertical className="w-3 h-3 text-zinc-400 group-hover:text-zinc-700 dark:group-hover:text-zinc-200" />
          </div>
        )}

        {/* Document Viewer: resizable side-by-side split pane or Fullscreen */}
        {viewerTarget && (
          <div
            style={
              !viewerFullscreen && canSplit
                ? { width: `${viewerWidthPct}%` }
                : undefined
            }
            className={
              viewerFullscreen
                ? "fixed inset-0 z-50 w-screen h-screen bg-white dark:bg-zinc-950"
                : canSplit
                ? "min-w-[260px] h-full shrink-0 bg-white dark:bg-zinc-950"
                : `w-full h-full shrink-0 bg-white dark:bg-zinc-950 ${
                    mobilePane === "chat" ? "hidden" : "block"
                  }`
            }
          >
            <PdfViewer
              target={viewerTarget}
              isFullscreen={viewerFullscreen}
              onToggleFullscreen={() => setViewerFullscreen((v) => !v)}
              onAskSelection={handleAskSelection}
              onOpenLibraryDocument={(docId, filename) => {
                setActiveCitation(null);
                setViewerTarget({
                  documentId: docId,
                  filename,
                  pageNumber: 1,
                  citation: null,
                });
              }}
              onProgressUpdated={(prog) =>
                setProgressByDocId((prev) => ({
                  ...prev,
                  [prog.document_id]: prog,
                }))
              }
              onNoteCreated={() =>
                setNotebookRefreshSignal((n) => n + 1)
              }
              onClose={() => {
                setViewerTarget(null);
                setActiveCitation(null);
                setViewerFullscreen(false);
                setMobilePane("chat");
              }}
              onClearCitation={() => {
                setActiveCitation(null);
                setViewerTarget((prev) =>
                  prev ? { ...prev, citation: null } : null
                );
              }}
            />
          </div>
        )}
      </main>

      {/* Settings Dialog */}
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        userEmail={user?.email ?? ""}
        models={models}
        selectedModel={selectedModel}
        onSelectDefaultModel={handleSelectModel}
        documentCount={documents.length}
        onSignOut={signOut}
      />
    </div>
  );
}
