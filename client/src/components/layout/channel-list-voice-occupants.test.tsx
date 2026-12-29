import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Channel, Server, VoiceParticipant } from "@pqp/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  resetSoundboardMarksForTests,
  showSoundboardMark,
} from "@/lib/soundboard";
import { publishVoiceActivity } from "@/lib/voice-activity-store";
import { ChannelList } from "./channel-list";

const server: Server = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Mesa da Tues",
  ownerId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  createdAt: "2026-07-01T00:00:00.000Z",
  messageRetentionDays: null,
  ssoEmailDomain: null,
  iconUrl: null,
  bannerUrl: null,
  role: "owner",
  isCommunity: false,
  communityHomeEnabled: true,
  showOnProfile: true,
  communityTagline: null,
  communityAbout: null,
  communityLinks: [],
  communitySlug: null,
};

const textChannel: Channel = {
  id: "22222222-2222-4222-8222-222222222222",
  serverId: server.id,
  kind: "server",
  name: "geral",
  type: "text",
  position: 0,
  parentId: null,
  isPrivate: false,
  topic: null,
  imageUrl: null,
  slowmodeSeconds: 0,
  voiceTransport: null,
};

const lobby: Channel = {
  id: "33333333-3333-4333-8333-333333333333",
  serverId: server.id,
  kind: "server",
  name: "Lobby",
  type: "voice",
  position: 0,
  parentId: null,
  isPrivate: false,
  topic: null,
  imageUrl: null,
  slowmodeSeconds: 0,
  voiceTransport: null,
};

const studio: Channel = {
  id: "44444444-4444-4444-8444-444444444444",
  serverId: server.id,
  kind: "server",
  name: "Studio",
  type: "voice",
  position: 1,
  parentId: null,
  isPrivate: false,
  topic: null,
  imageUrl: null,
  slowmodeSeconds: 0,
  voiceTransport: null,
};

const andre: VoiceParticipant = {
  peerId: "peer-andre",
  userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  displayName: "Andre",
  avatarUrl: null,
  sharingScreen: false,
  muted: false,
  deafened: false,
  serverMuted: false,
};

const rafa: VoiceParticipant = {
  peerId: "peer-rafa",
  userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  displayName: "Rafa",
  avatarUrl: null,
  sharingScreen: false,
  muted: false,
  deafened: false,
  serverMuted: false,
};

const baseProps = {
  server,
  channels: [textChannel, lobby, studio],
  selectedChannelId: lobby.id,
  canManage: false,
  voiceOccupancy: { [lobby.id]: [andre, rafa] },
  activeVoiceChannelId: lobby.id as string | null,
  unread: {},
  onSelectChannel: () => {},
  onCreateChannel: () => {},
  onRenameChannel: () => {},
  onDeleteChannel: () => {},
  onOpenChannelSettings: () => {},
  onMoveChannel: () => {},
  onInvite: () => {},
  onOpenMembers: () => {},
  onOpenServerSettings: () => {},
};

function renderList(node: ReactElement) {
  return renderToStaticMarkup(
    <MemoryRouter>
      <TooltipProvider>{node}</TooltipProvider>
    </MemoryRouter>,
  );
}

