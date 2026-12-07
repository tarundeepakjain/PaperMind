"use client";

import React, { useEffect, useState } from "react";
import {
  Calendar,
  FileText,
  GitCompare,
  Loader2,
  SearchCheck,
  Sparkles,
} from "lucide-react";
import {
  extractDocumentMethodology,
  fetchResearchTimeline,
  runResearchAnalysis,
} from "@/lib/api";
import { CitationMarkdown } from "@/components/CitationMarkdown";
import { ErrorBanner } from "@/components/ErrorBanner";
import type {
  Citation,
  DocumentMeta,
  ResearchAnalysisMode,
  ResearchAnalysisResult,
  TimelinePaper,
} from "@/types";

interface ResearchAnalyzePanelProps {
  documents: DocumentMeta[];
  selectedDocIds: string[];
  activeCitation: Citation | null;
  onCitationClick: (citation: Citation) => void;
  onOpenDocument: (doc: DocumentMeta) => void;
}

const MODES: {
  id: ResearchAnalysisMode | "timeline" | "methodology";
  label: string;
  desc: string;
}[] = [
  {
    id: "compare",
    label: "Compare Papers",
    desc: "Compare objectives, methodologies, datasets, algorithms, metrics, results, and limitations.",
  },
  {
    id: "gaps",
    label: "Research Gaps",
    desc: "Detect unexplored areas, limitations, and open opportunities across papers.",
  },
  {
    id: "verify_claim",
    label: "Verify Claim",
    desc: "Find supporting and contradicting evidence for a specific hypothesis or claim.",
  },
  {
    id: "contradictions",
    label: "Contradictions",
    desc: "Highlight conflicting findings or conclusions across selected papers.",
  },
  {
    id: "related_work",
    label: "Related Work",
    desc: "Synthesize a structured Related Work section from your uploaded papers.",
  },
  {
    id: "methodology",
    label: "Methodology Matrix",
    desc: "Extract datasets, algorithms, evaluation metrics, and findings per paper.",
  },
  {
    id: "timeline",
    label: "Timeline",
    desc: "Organize papers chronologically to trace how methods evolved over time.",
  },
];

