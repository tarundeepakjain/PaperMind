"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Download,
  Layers,
  Loader2,
  NotebookPen,
  Plus,
  RotateCw,
  Trash2,
} from "lucide-react";
import {
  createResearchNote,
  deleteFlashcard,
  deleteResearchNote,
  downloadNotebookExport,
  fetchFlashcards,
  fetchResearchNotes,
  generateFlashcards,
  updateResearchNote,
} from "@/lib/api";
import type { DocumentMeta, Flashcard, ResearchNote } from "@/types";
import { ErrorBanner } from "@/components/ErrorBanner";

interface ResearchNotebookPanelProps {
  documents: DocumentMeta[];
  refreshSignal: number;
}

export function ResearchNotebookPanel({
  documents,
  refreshSignal,
}: ResearchNotebookPanelProps) {
  const [subTab, setSubTab] = useState<"notes" | "flashcards">("notes");
  const [notes, setNotes] = useState<ResearchNote[]>([]);
  const [flashcards, setFlashcards] = useState<Flashcard[]>([]);
  const [flippedIds, setFlippedIds] = useState<Record<string, boolean>>({});

  const [newTitle, setNewTitle] = useState("");
  const [newContent, setNewContent] = useState("");
  const [newDocId, setNewDocId] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  const [flashcardDocId, setFlashcardDocId] = useState<string>(
    documents[0]?.id ?? ""
  );
  const [generatingCards, setGeneratingCards] = useState(false);
  const [error, setError] = useState("");

  const loadData = useCallback(async () => {
    try {
      const [n, f] = await Promise.all([
        fetchResearchNotes(),
        fetchFlashcards(),
      ]);
      setNotes(n);
      setFlashcards(f);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      loadData();
    });
    return () => cancelAnimationFrame(raf);
  }, [loadData, refreshSignal]);

  const handleCreateNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setSavingNote(true);
    setError("");
    try {
      const created = await createResearchNote({
        title: newTitle.trim(),
        content: newContent,
        document_id: newDocId || null,
      });
      setNotes((prev) => [created, ...prev]);
      setNewTitle("");
      setNewContent("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save note.");
    } finally {
      setSavingNote(false);
    }
  };

  const handleGenerateFlashcards = async () => {
    const targetId = flashcardDocId || documents[0]?.id;
    if (!targetId) return;
    setGeneratingCards(true);
    setError("");
    try {
      const created = await generateFlashcards(targetId, null);
      setFlashcards((prev) => [...created, ...prev]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to generate flashcards."
      );
    } finally {
      setGeneratingCards(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 lg:px-6 py-5 scrollbar-thin">
      <div className="max-w-3xl mx-auto space-y-5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSubTab("notes")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer ${
                subTab === "notes"
                  ? "bg-zinc-950 text-white border-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100"
                  : "border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400"
              }`}
            >
              <NotebookPen className="w-3.5 h-3.5" />
              Notes ({notes.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab("flashcards")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer ${
                subTab === "flashcards"
                  ? "bg-zinc-950 text-white border-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100"
                  : "border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400"
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              Flashcards ({flashcards.length})
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => downloadNotebookExport("markdown")}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
            >
              <Download className="w-3 h-3" />
              Export MD
            </button>
            <button
              type="button"
              onClick={() => downloadNotebookExport("pdf")}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
            >
              <Download className="w-3 h-3" />
              Export PDF
            </button>
          </div>
        </div>

        {error && (
          <ErrorBanner message={error} onDismiss={() => setError("")} />
        )}

        {subTab === "notes" ? (
          <div className="space-y-4">
            <form
              onSubmit={handleCreateNote}
              className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 p-4 space-y-2.5"
            >
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Note title..."
                  className="flex-1 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs focus:outline-none focus:border-zinc-950 dark:focus:border-zinc-500"
                />
                <select
                  value={newDocId}
                  onChange={(e) => setNewDocId(e.target.value)}
                  className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs max-w-[180px]"
                >
                  <option value="">General topic</option>
                  {documents.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.filename}
                    </option>
                  ))}
                </select>
              </div>
              <textarea
                rows={3}
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
                placeholder="Write research observations, equations, or synthesis notes (Markdown supported)..."
                className="w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs focus:outline-none focus:border-zinc-950 dark:focus:border-zinc-500"
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingNote || !newTitle.trim()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-medium disabled:opacity-40 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {savingNote ? "Saving..." : "Add Note"}
                </button>
              </div>
            </form>

            {notes.length === 0 ? (
              <p className="text-xs text-zinc-500 text-center py-8">
                No research notes yet. Create one above or save AI explanations
                directly from the PDF reader.
              </p>
            ) : (
              <div className="space-y-2.5">
                {notes.map((n) => (
                  <div
                    key={n.id}
                    className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 p-4 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold">{n.title}</p>
                        {n.filename && (
                          <p className="text-[10px] text-zinc-500">
                            Paper: {n.filename}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await deleteResearchNote(n.id);
                          setNotes((prev) => prev.filter((x) => x.id !== n.id));
                        }}
                        className="p-1 text-zinc-400 hover:text-red-600 cursor-pointer"
                        title="Delete note"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <textarea
                      rows={3}
                      defaultValue={n.content}
                      onBlur={async (e) => {
                        const val = e.target.value;
                        if (val !== n.content) {
                          const updated = await updateResearchNote(n.id, {
                            content: val,
                          });
                          setNotes((prev) =>
                            prev.map((x) => (x.id === n.id ? updated : x))
                          );
                        }
                      }}
                      className="w-full rounded border border-zinc-200/70 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-2 text-xs text-zinc-800 dark:text-zinc-200 focus:outline-none"
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 p-4 flex items-center justify-between gap-2 flex-wrap">
              <select
                value={flashcardDocId || documents[0]?.id || ""}
                onChange={(e) => setFlashcardDocId(e.target.value)}
                disabled={documents.length === 0}
                className="flex-1 min-w-[200px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
              >
                {documents.length === 0 ? (
                  <option value="">Upload a PDF first</option>
                ) : (
                  documents.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.filename}
                    </option>
                  ))
                )}
              </select>
              <button
                type="button"
                disabled={generatingCards || documents.length === 0}
                onClick={handleGenerateFlashcards}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-medium disabled:opacity-40 cursor-pointer"
              >
                {generatingCards ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                <span>
                  {generatingCards ? "Generating..." : "Generate Flashcards"}
                </span>
              </button>
            </div>

            {flashcards.length === 0 ? (
              <p className="text-xs text-zinc-500 text-center py-8">
                Select a paper and click Generate Flashcards to study key
                concepts, algorithms, and equations.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {flashcards.map((card) => {
                  const flipped = Boolean(flippedIds[card.id]);
                  return (
                    <div
                      key={card.id}
                      onClick={() =>
                        setFlippedIds((prev) => ({
                          ...prev,
                          [card.id]: !prev[card.id],
                        }))
                      }
                      className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 p-4 space-y-2 cursor-pointer hover:border-zinc-400 dark:hover:border-zinc-600 transition-colors"
                    >
                      <div className="flex items-center justify-between text-[10px] text-zinc-500">
                        <span className="uppercase font-semibold">
                          {card.category}
                          {card.page_number ? ` · p.${card.page_number}` : ""}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <span className="inline-flex items-center gap-0.5">
                            <RotateCw className="w-2.5 h-2.5" />
                            {flipped ? "Answer" : "Prompt"}
                          </span>
                          <button
                            type="button"
                            onClick={async (e) => {
                              e.stopPropagation();
                              await deleteFlashcard(card.id);
                              setFlashcards((prev) =>
                                prev.filter((x) => x.id !== card.id)
                              );
                            }}
                            className="p-0.5 hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                      <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100 leading-relaxed min-h-[48px]">
                        {flipped ? card.back : card.front}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
