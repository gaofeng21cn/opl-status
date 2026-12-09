export type UiLocale = "zh-CN" | "en";

const LOCALE_STORAGE_KEY = "opl-status-locale";
let activeLocale: UiLocale | null = null;

function detectInitialLocale(): UiLocale {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
      if (saved === "zh-CN" || saved === "en") return saved;
    }
    if (typeof navigator !== "undefined" && typeof navigator.language === "string") {
      return navigator.language.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
    }
  } catch {
    // Ignore storage access errors in SSR/Vitest environments
  }
  return "zh-CN";
}

export function getUiLocale(): UiLocale {
  if (!activeLocale) {
    activeLocale = detectInitialLocale();
  }
  return activeLocale;
}

export function setUiLocale(next: UiLocale): void {
  activeLocale = next;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    }
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.lang = next;
    }
  } catch {
    // Ignore storage write errors
  }
}

export function toggleUiLocale(): UiLocale {
  const next: UiLocale = getUiLocale() === "zh-CN" ? "en" : "zh-CN";
  setUiLocale(next);
  return next;
}

export function tr(zhText: string, enText: string): string {
  return getUiLocale() === "en" ? enText : zhText;
}