describe("ChannelList voice occupants", () => {
  beforeEach(() =>
    publishVoiceActivity({
      speakingPeerIds: [andre.peerId],
      isTransmitting: false,
    }),
  );
  afterEach(() =>
    publishVoiceActivity({ speakingPeerIds: [], isTransmitting: false }),
  );

  it("nests seated people under the voice channel and keeps the speaking ring", () => {
    const html = renderList(
      <ChannelList {...baseProps} currentUserId={andre.userId} />,
    );
    expect(html).toContain("data-voice-occupant=\"" + andre.userId);
    expect(html).toContain(">Andre<");
    expect(html).toContain(">Rafa<");
    expect(html).toContain("shadow-[var(--shadow-speaking)]");
    expect(html).toContain('data-channel-type="voice"');
    expect(html).toContain('data-channel-type="text"');
  });

  it("shows the clip next to the person who played it, and swaps on the next one", () => {
    showSoundboardMark({
      userId: rafa.userId,
      displayName: rafa.displayName,
      emoji: "🎺",
      soundId: "builtin:buzina",
    });
    const first = renderList(
      <ChannelList {...baseProps} currentUserId={andre.userId} />,
    );
    const rafaRow = first.slice(first.indexOf(`data-voice-occupant="${rafa.userId}"`));
    const andreRow = first.slice(
      first.indexOf(`data-voice-occupant="${andre.userId}"`),
      first.indexOf(`data-voice-occupant="${rafa.userId}"`),
    );
    expect(rafaRow).toContain('data-soundboard-mark="builtin:buzina"');
    expect(rafaRow).toContain("Rafa, in voice, playing Airhorn");
    expect(andreRow).not.toContain("data-soundboard-mark");

    showSoundboardMark({
      userId: rafa.userId,
      displayName: rafa.displayName,
      emoji: "👏",
      soundId: "builtin:palmas",
    });
    const second = renderList(
      <ChannelList {...baseProps} currentUserId={andre.userId} />,
    );
    expect(second).toContain('data-soundboard-mark="builtin:palmas"');
    expect(second).not.toContain('data-soundboard-mark="builtin:buzina"');
    resetSoundboardMarksForTests();
  });

  it("does not light the speaking ring on a muted seat", () => {
    const html = renderList(
      <ChannelList
        {...baseProps}
        currentUserId={andre.userId}
        voiceOccupancy={{
          [lobby.id]: [{ ...andre, muted: true }, rafa],
        }}
      />,
    );
    // The occupants only, and the speaking ring itself: the header's and
    // the row's focus rings are accent too.
    const occupants = html.slice(html.indexOf("data-voice-occupant="));
    expect(occupants).not.toContain("shadow-[var(--shadow-speaking)]");
  });

  /**
   * The row a moderator actually clicked. It has been a `role="button"` with
   * no `onClick` since it was written, so "click the person in the
   * call", where Discord puts per-person volume and the first thing anybody
   * tries, did nothing, and he reported the feature as missing.
   */
  it("opens the person's sound when you click them under the voice channel", () => {
    const html = renderList(
      <ChannelList
        {...baseProps}
        currentUserId={andre.userId}
        peerVolumes={{ [rafa.userId]: 1 }}
        onSetPeerVolume={() => {}}
      />,
    );
    expect(html).toMatch(
      new RegExp(
        `aria-haspopup="dialog"[^>]*data-voice-occupant="${rafa.userId}"`,
      ),
    );
  });

  /**
   * The follow-up. Clicking worked; nothing on the row said clicking would do
   * anything, and the same community asked for per-person volume again with
   * "acho que deve ter porém não achei".
   */
  it("puts a speaker glyph on the row so the sound panel is findable", () => {
    const html = renderList(
      <ChannelList
        {...baseProps}
        currentUserId={andre.userId}
        peerVolumes={{ [rafa.userId]: 1 }}
        onSetPeerVolume={() => {}}
      />,
    );
    expect(html).toContain('data-voice-occupant-audio="hover"');
  });

  it("keeps the glyph on somebody you have turned down, since that is state", () => {
    const html = renderList(
      <ChannelList
        {...baseProps}
        currentUserId={andre.userId}
        peerVolumes={{ [rafa.userId]: 0 }}
        onSetPeerVolume={() => {}}
      />,
    );
    expect(html).toContain('data-voice-occupant-audio="always"');
  });

  it("offers no volume on our own seat, which has no knob behind it", () => {
    const html = renderList(
      <ChannelList
        {...baseProps}
        currentUserId={andre.userId}
        onSetPeerVolume={() => {}}
      />,
    );
    expect(html).not.toMatch(
      new RegExp(
        `aria-haspopup="dialog"[^>]*data-voice-occupant="${andre.userId}"`,
      ),
    );
    // And no glyph promising one. Rafa's row still has both, so counting is
    // what pins "ours has none" rather than "the feature is off".
    expect(html.split("data-voice-occupant-audio").length - 1).toBe(1);
    expect(html).toMatch(
      new RegExp(
        `data-voice-occupant="${rafa.userId}"[\\s\\S]*?data-voice-occupant-audio`,
      ),
    );
  });

  it("ends every row with its mute badge, so ours lines up with everybody else's", () => {
    const html = renderList(
      <ChannelList
        {...baseProps}
        voiceOccupancy={{
          [lobby.id]: [
            { ...andre, muted: true },
            { ...rafa, muted: true },
          ],
        }}
        currentUserId={andre.userId}
        peerVolumes={{ [rafa.userId]: 1 }}
        onSetPeerVolume={() => {}}
      />,
    );
    // Rafa's row carries the hover-only speaker slot and ours does not. It
    // takes space even while invisible, so it must come BEFORE the badge:
    // after it, Rafa's mic icon sat 18px left of our own.
    const rafaRow = html.slice(
      html.indexOf(`data-voice-occupant="${rafa.userId}"`),
    );
    expect(rafaRow.indexOf("data-voice-occupant-audio")).toBeGreaterThan(-1);
    expect(rafaRow.indexOf("data-voice-occupant-audio")).toBeLessThan(
      rafaRow.indexOf('aria-label="Muted"'),
    );
  });

  it("offers no volume for a call we are not in, where no audio arrives", () => {
    const html = renderList(
      <ChannelList
        {...baseProps}
        currentUserId={andre.userId}
        activeVoiceChannelId={null}
        onSetPeerVolume={() => {}}
      />,
    );
    expect(html).not.toContain('aria-haspopup="dialog"');
  });

  it("lets you drag yourself without Move Members", () => {
    const html = renderList(
      <ChannelList
        {...baseProps}
        currentUserId={andre.userId}
        canMoveIn={() => false}
      />,
    );
    expect(html).toContain(
      `data-voice-occupant="${andre.userId}"`,
    );
    expect(html).toMatch(
      new RegExp(
        `data-voice-occupant="${andre.userId}"[^>]*data-voice-occupant-draggable="true"`,
      ),
    );
    expect(html).toMatch(
      new RegExp(
        `data-voice-occupant="${rafa.userId}"[^>]*data-voice-occupant-draggable="false"`,
      ),
    );
  });

  it("does not let you drag a seat that is already moving", () => {
    const html = renderList(
      <ChannelList
        {...baseProps}
        currentUserId={andre.userId}
        canMoveIn={() => true}
        pendingMoveUserIds={[rafa.userId]}
      />,
    );
    expect(html).toMatch(
      new RegExp(
        `data-voice-occupant="${rafa.userId}"[^>]*data-voice-occupant-draggable="false"`,
      ),
    );
  });

  it("lets staff drag someone else when Move Members is on that channel", () => {
    const html = renderList(
      <ChannelList
        {...baseProps}
        currentUserId={andre.userId}
        canMoveIn={(id) => id === lobby.id}
      />,
    );
    expect(html).toMatch(
      new RegExp(
        `data-voice-occupant="${rafa.userId}"[^>]*data-voice-occupant-draggable="true"`,
      ),
    );
  });
});
