// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@pqp/shared";
import { YearRecapGroup } from "@/components/settings/year-recap-group";
import { resetYearRecapConfigForTests } from "@/lib/year-recap";
import { YEAR_RECAP_PATH } from "@/lib/year-recap-path";
import { YearRecapEntry } from "./year-recap-entry";
import { YearRecapHost } from "./year-recap-host";

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch,
}));
vi.mock("@/lib/track", () => ({ track: vi.fn() }));
// Remembers on localhost too, as every other host does.
vi.mock("@/lib/hints", () => {
  const seen = new Set<string>();
  return {
    isHintSeen: (key: string) => seen.has(key),
    rememberHint: (key: string) => seen.add(key),
    forget: () => seen.clear(),
  };
});
vi.mock("./year-recap-story", () => ({
  YearRecapStory: ({ onClose }: { onClose: () => void }) => (
    <button type="button" onClick={onClose}>
      close story
    </button>
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CONFIG = { available: true, year: 2026, lastDay: "2027-01-31", optedOut: false };
const JANUARY = "2027-01-07T15:00:00Z";
const DECEMBER = "2026-12-28T15:00:00Z";

let root: Root;
let host: HTMLElement;
const onOpen = vi.fn();

const button = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (one) => one.textContent?.trim() === name || one.getAttribute("aria-label") === name,
  );
const card = () => host.querySelector(".yr-entry");
const toggle = () => host.querySelector<HTMLElement>('[role="switch"]')!;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

/** The tab is looked at again, at another time. */
async function comeBack(at: string) {
  vi.setSystemTime(new Date(at));
  await act(async () => void window.dispatchEvent(new Event("focus")));
  await settle();
}

async function show(node: React.ReactNode) {
  await act(async () => root.render(node));
  await settle();
}
const entry = <YearRecapEntry viewerId="me" name="Duda" onOpen={onOpen} />;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(JANUARY) });
  resetYearRecapConfigForTests();
  const hints = (await import("@/lib/hints")) as unknown as { forget: () => void };
  hints.forget();
  apiFetch.mockReset().mockResolvedValue(CONFIG);
  onOpen.mockReset();
  // The card is its own chunk: have it here before the first test looks.
  await import("./year-recap-card");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("the card in Conversas", () => {
  it("says the tape is here and until when, and opens it", async () => {
    await show(entry);
    expect(card()?.textContent).toContain("Your 2026 tape is here");
    expect(card()?.textContent).toContain("January 31");
    await act(async () => button("Rewind")?.click());
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("asks nothing outside the season", async () => {
    vi.setSystemTime(new Date("2027-02-01T15:00:00Z"));
    await show(entry);
    expect(card()).toBeNull();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("is not there for somebody with no year to open, nor when the answer never came", async () => {
    apiFetch.mockResolvedValue({ ...CONFIG, available: false });
    await show(entry);
    expect(card()).toBeNull();
    resetYearRecapConfigForTests();
    apiFetch.mockRejectedValue(new Error("offline"));
    await show(<div key="again">{entry}</div>);
    expect(card()).toBeNull();
  });

  it("turns up in a tab left open over the launch, without a reload", async () => {
    apiFetch.mockResolvedValue({ ...CONFIG, available: false });
    await show(entry);
    apiFetch.mockResolvedValue(CONFIG);
    await comeBack("2027-01-07T15:05:00Z");
    expect(apiFetch).toHaveBeenCalledTimes(1);
    await comeBack("2027-01-07T15:20:00Z");
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(card()).not.toBeNull();
  });

  it("follows the calendar in an open tab", async () => {
    vi.setSystemTime(new Date("2026-11-30T15:00:00Z"));
    await show(entry);
    expect(card()).toBeNull();
    await comeBack("2026-12-01T15:00:00Z");
    expect(card()?.textContent).toContain("is recording");
    // One in the morning on January 1, in São Paulo.
    await comeBack("2027-01-01T04:00:00Z");
    expect(card()?.textContent).toContain("is here");
    await comeBack("2027-02-01T03:00:00Z");
    expect(card()).toBeNull();
  });

  it("keeps the new account's answer when the old one's comes late", async () => {
    let late!: (config: typeof CONFIG) => void;
    apiFetch.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    await show(<YearRecapEntry viewerId="old" name="Duda" onOpen={onOpen} />);
    let mine!: (config: typeof CONFIG) => void;
    apiFetch.mockReturnValueOnce(new Promise((resolve) => (mine = resolve)));
    await show(<YearRecapEntry viewerId="new" name="Bia" onOpen={onOpen} />);
    await act(async () => late({ ...CONFIG, available: false }));
    await act(async () => mine(CONFIG));
    await settle();
    expect(card()).not.toBeNull();
  });

  it("keeps the new account's answer when the old one's switch is saved late", async () => {
    apiFetch.mockResolvedValueOnce(CONFIG);
    await show(<YearRecapGroup viewerId="old" />);
    let late!: (config: typeof CONFIG) => void;
    apiFetch.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    await act(async () => toggle().click());
    let mine!: (config: typeof CONFIG) => void;
    apiFetch.mockReturnValueOnce(new Promise((resolve) => (mine = resolve)));
    await show(<YearRecapEntry viewerId="new" name="Bia" onOpen={onOpen} />);
    await act(async () => late({ ...CONFIG, available: false, optedOut: true }));
    await act(async () => mine(CONFIG));
    await settle();
    expect(card()).not.toBeNull();
  });

  it("leaves the keyboard at the next thing in the list when it goes", async () => {
    await show(
      <aside>
        <button type="button">before</button>
        {entry}
        <button type="button">Bia</button>
      </aside>,
    );
    await act(async () => button("Hide")!.click());
    expect(document.activeElement).toBe(button("Bia"));
  });

  it("stays away once hidden, but the finished year still shows after December's was", async () => {
    vi.setSystemTime(new Date(DECEMBER));
    await show(entry);
    expect(card()?.textContent).toContain("is recording");
    await act(async () => button("Hide")!.click());
    expect(card()).toBeNull();
    await show(<div key="reload">{entry}</div>);
    expect(card()).toBeNull();
    vi.setSystemTime(new Date(JANUARY));
    await show(<div key="january">{entry}</div>);
    expect(card()?.textContent).toContain("is here");
  });
});

describe("the switch in Privacidade", () => {
  const both = (
    <>
      {entry}
      <YearRecapGroup viewerId="me" onOpen={onOpen} />
    </>
  );

  it("takes the card away the moment it is turned off, on one shared read", async () => {
    await show(both);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(card()).not.toBeNull();
    apiFetch.mockResolvedValue({ ...CONFIG, available: false, optedOut: true });
    await act(async () => toggle().click());
    await settle();
    expect(apiFetch).toHaveBeenLastCalledWith("/api/me/year-recap/settings", {
      method: "PUT",
      body: JSON.stringify({ optedOut: true }),
    });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(card()).toBeNull();
    expect(button("See my 2026 Rewind")).toBeUndefined();
  });

  it("ends on the last press, however fast they came", async () => {
    await show(both);
    apiFetch.mockImplementation(async (_path: string, init: { body: string }) => {
      const { optedOut } = JSON.parse(init.body) as { optedOut: boolean };
      return { ...CONFIG, available: !optedOut, optedOut };
    });
    for (let press = 0; press < 3; press += 1) {
      await act(async () => toggle().click());
    }
    await settle();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(card()).toBeNull();
  });

  it("goes back to what is stored when the write fails, and says so", async () => {
    await show(both);
    apiFetch.mockRejectedValue(new TypeError("Failed to fetch"));
    await act(async () => toggle().click());
    await settle();
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(card()).not.toBeNull();
    expect(host.textContent).toContain("Couldn't save");
  });

  it("does not guess when it could not read the choice", async () => {
    apiFetch.mockRejectedValueOnce(new Error("offline"));
    await show(<YearRecapGroup viewerId="me" />);
    expect(toggle()).toBeNull();
    await act(async () => button("Try again")!.click());
    await settle();
    expect(toggle().getAttribute("aria-checked")).toBe("true");
  });

  it("is there in July, with nothing to open", async () => {
    vi.setSystemTime(new Date("2027-07-01T15:00:00Z"));
    apiFetch.mockResolvedValue({ ...CONFIG, available: false });
    await show(both);
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(button("See my 2026 Rewind")).toBeUndefined();
  });
});

describe("closing the story", () => {
  const onClosed = vi.fn();
  function Place() {
    const navigate = useNavigate();
    return (
      <>
        <output>{useLocation().pathname}</output>
        <button
          type="button"
          onClick={() => navigate(YEAR_RECAP_PATH, { state: { yearRecapInside: true } })}
        >
          go
        </button>
        <YearRecapHost
          user={{ displayName: "Duda", avatarUrl: null, handle: null } as unknown as User}
          ready
          onClosed={onClosed}
          onInvite={null}
        />
      </>
    );
  }
  const at = () => host.querySelector("output")!.textContent;
  const render = (entries: string[]) =>
    show(
      <MemoryRouter initialEntries={entries}>
        <Place />
      </MemoryRouter>,
    );

  it("goes back to where it was opened from inside the app", async () => {
    onClosed.mockReset();
    await render(["/app/dm"]);
    await act(async () => button("go")!.click());
    await settle();
    expect(at()).toBe(YEAR_RECAP_PATH);
    await act(async () => button("close story")!.click());
    expect(at()).toBe("/app/dm");
    expect(onClosed).not.toHaveBeenCalled();
  });

  it("does not go back to the page a link was on", async () => {
    onClosed.mockReset();
    await render(["/", YEAR_RECAP_PATH]);
    await act(async () => button("close story")!.click());
    expect(at()).toBe(YEAR_RECAP_PATH);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });
});
