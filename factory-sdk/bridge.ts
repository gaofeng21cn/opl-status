import type { RawDashboardSnapshot, ThemeMode } from './types.ts';

export const AUTOCAST_VIEW_PROTOCOL = 'opl-autocast-view/v1' as const;

export interface AutoCastHostSyncMessage {
  protocol?: string;
  source?: string;
  type?: string;
  viewId?: string;
  visible?: boolean;
  theme?: 'light' | 'dark' | 'day' | 'night';
  snapshot?: RawDashboardSnapshot | null;
}

const SUITE_SUBDOMAINS = new Set([
  'www', 'cloud', 'workspace', 'gateway', 'link', 'remote', 'mailx', 'desk', 'netfleet', 'status',
]);

function resolveCookieDomain(hostname: string): string {
  const host = (hostname || '').trim().toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.run.app') ||
    host.endsWith('.workers.dev') ||
    /^[0-9.]+$/.test(host) ||
    host.includes(':')
  ) {
    return '';
  }
  const parts = host.split('.');
  if (parts.length >= 3 && SUITE_SUBDOMAINS.has(parts[0]!)) {
    return `.${parts.slice(1).join('.')}`;
  }
  return parts.length === 2 ? `.${host}` : '';
}

export function readOplTheme(): ThemeMode {
  const qTheme = new URLSearchParams(window.location.search).get('theme');
  if (qTheme === 'dark' || qTheme === 'night') return 'night';
  if (qTheme === 'light' || qTheme === 'day') return 'day';
  try {
    const m = document.cookie.match(/(?:^|;\s*)opl_theme=(light|dark|system)(?:;|$)/);
    if (m?.[1] === 'light') return 'day';
    if (m?.[1] === 'dark') return 'night';
    if (m?.[1] !== 'system') {
      const stored = localStorage.getItem('opl-theme');
      if (stored === 'light') return 'day';
      if (stored === 'dark') return 'night';
    }
  } catch {
    // ignore storage errors
  }
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day';
}

export function persistOplTheme(mode: ThemeMode): void {
  const scheme = mode === 'night' ? 'dark' : 'light';
  const sysDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const sysScheme = sysDark ? 'dark' : 'light';
  const isExplicit = scheme !== sysScheme;

  document.documentElement.setAttribute('data-theme', scheme);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) meta.content = isExplicit ? scheme : 'light dark';

  try {
    if (isExplicit) localStorage.setItem('opl-theme', scheme);
    else localStorage.removeItem('opl-theme');
    const domain = resolveCookieDomain(location.hostname);
    const domainPart = domain ? `; Domain=${domain}` : '';
    const securePart = domain || location.protocol === 'https:' ? '; Secure' : '';
    const cookieVal = isExplicit ? scheme : 'system';
    document.cookie = `opl_theme=${cookieVal}${domainPart}; Path=/; Max-Age=31536000; SameSite=Lax${securePart}`;
  } catch {
    // ignore storage errors
  }
}

export function subscribeAutocastHostSync(
  pluginId: string,
  callbacks: {
    onTheme?: (theme: ThemeMode) => void;
    onSnapshot?: (snapshot: RawDashboardSnapshot) => void;
    onVisible?: (visible: boolean) => void;
  },
): () => void {
  const onMessage = (ev: MessageEvent) => {
    if (ev.origin !== window.location.origin) return;
    const msg = ev.data as AutoCastHostSyncMessage | null;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'opl-autocast-sync' || msg.type === 'opl-3d-theme') {
      if (msg.theme === 'dark' || msg.theme === 'night') callbacks.onTheme?.('night');
      else if (msg.theme === 'light' || msg.theme === 'day') callbacks.onTheme?.('day');
    }
    if (msg.type === 'opl-autocast-sync' && typeof msg.visible === 'boolean') {
      callbacks.onVisible?.(msg.visible);
    }
    if (
      (msg.type === 'opl-autocast-sync' || msg.type === 'opl-3d-snapshot') &&
      msg.snapshot &&
      msg.snapshot.conservation_check &&
      Array.isArray(msg.snapshot.nodes)
    ) {
      callbacks.onSnapshot?.(msg.snapshot);
    }
  };

  window.addEventListener('message', onMessage);
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(
        {
          protocol: AUTOCAST_VIEW_PROTOCOL,
          source: 'opl-autocast-view',
          type: 'opl-autocast-view-ready',
          viewId: pluginId,
        },
        window.location.origin,
      );
      window.parent.postMessage({ type: 'opl-3d-ready', viewId: pluginId }, window.location.origin);
    }
  } catch {
    // ignore cross-frame boot edge cases
  }
  return () => window.removeEventListener('message', onMessage);
}
