import { getOplLang, onOplLangChange, oplTr } from "./opl-lang.ts";

export type OplAppId =
  | "portal"
  | "docs"
  | "cloud"
  | "gateway"
  | "link"
  | "mailx"
  | "desk"
  | "netfleet"
  | "status";

export interface OplSuiteProduct {
  id: Exclude<OplAppId, "portal" | "docs" | "status">;
  name: string;
  desc: string;
  descEn: string;
  subdomain: string;
  svgPath: string;
}

export const OPL_SUITE_PRODUCTS: ReadonlyArray<OplSuiteProduct> = [
  { id: "cloud", name: "Cloud", desc: "云端空间", descEn: "Cloud Workspace", subdomain: "cloud", svgPath: `<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>` },
  { id: "gateway", name: "Gateway", desc: "模型网关", descEn: "Model Gateway", subdomain: "gateway", svgPath: `<path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"/><path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/>` },
  { id: "link", name: "Link", desc: "跨设备工作台", descEn: "Cross-Device Workbench", subdomain: "link", svgPath: `<rect width="14" height="8" x="5" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6 18h2"/><path d="M12 18h6"/>` },
  { id: "mailx", name: "MailX", desc: "智能邮箱", descEn: "AI Mail Client", subdomain: "mailx", svgPath: `<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>` },
  { id: "desk", name: "Desk", desc: "远程桌面", descEn: "Remote Desktop", subdomain: "desk", svgPath: `<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>` },
  { id: "netfleet", name: "NetFleet", desc: "智能网络", descEn: "Smart Network", subdomain: "netfleet", svgPath: `<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>` },
];

const NINE_DOT_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.25" cy="3.25" r="1.35"/><circle cx="8" cy="3.25" r="1.35"/><circle cx="12.75" cy="3.25" r="1.35"/><circle cx="3.25" cy="8" r="1.35"/><circle cx="8" cy="8" r="1.35"/><circle cx="12.75" cy="8" r="1.35"/><circle cx="3.25" cy="12.75" r="1.35"/><circle cx="8" cy="12.75" r="1.35"/><circle cx="12.75" cy="12.75" r="1.35"/></svg>`;
let seq = 0;

function resolveDefaultRootDomain(): string {
  if (typeof location !== "undefined" && location.hostname) {
    const h = location.hostname.trim().toLowerCase();
    const parts = h.split(".");
    if (parts.length >= 2 && h !== "localhost" && !h.endsWith(".localhost") && !/^[0-9.]+$/.test(h)) {
      return parts.slice(-2).join(".");
    }
  }
  return "example.com";
}

