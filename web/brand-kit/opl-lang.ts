import { resolveOplCookieDomain } from "./opl-theme.ts";

export { resolveOplCookieDomain };

export type OplLang = "zh-CN" | "en";

export const OPL_LANG_STORAGE_KEY = "opl-lang";
export const OPL_LANG_COOKIE_KEY = "opl_lang";
export const OPL_LANG_CHANGE_EVENT = "opl-lang-change";

let activeLang: OplLang | null = null;
let listenersBound = false;

export function normalizeOplLang(raw: string | null | undefined): OplLang | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "en" || trimmed.startsWith("en-")) return "en";
  if (trimmed === "zh" || trimmed === "zh-cn" || trimmed.startsWith("zh-")) return "zh-CN";
  return null;
}

export function readOplLangCookie(): OplLang | null {
  if (typeof document === "undefined" || typeof document.cookie !== "string") {
    return null;
  }
  const match = document.cookie.match(/(?:^|;\s*)opl_lang=([^;]+)(?:;|$)/);
  return match ? normalizeOplLang(decodeURIComponent(match[1]!)) : null;
}

export function writeOplLangCookie(lang: OplLang): void {
  if (typeof document === "undefined") return;
  try {
    const host = typeof location !== "undefined" ? location.hostname || "" : "";
    const cookieDomain = resolveOplCookieDomain(host);
    const isHttps = typeof location !== "undefined" && location.protocol === "https:";
    const domainPart = cookieDomain ? `; Domain=${cookieDomain}` : "";
    const securePart = cookieDomain || isHttps ? "; Secure" : "";
    document.cookie = `${OPL_LANG_COOKIE_KEY}=${lang}${domainPart}; Path=/; Max-Age=31536000; SameSite=Lax${securePart}`;
  } catch {
    // Ignore restricted cookie contexts.
  }
}

function applyDocumentLang(lang: OplLang): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  document.documentElement.lang = lang;
  document.documentElement.dataset.lang = lang;
}

/**
 * Resolves initial language with strict Chinese (`zh-CN`) default.
 * Never auto-switches to English based on `navigator.language` so first-time
 * visitors always receive the canonical Chinese experience unless they
 * explicitly switch (or follow an explicit `?lang=en` link).
 */
function detectInitialOplLang(): OplLang {
  try {
    if (typeof window !== "undefined" && window.location?.search) {
      const param = normalizeOplLang(new URLSearchParams(window.location.search).get("lang"));
      if (param) {
        try {
          window.localStorage?.setItem(OPL_LANG_STORAGE_KEY, param);
        } catch {
          // Ignore storage restrictions.
        }
        writeOplLangCookie(param);
        return param;
      }
    }
    const cookieLang = readOplLangCookie();
    if (cookieLang) {
      try {
        window.localStorage?.setItem(OPL_LANG_STORAGE_KEY, cookieLang);
      } catch {
        // Ignore storage restrictions.
      }
      return cookieLang;
    }
    if (typeof window !== "undefined" && window.localStorage) {
      const saved = normalizeOplLang(window.localStorage.getItem(OPL_LANG_STORAGE_KEY));
      if (saved) {
        writeOplLangCookie(saved);
        return saved;
      }
    }
  } catch {
    // Ignore SSR / test environment storage access errors.
  }
  return "zh-CN";
}

function ensureGlobalSyncListeners(): void {
  if (listenersBound || typeof window === "undefined") return;
  listenersBound = true;
  window.addEventListener("storage", (e) => {
    if (e.key === OPL_LANG_STORAGE_KEY) {
      const next = normalizeOplLang(e.newValue) ?? readOplLangCookie() ?? "zh-CN";
      if (next !== activeLang) {
        activeLang = next;
        applyDocumentLang(next);
        window.dispatchEvent(new CustomEvent<OplLang>(OPL_LANG_CHANGE_EVENT, { detail: next }));
      }
    }
  });
}

export function getOplLang(): OplLang {
  ensureGlobalSyncListeners();
  if (!activeLang) {
    activeLang = detectInitialOplLang();
    applyDocumentLang(activeLang);
  }
  return activeLang;
}

export function resetCachedOplLangForTests(): void {
  activeLang = null;
}

export function setOplLang(next: OplLang): OplLang {
  ensureGlobalSyncListeners();
  const prev = activeLang;
  activeLang = next;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(OPL_LANG_STORAGE_KEY, next);
    }
  } catch {
    // Ignore storage restrictions.
  }
  writeOplLangCookie(next);
  applyDocumentLang(next);
  if (typeof window !== "undefined" && prev !== next) {
    window.dispatchEvent(new CustomEvent<OplLang>(OPL_LANG_CHANGE_EVENT, { detail: next }));
  }
  return next;
}

export function toggleOplLang(): OplLang {
  return setOplLang(getOplLang() === "zh-CN" ? "en" : "zh-CN");
}

export function oplTr(zhText: string, enText: string): string {
  return getOplLang() === "en" ? enText : zhText;
}

export function onOplLangChange(listener: (lang: OplLang) => void): () => void {
  ensureGlobalSyncListeners();
  if (typeof window === "undefined") return () => {};
  const handler = () => listener(getOplLang());
  window.addEventListener(OPL_LANG_CHANGE_EVENT, handler);
  return () => window.removeEventListener(OPL_LANG_CHANGE_EVENT, handler);
}

export function syncOplLangButton(btn: HTMLButtonElement | null): void {
  if (!btn) return;
  const lang = getOplLang();
  btn.textContent = lang === "en" ? "中文" : "EN";
  const label = lang === "en" ? "切换为简体中文" : "Switch to English";
  btn.setAttribute("aria-label", label);
  btn.setAttribute("title", label);
  btn.dataset.lang = lang;
}

export function initOplLangToggle(
  btn: HTMLButtonElement | null,
  onChange?: (lang: OplLang) => void,
): void {
  applyDocumentLang(getOplLang());
  syncOplLangButton(btn);
  onOplLangChange((lang) => {
    syncOplLangButton(btn);
    onChange?.(lang);
  });
  if (btn && btn.dataset.oplLangBound !== "true") {
    btn.dataset.oplLangBound = "true";
    btn.addEventListener("click", () => {
      toggleOplLang();
      syncOplLangButton(btn);
    });
  }
}
