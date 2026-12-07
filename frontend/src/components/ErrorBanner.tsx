"use client";

import React from "react";
import { AlertCircle, Clock, RefreshCw, X } from "lucide-react";

interface ErrorBannerProps {
  message: string;
  onDismiss?: () => void;
  onRetry?: () => void;
  fallbackModelLabel?: string;
  onSwitchFallbackModel?: () => void;
  compact?: boolean;
}

function classifyError(message: string): {
  title: string;
  isRateLimit: boolean;
} {
  const lower = message.toLowerCase();
  if (
    lower.includes("429") ||
    lower.includes("rate limit") ||
    lower.includes("quota") ||
    lower.includes("resource_exhausted")
  ) {
    return { title: "API Rate Limit / Quota Reached", isRateLimit: true };
  }
  if (
    lower.includes("unavailable") ||
    lower.includes("not supported") ||
    lower.includes("not found")
  ) {
    return { title: "Model Unavailable", isRateLimit: false };
  }
  if (lower.includes("busy") || lower.includes("overloaded") || lower.includes("timeout")) {
    return { title: "Service Temporarily Busy", isRateLimit: true };
  }
  if (lower.includes("authentication") || lower.includes("api_key")) {
    return { title: "Authentication Configuration Error", isRateLimit: false };
  }
  return { title: "Action Failed", isRateLimit: false };
}

export function ErrorBanner({
  message,
  onDismiss,
  onRetry,
  fallbackModelLabel,
  onSwitchFallbackModel,
  compact = false,
}: ErrorBannerProps) {
  if (!message) return null;

  const { title, isRateLimit } = classifyError(message);
  const Icon = isRateLimit ? Clock : AlertCircle;

  return (
    <div
      role="alert"
      className={`rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-red-800 dark:text-red-300 ${
        compact ? "p-2.5 text-[11px]" : "p-3 text-xs"
      }`}
    >
      <div className="flex items-start gap-2">
        <Icon className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
        <div className="flex-1 min-w-0 space-y-1">
          <p className="font-semibold text-red-900 dark:text-red-200 leading-tight">
            {title}
          </p>
          <p className="leading-relaxed text-red-700 dark:text-red-300 break-words">
            {message}
          </p>
          {(onRetry || (onSwitchFallbackModel && fallbackModelLabel)) && (
            <div className="flex items-center gap-2 pt-1 flex-wrap">
              {onSwitchFallbackModel && fallbackModelLabel && (
                <button
                  type="button"
                  onClick={onSwitchFallbackModel}
                  className="px-2 py-1 rounded border border-red-300 dark:border-red-800 bg-white dark:bg-zinc-900 text-red-800 dark:text-red-200 text-[11px] font-medium hover:bg-red-100/70 dark:hover:bg-red-950 cursor-pointer"
                >
                  Switch to {fallbackModelLabel}
                </button>
              )}
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-300 dark:border-red-800 bg-white dark:bg-zinc-900 text-red-800 dark:text-red-200 text-[11px] font-medium hover:bg-red-100/70 dark:hover:bg-red-950 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  Try again
                </button>
              )}
            </div>
          )}
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss error"
            className="p-0.5 rounded opacity-70 hover:opacity-100 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
