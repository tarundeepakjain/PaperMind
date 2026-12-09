"use client";

import React, { useRef, useState } from "react";
import {
  BookOpen,
  Check,
  CheckCircle2,
  CheckSquare,
  ExternalLink,
  FileText,
  FileUp,
  FolderPlus,
  Loader2,
  LogOut,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Settings,
  Square,
  Trash2,
  UploadCloud,
  User,
  X,
} from "lucide-react";
import { ThemeToggle } from "@/components/ThemeToggle";
import { ErrorBanner } from "@/components/ErrorBanner";
import type {
  ChatMeta,
  Collection,
  DocumentMeta,
  ReadingProgress,
} from "@/types";

interface SidebarProps {
  chats: ChatMeta[];
  chatsLoaded: boolean;
  currentChatId: string | null;
  onSelectChat: (chatId: string) => void;
  onCreateChat: () => void;
  onRenameChat: (chatId: string, title: string) => Promise<void>;
  onDeleteChat: (chatId: string) => Promise<void>;

  documents: DocumentMeta[];
  docsLoaded: boolean;
  selectedDocIds: string[];
  activeViewerDocId: string | null;
  onToggleDocScope: (docId: string) => void;
  onClearDocScope: () => void;
  onOpenDocument: (doc: DocumentMeta) => void;
  onDeleteDocument: (docId: string) => Promise<void>;
  onReindexDocument?: (docId: string) => Promise<void>;
  onUploadFile: (file: File) => Promise<void>;

  collections: Collection[];
  activeCollectionId: string | null;
  onSelectCollection: (collectionId: string | null) => void;
  onCreateCollection: (name: string) => Promise<void>;
  onDeleteCollection: (collectionId: string) => Promise<void>;
  onToggleDocCollection: (
    collectionId: string,
    documentId: string,
    inCollection: boolean
  ) => Promise<void>;
  progressByDocId: Record<string, ReadingProgress>;

  uploading: boolean;
  uploadProgress: number;
  uploadStage: "idle" | "uploading" | "processing";
  uploadError: string;
  uploadSuccess: string;
  onDismissUploadNotice: () => void;

