"use client";

import React from "react";
import ReactMarkdown from "react-markdown";
import type { Citation } from "@/types";

interface CitationMarkdownProps {
  content: string;
  citations?: Citation[];
  activeCitation?: Citation | null;
  onCitationClick?: (citation: Citation) => void;
}

export function CitationMarkdown({
  content,
  citations = [],
  activeCitation,
  onCitationClick,
}: CitationMarkdownProps) {
  if (citations.length === 0) {
    return (
      <div className="text-sm leading-relaxed space-y-2 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:mt-3 [&_h3]:text-xs [&_h3]:font-semibold [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_table]:w-full [&_table]:text-xs [&_th]:text-left [&_th]:p-1.5 [&_th]:border-b [&_th]:border-zinc-300 [&_th]:dark:border-zinc-700 [&_td]:p-1.5 [&_td]:border-b [&_td]:border-zinc-200 [&_td]:dark:border-zinc-800 [&_code]:font-mono [&_code]:text-xs [&_code]:bg-zinc-100 [&_code]:dark:bg-zinc-800 [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded [&_pre]:p-3 [&_pre]:rounded-lg [&_pre]:bg-zinc-100 [&_pre]:dark:bg-zinc-950 [&_pre]:overflow-x-auto">
        <ReactMarkdown>{content}</ReactMarkdown>
      </div>
    );
  }

  const parts = content.split(/(\[\d+\])/g);
  return (
    <div className="text-sm leading-relaxed [&_h1]:text-base [&_h1]:font-semibold [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:mt-3 [&_h3]:text-xs [&_h3]:font-semibold [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_code]:font-mono [&_code]:text-xs [&_code]:bg-zinc-100 [&_code]:dark:bg-zinc-800 [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded">
      {parts.map((part, idx) => {
        const match = part.match(/^\[(\d+)\]$/);
        if (match) {
          const num = parseInt(match[1], 10);
          const cit = citations.find((c) => c.source_number === num);
          if (cit && onCitationClick) {
            const isActive =
              activeCitation?.document_id === cit.document_id &&
              activeCitation?.page_number === cit.page_number &&
              activeCitation?.source_number === cit.source_number;
            return (
              <button
                key={idx}
                type="button"
                onClick={() => onCitationClick(cit)}
                title={`${cit.filename} · p.${cit.page_number}`}
                className={`inline-flex items-center gap-0.5 mx-0.5 px-1.5 py-0.5 rounded text-[11px] font-semibold font-mono border transition-colors cursor-pointer align-baseline ${
                  isActive
                    ? "bg-zinc-950 text-white border-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100"
                    : "bg-zinc-100 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 border-zinc-300 dark:border-zinc-700 hover:bg-zinc-200 dark:hover:bg-zinc-700"
                }`}
              >
                [{num}]
              </button>
            );
          }
        }
        return (
          <ReactMarkdown key={idx} components={{ p: "span" }}>
            {part}
          </ReactMarkdown>
        );
      })}
    </div>
  );
}
