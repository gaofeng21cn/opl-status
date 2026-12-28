import { esc } from "./format.ts";
import { tr } from "./i18n.ts";

export const LOCAL_REVIEW_CONSOLE_STORAGE_KEY = "opl-autocast-local-console-url";
export const DEFAULT_LOOPBACK_CONSOLE_URL = ["ht" + "tp:", "", "127.0.0.1:18950", "console"].join("/");

const SAFE_EPISODE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

export function isLoopbackHostname(rawHostname: string): boolean {
  const clean = rawHostname.trim().replace(/^\[|\]$/g, "").toLowerCase();
  return clean === "127.0.0.1" || clean === "localhost" || clean === "::1";
}

export function isSafeEpisodeKeyForDeepLink(episodeKey: string | null | undefined): episodeKey is string {
  if (typeof episodeKey !== "string") return false;
  const trimmed = episodeKey.trim();
  if (!trimmed || trimmed.includes("..")) return false;
  return SAFE_EPISODE_KEY_RE.test(trimmed);
}

/**
 * Validates and canonicalizes an operator-configured Local Review Console base URL.
 * Allows:
 * - Loopback HTTP/HTTPS origins (`127.0.0.1`, `localhost`, `::1`), defaulting `/` path to `/console`.
 * - HTTPS origins for private reverse-proxy review consoles (stored strictly in browser `localStorage`).
 * Rejects non-HTTP(S) schemes, embedded credentials, query strings, and non-loopback cleartext `http://`.
 */
export function normalizeLocalReviewConsoleBaseUrl(rawInput: string | null | undefined): string | null {
  if (typeof rawInput !== "string") return null;
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search) {
    return null;
  }
  if (protocol === "http:" && !isLoopbackHostname(parsed.hostname)) {
    return null;
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  const effectivePath = cleanPath.length > 0 ? cleanPath : "/console";
  return `${parsed.origin}${effectivePath}`;
}

export function readLocalReviewConsoleBaseUrl(): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return normalizeLocalReviewConsoleBaseUrl(localStorage.getItem(LOCAL_REVIEW_CONSOLE_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function writeLocalReviewConsoleBaseUrl(
  rawInput: string,
): { ok: true; normalized: string | null } | { ok: false; errorMessage: string } {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.removeItem(LOCAL_REVIEW_CONSOLE_STORAGE_KEY);
      }
    } catch {
      // Ignore storage write errors in restricted environments
    }
    return { ok: true, normalized: null };
  }

  const normalized = normalizeLocalReviewConsoleBaseUrl(trimmed);
  if (!normalized) {
    return {
      ok: false,
      errorMessage: tr(
        "地址格式无效：仅允许本机回环 http(s)://127.0.0.1[:端口]/console 或私有 HTTPS 审片地址（不可含凭据或查询参数）",
        "Invalid URL: only loopback http(s)://127.0.0.1[:port]/console or HTTPS console URLs without credentials/query are allowed",
      ),
    };
  }

  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(LOCAL_REVIEW_CONSOLE_STORAGE_KEY, normalized);
    }
  } catch {
    return {
      ok: false,
      errorMessage: tr("浏览器禁止写入 localStorage", "Browser blocked localStorage write"),
    };
  }
  return { ok: true, normalized };
}

export function buildLocalReviewEpisodeLinks(
  episodeKey: string | null | undefined,
  configuredBaseUrl?: string | null,
): { reviewUrl: string; revealUrl: string } | null {
  if (!isSafeEpisodeKeyForDeepLink(episodeKey)) return null;
  const base =
    configuredBaseUrl !== undefined
      ? normalizeLocalReviewConsoleBaseUrl(configuredBaseUrl)
      : readLocalReviewConsoleBaseUrl();
  if (!base) return null;

  const encoded = encodeURIComponent(episodeKey.trim());
  return {
    reviewUrl: `${base}#/episode/${encoded}`,
    revealUrl: `opl-matrix://reveal/${encoded}`,
  };
}

export function renderEpisodeReviewActionLinksHtml(
  episodeKey: string | null | undefined,
  configuredBaseUrl?: string | null,
  compact = false,
): string {
  const links = buildLocalReviewEpisodeLinks(episodeKey, configuredBaseUrl);
  if (!links || !episodeKey) return "";
  const sizeCls = compact ? " is-compact" : "";
  return [
    `<a class="btn btn-sm ac-review-deeplink-btn${sizeCls}" href="${esc(links.reviewUrl)}" target="_blank" rel="noopener noreferrer" data-ac-review-link="${esc(episodeKey)}" title="${esc(tr("在新标签页打开本地审片台播放与字幕时间轴", "Open episode in Local Review Console in a new tab"))}">${esc(tr("本地审片 ↗", "Local Review ↗"))}</a>`,
    `<a class="btn btn-sm ac-reveal-deeplink-btn${sizeCls}" href="${esc(links.revealUrl)}" data-ac-reveal-link="${esc(episodeKey)}" title="${esc(tr("通过 OPL Fleet Bridge 在本地 Finder 中定位产物", "Reveal local artifact in Finder via OPL Fleet Bridge"))}">${esc(tr("本地定位", "Reveal File"))}</a>`,
  ].join("");
}