export function initOplAppSwitcher(
  scope: ParentNode = document,
  opts: { current?: OplAppId; rootDomain?: string } = {},
): void {
  const rootDomain = (opts.rootDomain || resolveDefaultRootDomain()).trim() || "example.com";

  for (const container of scope.querySelectorAll<HTMLElement>("[data-opl-switcher]")) {
    if (container.dataset.oplHydrated === "true") continue;
    container.dataset.oplHydrated = "true";

    const current = (opts.current || (container.dataset.current as OplAppId | undefined) || "portal") as OplAppId;
    const panelId = `opl-switcher-panel-${++seq}`;
    const isEn = () => getOplLang() === "en";
    const curAttr = (match: boolean) => (match ? ' aria-current="page"' : "");
    const curCls = (match: boolean) => (match ? " is-current" : "");

    const itemsHtml = OPL_SUITE_PRODUCTS.map((item) => {
      const active = item.id === current;
      return `<a class="opl-switcher__item${curCls(active)}" href="https://${item.subdomain}.${rootDomain}" data-opl-prod="${item.id}"${curAttr(active)}>
        <span class="opl-switcher__glyph" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${item.svgPath}</svg></span>
        <span class="opl-switcher__copy"><span class="opl-switcher__name">${item.name}</span><span class="opl-switcher__desc">${isEn() ? item.descEn : item.desc}</span></span>
      </a>`;
    }).join("");

    container.innerHTML = `
      <button type="button" class="opl-switcher__btn" popovertarget="${panelId}" aria-haspopup="dialog" aria-expanded="false">${NINE_DOT_SVG}</button>
      <div id="${panelId}" class="opl-switcher__panel" popover="auto" role="dialog">
        <div class="opl-switcher__caption"></div>
        <div class="opl-switcher__grid">${itemsHtml}</div>
        <div class="opl-switcher__foot">
          <a class="opl-switcher__foot-link${curCls(current === "portal")}" href="https://${rootDomain}" data-opl-foot="home"${curAttr(current === "portal")}><span></span></a>
          <a class="opl-switcher__foot-link${curCls(current === "docs")}" href="https://${rootDomain}/docs/" data-opl-foot="docs"${curAttr(current === "docs")}><span></span></a>
          <a class="opl-switcher__foot-link${curCls(current === "status")}" href="https://status.${rootDomain}" data-opl-foot="status"${curAttr(current === "status")}><span class="opl-switcher__status-dot" aria-hidden="true"></span><span></span></a>
        </div>
      </div>`;

    const btn = container.querySelector<HTMLButtonElement>(".opl-switcher__btn")!;
    const panel = container.querySelector<HTMLElement>(".opl-switcher__panel")!;
    const links = Array.from(panel.querySelectorAll<HTMLAnchorElement>("a[href]"));
    const supportsPopover = typeof panel.showPopover === "function";

    const syncCopy = () => {
      const btnLabel = oplTr("切换 One Person Lab 产品", "Switch One Person Lab apps");
      const suiteLabel = oplTr("One Person Lab 产品矩阵", "One Person Lab Suite");
      btn.setAttribute("aria-label", btnLabel);
      btn.setAttribute("title", btnLabel);
      panel.setAttribute("aria-label", suiteLabel);
      panel.querySelector(".opl-switcher__caption")!.textContent = suiteLabel;
      for (const prod of OPL_SUITE_PRODUCTS) {
        const el = panel.querySelector<HTMLElement>(`[data-opl-prod="${prod.id}"] .opl-switcher__desc`);
        if (el) el.textContent = isEn() ? prod.descEn : prod.desc;
      }
      panel.querySelector('[data-opl-foot="home"] span')!.textContent =
        current === "portal" ? oplTr("总站首页", "OPL Home") : oplTr("← 总站首页", "← OPL Home");
      panel.querySelector('[data-opl-foot="docs"] span')!.textContent = oplTr("使用教程", "Tutorials");
      panel.querySelector('[data-opl-foot="status"] span:last-child')!.textContent = oplTr("服务状态", "System Status");
    };
    syncCopy();
    onOplLangChange(syncCopy);

    if (supportsPopover) {
      panel.addEventListener("toggle", (ev) => {
        const open = (ev as ToggleEvent).newState === "open";
        btn.setAttribute("aria-expanded", String(open));
      });
    } else {
      const setOpen = (open: boolean) => {
        panel.classList.toggle("is-open", open);
        btn.setAttribute("aria-expanded", String(open));
      };
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        setOpen(!panel.classList.contains("is-open"));
      });
      document.addEventListener("pointerdown", (ev) => {
        if (panel.classList.contains("is-open") && ev.target instanceof Node && !container.contains(ev.target)) {
          setOpen(false);
        }
      });
    }

    panel.addEventListener("keydown", (ev) => {
      const idx = links.indexOf(document.activeElement as HTMLAnchorElement);
      if (idx === -1) return;
      const delta = ev.key === "ArrowRight" ? 1 : ev.key === "ArrowLeft" ? -1 : ev.key === "ArrowDown" ? 2 : ev.key === "ArrowUp" ? -2 : 0;
      if (!delta) return;
      ev.preventDefault();
      links[(idx + delta + links.length) % links.length]?.focus();
    });
  }
}
