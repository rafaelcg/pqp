// @vitest-environment jsdom
import type { Channel } from "@pqp/shared";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChannelLayoutConfig, type ChannelLayoutState } from "./use-channel-layout-config";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const asked = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock("@/lib/api", () => ({
  fetchChannelLayoutConfig: async (serverId: string) => {
    asked.ids.push(serverId);
    return { mixed: true, version: asked.ids.length };
  },
}));

const loading = new Set<string>();
const list = (id: string) => [{ id }] as unknown as Channel[];
const none: Channel[] = [];
let layout: ChannelLayoutState;
let root: Root;

function Probe({ serverId, channels }: { serverId: string; channels: readonly Channel[] }) {
  layout = useChannelLayoutConfig(serverId, channels, {
    listOnItsWay: (id) => loading.has(id),
  }).layout;
  return null;
}
const draw = (serverId: string, channels: readonly Channel[]) =>
  act(() => root.render(<Probe serverId={serverId} channels={channels} />));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("useChannelLayoutConfig", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    asked.ids = [];
    loading.clear();
    root = createRoot(document.createElement("div"));
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  it("asks once when a server opens on a slow connection", async () => {
    loading.add("s1");
    draw("s1", none);
    await wait(400);
    draw("s1", list("a"));
    await wait(400);
    expect(asked.ids).toEqual(["s1"]);
    expect(layout).toEqual({ serverId: "s1", mixed: true, version: 1 });
  });

  it("asks although the messages of the opened channel are still loading", async () => {
    loading.add("s1");
    draw("s1", none);
    draw("s1", list("a"));
    await wait(151);
    expect(asked.ids).toEqual(["s1"]);
  });

  it("still asks when the list fails and never arrives", async () => {
    loading.add("s1");
    draw("s1", none);
    await wait(400);
    expect(asked.ids).toEqual([]);
    loading.delete("s1");
    await wait(151);
    expect(asked.ids).toEqual(["s1"]);
  });

  it("asks again for every later change of the list", async () => {
    draw("s1", list("a"));
    await wait(151);
    draw("s1", list("b"));
    await wait(151);
    expect(asked.ids).toEqual(["s1", "s1"]);
    expect(layout.version).toBe(2);
  });

  it("forgets a server that was left before its list came", async () => {
    loading.add("s1");
    draw("s1", none);
    await wait(100);
    draw("s2", list("a"));
    await wait(2_000);
    expect(asked.ids).toEqual(["s2"]);
  });
});
