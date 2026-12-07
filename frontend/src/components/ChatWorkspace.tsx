"use client";

import React, { useEffect, useRef } from "react";
import {
  BookOpen,
  FileText,
  Menu,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightOpen,
  Plus,
  Quote,
  Send,
  User,
  X,
} from "lucide-react";
import { ModelSelector } from "@/components/ModelSelector";
import { ErrorBanner } from "@/components/ErrorBanner";
import { CitationMarkdown } from "@/components/CitationMarkdown";
import { ResearchAnalyzePanel } from "@/components/ResearchAnalyzePanel";
import { LiteratureReviewPanel } from "@/components/LiteratureReviewPanel";
import { ResearchNotebookPanel } from "@/components/ResearchNotebookPanel";
import type {
  CenterWorkspaceMode,
  ChatMeta,
  Citation,
  DocumentMeta,
  LLMModel,
  Message,
  PdfSelectionQuote,
} from "@/types";

interface ChatWorkspaceProps {
  currentChat: ChatMeta | undefined;
  messages: Message[];
  chatLoading: boolean;
  sendingMessage: boolean;
  chatError: string;
  onDismissChatError: () => void;

  inputText: string;
  onInputChange: (val: string) => void;
  onSendMessage: (e: React.FormEvent) => Promise<void>;
  onCreateChat: () => void;

  documents: DocumentMeta[];
  selectedDocIds: string[];
  onClearDocScope: () => void;

  models: LLMModel[];
  modelsLoading: boolean;
  modelsError: string;
  onRetryModels: () => void;
  selectedModel: string;
  onSelectModel: (modelId: string) => void;

  activeCitation: Citation | null;
  onCitationClick: (citation: Citation) => void;

  quotedSelection: PdfSelectionQuote | null;
  onClearQuotedSelection: () => void;

  centerMode: CenterWorkspaceMode;
  onSelectCenterMode: (mode: CenterWorkspaceMode) => void;
  onOpenDocument: (doc: DocumentMeta) => void;
  notebookRefreshSignal: number;

  desktopSidebarOpen: boolean;
  onToggleDesktopSidebar: () => void;
  isViewerOpen: boolean;
  onToggleViewer: () => void;
  onOpenMobileSidebar: () => void;
}

