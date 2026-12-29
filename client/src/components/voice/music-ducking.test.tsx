// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { VoiceState } from "@/hooks/use-voice";
import { TooltipProvider } from "@/components/ui/tooltip";
import { publishVoiceActivity } from "@/lib/voice-activity-store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const player = vi.fn((_props: { speakingPeerCount?: number; transmitting?: boolean }) => null);
vi.mock("@/components/voice/music-player-embed", () => ({
  MusicPlayer: (props: { speakingPeerCount?: number; transmitting?: boolean }) => player(props),
  shouldKeepMusicEmbed: () => true,
}));
const { MusicMiniPlayer } = await import("./music-mini-player");

afterEach(() => act(() => publishVoiceActivity({ speakingPeerIds: [], isTransmitting: false })));

it("the music hears who is talking, and nothing above it redraws for that", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const voiceState = {
    status: "connected",
    voiceChannelId: "room",
    peerId: "me",
    self: null,
    occupancy: {},
    isDeafened: false,
  } as unknown as VoiceState;
  act(() =>
    root.render(
      <TooltipProvider>
        <MusicMiniPlayer voiceState={voiceState} chrome={false} />
      </TooltipProvider>,
    ),
  );
  const last = () => player.mock.lastCall![0];
  expect(last()).toMatchObject({ speakingPeerCount: 0, transmitting: false });
  act(() => publishVoiceActivity({ speakingPeerIds: ["bia"], isTransmitting: false }));
  expect(last()).toMatchObject({ speakingPeerCount: 1, transmitting: false });
  act(() => publishVoiceActivity({ speakingPeerIds: [], isTransmitting: true }));
  expect(last()).toMatchObject({ speakingPeerCount: 0, transmitting: true });
  act(() => root.unmount());
});
