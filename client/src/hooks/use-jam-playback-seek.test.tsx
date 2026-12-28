// @vitest-environment jsdom
import type { JamTrack } from "@pqp/shared";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JamEngine } from "@/lib/jam";

/**
 * A seek made while the stems are still loading (a slow network, a first open) used to be
 * thrown away: the engine has no length yet, so it clamped the target to 0 and the bar sat
 * at 0:00 for seconds. The hook now remembers the last place asked for, shows it at once, and
 * moves the engine there when the stems are in.
 *
 * The engine is a fake with the real one's rule: a seek is kept inside the song's length,
 * which is 0 until a stem has loaded.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stems = new Map<string, string>();
let release: (() => void) | null = null;
const place = { ms: 0 };
const play = vi.fn(async (_from?: number) => undefined);
const engine = {
  context: { state: "running", resume: vi.fn(async () => undefined) },
  player: {
    state: "stopped",
    get durationMs() {
      return stems.size > 0 ? 10_000 : 0;
    },
    stems: () => [...stems.keys()].map((id) => ({ id })),
    stem: (id: string) => (stems.has(id) ? { id } : null),
    removeStem: (id: string) => stems.delete(id),
    updateStem: vi.fn(),
    // the download takes as long as the test says
    loadStem: vi.fn(
      (id: string, url: string) =>
        new Promise<void>((resolve) => {
          release = () => {
            stems.set(id, url);
            resolve();
          };
        }),
    ),
    stop: vi.fn(),
    play,
    pause: vi.fn(),
    seek: vi.fn((ms: number) => {
      place.ms = Math.min(Math.max(0, ms), stems.size > 0 ? 10_000 : 0);
    }),
  },
} as unknown as JamEngine;

const preview = vi.fn();
const settle = vi.fn();

vi.mock("@/lib/jam-session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jam-session")>()),
  getJamEngine: async () => engine,
}));
vi.mock("./use-jam-clock", () => ({
  useEngineClock: () => ({ clock: { subscribe: () => () => undefined, preview, settle }, transport: "stopped", durationMs: 0 }),
}));

import { type JamPlayback, useJamPlayback } from "./use-jam-playback";

const track = (id: string): JamTrack =>
  ({
    id,
    authorId: "someone",
    inMix: true,
    instrument: "guitar",
    audioUrl: `https://media.test/${id}.flac?s=1`,
    offsetMs: 0,
    trimStartMs: 0,
    trimEndMs: 0,
    gain: 1,
  }) as unknown as JamTrack;

let counter = 0;
const uid = () => `stem-${++counter}`;
let root: Root | null = null;
let host: HTMLElement | null = null;
let playback: JamPlayback | null = null;

function Probe({ songId, autoplay, tracks }: { songId: string; autoplay?: boolean; tracks: readonly JamTrack[] }) {
  playback = useJamPlayback(songId, tracks, { autoplay });
  return null;
}

async function settleTime() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

async function render(props: { songId: string; autoplay?: boolean; tracks: readonly JamTrack[] }) {
  if (!root) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => {
    root!.render(<Probe {...props} />);
  });
  await settleTime();
}

beforeEach(() => {
  stems.clear();
  release = null;
  place.ms = 0;
  play.mockClear();
  preview.mockClear();
  settle.mockClear();
  vi.mocked(engine.player.seek).mockClear();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  playback = null;
});

describe("a seek while the stems are loading", () => {
  it("is remembered and applied when they are in, not clamped to 0 and lost", async () => {
    await render({ songId: "song-a", tracks: [track(uid())] });
    expect(playback!.status).toBe("loading");
    act(() => playback!.seek(4000));
    expect(place.ms).toBe(0); // nothing to seek in yet
    await act(async () => {
      release!();
    });
    await settleTime();
    expect(playback!.status).toBe("ready");
    expect(place.ms).toBe(4000);
  });

  it("is shown at once, so the bar and the clock acknowledge the gesture", async () => {
    await render({ songId: "song-a", tracks: [track(uid())] });
    act(() => playback!.seek(4000));
    expect(preview).toHaveBeenCalledWith(4000);
  });

  it("keeps only the last place asked for", async () => {
    await render({ songId: "song-a", tracks: [track(uid())] });
    act(() => playback!.seek(2000));
    act(() => playback!.seek(7000));
    await act(async () => {
      release!();
    });
    await settleTime();
    expect(place.ms).toBe(7000);
  });

  it("hands the clock back to the engine once it is applied", async () => {
    await render({ songId: "song-a", tracks: [track(uid())] });
    settle.mockClear(); // opening the song hands the clock to the engine once; what matters is after the seek
    act(() => playback!.seek(4000));
    expect(settle).not.toHaveBeenCalled();
    await act(async () => {
      release!();
    });
    await settleTime();
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it("starts an autoplay from where the person asked, not from the top", async () => {
    await render({ songId: "song-a", autoplay: true, tracks: [track(uid())] });
    act(() => playback!.seek(4000));
    await act(async () => {
      release!();
    });
    await settleTime();
    // the audio context is running here, so the request is spent: from the remembered place
    expect(play).toHaveBeenCalledWith(4000);
  });

  it("a seek once the stems are in goes straight to the engine, as before", async () => {
    await render({ songId: "song-a", tracks: [track(uid())] });
    await act(async () => {
      release!();
    });
    await settleTime();
    act(() => playback!.seek(3000));
    expect(place.ms).toBe(3000);
    expect(preview).not.toHaveBeenCalled();
  });

  it("is forgotten when another song opens", async () => {
    await render({ songId: "song-a", tracks: [track(uid())] });
    act(() => playback!.seek(4000));
    stems.clear();
    await render({ songId: "song-b", tracks: [track(uid())] });
    await act(async () => {
      release!();
    });
    await settleTime();
    expect(place.ms).toBe(0);
  });
});
