// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OnlineToasts } from "@/components/retro/retro-online-toasts";
import {
  FriendsContext,
  useFriends,
  useFriendsStore,
  type FriendsState,
} from "./use-friends";

const fetchFriends = vi.hoisted(() => vi.fn());
const fetchPendingDepoimentos = vi.hoisted(() => vi.fn());

vi.mock("./friends-api", () => ({
  fetchFriends,
  acceptFriendRequest: vi.fn(),
  removeFriend: vi.fn(),
  sendFriendRequest: vi.fn(),
}));
vi.mock("@/components/depoimentos/depoimentos-api", () => ({
  fetchPendingDepoimentos,
  approveDepoimento: vi.fn(),
  deleteDepoimento: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let store: FriendsState;
let visibility: DocumentVisibilityState = "visible";
let queue: { id: string }[] = [];

function Consumer() {
  useFriends();
  return null;
}

function Shell({ toasts }: { toasts?: boolean }) {
  store = useFriendsStore(true);
  return (
    <FriendsContext.Provider value={store}>
      <Consumer />
      {toasts !== undefined && (
        <OnlineToasts
          enabled={toasts}
          sounds={false}
          myStatus="online"
          focusedPeerId={null}
          onOpen={() => {}}
        />
      )}
    </FriendsContext.Provider>
  );
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function render(toasts?: boolean) {
  root ??= createRoot(document.createElement("div"));
  act(() => root!.render(<Shell toasts={toasts} />));
  await advance(0);
}

async function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await advance(0);
}

/** [friends reads, depoimento reads] since the last call. */
function reads(): [number, number] {
  const counted: [number, number] = [
    fetchFriends.mock.calls.length,
    fetchPendingDepoimentos.mock.calls.length,
  ];
  fetchFriends.mockClear();
  fetchPendingDepoimentos.mockClear();
  return counted;
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  queue = [];
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  fetchFriends.mockReset().mockResolvedValue({ friends: [], incoming: [], outgoing: [] });
  fetchPendingDepoimentos
    .mockReset()
    .mockImplementation(async () => ({ depoimentos: queue }));
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the friends timer", () => {
  it("reads both at boot, then friends alone", async () => {
    await render();
    expect(reads()).toEqual([1, 1]);
    await advance(60_000);
    expect(reads()).toEqual([4, 0]);
  });

  it("rests while hidden and reads once on the way back", async () => {
    await render();
    reads();
    await setVisibility("hidden");
    await advance(60_000);
    expect(reads()).toEqual([0, 0]);
    await setVisibility("visible");
    expect(reads()).toEqual([1, 1]);
  });

  it("does not read again for a quick look away", async () => {
    await render();
    reads();
    await setVisibility("hidden");
    await advance(5_000);
    await setVisibility("visible");
    expect(reads()).toEqual([0, 0]);
  });

  it("keeps going while hidden when Modo 2005's cards are on, and stops with them", async () => {
    await render(true);
    await setVisibility("hidden");
    reads();
    await advance(60_000);
    expect(reads()).toEqual([4, 0]);
    await render(false);
    await advance(60_000);
    expect(reads()).toEqual([0, 0]);
  });
});

describe("pending depoimentos", () => {
  it("arrive live on the socket frame", async () => {
    await render();
    queue = [{ id: "d1" }];
    act(() => store.applyNudge("depoimento"));
    await advance(0);
    expect(store.pendingDepoimentos).toEqual(queue);
  });

  it("sent during a disconnect arrive on reconnect, even while hidden", async () => {
    await render();
    await setVisibility("hidden");
    queue = [{ id: "d2" }];
    reads();
    act(() => {
      store.applyReconnect();
      store.applyReconnect();
    });
    await advance(2_000);
    expect(reads()).toEqual([1, 1]);
    expect(store.pendingDepoimentos).toEqual(queue);
  });

  it("are not lost when a tick overtakes the read the frame started", async () => {
    await render();
    let answer!: (value: unknown) => void;
    fetchPendingDepoimentos.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)),
    );
    act(() => store.applyNudge("depoimento"));
    await advance(15_000);
    await act(async () => answer({ depoimentos: [{ id: "d3" }] }));
    expect(store.pendingDepoimentos).toEqual([{ id: "d3" }]);
  });

  it("are asked for again by the timer after a failed read", async () => {
    fetchPendingDepoimentos.mockRejectedValueOnce(new Error("offline"));
    await render();
    reads();
    await advance(15_000);
    expect(reads()).toEqual([1, 1]);
    await advance(15_000);
    expect(reads()).toEqual([1, 0]);
  });
});
