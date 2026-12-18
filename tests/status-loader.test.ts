import { afterEach, expect, it, vi } from "vitest";
import { createStatusLoader } from "../web/shared/status-loader.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup() {
  const queue: Array<(r: Response) => void> = [];
  // A transport can finish reading even after the user has changed filters.
  const request = vi.fn((_input: string, _options: RequestInit) =>
    new Promise<Response>((resolve) => queue.push(resolve)));
  vi.stubGlobal("fetch", request);
  return { ...createStatusLoader(), request, queue, render: vi.fn(), fail: vi.fn() };
}

it.each([200, 503])("discards a delayed %i when the user changes days", async (status) => {
  const { load, request, queue, render, fail } = setup();
  const first = load("status", 90, render, fail);
  const second = load("status", 30, render, fail);
  expect(request.mock.calls[0]![1].signal?.aborted).toBe(true);
  queue[1]!(Response.json({ days: 30 }));
  await second;
  queue[0]!(Response.json({ days: 90 }, { status }));
  await first;
  expect(render.mock.calls).toEqual([[{ days: 30 }, undefined]]);
  expect(fail).not.toHaveBeenCalled();
});

it("shares coincident AutoCast polls and retries after a failed response", async () => {
  const { load, request, queue, render, fail } = setup();
  const a = load("autocast", 30, render, fail);
  const b = load("autocast", 30, render, fail);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]![0]).toBe("/api/status?days=30&view=autocast");
  queue[0]!(new Response(null, { status: 503 }));
  await Promise.all([a, b]);
  expect(fail.mock.calls).toEqual([[503]]);
  const retry = load("autocast", 30, render, fail);
  queue[1]!(Response.json({ ok: true }));
  await retry;
  expect(render).toHaveBeenCalledOnce();
});

it("sends scoped ?view= query parameter per ActiveView", async () => {
  const { load, request, queue } = setup();
  const cases: Array<[Parameters<typeof load>[0], string]> = [
    ["status", "/api/status?days=90&view=status"],
    ["home-infra", "/api/status?days=30&view=home-infra"],
    ["space:lab", "/api/status?days=90&view=space"],
    ["alerts", "/api/status?days=30&view=alerts"],
  ];
  for (let i = 0; i < cases.length; i += 1) {
    const [view, expectedUrl] = cases[i]!;
    const days = expectedUrl.includes("days=30") ? 30 : 90;
    const p = load(view, days, vi.fn(), vi.fn());
    expect(request.mock.calls[i]![0]).toBe(expectedUrl);
    queue[i]!(Response.json({ authenticated: false }));
    await p;
  }
});

it("discards a late private space after logout even with the same route", async () => {
  const { load, cancel, queue, request, render, fail } = setup();
  const old = load("space:a", 30, render, fail);
  queue[0]!(Response.json({ authenticated: true }));
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  cancel();
  const current = load("space:a", 30, render, fail);
  queue[1]!(Response.json({ spaceView: { secret: "old" } }));
  await old;
  expect(load("space:a", 30, render, fail)).toBe(current);
  queue[2]!(Response.json({ authenticated: false }));
  await current;
  expect(render.mock.calls).toEqual([[{ authenticated: false }, undefined]]);
  expect(fail).not.toHaveBeenCalled();
});

it("recovers after a deadline without committing the old result", async () => {
  const { load, queue, render, fail } = setup();
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  const first = load("status", 30, render, fail);
  deadline.abort(new DOMException("deadline", "TimeoutError"));
  queue[0]!(Response.json({ days: 30 }));
  await first;
  expect(fail).toHaveBeenCalledOnce();
  expect(render).not.toHaveBeenCalled();
  const next = load("status", 30, render, fail);
  queue[1]!(Response.json({ days: 30 }));
  await next;
  expect(render).toHaveBeenCalledOnce();
});
