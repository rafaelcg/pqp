// @vitest-environment jsdom
import type { VoiceParticipant } from "@pqp/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CallInviteStrip } from "./call-invite-strip";

const draw = (names: string[], joinedServer: string | null = null) =>
  renderToStaticMarkup(
    <CallInviteStrip
      people={names.map(
        (displayName, index) =>
          ({ userId: `u${index}`, peerId: `p${index}`, displayName, avatarUrl: null }) as unknown as VoiceParticipant,
      )}
      joinedServer={joinedServer}
      celebrate={false}
      onJoin={() => {}}
      onDismiss={() => {}}
    />,
  );

describe("CallInviteStrip", () => {
  it("says who is inside", () => {
    expect(draw(["Ana"])).toContain("Ana is in the call");
    expect(draw(["Ana", "Leo"])).toContain("Ana and Leo are in the call");
    expect(draw(["Ana", "Leo", "Bia", "Caio"])).toContain("Ana, Leo, and 2 more are in the call");
  });

  it("claims nobody when nobody is there, and still offers the call", () => {
    const html = draw([]);
    expect(html).toContain("You were invited to this call");
    expect(html).toContain("data-call-invite-join");
  });

  it("names the server only to somebody who just joined it", () => {
    expect(draw(["Ana"], "Mesa")).toContain("Mesa");
    expect(draw(["Ana"])).not.toContain("Mesa");
  });
});
