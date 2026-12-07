"use client";

import React from "react";
import { BookOpen } from "lucide-react";

export default function Home() {
  return (
    <div className="flex flex-col flex-1 items-center justify-center min-h-screen bg-white text-zinc-950 dark:bg-zinc-950 dark:text-zinc-50 font-sans">
      <div className="flex flex-col items-center select-none text-center">
        <div className="w-11 h-11 rounded-lg bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950 flex items-center justify-center mb-4 border border-zinc-200 dark:border-zinc-800">
          <BookOpen className="w-5 h-5" />
        </div>
        <h1 className="text-xl font-semibold tracking-tight">PaperMind</h1>
        <p className="text-zinc-500 dark:text-zinc-400 mt-1.5 text-xs">
          Loading workspace...
        </p>
      </div>
    </div>
  );
}
