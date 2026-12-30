// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOOT_RECOVERY_JS, RELOADED_AT_KEY } from "./boot-recovery";
import { deferEntryScript } from "./defer-entry";

/** Runs the string exactly as the page does, with its own `location` and `fetch`. */
function boot(site: () => Promise<{ status: number }>, storage: Storage | null = window.sessionStorage) {
  const reload = vi.fn();
  const listeners: Record<string, () => void> = {};
  const win: Pick<Window, "__pqpWait"> = {};
  const fetch = vi.fn(site);
  new Function("window", "location", "fetch", "sessionStorage", "addEventListener", BOOT_RECOVERY_JS)(
    win, { reload }, fetch, storage, (name: string, fn: () => void) => { listeners[name] = fn; },
  );
  return { reload, fetch, listeners, wait: win.__pqpWait! };
}
const down = () => Promise.reject(new TypeError());
const up = () => Promise.resolve({ status: 200 });
const flush = () => vi.advanceTimersByTimeAsync(0);
const box = () => document.getElementById("pqp-wait");

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("waiting for the site while the page loads", () => {
  it("says so in the person's language and reloads once when the site answers", async () => {
    window.localStorage.setItem("pqp:locale", "pt-BR");
    let answer = down as () => Promise<{ status: number }>;
    const page = boot(() => answer());
    page.wait();
    page.wait();
    await flush();
    expect(page.fetch).toHaveBeenCalledTimes(1);
    expect(box()?.textContent).toContain("Sem conexão com o pqp");
    expect(page.reload).not.toHaveBeenCalled();
    answer = up;
    await vi.advanceTimersByTimeAsync(1300);
    expect(page.reload).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(RELOADED_AT_KEY)).not.toBeNull();
  });

  it("shows nothing when the site is there at once", async () => {
    const page = boot(up);
    page.wait();
    await flush();
    expect(box()).toBeNull();
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it("asks at once when the connection returns, and on the button", async () => {
    const page = boot(down);
    page.wait();
    await flush();
    page.listeners.online!();
    await flush();
    box()!.querySelector("button")!.click();
    await flush();
    expect(page.fetch).toHaveBeenCalledTimes(3);
  });

  it("treats a server error as not there yet, and slows down", async () => {
    const page = boot(() => Promise.resolve({ status: 503 }));
    page.wait();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.reload).not.toHaveBeenCalled();
    expect(page.fetch.mock.calls.length).toBeLessThan(10);
  });

  it("waits out the 30 seconds after a reload that did not help", async () => {
    window.sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now() - 5000));
    const page = boot(up);
    page.wait();
    await vi.advanceTimersByTimeAsync(24_000);
    expect(box()).not.toBeNull();
    expect(page.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it("does not wait them out when the site was gone in between", async () => {
    window.sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now() - 5000));
    let answer = down as () => Promise<{ status: number }>;
    const page = boot(() => answer());
    page.wait();
    await flush();
    answer = up;
    await vi.advanceTimersByTimeAsync(1300);
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it("steps aside for a call that started while it was asking", async () => {
    let answer = down as () => Promise<{ status: number }>;
    const page = boot(() => answer());
    page.wait(() => true);
    await flush();
    expect(box()).not.toBeNull();
    answer = up;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.reload).not.toHaveBeenCalled();
    expect(box()).toBeNull();
    // Over: the network coming back later asks nothing more.
    const asked = page.fetch.mock.calls.length;
    page.listeners.online!();
    expect(page.fetch).toHaveBeenCalledTimes(asked);
  });

  it("without storage it leaves the reload to the button", async () => {
    const page = boot(up, null);
    page.wait();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.reload).not.toHaveBeenCalled();
    box()!.querySelector("button")!.click();
    await flush();
    expect(page.reload).toHaveBeenCalledTimes(1);
  });
});

describe("the page's own files", () => {
  // Named after the route: the listener of one case outlives it on `window`.
  const html = (route: string) =>
    `<script type="module" crossorigin src="/assets/a.js"></script><link rel="stylesheet" crossorigin href="/assets/${route}.css">`;

  it.each([
    ["other", 1],
    ["home", 0],
  ])("on a %s route a script that does not arrive calls it %i times", (route, times) => {
    document.head.innerHTML = "";
    document.documentElement.setAttribute("data-route", route);
    const source = /<script>([\s\S]*?)<\/script>/.exec(deferEntryScript(html(route)))![1]!;
    const wait = vi.fn();
    new Function(`${source}`)();
    window.__pqpWait = wait;
    window.dispatchEvent(new Event("pointerdown"));
    document.head.querySelector("script")!.dispatchEvent(new Event("error"));
    expect(wait).toHaveBeenCalledTimes(times);
    // A stylesheet of the page's own counts on every route; another's does not.
    for (const href of [`/assets/${route}.css`, "/assets/panel.css"]) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.setAttribute("href", href);
      document.head.append(link);
      link.dispatchEvent(new Event("error"));
    }
    expect(wait).toHaveBeenCalledTimes(times + 1);
    document.documentElement.removeAttribute("data-route");
    document.head.innerHTML = "";
  });
});
