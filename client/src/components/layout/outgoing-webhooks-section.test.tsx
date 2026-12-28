// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OutgoingWebhook } from "@pqp/shared";

/**
 * A hook on a channel this manager cannot see: the screen says there is one
 * and never which. And a refused address change is explained in the reader's
 * language, not with the API's own sentence.
 */

const SEEN = "11111111-1111-4111-8111-111111111111";
const HIDDEN = "22222222-2222-4222-8222-222222222222";
const { updateMock, hook } = vi.hoisted(() => ({
  updateMock: vi.fn(),
  hook: {
    id: "33333333-3333-4333-8333-333333333333",
    serverId: "44444444-4444-4444-8444-444444444444",
    name: "Robô",
    url: "https://example.com/hook",
    channelIds: [
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
    ],
    channels: [{ id: "11111111-1111-4111-8111-111111111111", name: "geral" }],
    hiddenChannelIds: ["22222222-2222-4222-8222-222222222222"],
    skipUserIds: [],
    skipUsers: [],
    secretHint: "abcd",
    authHeaderName: "Authorization",
    authHeaderHint: "c123",
    status: "active",
    lastError: null,
    lastDeliveredAt: null,
    disabledReason: null,
    createdAt: "2026-12-24T00:00:00.000Z",
    updatedAt: "2026-12-24T00:00:00.000Z",
  },
}));

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    fetchOutgoingWebhooks: async () => ({ webhooks: [hook as OutgoingWebhook] }),
    fetchChannels: async () => ({
      channels: [{ id: SEEN, name: "geral", type: "text", kind: "server" }],
    }),
    fetchMembers: async () => ({ members: [] }),
    updateOutgoingWebhook: (...args: unknown[]) => updateMock(...args),
  };
});
vi.mock("@/hooks/use-forum-config", () => ({
  useForumConfig: () => ({ enabled: false }),
}));

const { ApiError } = await import("@/lib/api");
const { loadLocale } = await import("@/lib/i18n/instance");
const { OutgoingWebhooksSection } = await import("./outgoing-webhooks-section");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  updateMock.mockReset();
});

async function render() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<OutgoingWebhooksSection serverId={hook.serverId} />));
  return host;
}

function button(label: string): HTMLButtonElement {
  const found = [...host!.querySelectorAll("button")].find(
    (one) => one.textContent?.trim() === label,
  );
  if (!found) {
    throw new Error(`no button "${label}" in: ${host!.textContent}`);
  }
  return found;
}

describe("OutgoingWebhooksSection", () => {
  it("says canal privado for a channel the reader cannot see, on the card and in the form", async () => {
    await loadLocale("pt-BR");
    const view = await render();
    expect(view.textContent).toContain("geral");
    expect(view.textContent).toContain("1 canal privado");
    expect(view.textContent).not.toContain("fora da lista");

    await act(async () => button("Editar").click());
    expect(button("canal privado").getAttribute("aria-pressed")).toBe("true");
    expect(view.textContent).not.toContain(HIDDEN.slice(-4));
  });

  it("explains a missing header value in the reader's language", async () => {
    await loadLocale("pt-BR");
    updateMock.mockRejectedValue(
      new ApiError(400, "Enter the auth header value again", null, {
        code: "outgoing_webhook_auth_value",
      }),
    );
    const view = await render();
    await act(async () => button("Editar").click());
    await act(async () => button("Salvar").click());
    expect(view.textContent).toContain("Digita o valor do header de novo");
    expect(view.textContent).not.toContain("Enter the auth");
  });
});
