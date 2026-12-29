// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { EMPTY_RECAP, FULL_RECAP } from "./recap-fixture";

const fetchYearRecap = vi.hoisted(() => vi.fn());
vi.mock("@/lib/year-recap", () => ({ fetchYearRecap }));

const drawShareCard = vi.hoisted(() => vi.fn());
vi.mock("./share-card", () => ({ CARD_WIDTH: 1080, CARD_HEIGHT: 1920, drawShareCard }));

import { YearRecapStory } from "./year-recap-story";

const me = { displayName: "Duda", avatarUrl: null, handle: "duda" };
let root: Root;
let app: HTMLDivElement;
const onClose = vi.fn();
const onInvite = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  app = document.createElement("div");
  document.body.append(app);
  root = createRoot(app);
});
afterEach(() => {
  act(() => root.unmount());
  app.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function open(invite: (() => void) | null = onInvite) {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <YearRecapStory me={me} onClose={onClose} onInvite={invite} />
      </MemoryRouter>,
    ),
  );
}
const layer = () => document.querySelector<HTMLElement>("[data-year-recap]")!;
const slide = () => layer().querySelector<HTMLElement>(".yr-slide:not([inert])")!;
const button = (name: string) =>
  [...layer().querySelectorAll("button")].find(
    (one) => (one.getAttribute("aria-label") ?? one.textContent) === name,
  );
const press = (key: string) =>
  act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe("the story", () => {
  beforeEach(() => fetchYearRecap.mockResolvedValue(FULL_RECAP));

  it("rewinds from the opening button, then starts", async () => {
    await open();
    expect(slide().dataset.slide).toBe("opening");
    act(() => button("Rewind")!.click());
    expect(slide().dataset.slide).toBe("opening");
    await wait(800);
    expect(slide().dataset.slide).toBe("debut");
  });

  it("goes both ways with the keys, stops at both ends and starts again", async () => {
    await open();
    press("ArrowLeft");
    expect(slide().dataset.slide).toBe("opening");
    press("ArrowRight");
    press("ArrowRight");
    expect(slide().dataset.slide).toBe("runtime");
    press("ArrowLeft");
    expect(slide().dataset.slide).toBe("debut");
    press("End");
    press("ArrowRight");
    expect(slide().dataset.slide).toBe("genre");
    expect(slide().textContent).toContain("186 h since October");
    act(() => button("Watch again")!.click());
    expect(slide().dataset.slide).toBe("opening");
  });

  it("does not skip a slide when the opening button is pressed and the person moves on at once", async () => {
    await open();
    act(() => button("Rewind")!.click());
    press("ArrowRight");
    await wait(2000);
    expect(slide().dataset.slide).toBe("debut");
  });

  it("draws the slide on its way out only until the change is over", async () => {
    await open();
    press("ArrowRight");
    expect(layer().querySelectorAll(".yr-slide")).toHaveLength(2);
    await wait(600);
    expect(layer().querySelectorAll(".yr-slide")).toHaveLength(1);
  });

  it("goes on with the space bar, except on a button", async () => {
    await open();
    press(" ");
    expect(slide().dataset.slide).toBe("debut");
    const close = button("Close")!;
    act(() => void close.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true })));
    expect(slide().dataset.slide).toBe("debut");
  });

  it("leads with how much somebody wrote when they were here before this year", async () => {
    fetchYearRecap.mockResolvedValue({
      ...FULL_RECAP,
      opening: { ...FULL_RECAP.opening, joinedOn: null },
    });
    await open();
    press("ArrowRight");
    expect(slide().getAttribute("aria-label")).toBe("The script");
    expect(slide().querySelector("h2")!.textContent).toBe("6,912messages in 2026");
    expect(slide().querySelector("figcaption")!.textContent).toContain("August 14");
  });

  it("draws a server's own emoji as its picture", async () => {
    const id = "00000000-0000-4000-8000-000000000042";
    fetchYearRecap.mockResolvedValue({
      ...FULL_RECAP,
      habits: { ...FULL_RECAP.habits, reaction: { emoji: `<:pepe:${id}>`, count: 412 } },
    });
    await open();
    for (let at = 0; at < 6; at += 1) {
      press("ArrowRight");
    }
    expect(slide().querySelector("img")!.getAttribute("src")).toContain(`/api/emoji/${id}`);
    expect(slide().textContent).toContain("412");
  });

  it("goes back on a tap on the left and on everywhere else", async () => {
    await open();
    const stage = layer().querySelector<HTMLElement>(".yr-stage")!;
    stage.getBoundingClientRect = () => ({ left: 0, width: 390 }) as DOMRect;
    const tap = (clientX: number) =>
      act(() => void stage.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX })));
    tap(300);
    tap(200);
    expect(slide().dataset.slide).toBe("runtime");
    tap(20);
    expect(slide().dataset.slide).toBe("debut");
  });

  it("says where the person is, and shows the date beside a number counted from mid-year", async () => {
    await open();
    expect(layer().textContent).toContain("1 of 8: Opening");
    press("ArrowRight");
    press("ArrowRight");
    expect(layer().textContent).toContain("3 of 8: Running time");
    expect(slide().textContent).toContain("October 13");
  });

  it("never puts a friend's name on the cover", async () => {
    await open();
    press("End");
    await wait(600);
    expect(slide().textContent).toContain("@duda");
    for (const { user } of FULL_RECAP.people) {
      expect(slide().textContent).not.toContain(user.displayName);
    }
  });

  it("closes on Escape, keeps the page behind out of reach and gives it back", async () => {
    await open();
    expect(app.hasAttribute("inert")).toBe(true);
    press("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => root.render(null));
    expect(app.hasAttribute("inert")).toBe(false);
  });
});