export function ResearchAnalyzePanel({
  documents,
  selectedDocIds,
  activeCitation,
  onCitationClick,
  onOpenDocument,
}: ResearchAnalyzePanelProps) {
  const [activeTab, setActiveTab] = useState<
    ResearchAnalysisMode | "timeline" | "methodology"
  >("compare");
  const [claimOrTopic, setClaimOrTopic] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ResearchAnalysisResult | null>(null);
  const [timeline, setTimeline] = useState<TimelinePaper[]>([]);
  const [extractingId, setExtractingId] = useState<string | null>(null);
  const [summariesMap, setSummariesMap] = useState<
    Record<string, DocumentMeta["structured_summary"]>
  >({});

  const targetDocs =
    selectedDocIds.length > 0
      ? documents.filter((d) => selectedDocIds.includes(d.id))
      : documents;

  useEffect(() => {
    if (activeTab === "timeline") {
      fetchResearchTimeline(
        selectedDocIds.length > 0 ? selectedDocIds : undefined
      )
        .then(setTimeline)
        .catch((err) =>
          setError(
            err instanceof Error ? err.message : "Failed to load timeline."
          )
        );
    }
  }, [activeTab, selectedDocIds]);

  const handleRunAnalysis = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (
      activeTab === "timeline" ||
      activeTab === "methodology" ||
      documents.length === 0
    ) {
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await runResearchAnalysis({
        mode: activeTab,
        document_ids: selectedDocIds.length > 0 ? selectedDocIds : null,
        query_or_claim: claimOrTopic,
      });
      setResult(res);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Research analysis failed."
      );
    } finally {
      setLoading(false);
    }
  };

  const handleExtractMethodology = async (doc: DocumentMeta) => {
    setExtractingId(doc.id);
    setError("");
    try {
      const res = await extractDocumentMethodology(doc.id);
      setSummariesMap((prev) => ({
        ...prev,
        [doc.id]: res.structured_summary,
      }));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Methodology extraction failed."
      );
    } finally {
      setExtractingId(null);
    }
  };

  const activeModeInfo = MODES.find((m) => m.id === activeTab)!;

  return (
    <div className="flex-1 overflow-y-auto px-4 lg:px-6 py-5 scrollbar-thin">
      <div className="max-w-3xl mx-auto space-y-5">
        {/* Tool Selector Pills */}
        <div className="flex flex-wrap gap-1.5">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => {
                setActiveTab(m.id);
                setError("");
              }}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                activeTab === m.id
                  ? "bg-zinc-950 text-white border-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100"
                  : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {/* Scope & Action Card */}
        {activeTab !== "timeline" && activeTab !== "methodology" && (
          <form
            onSubmit={handleRunAnalysis}
            className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs font-semibold">{activeModeInfo.label}</p>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                  {activeModeInfo.desc}
                </p>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-600 dark:text-zinc-300 shrink-0">
                {targetDocs.length} paper{targetDocs.length === 1 ? "" : "s"}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={claimOrTopic}
                onChange={(e) => setClaimOrTopic(e.target.value)}
                placeholder={
                  activeTab === "verify_claim"
                    ? "Enter a specific claim to verify across papers..."
                    : "Optional focus topic or research question..."
                }
                className="flex-1 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-zinc-950 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:border-zinc-950 dark:focus:border-zinc-500"
              />
              <button
                type="submit"
                disabled={
                  loading ||
                  documents.length === 0 ||
                  (activeTab === "verify_claim" && !claimOrTopic.trim())
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium disabled:opacity-40 cursor-pointer shrink-0"
              >
                {loading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : activeTab === "verify_claim" ? (
                  <SearchCheck className="w-3.5 h-3.5" />
                ) : (
                  <GitCompare className="w-3.5 h-3.5" />
                )}
                <span>{loading ? "Analyzing..." : "Run"}</span>
              </button>
            </div>
          </form>
        )}

        {error && (
          <ErrorBanner
            message={error}
            onDismiss={() => setError("")}
            onRetry={
              activeTab !== "timeline" && activeTab !== "methodology"
                ? () => handleRunAnalysis()
                : undefined
            }
          />
        )}

        {/* Analysis Output with Traceable Citations */}
        {activeTab !== "timeline" &&
          activeTab !== "methodology" &&
          result &&
          result.mode === activeTab && (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 pb-2.5">
                <span className="text-xs font-semibold">
                  Evidence-Linked Analysis
                </span>
                <span className="text-[10px] font-mono text-zinc-400">
                  {result.model}
                </span>
              </div>

              <CitationMarkdown
                content={result.content}
                citations={result.citations}
                activeCitation={activeCitation}
                onCitationClick={onCitationClick}
              />

              {result.citations.length > 0 && (
                <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap gap-1.5">
                  {result.citations.map((cit) => (
                    <button
                      key={cit.source_number}
                      type="button"
                      onClick={() => onCitationClick(cit)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-[10px] hover:border-zinc-400 cursor-pointer"
                    >
                      <span className="font-mono font-semibold">
                        [{cit.source_number}]
                      </span>
                      <span className="truncate max-w-[140px]">
                        {cit.filename.replace(/\.pdf$/i, "")}
                      </span>
                      <span className="opacity-60">p.{cit.page_number}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

        {/* Methodology Matrix View */}
        {activeTab === "methodology" && (
          <div className="space-y-3">
            {targetDocs.length === 0 ? (
              <p className="text-xs text-zinc-500 py-10 text-center">
                Upload PDFs in the sidebar to extract methodologies.
              </p>
            ) : (
              targetDocs.map((doc) => {
                const summary =
                  summariesMap[doc.id] ?? doc.structured_summary ?? null;
                return (
                  <div
                    key={doc.id}
                    className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 p-4 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenDocument(doc)}
                        className="flex items-center gap-2 text-xs font-semibold hover:underline text-left truncate cursor-pointer"
                      >
                        <FileText className="w-3.5 h-3.5 shrink-0 text-zinc-500" />
                        <span className="truncate">
                          {doc.title || doc.filename}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={extractingId === doc.id}
                        onClick={() => handleExtractMethodology(doc)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-zinc-200 dark:border-zinc-700 text-[11px] font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
                      >
                        {extractingId === doc.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Sparkles className="w-3 h-3" />
                        )}
                        <span>{summary ? "Refresh" : "Extract"}</span>
                      </button>
                    </div>

                    {summary ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px] pt-1">
                        <div>
                          <p className="font-semibold text-zinc-500 uppercase text-[10px]">
                            Methodology
                          </p>
                          <p className="text-zinc-800 dark:text-zinc-200 mt-0.5">
                            {summary.methodology || "Not specified"}
                          </p>
                        </div>
                        <div>
                          <p className="font-semibold text-zinc-500 uppercase text-[10px]">
                            Datasets &amp; Metrics
                          </p>
                          <p className="text-zinc-800 dark:text-zinc-200 mt-0.5">
                            {[
                              ...(summary.datasets || []),
                              ...(summary.evaluation_metrics || []),
                            ].join(", ") || "Not specified"}
                          </p>
                        </div>
                        <div>
                          <p className="font-semibold text-zinc-500 uppercase text-[10px]">
                            Algorithms
                          </p>
                          <p className="text-zinc-800 dark:text-zinc-200 mt-0.5">
                            {(summary.algorithms || []).join(", ") ||
                              "Not specified"}
                          </p>
                        </div>
                        <div>
                          <p className="font-semibold text-zinc-500 uppercase text-[10px]">
                            Key Findings
                          </p>
                          <p className="text-zinc-800 dark:text-zinc-200 mt-0.5">
                            {(summary.findings || []).join(" · ") ||
                              "Not specified"}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <p className="text-[11px] text-zinc-500">
                        Click Extract to analyze objectives, datasets,
                        algorithms, metrics, and findings.
                      </p>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Research Timeline View */}
        {activeTab === "timeline" && (
          <div className="space-y-3">
            {timeline.length === 0 ? (
              <p className="text-xs text-zinc-500 py-10 text-center">
                No papers available for timeline view yet.
              </p>
            ) : (
              <div className="border-l-2 border-zinc-200 dark:border-zinc-800 pl-4 space-y-4 ml-2">
                {timeline.map((paper) => (
                  <div key={paper.id} className="relative">
                    <div className="absolute -left-[21px] top-1.5 w-2.5 h-2.5 rounded-full bg-zinc-950 dark:bg-zinc-100 border-2 border-white dark:border-zinc-950" />
                    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 p-3.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold text-zinc-600 dark:text-zinc-300">
                          <Calendar className="w-3 h-3" />
                          {paper.publication_year ?? "Year unknown"}
                        </span>
                        {paper.venue && (
                          <span className="text-[10px] text-zinc-500 truncate">
                            {paper.venue}
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-semibold text-zinc-950 dark:text-zinc-100">
                        {paper.title}
                      </p>
                      {paper.authors.length > 0 && (
                        <p className="text-[11px] text-zinc-500">
                          {paper.authors.join(", ")}
                        </p>
                      )}
                      {paper.structured_summary?.methodology && (
                        <p className="text-[11px] text-zinc-700 dark:text-zinc-300 pt-1">
                          <strong>Method:</strong>{" "}
                          {paper.structured_summary.methodology}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
