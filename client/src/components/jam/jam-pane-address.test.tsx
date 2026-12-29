// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { jamSongSummarySchema, type Channel, type JamSongSummary } from "@pqp/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { I18nProvider } from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const store = vi.hoisted(() => ({ state: { status: "loading", songs: [] as unknown[], details: {} } }));
vi.mock("@/lib/jam-store", async (load) => ({
  ...(await load<typeof import("@/lib/jam-store")>()),
  useJamChannel: () => store.state,
  loadJamDetailLazy: () => {},
  loadJamDetail: () => Promise.resolve(),
}));
vi.mock("./jam-song-panel", () => ({
  JamSongPanel: ({ song }: { song: { title: string } }) => <div data-open-song="">{song.title}</div>,
}));
vi.mock("./jam-tile", () => ({ JamTile: () => null, JamInviteTile: () => null }));

import { JamPane } from "./jam-pane";

const JAM = "11111111-1111-4111-8111-111111111111";
const song = (id: string, title: string): JamSongSummary =>
  jamSongSummarySchema.parse({
    id,
    title,
    channelId: JAM,
    serverId: JAM,
    artist: null,
    joinMode: "open",
    wantedInstruments: [],
    authorId: null,
    authorName: null,
    authorAvatarUrl: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    trackCount: 1,
    instruments: [],
    contributorCount: 1,
    mixDurationMs: 1000,
  });
const ALFA = "22222222-2222-4222-8222-222222222222";
const BRAVO = "33333333-3333-4333-8333-333333333333";

let root: Root;
let host: HTMLDivElement;
const changed = vi.fn();

async function draw(routeSongId: string | null, channelId = JAM) {
  await act(async () => {
    root.render(
      <I18nProvider>
        <TooltipProvider>
          <MemoryRouter>
            <JamPane
              channel={{ id: channelId, name: "jam", type: "jam" } as unknown as Channel}
              server={{ id: "s", name: "S" }}
              viewerId="me"
              canPost={false}
              routeSongId={routeSongId}
              onRouteSongChange={changed}
              onOpenNav={() => {}}
            />
          </MemoryRouter>
        </TooltipProvider>
      </I18nProvider>,
    );
  });
}
const opened = () => host.querySelector("[data-open-song]")?.textContent ?? null;

beforeEach(() => {
  localStorage.setItem("pqp:locale", "en");
  changed.mockReset();
  store.state = { status: "loading", songs: [], details: {} };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("a song's address", () => {
  it("opens the song when the pane first appears with it already named", async () => {
    await draw(BRAVO);
    store.state = { status: "ready", songs: [song(ALFA, "Alfa"), song(BRAVO, "Bravo")], details: {} };
    await draw(BRAVO);
    expect(opened()).toBe("Bravo");
    expect(changed).not.toHaveBeenCalled();
  });

  it("opens the song when the address names it after the pane is up", async () => {
    store.state = { status: "ready", songs: [song(ALFA, "Alfa"), song(BRAVO, "Bravo")], details: {} };
    await draw(null);
    expect(opened()).toBeNull();
    await draw(BRAVO);
    expect(opened()).toBe("Bravo");
  });

  it("still starts another channel's wall with no song open", async () => {
    store.state = { status: "ready", songs: [song(ALFA, "Alfa"), song(BRAVO, "Bravo")], details: {} };
    await draw(BRAVO);
    await draw(null, "jam-2");
    expect(opened()).toBeNull();
  });
});
