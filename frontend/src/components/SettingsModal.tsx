"use client";

import React, { useEffect } from "react";
import { X, LogOut, ShieldCheck, Cpu, Palette, User } from "lucide-react";
import { ThemeToggle } from "@/components/ThemeToggle";
import type { LLMModel } from "@/types";

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  userEmail: string;
  models: LLMModel[];
  selectedModel: string;
  onSelectDefaultModel: (modelId: string) => void;
  documentCount: number;
  onSignOut: () => void;
}

export function SettingsModal({
  open,
  onClose,
  userEmail,
  models,
  selectedModel,
  onSelectDefaultModel,
  documentCount,
  onSignOut,
}: SettingsModalProps) {
  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-xl overflow-hidden animate-fade-in"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <div>
            <h2
              id="settings-title"
              className="text-sm font-semibold text-zinc-950 dark:text-zinc-50"
            >
              Workspace Settings
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Appearance, model defaults, and account
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5">
          {/* Theme */}
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-start gap-2.5">
              <Palette className="w-4 h-4 text-zinc-500 dark:text-zinc-400 mt-0.5" />
              <div>
                <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                  Theme
                </p>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Saved automatically across sessions
                </p>
              </div>
            </div>
            <ThemeToggle />
          </div>

          <div className="h-px bg-zinc-100 dark:bg-zinc-800" />

          {/* Default Model */}
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-zinc-500 dark:text-zinc-400" />
              <label
                htmlFor="settings-model-select"
                className="text-xs font-medium text-zinc-900 dark:text-zinc-100"
              >
                Preferred Gemini Model
              </label>
            </div>
            <select
              id="settings-model-select"
              value={selectedModel}
              onChange={(e) => onSelectDefaultModel(e.target.value)}
              disabled={models.length === 0}
              className="w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-950 dark:focus:border-zinc-500"
            >
              {models.length === 0 ? (
                <option value="">No models available</option>
              ) : (
                models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.id})
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="h-px bg-zinc-100 dark:bg-zinc-800" />

          {/* Storage & Account */}
          <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-2 text-zinc-600 dark:text-zinc-400">
                <User className="w-3.5 h-3.5" />
                Account
              </span>
              <span className="font-medium text-zinc-900 dark:text-zinc-100 truncate max-w-[220px]">
                {userEmail}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-2 text-zinc-600 dark:text-zinc-400">
                <ShieldCheck className="w-3.5 h-3.5" />
                Private PDF Storage
              </span>
              <span className="font-medium text-zinc-900 dark:text-zinc-100">
                {documentCount} document{documentCount === 1 ? "" : "s"} stored
              </span>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/50 flex items-center justify-between">
          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign out
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-medium hover:bg-zinc-800 dark:hover:bg-white transition-colors cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
