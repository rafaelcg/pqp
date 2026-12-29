// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CommunityHomeMedia } from "@pqp/shared";
import { UnlockedMedia } from "./community-home-media";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

const video: CommunityHomeMedia = {
  kind: "video",
  name: "lancamento.mp4",
  contentType: "video/mp4",
  byteSize: 17 * 1024 * 1024,
  url: "https://bucket.example/lancamento.mp4?sig=1",
  youtubeUrl: null,
  twitchUrl: null,
};

class FakeObserver {
  static all: FakeObserver[] = [];
  target: Element | null = null;
  constructor(
    private callback: IntersectionObserverCallback,
    readonly options?: IntersectionObserverInit,
  ) {
    FakeObserver.all.push(this);
  }
  observe(target: Element) {
    this.target = target;
  }
  disconnect() {
    this.target = null;
  }
  report(isIntersecting: boolean) {
    this.callback(
      [{ isIntersecting, target: this.target } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
}

let root: Root | null = null;
let host: HTMLElement | null = null;

async function mount(style = "") {
  host = document.createElement("div");
  host.setAttribute("style", style);
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<UnlockedMedia media={video} flush />);
  });
  return host.querySelector("video")!;
}

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  FakeObserver.all = [];
  vi.unstubAllGlobals();
});

describe("the Baú video loads its info only near the screen", () => {
  it("asks for nothing while far, loads when near, and never takes it back", async () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const el = await mount("overflow-y: auto");
    const observer = FakeObserver.all[0]!;
    // The feed's own scrolling box is the root, or the margin would do nothing.
    expect(observer.options?.root).toBe(host);
    expect(el.getAttribute("preload")).toBe("none");

    await act(async () => observer.report(false));
    expect(el.getAttribute("preload")).toBe("none");

    await act(async () => observer.report(true));
    expect(el.getAttribute("preload")).toBe("metadata");
    // It stops watching, so scrolling away cannot unload anything.
    expect(observer.target).toBeNull();
    expect(FakeObserver.all).toHaveLength(1);
  });

  it("loads when focus reaches the player", async () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const el = await mount();
    await act(async () => {
      host!.querySelector<HTMLButtonElement>("[data-home-video-play]")!.focus();
    });
    expect(el.getAttribute("preload")).toBe("metadata");
  });

  it("without IntersectionObserver it loads at once, as before", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const el = await mount();
    expect(el.getAttribute("preload")).toBe("metadata");
  });
});