export function ChatWorkspace({
  currentChat,
  messages,
  chatLoading,
  sendingMessage,
  chatError,
  onDismissChatError,
  inputText,
  onInputChange,
  onSendMessage,
  onCreateChat,
  documents,
  selectedDocIds,
  onClearDocScope,
  models,
  modelsLoading,
  modelsError,
  onRetryModels,
  selectedModel,
  onSelectModel,
  activeCitation,
  onCitationClick,
  quotedSelection,
  onClearQuotedSelection,
  centerMode,
  onSelectCenterMode,
  onOpenDocument,
  notebookRefreshSignal,
  desktopSidebarOpen,
  onToggleDesktopSidebar,
  isViewerOpen,
  onToggleViewer,
  onOpenMobileSidebar,
}: ChatWorkspaceProps) {
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sendingMessage]);

  useEffect(() => {
    if (quotedSelection) {
      inputRef.current?.focus();
    }
  }, [quotedSelection]);

  const scopedDocs = documents.filter((d) => selectedDocIds.includes(d.id));

  const renderMessageContent = (msg: Message) => {
    if (msg.sender === "user") {
      return (
        <p className="text-sm whitespace-pre-wrap leading-relaxed">
          {msg.content}
        </p>
      );
    }

    return (
      <CitationMarkdown
        content={msg.content}
        citations={msg.citations ?? []}
        activeCitation={activeCitation}
        onCitationClick={onCitationClick}
      />
    );
  };

  return (
    <div className="flex-1 flex flex-col min-w-0 h-full bg-white dark:bg-zinc-950 text-zinc-950 dark:text-zinc-50">
      {/* Header */}
      <header className="h-14 px-4 lg:px-6 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileSidebar}
            className="lg:hidden p-1.5 rounded-md border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
            aria-label="Open workspace sidebar"
          >
            <Menu className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onToggleDesktopSidebar}
            className="hidden lg:inline-flex p-1.5 rounded-md border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
            title={desktopSidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
            aria-label={desktopSidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
          >
            {desktopSidebarOpen ? (
              <PanelLeftClose className="w-4 h-4" />
            ) : (
              <PanelLeftOpen className="w-4 h-4" />
            )}
          </button>

          <MessageSquare className="w-4 h-4 text-zinc-500 dark:text-zinc-400 shrink-0" />
          <div className="min-w-0">
            <h1 className="text-sm font-semibold truncate">
              {currentChat?.title ?? "Research Workspace"}
            </h1>
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
              {scopedDocs.length > 0 ? (
                <>
                  <span className="truncate">
                    Scoped to {scopedDocs.length} document
                    {scopedDocs.length > 1 ? "s" : ""}
                  </span>
                  <button
                    type="button"
                    onClick={onClearDocScope}
                    className="underline hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer shrink-0"
                  >
                    reset
                  </button>
                </>
              ) : (
                <span>
                  {documents.length > 0
                    ? `All ${documents.length} document${documents.length > 1 ? "s" : ""} in context`
                    : "No documents uploaded yet"}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Workspace Mode Switcher */}
          <div className="inline-flex items-center rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-100 dark:bg-zinc-900 p-0.5">
            {(
              [
                ["chat", "Chat"],
                ["analyze", "Analyze"],
                ["lit_review", "Lit Review"],
                ["notebook", "Notebook"],
              ] as const
            ).map(([modeId, label]) => (
              <button
                key={modeId}
                type="button"
                onClick={() => onSelectCenterMode(modeId)}
                className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                  centerMode === modeId
                    ? "bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-xs"
                    : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {documents.length > 0 && (
            <button
              type="button"
              onClick={onToggleViewer}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                isViewerOpen
                  ? "bg-zinc-950 text-white border-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100"
                  : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800"
              }`}
            >
              <PanelRightOpen className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">
                {isViewerOpen ? "Hide PDF" : "Open PDF"}
              </span>
            </button>
          )}
        </div>
      </header>

      {centerMode === "analyze" ? (
        <ResearchAnalyzePanel
          documents={documents}
          selectedDocIds={selectedDocIds}
          activeCitation={activeCitation}
          onCitationClick={onCitationClick}
          onOpenDocument={onOpenDocument}
        />
      ) : centerMode === "lit_review" ? (
        <LiteratureReviewPanel
          documents={documents}
          selectedDocIds={selectedDocIds}
          activeCitation={activeCitation}
          onCitationClick={onCitationClick}
        />
      ) : centerMode === "notebook" ? (
        <ResearchNotebookPanel
          documents={documents}
          refreshSignal={notebookRefreshSignal}
        />
      ) : (
        <>

      {/* Active Document Scope Pills */}
      {scopedDocs.length > 0 && (
        <div className="px-4 lg:px-6 py-2 border-b border-zinc-100 dark:border-zinc-900 bg-zinc-50/70 dark:bg-zinc-900/40 flex items-center gap-1.5 flex-wrap">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mr-1">
            Context:
          </span>
          {scopedDocs.map((d) => (
            <span
              key={d.id}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-[11px] text-zinc-700 dark:text-zinc-300 max-w-[200px]"
            >
              <FileText className="w-3 h-3 shrink-0 text-zinc-400" />
              <span className="truncate">{d.filename}</span>
            </span>
          ))}
        </div>
      )}

      {/* Messages Area */}
      <div className="flex-1 overflow-y-auto px-4 lg:px-6 py-6 scrollbar-thin">
        <div className="max-w-3xl mx-auto space-y-5">
          {!currentChat ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <div className="w-12 h-12 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 flex items-center justify-center mb-4">
                <BookOpen className="w-5 h-5 text-zinc-700 dark:text-zinc-300" />
              </div>
              <h2 className="text-base font-semibold mb-1.5">
                Start a research conversation
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-sm leading-relaxed">
                Upload PDF papers in the sidebar, create a conversation, and ask
                questions. Answers include clickable citations linked directly to
                the source pages.
              </p>
              <button
                type="button"
                onClick={onCreateChat}
                className="mt-5 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                New conversation
              </button>
            </div>
          ) : chatLoading ? (
            <div className="space-y-4 py-6">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className={`flex gap-3 ${n % 2 === 1 ? "justify-end" : "justify-start"}`}
                >
                  <div className="h-14 w-2/3 rounded-xl bg-zinc-100 dark:bg-zinc-900 animate-pulse" />
                </div>
              ))}
            </div>
          ) : messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <div className="w-11 h-11 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 flex items-center justify-center mb-3">
                <FileText className="w-5 h-5 text-zinc-500 dark:text-zinc-400" />
              </div>
              <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200 mb-1">
                Ready for your questions
              </p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-xs leading-relaxed">
                {documents.length === 0
                  ? "Upload a PDF in the sidebar first, then ask questions about its contents."
                  : "Ask about methods, findings, or definitions. Select checkboxes in the sidebar to scope to specific PDFs."}
              </p>
            </div>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={`flex gap-3 ${
                  m.sender === "user" ? "flex-row-reverse" : "flex-row"
                }`}
              >
                <div
                  className={`w-7 h-7 rounded-full shrink-0 flex items-center justify-center mt-0.5 border ${
                    m.sender === "user"
                      ? "bg-zinc-100 dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300"
                      : "bg-zinc-950 dark:bg-zinc-100 border-zinc-950 dark:border-zinc-100 text-white dark:text-zinc-950"
                  }`}
                >
                  {m.sender === "user" ? (
                    <User className="w-3.5 h-3.5" />
                  ) : (
                    <BookOpen className="w-3.5 h-3.5" />
                  )}
                </div>

                <div
                  className={`max-w-[85%] rounded-xl px-4 py-3 border ${
                    m.sender === "user"
                      ? "bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 border-zinc-950 dark:border-zinc-100"
                      : "bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 border-zinc-200 dark:border-zinc-800"
                  }`}
                >
                  {renderMessageContent(m)}

                  {/* Citation Cards */}
                  {m.citations && m.citations.length > 0 && (
                    <div className="mt-3 pt-2.5 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap gap-1.5">
                      {m.citations.map((cit) => {
                        const isActive =
                          activeCitation?.document_id === cit.document_id &&
                          activeCitation?.page_number === cit.page_number &&
                          activeCitation?.source_number === cit.source_number;
                        return (
                          <button
                            key={cit.source_number}
                            type="button"
                            onClick={() => onCitationClick(cit)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer ${
                              isActive
                                ? "bg-zinc-950 text-white border-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100"
                                : "bg-white dark:bg-zinc-950 text-zinc-700 dark:text-zinc-300 border-zinc-200 dark:border-zinc-800 hover:border-zinc-400 dark:hover:border-zinc-600"
                            }`}
                          >
                            <span className="font-mono font-semibold">
                              [{cit.source_number}]
                            </span>
                            <span className="truncate max-w-[150px]">
                              {cit.filename.replace(/\.pdf$/i, "")}
                            </span>
                            <span className="opacity-65">p.{cit.page_number}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {m.sender === "assistant" && m.model && (
                    <p className="mt-2 text-[10px] font-mono text-zinc-400 dark:text-zinc-500">
                      {m.model}
                    </p>
                  )}
                </div>
              </div>
            ))
          )}

          {sendingMessage && (
            <div className="flex gap-3">
              <div className="w-7 h-7 rounded-full shrink-0 flex items-center justify-center mt-0.5 bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950">
                <BookOpen className="w-3.5 h-3.5" />
              </div>
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 px-4 py-3 flex items-center gap-2.5">
                <span className="text-xs text-zinc-500 dark:text-zinc-400 font-medium">
                  Searching sources &amp; generating answer
                </span>
                <div className="flex gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-bounce [animation-delay:0ms]" />
                  <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-bounce [animation-delay:150ms]" />
                  <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-bounce [animation-delay:300ms]" />
                </div>
              </div>
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>
      </div>

      {/* Inline Error Banner */}
      {chatError && (() => {
        const fallback = models.find((m) => m.id !== selectedModel && m.is_default)
          ?? models.find((m) => m.id !== selectedModel);
        return (
          <div className="px-4 lg:px-6 pb-2">
            <div className="max-w-3xl mx-auto">
              <ErrorBanner
                message={chatError}
                onDismiss={onDismissChatError}
                fallbackModelLabel={fallback?.name}
                onSwitchFallbackModel={
                  fallback
                    ? () => {
                        onSelectModel(fallback.id);
                        onDismissChatError();
                      }
                    : undefined
                }
              />
            </div>
          </div>
        );
      })()}

      {/* Composer */}
      <div className="px-4 lg:px-6 py-3.5 border-t border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shrink-0">
        <form onSubmit={onSendMessage} className="max-w-3xl mx-auto space-y-2.5">
          {quotedSelection && (
            <div className="flex items-start gap-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-xs animate-fade-in">
              <Quote className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <p className="text-[10px] font-semibold text-zinc-500 dark:text-zinc-400 uppercase tracking-wider">
                  Selected from {quotedSelection.filename} · p.{quotedSelection.pageNumber}
                </p>
                <p className="text-xs text-zinc-800 dark:text-zinc-200 line-clamp-2 mt-0.5 italic">
                  &ldquo;{quotedSelection.text}&rdquo;
                </p>
              </div>
              <button
                type="button"
                onClick={onClearQuotedSelection}
                className="p-0.5 text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer shrink-0"
                title="Remove selected quote"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="flex items-center gap-2 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 focus-within:border-zinc-950 dark:focus-within:border-zinc-500 transition-colors">
            <input
              ref={inputRef}
              type="text"
              value={inputText}
              onChange={(e) => onInputChange(e.target.value)}
              disabled={!currentChat || sendingMessage}
              placeholder={
                !currentChat
                  ? "Create or select a conversation to start..."
                  : quotedSelection
                  ? "Ask a question about the selected passage..."
                  : "Ask a question about your documents..."
              }
              className="flex-1 bg-transparent text-sm text-zinc-950 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 focus:outline-none disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={
                (!inputText.trim() && !quotedSelection) ||
                !currentChat ||
                sendingMessage
              }
              className="w-8 h-8 rounded-lg bg-zinc-950 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 flex items-center justify-center transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer shrink-0"
              aria-label="Send message"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <ModelSelector
              models={models}
              selectedModel={selectedModel}
              onSelectModel={onSelectModel}
              loading={modelsLoading}
              error={modelsError}
              onRetry={onRetryModels}
              disabled={sendingMessage}
            />
            <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
              Grounded in your uploaded PDFs
            </p>
          </div>
        </form>
      </div>
        </>
      )}
    </div>
  );
}
