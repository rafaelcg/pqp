// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOOT_RECOVERY_JS, BOOT_RELOADS_KEY, RELOADED_AT_KEY } from "./boot-recovery";
import { deferEntryScript } from "./defer-entry";

type Answer = { status: number; ok?: boolean };
/**
 * Runs the string exactly as the page does, with its own `location` and `fetch`.
 * `site` answers `/version.json`; `file` says whether the page's files are there.
 */
function boot(
  site: () => Promise<Answer>,
  { storage = window.sessionStorage as Storage | null, file = (): boolean => true } = {},
) {
  const reload = vi.fn();
  const listeners: Record<string, () => void> = {};
  const win: Pick<Window, "__pqpWait" | "__pqpBusy" | "__pqpOffer"> = {};
  const asked = vi.fn(site);
  const files = vi.fn();
  const fetch = async (url: string) => {
    if (url.startsWith("/version.json")) {
      return asked();
    }
    files(url);
    return { ok: file(), blob: async () => "" };
  };
  new Function("window", "location", "fetch", "sessionStorage", "addEventListener", BOOT_RECOVERY_JS)(
    win, { reload }, fetch, storage, (name: string, fn: () => void) => { listeners[name] = fn; },
  );
  return { reload, fetch: asked, files, listeners, win, wait: win.__pqpWait! };
}
/** One of the page's files, so there is something to ask for. */
const own = () => {
  document.head.innerHTML = '<link rel="stylesheet" href="/assets/a.css">';
};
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
  document.head.innerHTML = "";
});

describe("waiting for the site while the page loads", () => {
  it("says so in the person's language and reloads once when the site answers", async () => {
    window.localStorage.setItem("pqp:locale", "pt-BR");
    let answer = down as () => Promise<Answer>;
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

  it("reloads twice for a file that is missing while the site is up, then asks for the file", async () => {
    own();
    let there = false;
    const next = () => boot(up, { file: () => there });
    const first = next();
    first.wait();
    await flush();
    expect(first.reload).toHaveBeenCalledTimes(1);

    const second = next();
    second.wait();
    await flush();
    expect(second.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(second.reload).toHaveBeenCalledTimes(1);
    document.body.innerHTML = "";

    const third = next();
    third.wait();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(third.reload).not.toHaveBeenCalled();
    expect(box()?.textContent).toContain("Part of pqp didn't load");
    expect(box()?.textContent).not.toContain("Can't reach");
    there = true;
    await vi.advanceTimersByTimeAsync(18_000);
    expect(third.reload).toHaveBeenCalledTimes(1);
  });

  it("leaves the page alone when all that is missing is a stylesheet", async () => {
    own();
    let reloads = 0;
    for (let load = 0; load < 6; load += 1) {
      const page = boot(up, { file: () => false });
      page.wait(null, true);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(box()).toBeNull();
      reloads += page.reload.mock.calls.length;
    }
    expect(reloads).toBe(2);
    // One small button is left, however often it was asked for, and it asks again.
    expect(document.querySelectorAll("#pqp-look")).toHaveLength(1);
    document.body.innerHTML = "";
    let answer = down as () => Promise<Answer>;
    const last = boot(() => answer(), { file: () => false });
    last.win.__pqpOffer!();
    const button = document.querySelector<HTMLButtonElement>("#pqp-look button")!;
    button.click();
    await flush();
    expect(last.reload).not.toHaveBeenCalled();
    expect(button.disabled).toBe(false);
    answer = up;
    button.click();
    await flush();
    expect(last.reload).toHaveBeenCalledTimes(1);
  });

  it("stops when the file is there and the page still does not start", async () => {
    own();
    let reloads = 0;
    for (let load = 0; load < 8; load += 1) {
      const page = boot(up);
      page.wait();
      await vi.advanceTimersByTimeAsync(20_000);
      reloads += page.reload.mock.calls.length;
      if (load < 7) document.body.innerHTML = "";
    }
    expect(reloads).toBe(4);
    expect(box()).not.toBeNull();
  });

  it("starts over when the site was gone in between", async () => {
    window.sessionStorage.setItem(BOOT_RELOADS_KEY, `4:${Date.now()}`);
    let answer = down as () => Promise<Answer>;
    const page = boot(() => answer());
    page.wait();
    await flush();
    answer = up;
    await vi.advanceTimersByTimeAsync(1300);
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it("does not take a call away for a stylesheet", async () => {
    const page = boot(up);
    page.win.__pqpBusy = () => true;
    page.wait(null, true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.reload).not.toHaveBeenCalled();
    expect(box()).toBeNull();
  });

  it("steps aside for a call that started while it was asking", async () => {
    let answer = down as () => Promise<Answer>;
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
    const page = boot(up, { storage: null });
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
    const scripts = [...deferEntryScript(html(route)).matchAll(/<script>([\s\S]*?)<\/script>/g)];
    const wait = vi.fn();
    expect(scripts).toHaveLength(2);
    for (const script of scripts) new Function(script[1]!)();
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
    expect(wait).toHaveBeenLastCalledWith(null, true);
    document.documentElement.removeAttribute("data-route");
    document.head.innerHTML = "";
  });
});
