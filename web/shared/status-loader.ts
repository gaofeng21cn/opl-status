import type { HomeInfraView } from "../../src/types.ts";
import type { ActiveView, StatusResponse } from "./types.ts";

type SpaceResult =
  | { slug: string; view: HomeInfraView }
  | { slug: string; status: number; message?: string };

function queryViewParam(view: ActiveView): string {
  if (view === "autocast") return "autocast";
  if (view === "home-infra" || view === "fleet") return "home-infra";
  if (view === "alerts") return "alerts";
  if (view === "new-space") return "new-space";
  if (view.startsWith("space:")) return "space";
  return "status";
}

// A space and the status response that authorized it belong to the same refresh.
export function createStatusLoader() {
  let active: { key: string; control: AbortController; done: Promise<void> } | undefined;
  const etagByKey = new Map<string, string>();
  const spaceLoadedSlugs = new Set<string>();

  function cancel(): void {
    const previous = active;
    active = undefined;
    previous?.control.abort();
  }

  function invalidateEtags(): void {
    etagByKey.clear();
    spaceLoadedSlugs.clear();
  }

  function load(
    view: ActiveView,
    days: 30 | 90,
    apply: (data: StatusResponse, space?: SpaceResult) => void,
    fail: (status?: number) => void,
    opts: { forceFresh?: boolean; onNotModified?: () => void } = {},
  ): Promise<void> {
    const viewParam = queryViewParam(view);
    const key = `${days}:${view}`;
    const etagKey = `${days}:${viewParam}`;
    if (active?.key === key && !opts.forceFresh) return active.done;
    cancel();
    if (opts.forceFresh) {
      etagByKey.delete(etagKey);
    }
    const control = new AbortController();
    const signal = AbortSignal.any([control.signal, AbortSignal.timeout(25_000)]);
    const isSpaceView = view.startsWith("space:");
    const spaceSlug = isSpaceView ? view.slice(6) : "";
    const canSendEtag = !opts.forceFresh && (!isSpaceView || spaceLoadedSlugs.has(spaceSlug));
    const prevEtag = canSendEtag ? etagByKey.get(etagKey) : undefined;
    const headers: Record<string, string> = {};
    if (prevEtag) {
      headers["If-None-Match"] = prevEtag;
    }

    async function read(): Promise<
      | { notModified: true }
      | { notModified?: false; data?: StatusResponse; space?: SpaceResult; status?: number }
    > {
      const response = await fetch(`/api/status?days=${days}&view=${encodeURIComponent(viewParam)}`, {
        cache: "no-store",
        signal,
        ...(prevEtag ? { headers } : {}),
      });
      if (response.status === 304 && prevEtag) {
        return { notModified: true };
      }
      if (!response.ok) return { status: response.status };
      const respEtag = response.headers.get("ETag");
      if (respEtag) {
        etagByKey.set(etagKey, respEtag);
      }
      const data = (await response.json()) as StatusResponse;
      signal.throwIfAborted();
      let space: SpaceResult | undefined;
      if (data.authenticated && isSpaceView) {
        const res = await fetch(`/api/spaces/${encodeURIComponent(spaceSlug)}`, {
          cache: "no-store",
          signal,
        });
        if (res.ok) {
          const body = (await res.json()) as { spaceView: HomeInfraView };
          space = { slug: spaceSlug, view: body.spaceView };
          spaceLoadedSlugs.add(spaceSlug);
        } else {
          const body = (await res.json().catch(() => null)) as { message?: string } | null;
          space = { slug: spaceSlug, status: res.status, message: body?.message };
          spaceLoadedSlugs.delete(spaceSlug);
        }
      }
      return { data, space };
    }

    const done = read()
      .then(
        (result) => {
          if (control.signal.aborted) return;
          if (result.notModified) {
            opts.onNotModified?.();
            return;
          }
          if (signal.aborted || !result.data) fail(result.status);
          else apply(result.data, result.space);
        },
        () => {
          if (!control.signal.aborted) fail();
        },
      )
      .finally(() => {
        if (active?.control === control) active = undefined;
      });
    active = { key, control, done };
    return done;
  }
  return { load, cancel, invalidateEtags };
}
