export type OplAppId =
  | "portal"
  | "cloud"
  | "gateway"
  | "remote"
  | "mailx"
  | "desk"
  | "netfleet"
  | "status";

export interface OplSuiteProduct {
  id: Exclude<OplAppId, "portal" | "status">;
  name: string;
  desc: string;
  subdomain: string;
  svgPath: string;
}

export const OPL_SUITE_PRODUCTS: ReadonlyArray<OplSuiteProduct> = [
  {
    id: "cloud",
    name: "Cloud",
    desc: "云端空间",
    subdomain: "cloud",
    svgPath: `<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>`,
  },
  {
    id: "gateway",
    name: "Gateway",
    desc: "模型网关",
    subdomain: "gateway",
    svgPath: `<path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"/><path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/>`,
  },
  {
    id: "remote",
    name: "Remote",
    desc: "远程驾驶舱",
    subdomain: "remote",
    svgPath: `<rect width="14" height="8" x="5" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6 18h2"/><path d="M12 18h6"/>`,
  },
  {
    id: "mailx",
    name: "MailX",
    desc: "智能邮箱",
    subdomain: "mailx",
    svgPath: `<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>`,
  },
  {
    id: "desk",
    name: "Desk",
    desc: "远程桌面",
    subdomain: "desk",
    svgPath: `<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>`,
  },
  {
    id: "netfleet",
    name: "NetFleet",
    desc: "智能网络",
    subdomain: "netfleet",
    svgPath: `<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>`,
  },
];

const NINE_DOT_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.25" cy="3.25" r="1.35"/><circle cx="8" cy="3.25" r="1.35"/><circle cx="12.75" cy="3.25" r="1.35"/><circle cx="3.25" cy="8" r="1.35"/><circle cx="8" cy="8" r="1.35"/><circle cx="12.75" cy="8" r="1.35"/><circle cx="3.25" cy="12.75" r="1.35"/><circle cx="8" cy="12.75" r="1.35"/><circle cx="12.75" cy="12.75" r="1.35"/></svg>`;

export function initOplAppSwitcher(
  scope: ParentNode = document,
  opts: { current?: OplAppId; rootDomain?: string } = {},
): void {
  const rootDomain = (opts.rootDomain || "example.com").trim() || "example.com";
  const containers = scope.querySelectorAll<HTMLElement>("[data-opl-switcher]");

  for (const container of containers) {
    if (container.dataset.oplHydrated === "true") continue;
    container.dataset.oplHydrated = "true";

    const current = (opts.current || (container.dataset.current as OplAppId | undefined) || "portal") as OplAppId;
    const apexHref = `https://${rootDomain}`;
    const statusHref = `https://status.${rootDomain}`;

    const itemsHtml = OPL_SUITE_PRODUCTS.map((item) => {
      const isCurrent = item.id === current;
      const href = `https://${item.subdomain}.${rootDomain}`;
      return `<a class="opl-switcher__item${isCurrent ? " is-current" : ""}" href="${href}"${isCurrent ? ' aria-current="page"' : ""}>
        <span class="opl-switcher__glyph" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${item.svgPath}</svg>
        </span>
        <span class="opl-switcher__copy">
          <span class="opl-switcher__name">${item.name}</span>
          <span class="opl-switcher__desc">${item.desc}</span>
        </span>
      </a>`;
    }).join("");

    const portalCurrent = current === "portal";
    const statusCurrent = current === "status";

    container.innerHTML = `
      <button type="button" class="opl-switcher__btn" aria-haspopup="dialog" aria-expanded="false" aria-label="切换 One Person Lab 产品" title="切换 One Person Lab 产品">
        ${NINE_DOT_SVG}
      </button>
      <div class="opl-switcher__panel" role="dialog" aria-label="One Person Lab 产品矩阵" hidden>
        <div class="opl-switcher__caption">One Person Lab 产品矩阵</div>
        <div class="opl-switcher__grid">${itemsHtml}</div>
        <div class="opl-switcher__foot">
          <a class="opl-switcher__foot-link${portalCurrent ? " is-current" : ""}" href="${apexHref}"${portalCurrent ? ' aria-current="page"' : ""}>
            <span>${portalCurrent ? "总站首页" : "← 总站首页"}</span>
          </a>
          <a class="opl-switcher__foot-link${statusCurrent ? " is-current" : ""}" href="${statusHref}"${statusCurrent ? ' aria-current="page"' : ""}>
            <span class="opl-switcher__status-dot" aria-hidden="true"></span>
            <span>服务状态</span>
          </a>
        </div>
      </div>
    `;

    const btn = container.querySelector<HTMLButtonElement>(".opl-switcher__btn")!;
    const panel = container.querySelector<HTMLElement>(".opl-switcher__panel")!;
    const links = Array.from(panel.querySelectorAll<HTMLAnchorElement>("a[href]"));

    const closePanel = (restoreFocus = false) => {
      if (panel.hidden) return;
      panel.hidden = true;
      btn.setAttribute("aria-expanded", "false");
      if (restoreFocus) btn.focus();
    };

    const openPanel = (focusFirst = false) => {
      panel.hidden = false;
      btn.setAttribute("aria-expanded", "true");
      if (focusFirst) {
        links[0]?.focus();
      }
    };

    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (panel.hidden) {
        openPanel(false);
      } else {
        closePanel(false);
      }
    });

    btn.addEventListener("keydown", (ev) => {
      if (ev.key === "ArrowDown" || ev.key === "Enter" || ev.key === " ") {
        if (panel.hidden) {
          ev.preventDefault();
          openPanel(true);
        }
      } else if (ev.key === "Escape") {
        closePanel(true);
      }
    });

    panel.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        closePanel(true);
        return;
      }
      const idx = links.indexOf(document.activeElement as HTMLAnchorElement);
      if (idx === -1) return;
      let nextIdx = -1;
      if (ev.key === "ArrowRight") nextIdx = (idx + 1) % links.length;
      else if (ev.key === "ArrowLeft") nextIdx = (idx - 1 + links.length) % links.length;
      else if (ev.key === "ArrowDown") nextIdx = Math.min(links.length - 1, idx + 2);
      else if (ev.key === "ArrowUp") nextIdx = Math.max(0, idx - 2);
      if (nextIdx >= 0 && nextIdx !== idx) {
        ev.preventDefault();
        links[nextIdx]?.focus();
      }
    });

    document.addEventListener("pointerdown", (ev) => {
      if (!panel.hidden && ev.target instanceof Node && !container.contains(ev.target)) {
        closePanel(false);
      }
    });
  }
}
