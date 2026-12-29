// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import {
  historyFailureCanHeal,
  SELF_HEAL_DELAYS_MS,
  useHistorySelfHeal,
} from "./use-history-self-heal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const attempt = vi.fn(async () => {});
let root: Root;
let visibility: DocumentVisibilityState = "visible";

function Probe({ failed }: { failed: string | null }) {
  useHistorySelfHeal(failed, attempt);
  return null;
}
const draw = (failed: string | null) => act(() => root.render(<Probe failed={failed} />));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const online = () =>
  act(async () => {
    window.dispatchEvent(new Event("online"));
  });

describe("useHistorySelfHeal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    attempt.mockClear();
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    root = createRoot(document.createElement("div"));
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("reads again the moment the network is back", async () => {
    draw("c1");
    await online();
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("does nothing while no load has failed, or once it is fixed", async () => {
    draw(null);
    await online();
    draw("c1");
    draw(null);
    await online();
    await wait(300_000);
    expect(attempt).not.toHaveBeenCalled();
  });

  it("never tries sooner than its step, slows down, and stops", async () => {
    draw("c1");
    await wait(SELF_HEAL_DELAYS_MS[0]! - 1);
    expect(attempt).not.toHaveBeenCalled();
    await wait(SELF_HEAL_DELAYS_MS[0]! + 1);
    expect(attempt).toHaveBeenCalledTimes(1);
    await wait(3_600_000);
    expect(attempt).toHaveBeenCalledTimes(SELF_HEAL_DELAYS_MS.length);
  });

  it("leaves a hidden tab alone until it is looked at", async () => {
    visibility = "hidden";
    draw("c1");
    await wait(3_600_000);
    expect(attempt).not.toHaveBeenCalled();
    visibility = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});

describe("historyFailureCanHeal", () => {
  it("is for a lost network and a busy server, not for a refusal", () => {
    const failed = (status: number) => new ApiError(status, "x");
    expect([0, 408, 429, 500, 503].map((s) => historyFailureCanHeal(failed(s)))).toEqual(
      Array(5).fill(true),
    );
    expect([400, 401, 403, 404].map((s) => historyFailureCanHeal(failed(s)))).toEqual(
      Array(4).fill(false),
    );
    expect(historyFailureCanHeal(new TypeError("no token"))).toBe(true);
  });
});
