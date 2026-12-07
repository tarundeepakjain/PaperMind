"use client";

import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ThemePreference } from "@/types";

const STORAGE_KEY = "papermind-theme";

interface ThemeContextValue {
  preference: ThemePreference;
  resolvedTheme: "light" | "dark";
  setPreference: (pref: ThemePreference) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  preference: "system",
  resolvedTheme: "light",
  setPreference: () => {},
});

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  // Always start with "system" / "light" so SSR HTML matches initial client hydration
  const [preference, setPreferenceState] = useState<ThemePreference>("system");
  const [systemTheme, setSystemTheme] = useState<"light" | "dark">("light");
  const hydratedRef = useRef(false);

  const resolvedTheme: "light" | "dark" =
    preference === "system" ? systemTheme : preference;

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const syncInitial = () => {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === "light" || saved === "dark" || saved === "system") {
        setPreferenceState(saved);
      }
      setSystemTheme(media.matches ? "dark" : "light");
      hydratedRef.current = true;
    };

    const raf = requestAnimationFrame(syncInitial);
    const updateSystem = () => {
      setSystemTheme(media.matches ? "dark" : "light");
    };
    media.addEventListener("change", updateSystem);
    return () => {
      cancelAnimationFrame(raf);
      media.removeEventListener("change", updateSystem);
    };
  }, []);

  useEffect(() => {
    if (!hydratedRef.current) return;
    const root = document.documentElement;
    if (resolvedTheme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
  }, [resolvedTheme]);

  const setPreference = (pref: ThemePreference) => {
    hydratedRef.current = true;
    setPreferenceState(pref);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEY, pref);
    }
  };

  return (
    <ThemeContext.Provider value={{ preference, resolvedTheme, setPreference }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
