// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JamEngine } from "@/lib/jam";

/**
 * THE RULE: the browser's microphone prompt is a first visitor's, and it comes with the press of the
 * record button, not with the studio opening. Where the permission is already decided the input opens
 * at once, as it always did (the meter works, and a refusal is said up front).
 *
 * The engine is a fake that counts `openInput`.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const openInput = vi.fn();
const engine = {
  context: { state: "running", sampleRate: 48000, resume: vi.fn(async () => undefined) },
  player: { stop: vi.fn(), play: vi.fn(async () => undefined), removeStem: vi.fn() },
  input: null as unknown,
  onDevicesChanged: () => () => undefined,
  openInput,
  latency: async () => ({ key: "k", current: { method: "estimate", ms: 32, confidence: "low" } }),
  record: vi.fn(async () => ({ captureStartFrame: 0, backingStartFrame: 0, stop: async () => ({}), cancel: async () => undefined })),
} as unknown as JamEngine;

vi.mock("@/lib/jam-session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jam-session")>()),
  getJamEngine: async () => engine,
  syncJamStems: async () => undefined,
}));
vi.mock("@/lib/jam", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jam")>()),
  listInputs: async () => [],
}));
vi.mock("@/lib/jam-level", () => ({ createLevelMeter: () => ({ read: () => 0, close: () => undefined }) }));
vi.mock("@/hooks/use-leave-guard", () => ({ phaseHoldsUnsentWork: () => false, useLeaveGuard: () => undefined }));

import { micWouldAsk, useJamStudio } from "./use-jam-studio";

type Studio = ReturnType<typeof useJamStudio>;
let studio: Studio | null = null;
let root: Root | null = null;
let host: HTMLElement;

function Probe() {
  studio = useJamStudio({
    channelId: "c",
    songId: null,
    backing: [],
    draft: { title: "Jam", artist: null, joinMode: "open", wantedInstruments: [], nonce: "n" },
    initialInstrument: "guitar",
    viewerId: "v",
    canSwitchMix: true,
    songDeleted: false,
  });
  return null;
}

function permission(state: string | "throws" | "absent") {
  Object.defineProperty(navigator, "permissions", {
    configurable: true,
    value:
      state === "absent"
        ? undefined
        : { query: state === "throws" ? vi.fn(async () => Promise.reject(new TypeError("unsupported"))) : vi.fn(async () => ({ state })) },
  });
}

async function mount() {
  await act(async () => {
    root = createRoot(host);
    root.render(<Probe />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

beforeEach(() => {
  openInput.mockReset();
  openInput.mockImplementation(async () => {
    const input = { deviceId: "d", stream: {}, close: vi.fn() };
    (engine as unknown as { input: unknown }).input = input;
    return input;
  });
  (engine as unknown as { input: unknown }).input = null;
  (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = class {};
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  studio = null;
  host.remove();
});

describe("micWouldAsk", () => {
  it("is true while the permission is undecided, and when the browser cannot say", async () => {
    permission("prompt");
    expect(await micWouldAsk()).toBe(true);
    permission("throws");
    expect(await micWouldAsk()).toBe(true);
    permission("absent");
    expect(await micWouldAsk()).toBe(true);
  });

  it("is false once it is granted or refused: nothing more would be asked", async () => {
    permission("granted");
    expect(await micWouldAsk()).toBe(false);
    permission("denied");
    expect(await micWouldAsk()).toBe(false);
  });
});

describe("the studio's microphone", () => {
  it("is not opened while the studio boots for somebody never asked: it waits for the record press", async () => {
    permission("prompt");
    await mount();
    expect(openInput).not.toHaveBeenCalled();
    expect(studio!.mic).toBe("waiting");
    expect(studio!.phase).toBe("setup");
    // No latency card either: it needs an open input, and the first take must not start behind a nag.
    expect(studio!.needsCheck).toBe(false);
  });

  it("the record press opens it, then the take starts", async () => {
    permission("prompt");
    await mount();
    await act(async () => {
      await studio!.startRecording();
    });
    expect(openInput).toHaveBeenCalledTimes(1);
    expect(studio!.mic).toBe("ready");
    expect(studio!.phase).toBe("countdown");
  });

  it("a refusal at the press says so and starts nothing", async () => {
    permission("prompt");
    openInput.mockRejectedValue(Object.assign(new Error("no"), { name: "NotAllowedError" }));
    await mount();
    await act(async () => {
      await studio!.startRecording();
    });
    expect(studio!.mic).toBe("denied");
    expect(studio!.phase).toBe("setup");
  });

  it("opens at once where the permission is already granted, as before", async () => {
    permission("granted");
    await mount();
    expect(openInput).toHaveBeenCalledTimes(1);
    expect(studio!.mic).toBe("ready");
  });
});
