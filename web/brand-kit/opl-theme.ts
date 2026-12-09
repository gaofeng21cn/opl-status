export type OplExplicitTheme = "light" | "dark";

export const OPL_THEME_STORAGE_KEY = "opl-theme";
const LEGACY_THEME_KEYS = ["color-scheme", "opl-netfleet-cloud-theme"] as const;

export function readStoredOplTheme(): OplExplicitTheme | null {
  try {
    const direct = localStorage.getItem(OPL_THEME_STORAGE_KEY);
    if (direct === "light" || direct === "dark") {
      return direct;
    }
    for (const legacyKey of LEGACY_THEME_KEYS) {
      const legacy = localStorage.getItem(legacyKey);
      if (legacy === "light" || legacy === "dark") {
        localStorage.setItem(OPL_THEME_STORAGE_KEY, legacy);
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

  const applyEffectiveTheme = (stored: OplExplicitTheme | null) => {
    if (meta) {
      meta.content = stored ?? "light dark";
    }
    const effective = resolveEffective(stored);
    document.documentElement.dataset.theme = effective;
    if (themeToggle) {
      const label = effective === "dark" ? "当前深色外观，点击切换为浅色" : "当前浅色外观，点击切换为深色";
      themeToggle.setAttribute("aria-label", label);
      themeToggle.setAttribute("title", label);
    }
  };

  applyEffectiveTheme(readStoredOplTheme());

  if (themeToggle) {
    themeToggle.addEventListener("click", () => {
      const curStored = readStoredOplTheme();
      const renderedDark = resolveEffective(curStored) === "dark";
      const target: OplExplicitTheme = renderedDark ? "light" : "dark";
      const systemPrefers: OplExplicitTheme = media.matches ? "dark" : "light";
      try {
        if (target === systemPrefers) {
          localStorage.removeItem(OPL_THEME_STORAGE_KEY);
          localStorage.removeItem("color-scheme");
          applyEffectiveTheme(null);
        } else {
          localStorage.setItem(OPL_THEME_STORAGE_KEY, target);
          localStorage.removeItem("color-scheme");
          applyEffectiveTheme(target);
        }
      } catch {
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
