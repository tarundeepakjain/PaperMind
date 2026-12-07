"use client";

import React, { useEffect, useState } from "react";
import {
  BookOpenCheck,
  Download,
  Loader2,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import {
  deleteLiteratureReview,
  downloadLiteratureReviewExport,
  fetchLiteratureReviews,
  generateLiteratureReview,
  refineLiteratureReview,
} from "@/lib/api";
import { CitationMarkdown } from "@/components/CitationMarkdown";
import { ErrorBanner } from "@/components/ErrorBanner";
import type { Citation, DocumentMeta, LiteratureReview } from "@/types";

interface LiteratureReviewPanelProps {
  documents: DocumentMeta[];
  selectedDocIds: string[];
  activeCitation: Citation | null;
  onCitationClick: (citation: Citation) => void;
}

export function LiteratureReviewPanel({
  documents,
  selectedDocIds,
  activeCitation,
  onCitationClick,
}: LiteratureReviewPanelProps) {
  const [reviews, setReviews] = useState<LiteratureReview[]>([]);
  const [activeReviewId, setActiveReviewId] = useState<string | null>(null);
  const [topic, setTopic] = useState("");
  const [refineInstruction, setRefineInstruction] = useState("");
  const [generating, setGenerating] = useState(false);
  const [refining, setRefining] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetchLiteratureReviews()
      .then((list) => {
        setReviews(list);
        if (list.length > 0) setActiveReviewId(list[0].id);
      })
      .catch(() => {});
  }, []);

  const activeReview =
    reviews.find((r) => r.id === activeReviewId) ?? reviews[0] ?? null;

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!topic.trim() || documents.length === 0) return;
    setGenerating(true);
    setError("");
    try {
      const created = await generateLiteratureReview({
        topic: topic.trim(),
        document_ids: selectedDocIds.length > 0 ? selectedDocIds : null,
      });
      setReviews((prev) => [created, ...prev]);
      setActiveReviewId(created.id);
      setTopic("");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Literature review generation failed."
      );
    } finally {
      setGenerating(false);
    }
  };

  const handleRefine = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeReview || !refineInstruction.trim()) return;
    setRefining(true);
    setError("");
    try {
      const updated = await refineLiteratureReview(
        activeReview.id,
        refineInstruction.trim(),
        null
      );
      setReviews((prev) =>
        prev.map((r) => (r.id === updated.id ? updated : r))
      );
      setRefineInstruction("");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to refine review."
      );
    } finally {
      setRefining(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 lg:px-6 py-5 scrollbar-thin">
      <div className="max-w-3xl mx-auto space-y-5">
        {/* Generator Form */}
        <form
          onSubmit={handleGenerate}
          className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 p-4 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold flex items-center gap-1.5">
                <BookOpenCheck className="w-3.5 h-3.5" />
                Literature Review Generator
              </p>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                Synthesizes themes, methods, contradictions, and research gaps
                with traceable citations.
              </p>
            </div>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950">
              {selectedDocIds.length > 0
                ? `${selectedDocIds.length} scoped`
                : "Auto-select library"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="Enter research topic or review question..."
              className="flex-1 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-zinc-950 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:border-zinc-950 dark:focus:border-zinc-500"
            />
            <button
              type="submit"
              disabled={generating || !topic.trim() || documents.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium disabled:opacity-40 cursor-pointer shrink-0"
            >
              {generating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>{generating ? "Synthesizing..." : "Generate"}</span>
            </button>
          </div>
        </form>

        {error && (
          <ErrorBanner message={error} onDismiss={() => setError("")} />
        )}

        {/* Saved Review Selector */}
        {reviews.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap">
            {reviews.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setActiveReviewId(r.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border truncate max-w-[220px] cursor-pointer ${
                  activeReview?.id === r.id
                    ? "bg-zinc-950 text-white border-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100"
                    : "border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                }`}
              >
                {r.title}
              </button>
            ))}
          </div>
        )}

        {/* Active Review Display & Refinement */}
        {activeReview && (
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 p-5 space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-zinc-200 dark:border-zinc-800 pb-3">
              <div>
                <h2 className="text-sm font-semibold">{activeReview.title}</h2>
                <p className="text-[11px] text-zinc-500 mt-0.5">
                  Topic: {activeReview.topic} · {activeReview.document_ids.length}{" "}
                  papers
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    downloadLiteratureReviewExport(activeReview.id, "markdown")
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-200 dark:border-zinc-700 text-[11px] hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  MD
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadLiteratureReviewExport(activeReview.id, "pdf")
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-200 dark:border-zinc-700 text-[11px] hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  PDF
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await deleteLiteratureReview(activeReview.id);
                    setReviews((prev) =>
                      prev.filter((r) => r.id !== activeReview.id)
                    );
                    setActiveReviewId(null);
                  }}
                  className="p-1.5 rounded border border-zinc-200 dark:border-zinc-700 text-zinc-500 hover:text-red-600 cursor-pointer"
                  title="Delete review"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            </div>

            {/* Themes, Gaps & Contradictions summary chips */}
            {(activeReview.themes.length > 0 ||
              activeReview.gaps.length > 0 ||
              activeReview.contradictions.length > 0) && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {activeReview.themes.length > 0 && (
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3 space-y-1.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      Grouped Themes
                    </p>
                    {activeReview.themes.map((t, i) => (
                      <div key={i} className="text-[11px]">
                        <p className="font-medium">{t.name}</p>
                        <p className="text-zinc-500">{t.summary}</p>
                      </div>
                    ))}
                  </div>
                )}
                {(activeReview.gaps.length > 0 ||
                  activeReview.contradictions.length > 0) && (
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3 space-y-1.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      Gaps &amp; Contradictions
                    </p>
                    {activeReview.gaps.map((g, i) => (
                      <p key={`g-${i}`} className="text-[11px]">
                        · {g}
                      </p>
                    ))}
                    {activeReview.contradictions.map((c, i) => (
                      <p
                        key={`c-${i}`}
                        className="text-[11px] text-zinc-600 dark:text-zinc-400"
                      >
                        · Conflict: {c}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            )}

            <CitationMarkdown
              content={activeReview.content}
              citations={activeReview.citations}
              activeCitation={activeCitation}
              onCitationClick={onCitationClick}
            />

            {/* Inline Refinement */}
            <form
              onSubmit={handleRefine}
              className="pt-3 border-t border-zinc-200 dark:border-zinc-800 flex items-center gap-2"
            >
              <input
                type="text"
                value={refineInstruction}
                onChange={(e) => setRefineInstruction(e.target.value)}
                placeholder="Refine this review (e.g., expand methodological trade-offs)..."
                className="flex-1 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 text-xs focus:outline-none focus:border-zinc-950 dark:focus:border-zinc-500"
              />
              <button
                type="submit"
                disabled={refining || !refineInstruction.trim()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              >
                {refining ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Wand2 className="w-3.5 h-3.5" />
                )}
                <span>Refine</span>
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