describe("the card to share", () => {
  const share = vi.fn();
  const before = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  let touch = true;
  beforeEach(() => {
    touch = true;
    fetchYearRecap.mockResolvedValue(FULL_RECAP);
    drawShareCard.mockResolvedValue(new Blob(["png"], { type: "image/png" }));
    share.mockResolvedValue(undefined);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: touch && query === "(pointer: coarse)",
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    Object.assign(URL, { createObjectURL: () => "blob:card", revokeObjectURL: () => {} });
    Object.assign(navigator, { share, canShare: () => true });
  });
  afterEach(() => {
    for (const key of ["share", "canShare", "clipboard", "userAgent"]) {
      Reflect.deleteProperty(navigator, key);
    }
    Object.assign(URL, { createObjectURL: before.create, revokeObjectURL: before.revoke });
  });
  async function openCard() {
    await open();
    press("End");
    await wait(600);
    await act(async () => button("Share")!.click());
  }

  it("says when they arrived instead of a small number", async () => {
    fetchYearRecap.mockResolvedValue({
      ...EMPTY_RECAP,
      length: "full",
      opening: { ...FULL_RECAP.opening, messages: 55 },
    });
    await openCard();
    const card = drawShareCard.mock.calls[0]![0];
    expect(card.stats).toEqual([]);
    expect(card.tagline).toBe("Short, but worth it.");
    expect(card.note).toBe("on pqp since August 14");
    expect(JSON.stringify(card)).not.toContain("55");
  });

  it("carries the viewer's own name and nobody else's", async () => {
    await openCard();
    const card = JSON.stringify(drawShareCard.mock.calls[0]![0]);
    expect(card).toContain("Duda's year on pqp");
    expect(card).toContain("pqp.gg/@duda");
    expect(drawShareCard.mock.calls[0]![0].note).toBe("all since October");
    for (const { user } of FULL_RECAP.people) {
      expect(card).not.toContain(user.displayName);
    }
    expect(card).not.toContain(FULL_RECAP.habits.server!.name);
  });

  it("hands the phone the picture and nothing beside it", async () => {
    await openCard();
    await act(async () => button("Share")!.click());
    expect(share).toHaveBeenCalledTimes(1);
    expect(Object.keys(share.mock.calls[0]![0])).toEqual(["files"]);
    expect(share.mock.calls[0]![0].files[0].name).toBe("pqp-2026.png");
  });

  it("says nothing when the share sheet is closed, and says so when it broke", async () => {
    await openCard();
    share.mockRejectedValueOnce(new DOMException("closed", "AbortError"));
    await act(async () => button("Share")!.click());
    expect(layer().textContent).not.toContain("didn't work");
    share.mockRejectedValueOnce(new DOMException("no", "NotAllowedError"));
    await act(async () => button("Share")!.click());
    expect(layer().textContent).toContain("didn't work");
  });

  it("goes back to the last slide on Escape, not out of the story", async () => {
    await openCard();
    press("ArrowLeft");
    expect(layer().querySelector("img")).not.toBeNull();
    press("Escape");
    expect(onClose).not.toHaveBeenCalled();
    expect(slide().dataset.slide).toBe("genre");
    expect(document.activeElement).toBe(button("Share"));
  });

  it("asks for the share sheet once, however often the button is pressed", async () => {
    await openCard();
    share.mockReturnValue(new Promise(() => {}));
    await act(async () => button("Share")!.click());
    await act(async () => button("Share")!.click());
    expect(share).toHaveBeenCalledTimes(1);
  });

  it("dates each number on its own when they were not all counted from the same month", async () => {
    fetchYearRecap.mockResolvedValue({ ...FULL_RECAP, music: null, share: null });
    await openCard();
    const card = drawShareCard.mock.calls[0]![0];
    expect(card.note).toBeNull();
    expect(card.stats.map((stat: { note: string | null }) => stat.note)).toEqual([
      "since October",
      "since October",
      null,
    ]);
  });

  it("copies or saves on a computer", async () => {
    touch = false;
    const write = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("ClipboardItem", class { constructor(readonly items: object) {} });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
    await openCard();
    expect(button("Share")).toBeUndefined();
    expect(button("Save image")).toBeDefined();
    await act(async () => button("Copy image")!.click());
    expect(Object.keys(write.mock.calls[0]![0][0].items)).toEqual(["image/png"]);
    expect(button("Copied")).toBeDefined();
  });

  it("leaves saving to the share sheet on an iPhone, and says how without one", async () => {
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
    });
    await openCard();
    expect(button("Save image")).toBeUndefined();
    press("Escape");
    Object.assign(navigator, { canShare: () => false });
    await act(async () => button("Share")!.click());
    expect(button("Save image")).toBeDefined();
    expect(layer().textContent).toContain("press and hold");
  });

  it("offers another try when the card could not be drawn", async () => {
    drawShareCard.mockRejectedValueOnce(new Error("no"));
    await openCard();
    expect(button("Share")).toBeUndefined();
    await act(async () => button("Try again")!.click());
    expect(button("Share")).toBeDefined();
  });
});

