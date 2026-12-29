import { readFileSync } from "node:fs";
import path from "node:path";
import type { DmSummary } from "@pqp/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createConversation = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ createConversation }));

import {
  findPersonConversation,
  lendHeldConversations,
  openPersonConversation,
} from "./person-conversation";

function conversation(
  channelId: string,
  people: string[],
  kind: DmSummary["kind"] = "dm",
): DmSummary {
  return {
    channelId,
    kind,
    participants: people.map((id) => ({ id })),
    lastMessageAt: null,
  } as unknown as DmSummary;
}

const ana = conversation("c-ana", ["ana"]);
let giveBack: (() => void) | null = null;

function lend(list: DmSummary[], confirmed = vi.fn()) {
  giveBack = lendHeldConversations({ list: () => list, confirmed });
  return confirmed;
}

beforeEach(() => {
  createConversation.mockReset();
});
afterEach(() => {
  giveBack?.();
  giveBack = null;
});

describe("openPersonConversation", () => {
  it("opens a listed conversation without waiting for the server", async () => {
    lend([ana]);
    createConversation.mockReturnValue(new Promise(() => undefined));
    await expect(openPersonConversation("ana")).resolves.toEqual({ conversation: ana });
  });

  it("still asks the server, and hands its answer over", async () => {
    const confirmed = lend([ana]);
    const fresh = { ...ana, lastMessageAt: "2026-12-29T00:00:00.000Z" };
    createConversation.mockResolvedValue({ conversation: fresh });
    await openPersonConversation("ana");
    expect(createConversation).toHaveBeenCalledExactlyOnceWith(["ana"]);
    await vi.waitFor(() => expect(confirmed).toHaveBeenCalledWith(fresh));
  });

  it("keeps a refusal behind a listed conversation quiet", async () => {
    const confirmed = lend([ana]);
    createConversation.mockRejectedValue(new Error("refused"));
    await expect(openPersonConversation("ana")).resolves.toEqual({ conversation: ana });
    await Promise.resolve();
    expect(confirmed).not.toHaveBeenCalled();
  });

  it("waits for the server for somebody who is not listed, and shows its refusal", async () => {
    lend([ana]);
    createConversation.mockRejectedValue(new Error("refused"));
    await expect(openPersonConversation("bia")).rejects.toThrow("refused");
  });

  it("waits for the server when no app has lent its list", async () => {
    lend([ana]);
    giveBack?.();
    const fresh = { ...ana };
    createConversation.mockResolvedValue({ conversation: fresh });
    expect((await openPersonConversation("ana")).conversation).toBe(fresh);
  });
});

it("never takes a group for a one to one", () => {
  const group = conversation("c-group", ["ana"], "group");
  expect(findPersonConversation([group], "ana")).toBeNull();
  expect(findPersonConversation([group, ana], "ana")).toBe(ana);
});

it("every Message door goes through it", () => {
  const src = path.resolve(__dirname, "..");
  for (const file of [
    "App.tsx",
    "components/friends/friends-view.tsx",
    "components/user/user-profile-popover.tsx",
    "components/user/new-dm-dialog.tsx",
    "components/conversations/new-conversation-dialog.tsx",
  ]) {
    expect(readFileSync(path.join(src, file), "utf8"), file).toContain(
      "openPersonConversation(",
    );
  }
});
