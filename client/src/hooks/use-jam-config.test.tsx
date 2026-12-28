// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchJamConfigMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/jam-api", () => ({
  fetchJamConfig: (...args: unknown[]) => fetchJamConfigMock(...args),
}));

const {
  JAM_CONFIG_RECOVERY_MS,
  JAM_CONFIG_TAP_WAIT_MS,
  ensureJamConfig,
  refreshJamConfig,
  refreshJamConfigWithin,
  useJamConfig,
  useJamConfigRecovery,
} = await import("./use-jam-config");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OFF = { enabled: false, uploads: true, betaNotice: false };
const ON = { enabled: true, uploads: true, betaNotice: true };

let root: Root | null = null;
let host: HTMLElement | null = null;
const seen: Array<{ enabled: boolean; loaded: boolean }> = [];

function Probe({ serverId, recover = false }: { serverId: string; recover?: boolean }) {
  const config = useJamConfig(serverId);
  useJamConfigRecovery(recover ? serverId : null, config);
  seen.push({ enabled: config.enabled, loaded: config.loaded });
  return null;
}

function mount(serverId: string, recover = false) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<Probe serverId={serverId} recover={recover} />));
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve();
    }
  });
}

beforeEach(() => {
  fetchJamConfigMock.mockReset();
  seen.length = 0;
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.useRealTimers();
});

describe("a Jam config held as off, and the operator turns the Jam on", () => {
  it("refreshJamConfig reads again NOW and the pane that holds it sees on (the one tap used to land on 'paused')", async () => {
    fetchJamConfigMock.mockResolvedValueOnce(OFF);
    mount("server-refresh");
    await flush();
    expect(seen.at(-1)).toEqual({ enabled: false, loaded: true });

    fetchJamConfigMock.mockResolvedValue(ON);
    const fresh = await refreshJamConfig("server-refresh");
    await flush();
    expect(fresh.enabled).toBe(true);
    expect(seen.at(-1)).toEqual({ enabled: true, loaded: true });
    // Held for the next reader too: nothing asks again.
    fetchJamConfigMock.mockClear();
    expect((await ensureJamConfig("server-refresh")).enabled).toBe(true);
    expect(fetchJamConfigMock).not.toHaveBeenCalled();
  });

  it("a read already in flight across the flip is waited out and the read is made once more", async () => {
    let finishStale: (value: typeof OFF) => void = () => undefined;
    fetchJamConfigMock.mockReturnValueOnce(new Promise((resolve) => (finishStale = resolve)));
    fetchJamConfigMock.mockResolvedValue(ON);
    const first = ensureJamConfig("server-inflight");
    const refreshed = refreshJamConfig("server-inflight");
    finishStale(OFF);
    await first;
    expect((await refreshed).enabled).toBe(true);
    expect(fetchJamConfigMock).toHaveBeenCalledTimes(2);
  });

  it("a failed read keeps what was held", async () => {
    fetchJamConfigMock.mockResolvedValueOnce(ON);
    expect((await ensureJamConfig("server-keep")).enabled).toBe(true);
    fetchJamConfigMock.mockRejectedValue(Object.assign(new Error("net"), { status: 500 }));
    expect((await refreshJamConfig("server-keep")).enabled).toBe(true);
  });

  it("a tap never waits longer than a few seconds for a read that stalls, and never rejects", async () => {
    vi.useFakeTimers();
    fetchJamConfigMock.mockReturnValue(new Promise(() => {}));
    let done = false;
    const tap = refreshJamConfigWithin("server-stall").then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(JAM_CONFIG_TAP_WAIT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    await tap;
    expect(done).toBe(true);

    fetchJamConfigMock.mockRejectedValue(new Error("net"));
    await expect(refreshJamConfigWithin("server-fail")).resolves.toBeUndefined();
  });

  it("a wall drawn as paused looks again by itself, and stops once the Jam is on", async () => {
    vi.useFakeTimers();
    fetchJamConfigMock.mockResolvedValueOnce(OFF);
    mount("server-recover", true);
    await flush();
    expect(seen.at(-1)).toEqual({ enabled: false, loaded: true });
    expect(fetchJamConfigMock).toHaveBeenCalledTimes(1);

    // The operator turns it on; nothing tells the browser, so the wall asks on its own timer.
    fetchJamConfigMock.mockResolvedValue(ON);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(JAM_CONFIG_RECOVERY_MS + 10);
    });
    await flush();
    expect(seen.at(-1)).toEqual({ enabled: true, loaded: true });
    expect(fetchJamConfigMock).toHaveBeenCalledTimes(2);

    // Enabled: no more reads.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(JAM_CONFIG_RECOVERY_MS * 3);
    });
    expect(fetchJamConfigMock).toHaveBeenCalledTimes(2);
  });

  it("a wall whose Jam is on never polls", async () => {
    vi.useFakeTimers();
    fetchJamConfigMock.mockResolvedValue(ON);
    mount("server-on", true);
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(JAM_CONFIG_RECOVERY_MS * 3);
    });
    expect(fetchJamConfigMock).toHaveBeenCalledTimes(1);
  });
});
