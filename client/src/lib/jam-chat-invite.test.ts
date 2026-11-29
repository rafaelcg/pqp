import { MESSAGE_MAX_LENGTH } from "@pqp/shared";
import { describe, expect, it } from "vitest";
import { selectJamCardLink } from "./jam-share";
import { chatInviteBody, chatInviteTextMax, pickChatInviteChannel } from "./jam-chat-invite";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const url = `https://pqp.gg/app/server/${A}/channel/${B}/song/${C}`;

describe("where the line goes by default", () => {
  it("is the main chat when one is named like it, wherever it sits in the list", () => {
    expect(
      pickChatInviteChannel([
        { id: "1", name: "avisos" },
        { id: "2", name: "geral" },
        { id: "3", name: "musica" },
      ]),
    ).toEqual({ id: "2", name: "geral" });
    expect(pickChatInviteChannel([{ id: "1", name: "off-topic" }, { id: "2", name: "General" }])?.id).toBe("2");
  });

  it("is the first text channel the person may write in otherwise", () => {
    expect(pickChatInviteChannel([{ id: "1", name: "musica" }, { id: "2", name: "memes" }])?.id).toBe("1");
  });

  it("is nothing where the person may write nowhere", () => {
    expect(pickChatInviteChannel([])).toBeNull();
  });

  it("does not take a channel that only starts with the same letters", () => {
    expect(pickChatInviteChannel([{ id: "1", name: "gerais-do-time" }, { id: "2", name: "voz" }])?.id).toBe("1");
    expect(pickChatInviteChannel([{ id: "1", name: "avisos" }, { id: "2", name: "geral-2" }])?.id).toBe("2");
  });
});

describe("what is sent", () => {
  it("is the person's line, then the song's link on its own line", () => {
    expect(chatInviteBody("Botei uma música na Jam: Wonderwall. Falta a tua parte.", url)).toBe(
      `Botei uma música na Jam: Wonderwall. Falta a tua parte.\n${url}`,
    );
  });

  it("carries an edit as the person wrote it, trimmed", () => {
    expect(chatInviteBody("  vem gravar o baixo!  \n", url)).toBe(`vem gravar o baixo!\n${url}`);
  });

  it("is the link alone when the line was emptied", () => {
    expect(chatInviteBody("   ", url)).toBe(url);
  });

  it("never goes over the chat's limit, and never cuts the link", () => {
    const body = chatInviteBody("x".repeat(MESSAGE_MAX_LENGTH * 2), url);
    expect(body.length).toBeLessThanOrEqual(MESSAGE_MAX_LENGTH);
    expect(body.endsWith(`\n${url}`)).toBe(true);
    expect(chatInviteTextMax(url)).toBe(MESSAGE_MAX_LENGTH - url.length - 1);
  });

  it("is a message the chat draws as the song's card", () => {
    const body = chatInviteBody("Botei uma música na Jam: Wonderwall. Falta a tua parte.", url);
    const card = selectJamCardLink(body, "https://pqp.gg");
    expect(card?.link).toMatchObject({ serverId: A, channelId: B, songId: C });
    // The words stay above the card: the link is not the whole message.
    expect(card?.linkOnly).toBe(false);
    expect(selectJamCardLink(chatInviteBody("", url), "https://pqp.gg")?.linkOnly).toBe(true);
  });
});
