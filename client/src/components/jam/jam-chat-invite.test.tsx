// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SERVER = "11111111-1111-4111-8111-111111111111";
const CHANNEL = "22222222-2222-4222-8222-222222222222";
const SONG = "33333333-3333-4333-8333-333333333333";

const mocks = vi.hoisted(() => ({
  destinations: vi.fn(),
  send: vi.fn(),
  funnel: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ fetchForwardDestinations: mocks.destinations }));
vi.mock("@/lib/jam-share-send", () => ({ sendShareMessage: mocks.send }));
vi.mock("@/lib/jam-funnel", () => ({ trackJamFunnel: mocks.funnel }));

const { JamChatInviteCard } = await import("./jam-chat-invite");

const song = {
  id: SONG,
  title: "Maré baixa",
  artist: null,
  joinMode: "open" as const,
  wantedInstruments: [],
  instruments: ["guitar" as const],
};

let host: HTMLDivElement;
let root: Root;
const onDismiss = vi.fn();

async function mount() {
  await act(async () => {
    root.render(
      <I18nProvider>
        <JamChatInviteCard serverId={SERVER} channelId={CHANNEL} song={song} onDismiss={onDismiss} />
      </I18nProvider>,
    );
  });
}

const q = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector);
async function click(selector: string) {
  const element = q(selector);
  expect(element, selector).not.toBeNull();
  await act(async () => {
    element!.click();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.destinations.mockResolvedValue({
    channels: [
      { id: "c-avisos", name: "avisos", type: "text" },
      { id: "c-voz", name: "sala", type: "voice" },
      { id: "c-geral", name: "geral", type: "text" },
    ],
    threads: [],
  });
  mocks.send.mockResolvedValue({ ok: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Chama a galera, for a song in a server's Jam", () => {
  it("shows the written line, the song's link and the server's main chat, and posts nothing by itself", async () => {
    await mount();
    expect(q<HTMLTextAreaElement>("[data-jam-chat-invite-text]")!.value).toBe(
      "I put a song on the Jam: Maré baixa. Your part is missing.",
    );
    expect(q("[data-jam-chat-invite-link]")!.textContent).toContain(`/app/server/${SERVER}/channel/${CHANNEL}/song/${SONG}`);
    // The main chat wins over the first channel in the list; a voice channel is never offered.
    expect(q("[data-jam-chat-invite-channel]")!.textContent).toBe("geral");
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.funnel).toHaveBeenCalledWith("invite_shown", { serverId: SERVER, props: { surface: "chat_invite" } });
  });

  it("the tap posts the line and the link as one message to that channel", async () => {
    await mount();
    await click("[data-jam-chat-invite-send]");
    expect(mocks.send).toHaveBeenCalledTimes(1);
    const [channelId, body] = mocks.send.mock.calls[0]!;
    expect(channelId).toBe("c-geral");
    expect(body).toBe(
      `I put a song on the Jam: Maré baixa. Your part is missing.\n${window.location.origin}/app/server/${SERVER}/channel/${CHANNEL}/song/${SONG}`,
    );
    expect(q("[data-jam-chat-invite-sent]")!.textContent).toContain("#geral");
    expect(mocks.funnel).toHaveBeenCalledWith("invite_sent", { serverId: SERVER, props: { surface: "chat_invite" } });
  });

  it("an edited line is what goes, and another channel can be picked", async () => {
    await mount();
    const field = q<HTMLTextAreaElement>("[data-jam-chat-invite-text]")!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      set.call(field, "vem gravar o baixo!");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("[data-jam-chat-invite-change]");
    const avisos = [...host.querySelectorAll<HTMLElement>("[data-jam-chat-invite-places] [role=radio]")].find((el) =>
      el.textContent?.includes("#avisos"),
    );
    expect(avisos).toBeDefined();
    await act(async () => {
      avisos!.click();
    });
    expect(q("[data-jam-chat-invite-channel]")!.textContent).toBe("avisos");
    await click("[data-jam-chat-invite-send]");
    const [channelId, body] = mocks.send.mock.calls[0]!;
    expect(channelId).toBe("c-avisos");
    expect(body.startsWith("vem gravar o baixo!\n")).toBe(true);
    expect(body).not.toContain("I put a song");
  });

  it("Not now closes the card without sending anything", async () => {
    await mount();
    await click("[data-jam-chat-invite-later]");
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.funnel).not.toHaveBeenCalledWith("invite_sent", expect.anything());
  });

  it("a refusal is said on the card and the person can try again", async () => {
    mocks.send.mockResolvedValueOnce({ ok: false, reason: "slow-mode" });
    await mount();
    await click("[data-jam-chat-invite-send]");
    expect(q("[data-jam-chat-invite-error]")!.textContent).toContain("Slow mode");
    expect(q("[data-jam-chat-invite-sent]")).toBeNull();
    expect(mocks.funnel).not.toHaveBeenCalledWith("invite_sent", expect.anything());
    await click("[data-jam-chat-invite-send]");
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(q("[data-jam-chat-invite-sent]")).not.toBeNull();
  });

  it("with nowhere to write there is no send", async () => {
    mocks.destinations.mockResolvedValue({ channels: [{ id: "v", name: "sala", type: "voice" }], threads: [] });
    await mount();
    expect(q<HTMLButtonElement>("[data-jam-chat-invite-send]")!.disabled).toBe(true);
    expect(host.textContent).toContain("any text channel");
  });
});
