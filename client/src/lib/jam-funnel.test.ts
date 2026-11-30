import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ apiFetch }));

const funnel = await import("./jam-funnel");

beforeEach(() => {
  vi.useFakeTimers();
  apiFetch.mockReset();
  apiFetch.mockResolvedValue(undefined);
  funnel.resetJamFunnelForTests();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the Jam funnel, client side", () => {
  it("sends nothing while the server has not turned it on", async () => {
    funnel.trackJamFunnel("studio_opened", { serverId: "s1" });
    funnel.flushJamFunnel();
    await vi.advanceTimersByTimeAsync(5000);
    expect(apiFetch).not.toHaveBeenCalled();
    expect(funnel.jamFunnelQueueForTests()).toEqual([]);
  });

  it("turning it off drops what was waiting", async () => {
    funnel.setJamFunnelEnabled(true);
    funnel.trackJamFunnel("studio_opened");
    funnel.setJamFunnelEnabled(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("batches the steps into one authenticated post", async () => {
    funnel.setJamFunnelEnabled(true);
    funnel.trackJamFunnel("studio_opened", { serverId: "s1", props: { instrument: "bass" } });
    funnel.trackJamFunnel("record_started", { props: { instrument: "bass" } });
    expect(apiFetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    const [path, init] = apiFetch.mock.calls[0]!;
    expect(path).toBe("/api/jam/funnel");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      events: [
        { name: "studio_opened", serverId: "s1", props: { instrument: "bass" } },
        { name: "record_started", props: { instrument: "bass" } },
      ],
    });
  });

  it("the studio's controls are one step per load each, however many presses", async () => {
    funnel.setJamFunnelEnabled(true);
    for (let i = 0; i < 6; i += 1) {
      funnel.trackJamFunnel("scrubbed", { serverId: "s1" });
      funnel.trackJamFunnel("track_muted", { serverId: "s1" });
      funnel.trackJamFunnel("video_chosen", { serverId: "s1" });
    }
    await vi.advanceTimersByTimeAsync(2000);
    const sent = JSON.parse(apiFetch.mock.calls[0]![1].body).events.map((event: { name: string }) => event.name);
    expect(sent).toEqual(["scrubbed", "track_muted", "video_chosen"]);
  });

  it("a *_shown step is one per name, surface and server in a load", async () => {
    funnel.setJamFunnelEnabled(true);
    for (let i = 0; i < 5; i += 1) {
      funnel.trackJamFunnel("owner_notice_shown", { serverId: "s1", props: { surface: "approval_notice" } });
    }
    funnel.trackJamFunnel("owner_notice_shown", { serverId: "s1", props: { surface: "beta_card" } });
    funnel.trackJamFunnel("owner_notice_shown", { serverId: "s2", props: { surface: "approval_notice" } });
    funnel.trackJamFunnel("record_started");
    funnel.trackJamFunnel("record_started");
    expect(funnel.jamFunnelQueueForTests().map((e) => e.name)).toEqual([
      "owner_notice_shown",
      "owner_notice_shown",
      "owner_notice_shown",
      "record_started",
      "record_started",
    ]);
  });

  it("a song opened by somebody else is one step per song in a load, however often it is noted", () => {
    funnel.setJamFunnelEnabled(true);
    const songA = "0b8f2c1e-4d5a-4e6f-8a7b-1c2d3e4f5a6b";
    const songB = "1c9a3d2f-5e6b-4f70-9b8c-2d3e4f5a6b7c";
    for (let i = 0; i < 7; i += 1) {
      funnel.trackJamFunnel("song_opened_by_other", { serverId: "s1", songId: songA });
    }
    funnel.trackJamFunnel("song_opened_by_other", { serverId: "s1", songId: songB });
    expect(funnel.jamFunnelQueueForTests()).toEqual([
      { name: "song_opened_by_other", serverId: "s1", songId: songA },
      { name: "song_opened_by_other", serverId: "s1", songId: songB },
    ]);
  });

  it("goes out at once at the batch limit, and the rest waits for the next batch", async () => {
    funnel.setJamFunnelEnabled(true);
    for (let i = 0; i < 25; i += 1) {
      funnel.trackJamFunnel("record_started");
    }
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(apiFetch.mock.calls[0]![1].body).events).toHaveLength(20);
    await vi.advanceTimersByTimeAsync(2000);
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(apiFetch.mock.calls[1]![1].body).events).toHaveLength(5);
  });

  it("never throws and never waits: a failed, refused or throwing request is dropped", async () => {
    funnel.setJamFunnelEnabled(true);
    apiFetch.mockRejectedValueOnce(Object.assign(new Error("429"), { status: 429 }));
    funnel.trackJamFunnel("record_started");
    expect(() => funnel.flushJamFunnel()).not.toThrow();
    await vi.advanceTimersByTimeAsync(10);
    apiFetch.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    funnel.trackJamFunnel("studio_opened");
    expect(() => funnel.flushJamFunnel()).not.toThrow();
    expect(funnel.jamFunnelQueueForTests()).toEqual([]);
  });

  it("the page being hidden flushes with keepalive", async () => {
    funnel.setJamFunnelEnabled(true);
    funnel.trackJamFunnel("record_started");
    funnel.flushJamFunnel(true);
    expect(apiFetch.mock.calls[0]![1].keepalive).toBe(true);
  });
});
