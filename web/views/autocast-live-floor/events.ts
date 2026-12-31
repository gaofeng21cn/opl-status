import type {
  AutoCastLiveFloorAlert,
  AutoCastLiveFloorCategory,
  AutoCastLiveFloorEpisode,
  AutoCastLiveFloorInPlaceWave,
  AutoCastLiveFloorNode,
  AutoCastLiveFloorNodeAccountRuntime,
  AutoCastLiveFloorPremiereDay,
  AutoCastLiveFloorSlotItem,
  AutoCastLiveFloorStage,
  AutoCastLiveFloorWorkerPool,
  AutoCastReconciledEpisode,
  AutoCastReconciledSeries,
  AutoCastStoredLiveFloorSnapshot,
  AutoCastV3AccountEditionTelemetry,
  AutoCastV3DashboardSnapshot,
  AutoCastV3EditionTelemetry,
  AutoCastV3PreprodTask,
  AutoCastV3QuarantineRepairEvent,
  AutoCastV3SubEngineSummary,
  AutoCastView,
} from "../../../src/types.ts";
import { esc, fmtLocalTime } from "../../shared/format.ts";
import { getUiLocale, tr } from "../../shared/i18n.ts";
import { persistAutoCastLiveAlertsEnabled } from "../../shared/ui-storage.ts";
import type { AutoCastPageState, AutoCastRenderCallbacks } from "../autocast.ts";


import {
  announceDeckUpdate,
  clearPersistedFactoryLayout,
  persistFactoryLayout,
  resolveCollapsedCardSet,
  resolveOrderedFactoryCardIds,
} from "./layout-state.ts";

