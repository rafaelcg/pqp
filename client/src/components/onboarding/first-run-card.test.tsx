// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { User } from "@pqp/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FirstRunCard } from "@/components/onboarding/first-run-card";
import { setRedesignPreview } from "@/lib/redesign";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
const host = document.createElement("div");
document.body.append(host);

const user = { id: "u1", username: "caio", tag: "caio#0001", avatarUrl: null } as unknown as User;

function draw(counts: { serverCount: number; friendCount: number }) {
  const calls = {
    onCreateServer: vi.fn(),
    onJoinServer: vi.fn(),
    onAddFriend: vi.fn(),
    onPickAvatar: vi.fn(),
    onDismiss: vi.fn(),
  };
  root = createRoot(host);
  act(() => root!.render(<FirstRunCard user={user} {...counts} {...calls} />));
  const row = (id: string) =>
    host.querySelector<HTMLElement>(`[data-first-run-task="${id}"]`)!;
  return { calls, row };
}

describe("FirstRunCard", () => {
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    setRedesignPreview(false);
  });

  it("offers every step's buttons at once in the old look", () => {
    setRedesignPreview(false);
    const { row } = draw({ serverCount: 0, friendCount: 0 });
    expect(row("server").querySelectorAll("button").length).toBe(2);
    expect(row("server").hasAttribute("data-next")).toBe(false);
    expect(row("friend").querySelector("p + p")).not.toBeNull();
  });

  it("opens only the next step in the new look, and a later one still works", () => {
    setRedesignPreview(true);
    const { calls, row } = draw({ serverCount: 0, friendCount: 0 });
    expect(row("server").hasAttribute("data-next")).toBe(true);
    expect(row("server").querySelectorAll("button").length).toBe(2);
    expect(row("friend").querySelectorAll("button").length).toBe(1);
    expect(row("friend").querySelector("p")).toBeNull();
    act(() => row("friend").querySelector("button")!.click());
    expect(calls.onAddFriend).toHaveBeenCalledTimes(1);
  });

  it("moves on to the next step once one is done", () => {
    setRedesignPreview(true);
    const { row } = draw({ serverCount: 1, friendCount: 0 });
    expect(row("server").dataset.done).toBe("true");
    expect(row("friend").hasAttribute("data-next")).toBe(true);
  });

  it("can be dismissed", () => {
    setRedesignPreview(true);
    const { calls } = draw({ serverCount: 0, friendCount: 0 });
    act(() => host.querySelector<HTMLElement>("[data-first-run-dismiss]")!.click());
    expect(calls.onDismiss).toHaveBeenCalledTimes(1);
  });
});
