import type { HomeInfraView } from "../../src/types.ts";
import type { ActiveView, StatusResponse } from "./types.ts";

type SpaceResult =
  | { slug: string; view: HomeInfraView }
  | { slug: string; status: number; message?: string };

function queryViewParam(view: ActiveView): string {
  if (view === "autocast") return "autocast";
  if (view === "home-infra") return "home-infra";
  if (view === "alerts") return "alerts";
  if (view === "new-space") return "new-space";
  if (view.startsWith("space:")) return "space";
  return "status";
}

// A space and the status response that authorized it belong to the same refresh.
export function createStatusLoader() {
  let active: { key: string; control: AbortController; done: Promise<void> } | undefined;

  function cancel(): void {
    const previous = active;
    active = undefined;
    previous?.control.abort();
  }

  function load(
    view: ActiveView,
    days: 30 | 90,
    apply: (data: StatusResponse, space?: SpaceResult) => void,
    fail: (status?: number) => void,
  ): Promise<void> {
    const key = days + ":" + view;
    if (active?.key === key) return active.done;
    cancel();
    const control = new AbortController();
    const signal = AbortSignal.any([control.signal, AbortSignal.timeout(25_000)]);
    const options = { cache: "no-store", signal } as const;

    async function read() {
      const viewParam = queryViewParam(view);
      const response = await fetch(`/api/status?days=${days}&view=${encodeURIComponent(viewParam)}`, options);
      if (!response.ok) return { status: response.status };
      const data = (await response.json()) as StatusResponse;
      signal.throwIfAborted();
      let space: SpaceResult | undefined;
      if (data.authenticated && view.startsWith("space:")) {
        const slug = view.slice(6);
        const res = await fetch(`/api/spaces/${encodeURIComponent(slug)}`, options);
        if (res.ok) {
          const body = (await res.json()) as { spaceView: HomeInfraView };
          space = { slug, view: body.spaceView };
        } else {
          const body = await res.json().catch(() => null) as { message?: string } | null;
          space = { slug, status: res.status, message: body?.message };
        }
      }
      return { data, space };
    }

    const done = read().then(
      (result) => {
        if (control.signal.aborted) return;
        if (signal.aborted || !result.data) fail(result.status);
        else apply(result.data, result.space);
      },
      () => { if (!control.signal.aborted) fail(); },
    ).finally(() => {
      if (active?.control === control) active = undefined;
    });
    active = { key, control, done };
    return done;
  }
  return { load, cancel };
}