export function bindAutoCastLiveFloorEvents(
  root: HTMLElement,
  state: AutoCastPageState,
  callbacks: AutoCastRenderCallbacks,
): void {
  const isInfoBtnTarget = (ev: Event): boolean => {
    const t = ev.target;
    return t instanceof Element && Boolean(t.closest(".ac-info-btn"));
  };

  root.querySelectorAll<HTMLButtonElement>("[data-lf-jump]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      const targetId = btn.dataset.lfJump || "";
      if (!targetId || typeof document === "undefined") return;
      const targetEl = document.getElementById(targetId);
      targetEl?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });

  const toggleCat = (cat: string) => {
    state.liveCategoryFilter = state.liveCategoryFilter === cat ? null : cat;
    callbacks.onStateChange();
  };

  root.querySelectorAll<HTMLElement>("[data-lf-cat]").forEach((el) => {
    el.addEventListener("click", (ev) => {
      if (isInfoBtnTarget(ev)) return;
      const cat = el.dataset.lfCat || "";
      if (cat) toggleCat(cat);
    });
    el.addEventListener("keydown", (ev) => {
      if (isInfoBtnTarget(ev)) return;
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        const cat = el.dataset.lfCat || "";
        if (cat) toggleCat(cat);
      }
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-lf-stage]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      if (isInfoBtnTarget(ev)) return;
      const st = btn.dataset.lfStage || "";
      const next = state.liveStageFilter === st ? null : st;
      state.liveStageFilter = next;
      if (next === "audio") state.livePendingActionFilter = "build_audio";
      else if (next === "srt") state.livePendingActionFilter = "build_srt";
      else if (next === "video") state.livePendingActionFilter = "build_video";
      else if (next === "cover") state.livePendingActionFilter = "build_cover";
      else if (next === null) state.livePendingActionFilter = null;
      callbacks.onStateChange();
    });
  });

  const toggleNode = (nodeId: string) => {
    state.liveNodeFilter = state.liveNodeFilter === nodeId ? null : nodeId;
    callbacks.onStateChange();
  };

  root.querySelectorAll<HTMLElement>("[data-lf-node]").forEach((el) => {
    el.addEventListener("click", (ev) => {
      if (isInfoBtnTarget(ev)) return;
      const nid = el.dataset.lfNode || "";
      if (nid) toggleNode(nid);
    });
    el.addEventListener("keydown", (ev) => {
      if (isInfoBtnTarget(ev)) return;
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        const nid = el.dataset.lfNode || "";
        if (nid) toggleNode(nid);
      }
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-lf-acct]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      if (isInfoBtnTarget(ev)) return;
      const aid = btn.dataset.lfAcct || "";
      state.liveAccountFilter = !aid || state.liveAccountFilter === aid ? null : aid;
      callbacks.onStateChange();
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-lf-plat]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (isInfoBtnTarget(ev)) return;
      const plat = btn.dataset.lfPlat || "";
      const next = !plat || state.livePlatformFilter === plat ? null : plat;
      state.livePlatformFilter = next;
      state.liveSchedulePlatformFilter = next;
      state.liveInPlacePlatformFilter = next;
      callbacks.onStateChange();
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-lf-inplace-plat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const plat = btn.dataset.lfInplacePlat || "";
      state.liveInPlacePlatformFilter = !plat || state.liveInPlacePlatformFilter === plat ? null : plat;
      callbacks.onStateChange();
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-lf-pend-act]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const act = btn.dataset.lfPendAct || "";
      state.livePendingActionFilter = act || null;
      callbacks.onStateChange();
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-lf-pend-series]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.lfPendSeries || null;
      state.expandedPendingSeriesKey = state.expandedPendingSeriesKey === key ? null : key;
      callbacks.onStateChange();
    });
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-toggle-pending-series-btn")?.addEventListener("click", () => {
    state.livePendingExpanded = !state.livePendingExpanded;
    callbacks.onStateChange();
  });

  root.querySelector<HTMLInputElement>("#ac-lf-pending-search")?.addEventListener("input", (ev) => {
    const val = (ev.currentTarget as HTMLInputElement).value;
    state.livePendingSearch = val;
    callbacks.onStateChange();
    const el = document.getElementById("ac-lf-pending-search") as HTMLInputElement | null;
    if (el) {
      el.focus();
      try {
        el.setSelectionRange(val.length, val.length);
      } catch {
        // Ignore selection errors
      }
    }
  });

  const clearAllFilters = () => {
    state.liveCategoryFilter = null;
    state.liveStageFilter = null;
    state.liveNodeFilter = null;
    state.liveAccountFilter = null;
    state.livePlatformFilter = null;
    state.liveSchedulePlatformFilter = null;
    state.liveInPlacePlatformFilter = null;
    state.livePendingActionFilter = null;
    state.livePendingSearch = "";
    state.liveRepairFilter = null;
    callbacks.onStateChange();
  };

  root.querySelectorAll<HTMLButtonElement>("[data-lf-qrepair-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const raw = btn.dataset.lfQrepairFilter;
      const next: "all" | "active" | "healed" =
        raw === "active" || raw === "healed" ? raw : "all";
      state.liveRepairFilter = next;
      callbacks.onStateChange();
    });
  });

  root.querySelectorAll<HTMLDetailsElement>("details[data-qrepair-drawer]").forEach((det) => {
    det.addEventListener("toggle", () => {
      const key = det.dataset.qrepairDrawer || "";
      if (!key) return;
      const cur = new Set(state.expandedRepairEpisodeKeys || []);
      if (det.open) cur.add(key);
      else cur.delete(key);
      state.expandedRepairEpisodeKeys = Array.from(cur);
    });
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-clear-filters-btn")?.addEventListener("click", clearAllFilters);
  root.querySelector<HTMLButtonElement>("#ac-lf-show-all-finished-btn")?.addEventListener("click", clearAllFilters);

  root.querySelectorAll<HTMLButtonElement>("[data-lf-ep]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.lfEp || null;
      state.selectedLiveEpisodeKey = state.selectedLiveEpisodeKey === key ? null : key;
      callbacks.onStateChange();
    });
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-close-ep-btn")?.addEventListener("click", () => {
    state.selectedLiveEpisodeKey = null;
    callbacks.onStateChange();
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-toggle-finished-btn")?.addEventListener("click", () => {
    state.showAllFinishedLiveEpisodes = !state.showAllFinishedLiveEpisodes;
    callbacks.onStateChange();
  });

  const poolsDetails = root.querySelector<HTMLDetailsElement>("#ac-lf-pools-details");
  if (poolsDetails && poolsDetails.tagName === "DETAILS") {
    poolsDetails.addEventListener("toggle", () => {
      if (Boolean(state.liveCategoryFilter || state.liveStageFilter || state.liveNodeFilter)) return;
      state.livePoolsExpanded = poolsDetails.open;
    });
  }

  const deck = root.querySelector<HTMLElement>("#ac-lf-card-deck");
  const syncDeckControls = () => {
    if (!deck) return;
    const cards = [...deck.querySelectorAll<HTMLElement>(":scope > .ac-lf-deck-card")];
    cards.forEach((card, idx) => {
      const upBtn = card.querySelector<HTMLButtonElement>('[data-lf-move-dir="-1"]');
      const downBtn = card.querySelector<HTMLButtonElement>('[data-lf-move-dir="1"]');
      if (upBtn) upBtn.disabled = idx === 0;
      if (downBtn) downBtn.disabled = idx === cards.length - 1;
    });
    const allBtn = root.querySelector<HTMLButtonElement>("#ac-lf-toggle-all-cards-btn");
    if (allBtn) {
      const allCollapsed = cards.length > 0 && cards.every((c) => c.classList.contains("is-collapsed"));
      allBtn.dataset.lfToggleAllMode = allCollapsed ? "expand" : "collapse";
      allBtn.setAttribute("aria-expanded", allCollapsed ? "false" : "true");
      allBtn.textContent = allCollapsed ? tr("全部展开", "Expand All") : tr("全部收起", "Collapse All");
    }
  };

  const applyCardCollapsed = (cardId: string, collapsed: boolean, skipAnnounce = false) => {
    const nextSet = resolveCollapsedCardSet(state);
    if (collapsed) nextSet.add(cardId);
    else nextSet.delete(cardId);
    state.factoryCollapsedCards = [...nextSet];
    if (cardId === "pools") state.livePoolsExpanded = !collapsed;
    persistFactoryLayout(state);

    const card = deck?.querySelector<HTMLElement>(`[data-lf-card="${cardId}"]`);
    const body = card?.querySelector<HTMLElement>(":scope > .ac-lf-deck-body");
    if (card && body) {
      card.classList.toggle("is-collapsed", collapsed);
      if (collapsed) body.setAttribute("hidden", "until-found");
      else body.removeAttribute("hidden");
      card.querySelectorAll<HTMLButtonElement>(`[data-lf-card-toggle="${cardId}"]`).forEach((btn) => {
        btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
        if (btn.classList.contains("ac-lf-collapse-btn")) {
          const title = card.querySelector(".ac-lf-deck-title")?.textContent || cardId;
          btn.setAttribute("aria-label", collapsed ? tr(`展开「${title}」`, `Expand ${title}`) : tr(`收起「${title}」`, `Collapse ${title}`));
        }
      });
      if (!skipAnnounce) {
        const title = card.querySelector(".ac-lf-deck-title")?.textContent || cardId;
        announceDeckUpdate(root, collapsed ? tr(`已收起「${title}」`, `Collapsed ${title}`) : tr(`已展开「${title}」`, `Expanded ${title}`));
      }
    }
    syncDeckControls();
  };

  const moveCardInDeck = (card: HTMLElement, targetIndex: number, announce = true) => {
    if (!deck) return;
    const cards = [...deck.querySelectorAll<HTMLElement>(":scope > .ac-lf-deck-card")];
    const fromIndex = cards.indexOf(card);
    const clampedTarget = Math.max(0, Math.min(cards.length - 1, targetIndex));
    if (fromIndex === -1 || fromIndex === clampedTarget) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const preRects = new Map<HTMLElement, DOMRect>();
    if (!prefersReduced) {
      for (const el of cards) preRects.set(el, el.getBoundingClientRect());
    }

    const refNode = clampedTarget > fromIndex ? cards[clampedTarget]?.nextSibling ?? null : cards[clampedTarget] ?? null;
    const deckWithMove = deck as HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void };
    if (typeof deckWithMove.moveBefore === "function") {
      deckWithMove.moveBefore(card, refNode);
    } else {
      deck.insertBefore(card, refNode);
    }

    const nextCards = [...deck.querySelectorAll<HTMLElement>(":scope > .ac-lf-deck-card")];
    const visibleOrder = nextCards.map((c) => c.dataset.lfCard || "").filter(Boolean);
    const fullCurrent = resolveOrderedFactoryCardIds(state.factoryCardOrder);
    const hiddenIds = fullCurrent.filter((id) => !visibleOrder.includes(id));
    state.factoryCardOrder = [...visibleOrder, ...hiddenIds];
    persistFactoryLayout(state);

    if (!prefersReduced) {
      for (const el of nextCards) {
        const prev = preRects.get(el);
        if (!prev) continue;
        const next = el.getBoundingClientRect();
        const dy = prev.top - next.top;
        if (Math.abs(dy) < 1) continue;
        if (typeof el.animate === "function") {
          el.animate(
            [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
            { duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
          );
        }
      }
    }

    syncDeckControls();
    if (announce) {
      const title = card.querySelector(".ac-lf-deck-title")?.textContent || card.dataset.lfCard || "";
      announceDeckUpdate(
        root,
        tr(`已将「${title}」移动到第 ${clampedTarget + 1} 位`, `Moved ${title} to position ${clampedTarget + 1}`),
      );
    }
  };

  root.querySelectorAll<HTMLButtonElement>("[data-lf-card-toggle]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      if (isInfoBtnTarget(ev)) return;
      const cardId = btn.dataset.lfCardToggle || "";
      if (!cardId) return;
      const card = deck?.querySelector<HTMLElement>(`[data-lf-card="${cardId}"]`);
      const nextCollapsed = card ? !card.classList.contains("is-collapsed") : true;
      applyCardCollapsed(cardId, nextCollapsed);
    });
  });

  root.querySelectorAll<HTMLElement>(".ac-lf-deck-body").forEach((body) => {
    body.addEventListener("beforematch", () => {
      const card = body.closest<HTMLElement>(".ac-lf-deck-card");
      const cardId = card?.dataset.lfCard || "";
      if (cardId) applyCardCollapsed(cardId, false);
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-lf-card-move]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cardId = btn.dataset.lfCardMove || "";
      const dir = Number(btn.dataset.lfMoveDir || 0);
      if (!deck || !cardId || !dir) return;
      const cards = [...deck.querySelectorAll<HTMLElement>(":scope > .ac-lf-deck-card")];
      const card = deck.querySelector<HTMLElement>(`[data-lf-card="${cardId}"]`);
      if (!card) return;
      const idx = cards.indexOf(card);
      if (idx === -1) return;
      moveCardInDeck(card, idx + dir, true);
      if (btn.disabled) {
        const altBtn = card.querySelector<HTMLButtonElement>(`[data-lf-move-dir="${-dir}"]`);
        const dragHandle = card.querySelector<HTMLButtonElement>("[data-lf-drag-handle]");
        (altBtn && !altBtn.disabled ? altBtn : dragHandle)?.focus();
      } else {
        btn.focus();
      }
    });
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-toggle-all-cards-btn")?.addEventListener("click", (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement;
    const shouldCollapse = btn.dataset.lfToggleAllMode !== "expand";
    const cards = deck ? [...deck.querySelectorAll<HTMLElement>(":scope > .ac-lf-deck-card")] : [];
    const ids = cards.map((c) => c.dataset.lfCard || "").filter(Boolean);
    state.factoryCollapsedCards = shouldCollapse ? ids : [];
    state.livePoolsExpanded = !shouldCollapse;
    persistFactoryLayout(state);
    callbacks.onStateChange();
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-reset-layout-btn")?.addEventListener("click", () => {
    state.factoryCardOrder = undefined;
    state.factoryCollapsedCards = undefined;
    state.livePoolsExpanded = false;
    clearPersistedFactoryLayout();
    callbacks.onStateChange();
  });

  if (deck) {
    let draggingCard: HTMLElement | null = null;
    let dragPointerId: number | null = null;
    let dragStartIndex = -1;
    let dragTargetIndex = -1;
    let dragMidpoints: number[] = [];
    let dragCardRects: DOMRect[] = [];

    const clearDropMarker = () => {
      delete deck.dataset.drop;
      deck.style.removeProperty("--drop-x");
      deck.style.removeProperty("--drop-y");
      deck.style.removeProperty("--drop-w");
    };

    const cleanupDrag = (commit: boolean) => {
      if (!draggingCard) return;
      const card = draggingCard;
      const target = dragTargetIndex;
      const start = dragStartIndex;
      draggingCard = null;
      dragPointerId = null;
      dragStartIndex = -1;
      dragTargetIndex = -1;
      dragMidpoints = [];
      dragCardRects = [];
      card.classList.remove("is-dragging");
      if (typeof document !== "undefined") {
        document.documentElement.classList.remove("ac-lf-dragging-active");
      }
      clearDropMarker();
      if (commit && target !== -1 && start !== -1 && target !== start) {
        moveCardInDeck(card, target, true);
      }
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && draggingCard) {
        ev.preventDefault();
        cleanupDrag(false);
        window.removeEventListener("keydown", onKeyDown);
      }
    };

    deck.querySelectorAll<HTMLButtonElement>("[data-lf-drag-handle]").forEach((handle) => {
      handle.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 || draggingCard) return;
        const card = handle.closest<HTMLElement>(".ac-lf-deck-card");
        if (!card) return;
        const cards = [...deck.querySelectorAll<HTMLElement>(":scope > .ac-lf-deck-card")];
        const startIdx = cards.indexOf(card);
        if (startIdx === -1) return;

        ev.preventDefault();
        draggingCard = card;
        dragPointerId = ev.pointerId;
        dragStartIndex = startIdx;
        dragTargetIndex = startIdx;
        dragCardRects = cards.map((c) => c.getBoundingClientRect());
        dragMidpoints = dragCardRects.map((r) => r.top + r.height / 2);

        card.classList.add("is-dragging");
        if (typeof document !== "undefined") {
          document.documentElement.classList.add("ac-lf-dragging-active");
        }
        try {
          handle.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore synthetic pointer errors
        }
        window.addEventListener("keydown", onKeyDown);
      });

      handle.addEventListener("pointermove", (ev) => {
        if (!draggingCard || ev.pointerId !== dragPointerId) return;
        const deckRect = deck.getBoundingClientRect();
        let insertSlot = dragMidpoints.length;
        for (let i = 0; i < dragMidpoints.length; i += 1) {
          if (ev.clientY < dragMidpoints[i]!) {
            insertSlot = i;
            break;
          }
        }
        const effectiveTarget = insertSlot > dragStartIndex ? insertSlot - 1 : insertSlot;
        dragTargetIndex = Math.max(0, Math.min(dragMidpoints.length - 1, effectiveTarget));

        let markerY = deckRect.top;
        if (insertSlot === 0 && dragCardRects[0]) {
          markerY = dragCardRects[0].top - 4;
        } else if (insertSlot >= dragCardRects.length && dragCardRects.length > 0) {
          markerY = dragCardRects[dragCardRects.length - 1]!.bottom + 4;
        } else if (dragCardRects[insertSlot] && dragCardRects[insertSlot - 1]) {
          markerY = (dragCardRects[insertSlot - 1]!.bottom + dragCardRects[insertSlot]!.top) / 2;
        }
        deck.dataset.drop = "active";
        deck.style.setProperty("--drop-x", `${Math.round(deckRect.left)}px`);
        deck.style.setProperty("--drop-y", `${Math.round(markerY)}px`);
        deck.style.setProperty("--drop-w", `${Math.round(deckRect.width)}px`);
      });

      const finish = (commit: boolean) => (ev: PointerEvent) => {
        if (!draggingCard || ev.pointerId !== dragPointerId) return;
        try {
          handle.releasePointerCapture(ev.pointerId);
        } catch {
          // Ignore release errors
        }
        window.removeEventListener("keydown", onKeyDown);
        cleanupDrag(commit);
      };

      handle.addEventListener("pointerup", finish(true));
      handle.addEventListener("pointercancel", finish(false));
    });
  }

  root.querySelectorAll<HTMLButtonElement>("[data-lf-sched-acct]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const acct = btn.dataset.lfSchedAcct || "";
      state.liveScheduleAccountFilter = acct || null;
      callbacks.onStateChange();
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-lf-sched-plat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const plat = btn.dataset.lfSchedPlat || "";
      state.liveSchedulePlatformFilter = !plat || state.liveSchedulePlatformFilter === plat ? null : plat;
      callbacks.onStateChange();
    });
  });

  root.querySelectorAll<HTMLElement>("[data-lf-sched-day]").forEach((row) => {
    const toggleDay = (ev: Event) => {
      if (isInfoBtnTarget(ev)) return;
      const key = row.dataset.lfSchedDay || null;
      state.expandedScheduleDayKey = state.expandedScheduleDayKey === key ? null : key;
      callbacks.onStateChange();
    };
    row.addEventListener("click", toggleDay);
    row.addEventListener("keydown", (ev) => {
      if (isInfoBtnTarget(ev)) return;
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        toggleDay(ev);
      }
    });
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-toggle-alerts-btn")?.addEventListener("click", () => {
    const next = !state.liveAlertsEnabled;
    state.liveAlertsEnabled = next;
    persistAutoCastLiveAlertsEnabled(next);
    if (next && typeof window !== "undefined" && "Notification" in window && Notification.permission === "default") {
      void Notification.requestPermission();
    }
    callbacks.onStateChange();
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-test-alert-btn")?.addEventListener("click", (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement;
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("opl-autocast-test-chime"));
    }
    void callbacks.onTestAlert(btn);
  });
}

