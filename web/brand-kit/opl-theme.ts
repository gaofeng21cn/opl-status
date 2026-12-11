export type OplExplicitTheme = "light" | "dark";
export type OplCookieTheme = OplExplicitTheme | "system";

export const OPL_THEME_STORAGE_KEY = "opl-theme";
export const OPL_THEME_COOKIE_KEY = "opl_theme";
const LEGACY_THEME_KEYS = ["color-scheme", "opl-netfleet-cloud-theme"] as const;

const SUITE_SUBDOMAINS = new Set([
  "www",
  "cloud",
  "workspace",
  "gateway",
  "link",
  "remote",
  "mailx",
  "desk",
  "netfleet",
  "status",
]);

export function resolveOplCookieDomain(hostname: string): string {
  const host = (hostname || "").trim().toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".github.io") ||
    host.endsWith(".run.app") ||
    host.endsWith(".workers.dev") ||
    /^[0-9.]+$/.test(host) ||
    host.includes(":")
  ) {
    return "";
  }
  const parts = host.split(".");
  if (parts.length >= 3 && SUITE_SUBDOMAINS.has(parts[0]!)) {
    return `.${parts.slice(1).join(".")}`;
  }
  if (parts.length === 2) {
    return `.${host}`;
  }
  return "";
}

export function readOplThemeCookie(): OplCookieTheme | null {
  if (typeof document === "undefined" || typeof document.cookie !== "string") {
    return null;
  }
  const match = document.cookie.match(/(?:^|;\s*)opl_theme=(light|dark|system)(?:;|$)/);
  return match ? (match[1] as OplCookieTheme) : null;
}

export function writeOplThemeCookie(value: OplCookieTheme): void {
  if (typeof document === "undefined") return;
  try {
    const host = typeof location !== "undefined" ? location.hostname || "" : "";
    const cookieDomain = resolveOplCookieDomain(host);
    const isHttps = typeof location !== "undefined" && location.protocol === "https:";
    const domainPart = cookieDomain ? `; Domain=${cookieDomain}` : "";
    const securePart = cookieDomain || isHttps ? "; Secure" : "";
    document.cookie = `${OPL_THEME_COOKIE_KEY}=${value}${domainPart}; Path=/; Max-Age=31536000; SameSite=Lax${securePart}`;
  } catch {
    // Ignore restricted cookie contexts.
  }
}

export function persistOplThemeChoice(choice: OplExplicitTheme | null): void {
  try {
    if (choice === "light" || choice === "dark") {
      localStorage.setItem(OPL_THEME_STORAGE_KEY, choice);
      localStorage.removeItem("color-scheme");
      writeOplThemeCookie(choice);
    } else {
      localStorage.removeItem(OPL_THEME_STORAGE_KEY);
      localStorage.removeItem("color-scheme");
      writeOplThemeCookie("system");
    }
  } catch {
    writeOplThemeCookie(choice ?? "system");
  }
}

export function readStoredOplTheme(): OplExplicitTheme | null {
  const cookieTheme = readOplThemeCookie();
  if (cookieTheme === "light" || cookieTheme === "dark") {
    try {
      localStorage.setItem(OPL_THEME_STORAGE_KEY, cookieTheme);
    } catch {
      // Ignore storage restrictions.
    }
    return cookieTheme;
  }
  if (cookieTheme === "system") {
    try {
      localStorage.removeItem(OPL_THEME_STORAGE_KEY);
      localStorage.removeItem("color-scheme");
    } catch {
      // Ignore storage restrictions.
    }
    return null;
  }
  try {
    const direct = localStorage.getItem(OPL_THEME_STORAGE_KEY);
    if (direct === "light" || direct === "dark") {
      writeOplThemeCookie(direct);
      return direct;
    }
    for (const legacyKey of LEGACY_THEME_KEYS) {
      const legacy = localStorage.getItem(legacyKey);
      if (legacy === "light" || legacy === "dark") {
        localStorage.setItem(OPL_THEME_STORAGE_KEY, legacy);
        writeOplThemeCookie(legacy);
        return legacy;
      }
    }
  } catch {
    // Ignore restricted storage contexts.
  }
  return null;
}

export function initOplThemeToggle(themeToggle: HTMLButtonElement | null): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  const media = window.matchMedia("(prefers-color-scheme: dark)");

  const resolveEffective = (stored: OplExplicitTheme | null): OplExplicitTheme => {
    if (stored === "light" || stored === "dark") return stored;
    return media.matches ? "dark" : "light";
  };

  const syncThemeToggleLabel = (effective: OplExplicitTheme) => {
    if (!themeToggle) return;
    const isEn = document.documentElement.lang === "en";
    const label =
      effective === "dark"
        ? isEn
          ? "Dark theme active, switch to light"
          : "当前深色外观，点击切换为浅色"
        : isEn
          ? "Light theme active, switch to dark"
          : "当前浅色外观，点击切换为深色";
    themeToggle.setAttribute("aria-label", label);
    themeToggle.setAttribute("title", label);
  };

  const applyEffectiveTheme = (stored: OplExplicitTheme | null) => {
    if (meta) {
      meta.content = stored ?? "light dark";
    }
    const effective = resolveEffective(stored);
    document.documentElement.dataset.theme = effective;
    syncThemeToggleLabel(effective);
  };

  applyEffectiveTheme(readStoredOplTheme());
  window.addEventListener("opl-lang-change", () => {
    syncThemeToggleLabel(resolveEffective(readStoredOplTheme()));
  });

  if (themeToggle) {
    themeToggle.addEventListener("click", () => {
      const curStored = readStoredOplTheme();
      const renderedDark = resolveEffective(curStored) === "dark";
      const target: OplExplicitTheme = renderedDark ? "light" : "dark";
      const systemPrefers: OplExplicitTheme = media.matches ? "dark" : "light";
      if (target === systemPrefers) {
        persistOplThemeChoice(null);
        applyEffectiveTheme(null);
      } else {
        persistOplThemeChoice(target);
        applyEffectiveTheme(target);
      }
    });
  }

  media.addEventListener?.("change", () => {
    if (!readStoredOplTheme()) {
      applyEffectiveTheme(null);
    }
  });

  window.addEventListener("storage", (e) => {
    if (e.key === OPL_THEME_STORAGE_KEY || e.key === "color-scheme") {
      applyEffectiveTheme(readStoredOplTheme());
    }
  });
}