describe("before there is a story", () => {
  it("shows the short tape, with an invite only where they can invite", async () => {
    fetchYearRecap.mockResolvedValue({
      ...EMPTY_RECAP,
      opening: { ...EMPTY_RECAP.opening, joinedOn: "2026-12-12" },
    });
    await open();
    expect(layer().textContent).toContain("December 12");
    expect(layer().querySelector(".yr-progress")).toBeNull();
    act(() => button("Invite your friends")!.click());
    expect(onInvite).toHaveBeenCalledTimes(1);
    await open(null);
    expect(button("Invite your friends")).toBeUndefined();
  });

  it("gives a short tape their first message", async () => {
    const { firstMessage } = FULL_RECAP.opening;
    fetchYearRecap.mockResolvedValue({
      ...EMPTY_RECAP,
      opening: { joinedOn: "2026-08-14", messages: null, firstMessage },
    });
    await open();
    expect(layer().textContent).toContain("You arrived on August 14");
    expect(layer().querySelector("blockquote")!.textContent).toBe(firstMessage!.text);
    expect(layer().textContent).toContain("2027");
  });

  it("never takes the layer away between loading and the story", async () => {
    let answer: (recap: typeof FULL_RECAP) => void = () => {};
    fetchYearRecap.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await open();
    const before = layer();
    await act(async () => answer(FULL_RECAP));
    expect(slide().dataset.slide).toBe("opening");
    expect(layer()).toBe(before);
  });

  it("waits its turn quietly when the server is busy", async () => {
    fetchYearRecap
      .mockRejectedValueOnce(new ApiError(503, "busy", 5000))
      .mockResolvedValueOnce(FULL_RECAP);
    await open();
    expect(layer().textContent).toContain("Rewinding");
    await wait(4900);
    expect(fetchYearRecap).toHaveBeenCalledTimes(1);
    await wait(200);
    expect(slide().dataset.slide).toBe("opening");
  });

  it("stops asking after a while, and asks again on the button", async () => {
    fetchYearRecap.mockRejectedValue(new ApiError(503, "busy", 1000));
    await open();
    await wait(10_000);
    expect(fetchYearRecap).toHaveBeenCalledTimes(4);
    fetchYearRecap.mockResolvedValue(FULL_RECAP);
    await act(async () => button("Try again")!.click());
    expect(slide().dataset.slide).toBe("opening");
  });

  it("says a closed season plainly, with a way out", async () => {
    fetchYearRecap.mockRejectedValue(new ApiError(404, "not found"));
    await open();
    expect(layer().textContent).toContain("isn't open for your account");
    expect(fetchYearRecap).toHaveBeenCalledTimes(1);
  });
});
