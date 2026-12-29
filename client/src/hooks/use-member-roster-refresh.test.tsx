// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthorGoneCheck } from "./use-confirmed-gone-authors";
import type { HeldRoster } from "./use-member-roster-refresh";

const fetchMembersMock = vi.hoisted(() => vi.fn());
const fetchStatusesMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({
  fetchMembers: (...args: unknown[]) => fetchMembersMock(...args),
  fetchMemberStatuses: (...args: unknown[]) => fetchStatusesMock(...args),
}));

const { useMemberRosterRefresh, nudgeFloorMs, SPACED_WHOLE_READ_MIN_MEMBERS } =
  await import("./use-member-roster-refresh");
const { useConfirmedGoneAuthors } = await import("./use-confirmed-gone-authors");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let refreshNow: () => Promise<ReadonlySet<string> | null>;
let applied: unknown[][] = [];
let appliedStatuses: unknown[] = [];
let held: { current: HeldRoster | null } = { current: null };
let useLean = false;
let staff = false;

function Probe(props: { nudge: number; size: number }) {
  refreshNow = useMemberRosterRefresh(
    "s1",
    props.nudge,
    (members) => applied.push(members),
    props.size,
    useLean
      ? {
          held,
          onStatuses: (statuses) => appliedStatuses.push(statuses),
          staff,
        }
      : undefined,
  );
  return null;
}

let root: Root;
let host: HTMLElement;
let visibility: DocumentVisibilityState = "visible";

