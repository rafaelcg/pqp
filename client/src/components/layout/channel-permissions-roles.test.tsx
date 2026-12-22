// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { ServerRole } from "@/lib/api";
import { setActiveCatalogue } from "@/lib/i18n";
import { resetRedesignForTests, setRedesignFlag } from "@/lib/redesign";
import { ChannelPermissionsSection } from "./channel-permissions-section";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A real mount: a static render never sees the redesign switch. */
function markup(node: ReactElement, redesign: boolean): string {
  setRedesignFlag(redesign);
  const frame = document.createElement("div");
  const root = createRoot(frame);
  act(() => root.render(node));
  const html = frame.innerHTML;
  act(() => root.unmount());
  return html;
}

afterEach(() => {
  setActiveCatalogue(undefined);
  resetRedesignForTests();
});

const SERVER = "11111111-1111-4111-8111-111111111111";

function role(
  id: string,
  name: string,
  position: number,
  extra: Partial<ServerRole> = {},
): ServerRole {
  return {
    id,
    serverId: SERVER,
    name,
    color: null,
    hoist: false,
    mentionable: false,
    permissions: "0",
    position,
    isEveryone: false,
    systemKey: null,
    showBadge: false,
    ...extra,
  };
}

const roles: ServerRole[] = [
  role("r-everyone", "@everyone", 0, { isEveryone: true, systemKey: "everyone" }),
  role("r-vip", "VIP", 10, { systemKey: "vip" }),
  role("r-mod", "Moderator", 30, { systemKey: "moderator" }),
  role("r-admin", "Admin", 50, { systemKey: "admin" }),
  role("r-owner", "Owner", 60, { systemKey: "owner" }),
];

function render(redesign = true): string {
  setActiveCatalogue({
    "roles.system.everyone": "@everyone",
    "roles.system.owner": "Dono",
    "roles.system.admin": "Adm",
    "roles.system.moderator": "Mod",
    "roles.system.vip": "VIP",
  });
  return markup(
    <ChannelPermissionsSection
      channelId="22222222-2222-4222-8222-222222222222"
      channelType="text"
      isPrivate={false}
      roles={roles}
      overwrites={[]}
      onOverwritesChange={() => {}}
      reloadOverwrites={async () => []}
      serverMembers={[]}
      channelMembers={[]}
      onChannelMembersChange={() => {}}
      canManageRoles
      canManageAccess
      forceAdvancedOpen
      recipeRef={() => {}}
      privateRef={() => {}}
      onPrivateChange={async () => {}}
      privateBusy={false}
    />,
    redesign,
  );
}

describe("ChannelPermissionsSection role names", () => {
  it("shows the same pt-BR names Cargos shows, never the English seeds", () => {
    const html = render();
    expect(html).toContain("Dono");
    expect(html).toContain("Adm");
    expect(html).toContain("Mod");
    expect(html).not.toMatch(/>Owner</);
    expect(html).not.toMatch(/>Admin</);
    expect(html).not.toMatch(/>Moderator</);
  });

  it("keeps the stored names with the old look", () => {
    const html = render(false);
    expect(html).toContain(">Owner<");
    expect(html).not.toContain(">Dono<");
  });

  it("lists them high to low, Dono first", () => {
    const html = render();
    const order = ["Dono", "Adm", "Mod", "VIP"].map((name) =>
      html.indexOf(`>${name}<`),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});