  userEmail: string;
  onOpenSettings: () => void;
  onSignOut: () => void;
  onCloseMobile?: () => void;
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function relativeDate(dateStr: string) {
  const d = new Date(dateStr);
  const now = new Date();
  const diff = Math.floor((now.getTime() - d.getTime()) / 1000);
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return d.toLocaleDateString();
}

export function Sidebar({
  chats,
  chatsLoaded,
  currentChatId,
  onSelectChat,
  onCreateChat,
  onRenameChat,
  onDeleteChat,
  documents,
  docsLoaded,
  selectedDocIds,
  activeViewerDocId,
  onToggleDocScope,
  onClearDocScope,
  onOpenDocument,
  onDeleteDocument,
  onReindexDocument,
  onUploadFile,
  collections = [],
  activeCollectionId,
  onSelectCollection,
  onCreateCollection,
  onDeleteCollection,
  onToggleDocCollection,
  progressByDocId = {},
  uploading,
  uploadProgress,
  uploadStage,
  uploadError,
  uploadSuccess,
  onDismissUploadNotice,
  userEmail,
  onOpenSettings,
  onSignOut,
  onCloseMobile,
}: SidebarProps) {
  const [renamingChatId, setRenamingChatId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [pendingDeleteChat, setPendingDeleteChat] = useState<string | null>(null);
  const [pendingDeleteDoc, setPendingDeleteDoc] = useState<string | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [newCollectionOpen, setNewCollectionOpen] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState("");
  const [assigningCollectionDocId, setAssigningCollectionDocId] = useState<
    string | null
  >(null);

  const renameInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const startRenaming = (
    chatId: string,
    title: string,
    e: React.MouseEvent
  ) => {
    e.stopPropagation();
    e.preventDefault();
    setPendingDeleteChat(null);
    setRenamingChatId(chatId);
    setRenameValue(title);
    setTimeout(() => renameInputRef.current?.focus(), 0);
  };

  const handleRenameSubmit = async (chatId: string) => {
    const trimmed = renameValue.trim();
    const original = chats.find((c) => c.id === chatId)?.title;
    setRenamingChatId(null);
    if (!trimmed || trimmed === original) return;
    await onRenameChat(chatId, trimmed);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await onUploadFile(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleDrop = async (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (uploading) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await onUploadFile(file);
    }
  };

  return (
    <aside className="flex flex-col h-full w-full bg-zinc-50 dark:bg-zinc-950 border-r border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 select-none">
      {/* Branding */}
      <div className="h-14 px-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-md bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950 flex items-center justify-center">
            <BookOpen className="w-3.5 h-3.5" />
          </div>
          <div>
            <p className="font-semibold text-sm tracking-tight leading-none">
              PaperMind
            </p>
            <p className="text-[10px] text-zinc-500 dark:text-zinc-400 mt-0.5">
              Research Workspace
            </p>
          </div>
        </div>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            className="lg:hidden p-1.5 rounded-md text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer"
            aria-label="Close sidebar"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* New Conversation */}
      <div className="p-3 border-b border-zinc-200/70 dark:border-zinc-800/80 shrink-0">
        <button
          type="button"
          onClick={onCreateChat}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          New conversation
        </button>
      </div>

      {/* Scrollable Workspace Navigation: Conversations + Documents */}
      <div className="flex-1 overflow-y-auto scrollbar-thin divide-y divide-zinc-200/70 dark:divide-zinc-800/80">
        {/* Conversations Section */}
        <section className="p-3">
          <div className="flex items-center justify-between px-1 mb-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Conversations
            </span>
            <span className="text-[10px] text-zinc-400 dark:text-zinc-500 font-mono">
              {chats.length}
            </span>
          </div>

          {!chatsLoaded ? (
            <div className="space-y-1.5 px-1">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className="h-8 rounded-lg bg-zinc-200/70 dark:bg-zinc-800/70 animate-pulse"
                />
              ))}
            </div>
          ) : chats.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-zinc-400 dark:text-zinc-500">
              No conversations yet
            </p>
          ) : (
            <div className="space-y-0.5 max-h-52 overflow-y-auto scrollbar-thin">
              {chats.map((c) => {
                const isActive = currentChatId === c.id;
                const isRenaming = renamingChatId === c.id;
                const isPendingDelete = pendingDeleteChat === c.id;

                return (
                  <div
                    key={c.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (!isRenaming && !isPendingDelete) {
                        onSelectChat(c.id);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !isRenaming && !isPendingDelete) {
                        onSelectChat(c.id);
                      }
                    }}
                    className={`group flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-lg text-xs transition-colors cursor-pointer ${
                      isActive
                        ? "bg-zinc-200/80 dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 font-medium"
                        : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/50 dark:hover:bg-zinc-900 hover:text-zinc-950 dark:hover:text-zinc-100"
                    }`}
                  >
                    {isRenaming ? (
                      <div
                        className="flex items-center gap-1 w-full"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          ref={renameInputRef}
                          type="text"
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleRenameSubmit(c.id);
                            if (e.key === "Escape") setRenamingChatId(null);
                          }}
                          className="flex-1 min-w-0 bg-white dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 rounded px-2 py-1 text-xs text-zinc-950 dark:text-zinc-100 focus:outline-none focus:border-zinc-950 dark:focus:border-zinc-400"
                        />
                        <button
                          type="button"
                          onClick={() => handleRenameSubmit(c.id)}
                          className="p-1 rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 cursor-pointer"
                          title="Save"
                        >
                          <Check className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setRenamingChatId(null)}
                          className="p-1 rounded border border-zinc-200 dark:border-zinc-700 text-zinc-500 cursor-pointer"
                          title="Cancel"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ) : isPendingDelete ? (
                      <div
                        className="flex items-center gap-1.5 w-full"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="text-[11px] text-red-600 dark:text-red-400 font-medium flex-1">
                          Delete?
                        </span>
                        <button
                          type="button"
                          onClick={async (e) => {
                            e.stopPropagation();
                            setPendingDeleteChat(null);
                            await onDeleteChat(c.id);
                          }}
                          className="px-2 py-0.5 rounded bg-red-600 text-white text-[10px] font-medium hover:bg-red-700 cursor-pointer"
                        >
                          Yes
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPendingDeleteChat(null);
                          }}
                          className="px-2 py-0.5 rounded border border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 text-[10px] font-medium cursor-pointer"
                        >
                          No
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-2 min-w-0">
                          <MessageSquare className="w-3.5 h-3.5 shrink-0 opacity-70" />
                          <span className="truncate">{c.title}</span>
                        </div>
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                          <button
                            type="button"
                            onClick={(e) => startRenaming(c.id, c.title, e)}
                            className="p-1 rounded hover:bg-zinc-300/60 dark:hover:bg-zinc-700 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
                            title="Rename conversation"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPendingDeleteChat(c.id);
                            }}
                            className="p-1 rounded hover:bg-red-100 dark:hover:bg-red-950/50 text-zinc-500 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                            title="Delete conversation"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Documents Section */}
        <section className="p-3 space-y-3">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Documents
            </span>
            <div className="flex items-center gap-2">
              {selectedDocIds.length > 0 && (
                <button
                  type="button"
                  onClick={onClearDocScope}
                  className="text-[10px] font-medium text-zinc-700 dark:text-zinc-300 hover:underline cursor-pointer"
                >
                  Clear scope ({selectedDocIds.length})
                </button>
              )}
              <span className="text-[10px] text-zinc-400 dark:text-zinc-500 font-mono">
                {documents.length}
              </span>
            </div>
          </div>

          {/* Upload Dropzone */}
          <div>
            <input
              ref={fileInputRef}
              id="papermind-pdf-upload"
              type="file"
              accept=".pdf,application/pdf"
              onChange={handleFileChange}
              disabled={uploading}
              className="hidden"
            />
            <label
              htmlFor="papermind-pdf-upload"
              onDragOver={(e) => {
                e.preventDefault();
                if (!uploading) setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-3 py-3.5 text-center transition-colors ${
                uploading
                  ? "border-zinc-300 dark:border-zinc-700 bg-zinc-100/80 dark:bg-zinc-900/60 cursor-not-allowed"
                  : isDragging
                  ? "border-zinc-950 dark:border-zinc-200 bg-zinc-100 dark:bg-zinc-900 cursor-pointer"
                  : "border-zinc-300 dark:border-zinc-700 hover:border-zinc-500 dark:hover:border-zinc-500 bg-white dark:bg-zinc-900/40 cursor-pointer"
              }`}
            >
              {uploading ? (
                <div className="w-full space-y-2">
                  <div className="flex items-center justify-center gap-2 text-xs font-medium text-zinc-800 dark:text-zinc-200">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>
                      {uploadStage === "uploading"
                        ? `Uploading PDF (${uploadProgress}%)`
                        : "Indexing & storing PDF..."}
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                    <div
                      className={`h-full bg-zinc-950 dark:bg-zinc-100 transition-all duration-200 ${
                        uploadStage === "processing" ? "animate-pulse" : ""
                      }`}
                      style={{ width: `${Math.max(8, uploadProgress)}%` }}
                    />
                  </div>
                </div>
              ) : (
                <>
                  <UploadCloud className="w-4 h-4 text-zinc-500 dark:text-zinc-400" />
                  <p className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                    Upload PDF
                  </p>
                  <p className="text-[10px] text-zinc-500 dark:text-zinc-400">
                    Drop file or click (max 50 MB)
                  </p>
                </>
              )}
            </label>

            {uploadError && (
              <div className="mt-2">
                <ErrorBanner
                  compact
                  message={uploadError}
                  onDismiss={onDismissUploadNotice}
                />
              </div>
            )}

            {uploadSuccess && (
              <div className="mt-2 flex items-start gap-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2.5 text-[11px] text-zinc-800 dark:text-zinc-200 animate-fade-in">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span className="flex-1">{uploadSuccess}</span>
                <button
                  type="button"
                  onClick={onDismissUploadNotice}
                  className="opacity-70 hover:opacity-100 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>

          {/* Collections Filter */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-1">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Collections
              </span>
              <button
                type="button"
                onClick={() => setNewCollectionOpen((v) => !v)}
                className="text-[10px] font-medium text-zinc-600 dark:text-zinc-300 hover:underline cursor-pointer"
              >
                {newCollectionOpen ? "Cancel" : "+ New"}
              </button>
            </div>

            {newCollectionOpen && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const name = newCollectionName.trim();
                  if (!name) return;
                  await onCreateCollection(name);
                  setNewCollectionName("");
                  setNewCollectionOpen(false);
                }}
                className="flex items-center gap-1"
              >
                <input
                  type="text"
                  value={newCollectionName}
                  onChange={(e) => setNewCollectionName(e.target.value)}
                  placeholder="Collection topic..."
                  className="flex-1 min-w-0 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 text-[11px] focus:outline-none"
                />
                <button
                  type="submit"
                  className="px-2 py-1 rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[10px] font-medium cursor-pointer"
                >
                  Add
                </button>
              </form>
            )}

            <div className="flex items-center gap-1 flex-wrap">
              <button
                type="button"
                onClick={() => onSelectCollection(null)}
                className={`px-2 py-0.5 rounded text-[10px] font-medium border cursor-pointer ${
                  activeCollectionId === null
                    ? "bg-zinc-950 text-white border-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100"
                    : "border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400"
                }`}
              >
                All ({documents.length})
              </button>
              {collections.map((col) => (
                <div key={col.id} className="inline-flex items-center">
                  <button
                    type="button"
                    onClick={() =>
                      onSelectCollection(
                        activeCollectionId === col.id ? null : col.id
                      )
                    }
                    className={`px-2 py-0.5 rounded-l text-[10px] font-medium border cursor-pointer truncate max-w-[110px] ${
                      activeCollectionId === col.id
                        ? "bg-zinc-950 text-white border-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100"
                        : "border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400"
                    }`}
                  >
                    {col.name} ({col.document_ids.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteCollection(col.id)}
                    title="Delete collection"
                    className="px-1 py-0.5 rounded-r border border-l-0 border-zinc-200 dark:border-zinc-800 text-[10px] text-zinc-400 hover:text-red-600 cursor-pointer"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Document List */}
          {!docsLoaded ? (
            <div className="space-y-2">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className="h-14 rounded-lg bg-zinc-200/70 dark:bg-zinc-800/70 animate-pulse"
                />
              ))}
            </div>
          ) : documents.length === 0 ? (
            <div className="rounded-lg border border-zinc-200/80 dark:border-zinc-800/80 bg-white/60 dark:bg-zinc-900/30 px-3 py-6 text-center">
              <FileUp className="w-6 h-6 mx-auto mb-2 text-zinc-400 dark:text-zinc-600 stroke-[1.5]" />
              <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                No PDFs uploaded
              </p>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-500 mt-1">
                Upload a paper to query and read it here.
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              <p className="px-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                Check to scope search, or click title to view PDF
              </p>
              {documents
                .filter((doc) => {
                  if (!activeCollectionId) return true;
                  const activeCol = collections.find(
                    (c) => c.id === activeCollectionId
                  );
                  return activeCol
                    ? activeCol.document_ids.includes(doc.id)
                    : true;
                })
                .map((doc) => {
                const isScoped = selectedDocIds.includes(doc.id);
                const isViewing = activeViewerDocId === doc.id;
                const isPendingDelete = pendingDeleteDoc === doc.id;
                const isDeleting = deletingDocId === doc.id;
                const status = doc.processing_status || "ready";
                const docProgress = progressByDocId[doc.id];
                const readPct =
                  doc.total_pages && docProgress
                    ? Math.min(
                        100,
                        Math.round(
                          (docProgress.visited_pages.length / doc.total_pages) *
                            100
                        )
                      )
                    : null;

                return (
                  <div
                    key={doc.id}
                    className={`group rounded-lg border p-2.5 transition-colors ${
                      isPendingDelete
                        ? "border-red-300 dark:border-red-900/70 bg-red-50/60 dark:bg-red-950/20"
                        : isViewing
                        ? "border-zinc-950 dark:border-zinc-200 bg-white dark:bg-zinc-900"
                        : isScoped
                        ? "border-zinc-400 dark:border-zinc-600 bg-white dark:bg-zinc-900/80"
                        : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/40 hover:border-zinc-300 dark:hover:border-zinc-700"
                    }`}
                  >
                    {isPendingDelete ? (
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-red-700 dark:text-red-400 font-medium flex-1 truncate">
                          Delete PDF &amp; index?
                        </span>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={async () => {
                            setDeletingDocId(doc.id);
                            setPendingDeleteDoc(null);
                            try {
                              await onDeleteDocument(doc.id);
                            } finally {
                              setDeletingDocId(null);
                            }
                          }}
                          className="px-2 py-0.5 rounded bg-red-600 text-white text-[10px] font-medium hover:bg-red-700 cursor-pointer"
                        >
                          Yes
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingDeleteDoc(null)}
                          className="px-2 py-0.5 rounded border border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 text-[10px] font-medium cursor-pointer"
                        >
                          No
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-start gap-2">
                        <button
                          type="button"
                          onClick={() => onToggleDocScope(doc.id)}
                          title={
                            isScoped
                              ? "Remove from search scope"
                              : "Scope search to this document"
                          }
                          className="mt-0.5 shrink-0 text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-100 cursor-pointer"
                        >
                          {isScoped ? (
                            <CheckSquare className="w-3.5 h-3.5 text-zinc-950 dark:text-zinc-100" />
                          ) : (
                            <Square className="w-3.5 h-3.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => onOpenDocument(doc)}
                          className="flex-1 min-w-0 text-left cursor-pointer"
                          title={`Open ${doc.filename}`}
                        >
                          <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate hover:underline">
                            {doc.filename}
                          </p>
                          <div className="flex items-center flex-wrap gap-1.5 mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                            <span>{formatBytes(doc.file_size)}</span>
                            {doc.total_pages ? (
                              <>
                                <span>·</span>
                                <span>{doc.total_pages} pp</span>
                              </>
                            ) : null}
                            {readPct !== null && readPct > 0 && (
                              <>
                                <span>·</span>
                                <span>{readPct}% read</span>
                              </>
                            )}
                            <span>·</span>
                            <span>{relativeDate(doc.created_at)}</span>
                          </div>
                          {status !== "ready" && (
                            <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                              <span
                                title={doc.processing_error || undefined}
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                  status === "failed"
                                    ? "bg-red-100 dark:bg-red-950/50 text-red-700 dark:text-red-400"
                                    : "bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300"
                                }`}
                              >
                                {status === "processing" && (
                                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                )}
                                {status === "processing" ? "Indexing..." : status}
                              </span>
                              {status === "failed" && onReindexDocument && (
                                <span
                                  role="button"
                                  tabIndex={0}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onReindexDocument(doc.id);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" || e.key === " ") {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      onReindexDocument(doc.id);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-red-300 dark:border-red-800 bg-white dark:bg-zinc-900 text-red-700 dark:text-red-300 text-[10px] font-medium hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                                  title={doc.processing_error || "Retry indexing"}
                                >
                                  <RefreshCw className="w-2.5 h-2.5" />
                                  Retry
                                </span>
                              )}
                            </div>
                          )}
                        </button>

                        <div className="flex items-center gap-0.5 shrink-0">
                          {collections.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setAssigningCollectionDocId((prev) =>
                                  prev === doc.id ? null : doc.id
                                )
                              }
                              className="opacity-0 group-hover:opacity-100 p-1 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                              title="Assign to collection"
                            >
                              <FolderPlus className="w-3 h-3" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onOpenDocument(doc)}
                            className="p-1 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                            title="View PDF"
                          >
                            {isViewing ? (
                              <FileText className="w-3.5 h-3.5 text-zinc-950 dark:text-zinc-100" />
                            ) : (
                              <ExternalLink className="w-3 h-3" />
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => setPendingDeleteDoc(doc.id)}
                            className="opacity-0 group-hover:opacity-100 p-1 rounded text-zinc-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-opacity cursor-pointer"
                            title="Delete document"
                          >
                            {isDeleting ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Trash2 className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                    {assigningCollectionDocId === doc.id &&
                      collections.length > 0 && (
                        <div className="mt-2 pt-2 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap gap-1">
                          {collections.map((col) => {
                            const member = col.document_ids.includes(doc.id);
                            return (
                              <button
                                key={col.id}
                                type="button"
                                onClick={() =>
                                  onToggleDocCollection(col.id, doc.id, member)
                                }
                                className={`px-1.5 py-0.5 rounded text-[10px] border cursor-pointer ${
                                  member
                                    ? "bg-zinc-950 text-white border-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100"
                                    : "border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400"
                                }`}
                              >
                                {member ? "✓ " : "+ "}
                                {col.name}
                              </button>
                            );
                          })}
                        </div>
                      )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Footer: Theme, Settings, Account */}
      <div className="p-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2.5 shrink-0 bg-zinc-50 dark:bg-zinc-950">
        <div className="flex items-center justify-between gap-2">
          <ThemeToggle compact />
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-300 transition-colors cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>Settings</span>
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-6 h-6 rounded-full bg-zinc-200 dark:bg-zinc-800 flex items-center justify-center shrink-0">
              <User className="w-3 h-3 text-zinc-600 dark:text-zinc-300" />
            </div>
            <p className="text-[11px] text-zinc-600 dark:text-zinc-400 truncate">
              {userEmail}
            </p>
          </div>
          <button
            type="button"
            onClick={onSignOut}
            title="Sign out"
            className="p-1.5 rounded-md text-zinc-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </aside>
  );
}
