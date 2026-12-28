// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { translateMessage } from "@/lib/i18n";

const api = vi.hoisted(() => ({ joinInvite: vi.fn(), previewInvite: vi.fn() }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  ...api,
}));

import { ApiError } from "@/lib/api";
import { InvitePanel } from "./invite-panel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
const joined = vi.fn();

beforeEach(() => {
  api.previewInvite.mockReset().mockRejectedValue(new Error("no"));
  api.joinInvite.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <TooltipProvider>
        <InvitePanel
          open
          mode="join"
          serverId={null}
          serverName={null}
          canManage={false}
          onClose={() => {}}
          onJoined={joined}
        />
      </TooltipProvider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const input = () => document.querySelector<HTMLInputElement>("input")!;
function paste(value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input(),
      value,
    );
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submit() {
  const label = translateMessage("invite.join.action");
  const button = [...document.querySelectorAll("button")].find(
    (one) => one.textContent === label,
  )!;
  await act(async () => button.click());
}
const alert = () => document.querySelector('[role="alert"]')?.textContent ?? null;

describe("the join box", () => {
  it("joins with the link the app itself shares, tag and all", async () => {
    api.joinInvite.mockResolvedValue({ serverId: "s1" });
    paste("https://pqp.gg/app/invite/NDrM6E8?ref=convite");
    expect(input().value).toBe("NDrM6E8");
    await submit();
    expect(api.joinInvite.mock.calls[0]![0]).toBe("NDrM6E8");
    expect(joined).toHaveBeenCalledWith("s1");
  });

  it("says a dead code in the person's language, and forgets it once they edit", async () => {
    api.joinInvite.mockRejectedValue(new ApiError(400, "Invite not found"));
    paste("NOPE123");
    await submit();
    expect(alert()).toBe(translateMessage("invite.join.failed"));
    paste("NOPE1234");
    expect(alert()).toBeNull();
  });

  it("does not blame the code when the API is down", async () => {
    api.joinInvite.mockRejectedValue(new ApiError(503, "database_unavailable"));
    paste("GOOD123");
    await submit();
    expect(alert()).toBe(translateMessage("invite.join.retry"));
  });

  /** One key at a time, as a keyboard reports it. */
  function type(value: string) {
    for (let end = 1; end <= value.length; end += 1) {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input(),
          value.slice(0, end),
        );
        input().dispatchEvent(
          new InputEvent("input", { bubbles: true, inputType: "insertText" }),
        );
      });
    }
  }

  it("takes a link typed by hand, and Enter joins", async () => {
    api.joinInvite.mockResolvedValue({ serverId: "s1" });
    const link = "https://pqp.gg/app/invite/NDrM6E8?ref=convite";
    type(link);
    expect(input().value).toBe(link);
    await act(async () =>
      input().form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(api.joinInvite).toHaveBeenCalledTimes(1);
    expect(api.joinInvite.mock.calls[0]).toEqual(["NDrM6E8", "convite"]);
  });

  it("cuts a typed link down to its code when the box is left", () => {
    type("pqp.gg/app/invite/NDrM6E8");
    act(() => input().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(input().value).toBe("NDrM6E8");
  });

  it("keeps where a pasted link came from, and not for another code", async () => {
    api.joinInvite.mockResolvedValue({ serverId: "s1" });
    paste("https://pqp.gg/app/invite/NDrM6E8?ref=convite");
    await submit();
    expect(api.joinInvite.mock.calls[0]).toEqual(["NDrM6E8", "convite"]);
    paste("OTHER12");
    await submit();
    expect(api.joinInvite.mock.calls[1]).toEqual(["OTHER12", null]);
  });
});
