// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { publishVoiceActivity } from "@/lib/voice-activity-store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/components/voice/hls-watch-player", () => ({ HlsWatchPlayer: () => null }));
const { CinemaStage } = await import("./cinema-stage");

const say = (...speakingPeerIds: string[]) =>
  act(() => publishVoiceActivity({ speakingPeerIds, isTransmitting: false }));

afterEach(() => say());

it("the faces over the film light for the person talking", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const person = (name: string, speakingPeerId: string | null) => ({
    key: name,
    name,
    avatarUrl: null,
    speakingPeerId,
    isHost: false,
  });
  act(() =>
    root.render(
      <CinemaStage
        hlsUrl="/x.m3u8"
        viewerCount={0}
        audience={[]}
        stagePeople={[person("Ana", "ana"), person("Bia", "bia"), person("Muted", null)]}
        onJoin={() => {}}
        canJoin={false}
      />,
    ),
  );
  const lit = () => host.querySelectorAll(".ring-success").length;
  expect(lit()).toBe(0);
  say("bia");
  expect(lit()).toBe(1);
  say("ana", "bia");
  expect(lit()).toBe(2);
  say();
  expect(lit()).toBe(0);
  act(() => root.unmount());
});