function render(nudge: number, size: number) {
  act(() => root.render(<Probe nudge={nudge} size={size} />));
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMembersMock.mockReset().mockResolvedValue({ members: [] });
  fetchStatusesMock.mockReset();
  applied = [];
  appliedStatuses = [];
  held = { current: null };
  useLean = false;
  staff = false;
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

describe("useMemberRosterRefresh", () => {
  it("floors nudged reads at the poll cadence on a large roster", () => {
    expect(nudgeFloorMs(10)).toBe(3_000);
    expect(nudgeFloorMs(400)).toBe(15_000);
  });

  it("a presence storm on 400 members costs about the poll, not 20 reads a minute", async () => {
    render(0, 400);
    for (let i = 1; i <= 60; i++) {
      render(i, 400);
      await advance(1_000);
    }
    // 60 s of one nudge per second: floor 15 s gives a handful, not ~20.
    expect(fetchMembersMock.mock.calls.length).toBeLessThanOrEqual(5);
  });

  it("small rosters still refresh quickly", async () => {
    render(0, 5);
    render(1, 5);
    await advance(3_500);
    expect(fetchMembersMock).toHaveBeenCalledTimes(1);
  });

  it("does not read on a nudge while the tab is hidden", async () => {
    render(0, 5);
    visibility = "hidden";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    render(1, 5);
    await advance(20_000);
    expect(fetchMembersMock).not.toHaveBeenCalled();
  });

  it("refreshNow reads at once, past the nudge floor, and says who the read held", async () => {
    render(0, 5);
    fetchMembersMock.mockResolvedValueOnce({ members: [{ id: "u1" }, { id: "u2" }] });
    let held: ReadonlySet<string> | null = null;
    await act(async () => {
      held = await refreshNow();
    });
    expect(held).toEqual(new Set(["u1", "u2"]));
    expect(fetchMembersMock).toHaveBeenCalledTimes(1);
    expect(applied).toEqual([[{ id: "u1" }, { id: "u2" }]]);

    fetchMembersMock.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      held = await refreshNow();
    });
    expect(held).toBeNull();
    expect(applied).toHaveLength(1);
  });

  describe("the lean poll for a big roster", () => {
    const BIG = 250;

    it("asks only for the statuses while the roster token still matches", async () => {
      useLean = true;
      held.current = { serverId: "s1", token: "tok", count: BIG, readAt: Date.now() };
      fetchStatusesMock.mockResolvedValue({
        roster: "tok",
        count: BIG,
        statuses: { u1: "online" },
      });
      render(0, BIG);
      await advance(15_500);
      expect(fetchStatusesMock).toHaveBeenCalledTimes(1);
      expect(fetchMembersMock).not.toHaveBeenCalled();
      expect(appliedStatuses).toEqual([{ u1: "online" }]);
      expect(applied).toHaveLength(0);
    });

    it("reads the whole list when somebody joined or left, then goes lean again", async () => {
      useLean = true;
      held.current = { serverId: "s1", token: "old", count: BIG, readAt: Date.now() };
      fetchStatusesMock.mockResolvedValue({
        roster: "new",
        count: BIG + 1,
        statuses: {},
      });
      fetchMembersMock.mockResolvedValue({
        roster: "new",
        members: Array.from({ length: BIG + 1 }, (_, i) => ({ id: `u${i}` })),
      });
      render(0, BIG);
      await advance(15_500);
      expect(fetchMembersMock).toHaveBeenCalledTimes(1);
      expect(applied).toHaveLength(1);
      // The new token and count are the baseline now.
      expect(held.current).toMatchObject({
        serverId: "s1",
        token: "new",
        count: BIG + 1,
      });

      await advance(15_000);
      expect(fetchMembersMock).toHaveBeenCalledTimes(1);
      expect(fetchStatusesMock).toHaveBeenCalledTimes(2);
    });

    it("never goes lean for a small roster", async () => {
      useLean = true;
      held.current = { serverId: "s1", token: "tok", count: 50, readAt: Date.now() };
      render(0, 50);
      await advance(15_500);
      expect(fetchStatusesMock).not.toHaveBeenCalled();
      expect(fetchMembersMock).toHaveBeenCalledTimes(1);
    });

    it("reads the whole list when there is no token yet, or it is for another server", async () => {
      useLean = true;
      held.current = null;
      render(0, BIG);
      await advance(15_500);
      expect(fetchStatusesMock).not.toHaveBeenCalled();
      expect(fetchMembersMock).toHaveBeenCalledTimes(1);

      fetchMembersMock.mockClear();
      held.current = { serverId: "other", token: "tok", count: BIG, readAt: Date.now() };
      await advance(15_500);
      expect(fetchStatusesMock).not.toHaveBeenCalled();
      expect(fetchMembersMock).toHaveBeenCalledTimes(1);
    });

    it("falls back to the whole list when the lean read fails (an API without the route)", async () => {
      useLean = true;
      held.current = { serverId: "s1", token: "tok", count: BIG, readAt: Date.now() };
      fetchStatusesMock.mockRejectedValue(new Error("404"));
      render(0, BIG);
      await advance(15_500);
      expect(fetchStatusesMock).toHaveBeenCalledTimes(1);
      expect(fetchMembersMock).toHaveBeenCalledTimes(1);
    });

    it("refreshNow always reads the whole list: its caller needs the ids", async () => {
      useLean = true;
      held.current = { serverId: "s1", token: "tok", count: BIG, readAt: Date.now() };
      render(0, BIG);
      fetchMembersMock.mockResolvedValueOnce({
        roster: "tok",
        members: [{ id: "u1" }],
      });
      let ids: ReadonlySet<string> | null = null;
      await act(async () => {
        ids = await refreshNow();
      });
      expect(ids).toEqual(new Set(["u1"]));
      expect(fetchStatusesMock).not.toHaveBeenCalled();
    });
  });

  describe("a list too big to read again for every join", () => {
    const LIMIT = SPACED_WHOLE_READ_MIN_MEMBERS;
    let members: { id: string }[];
    let online: Record<string, string>;

    /** A server whose membership the test changes; both routes answer from it. */
    function open(size: number) {
      members = Array.from({ length: size }, (_, i) => ({ id: `u${i}` }));
      online = {};
      const token = () => `t:${members.map((m) => m.id).join()}`;
      fetchStatusesMock.mockImplementation(async () => ({
        roster: token(),
        count: members.length,
        statuses: { ...online },
      }));
      fetchMembersMock.mockImplementation(async () => ({
        roster: token(),
        members: [...members],
      }));
      useLean = true;
      held.current = {
        serverId: "s1",
        token: token(),
        count: size,
        readAt: Date.now(),
      };
      render(0, size);
    }

    it("20 joins cost one whole read, no later than five minutes after the first", async () => {
      open(LIMIT + 1);
      for (let i = 0; i < 20; i++) {
        members.push({ id: `new${i}` });
        online = { u1: "online", [`new${i}`]: "online" };
        await advance(10_000);
      }
      expect(fetchMembersMock).not.toHaveBeenCalled();
      // The dots of the people already in the list did not wait.
      expect(appliedStatuses.at(-1)).toMatchObject({ u1: "online" });

      await advance(120_000);
      expect(fetchMembersMock).toHaveBeenCalledTimes(1);
      expect(applied.at(-1)).toHaveLength(LIMIT + 21);

      // Nobody else joined: nothing more to read.
      await advance(600_000);
      expect(fetchMembersMock).toHaveBeenCalledTimes(1);
    });

    it("shows a join soon when the list was last read long ago", async () => {
      open(LIMIT + 1);
      await advance(600_000);
      members.push({ id: "new" });
      await advance(15_000 + 60_000 + 15_000);
      expect(fetchMembersMock).toHaveBeenCalledTimes(1);
    });

    it("finds out about a join it was offline for", async () => {
      open(LIMIT + 1);
      const statusesNow = fetchStatusesMock.getMockImplementation()!;
      const membersNow = fetchMembersMock.getMockImplementation()!;
      fetchStatusesMock.mockRejectedValue(new Error("offline"));
      fetchMembersMock.mockRejectedValue(new Error("offline"));
      members.push({ id: "new" });
      await advance(60_000);
      fetchStatusesMock.mockImplementation(statusesNow);
      fetchMembersMock.mockImplementation(membersNow);
      await advance(300_000);
      expect(applied).toHaveLength(1);
      expect(applied[0]).toContainEqual({ id: "new" });
    });

    it("staff read every change at once: they may have to kick the newcomer", async () => {
      staff = true;
      open(LIMIT + 1);
      members.push({ id: "new" });
      await advance(15_500);
      expect(applied.at(-1)).toContainEqual({ id: "new" });
      // And somebody kicked is gone at the next poll.
      members.pop();
      await advance(15_000);
      expect(applied.at(-1)).not.toContainEqual({ id: "new" });
      expect(fetchMembersMock).toHaveBeenCalledTimes(2);

      await act(async () => {
        await refreshNow();
      });
      expect(fetchMembersMock).toHaveBeenCalledTimes(3);
    });

    it("a list at the limit reads every change at once, as before", async () => {
      open(LIMIT - 5);
      for (let i = 0; i < 3; i++) {
        members.push({ id: `new${i}` });
        await advance(15_500);
        expect(fetchMembersMock).toHaveBeenCalledTimes(i + 1);
      }
      open(LIMIT);
      fetchMembersMock.mockClear();
      await act(async () => {
        await refreshNow();
      });
      expect(fetchMembersMock).toHaveBeenCalledTimes(1);
    });

    describe("somebody not in the list writes", () => {
      let check: AuthorGoneCheck;
      const NOBODY = new Map<string, unknown>();
      function Chat() {
        check = useConfirmedGoneAuthors("s1", refreshNow, NOBODY);
        return null;
      }
      function openChat() {
        open(LIMIT + 1);
        act(() =>
          root.render(
            <>
              <Probe nudge={0} size={LIMIT + 1} />
              <Chat />
            </>,
          ),
        );
      }
      const write = (authorId: string) =>
        act(() => check.report([{ authorId, messageId: `m-${authorId}` }]));

      it("20 newcomers writing within a minute cost one read, and none reads as gone", async () => {
        openChat();
        for (let i = 0; i < 20; i++) {
          members.push({ id: `new${i}` });
          write(`new${i}`);
          await advance(2_500);
        }
        expect(fetchMembersMock).not.toHaveBeenCalled();
        await advance(40_000);
        expect(fetchMembersMock).toHaveBeenCalledTimes(1);
        expect(check.confirmed.size).toBe(0);
        // It settled the ones who wrote while it was waiting too.
        await advance(200_000);
        expect(fetchMembersMock).toHaveBeenCalledTimes(1);
      });

      it("the delayed read still says who left, and is seconds away on a quiet server", async () => {
        openChat();
        await advance(300_000);
        write("left");
        expect(check.confirmed.size).toBe(0);
        await advance(30_000);
        expect(fetchMembersMock).toHaveBeenCalledTimes(1);
        expect(check.confirmed).toEqual(new Set(["left"]));
      });

      it("a wait does not read once the shell is gone", async () => {
        openChat();
        write("left");
        act(() => root.render(<></>));
        await advance(120_000);
        expect(fetchMembersMock).not.toHaveBeenCalled();
      });
    });
  });
});
