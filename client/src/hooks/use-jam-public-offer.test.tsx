// @vitest-environment jsdom
import type { JamPublicChannelOffer } from "@pqp/shared";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ fetchJamPublicChannelOffer: vi.fn() }));
vi.mock("@/lib/jam-public-api", () => api);

const { useJamPublicOffer } = await import("./use-jam-public-offer");

/**
 * The offer is the answer to THIS opening of the sheet and never an earlier one: a default the operator
 * just flipped must not be submitted from the answer the last opening got.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
const seen: Array<JamPublicChannelOffer | null> = [];

/** `seen` holds what each COMMITTED render got (a render React throws away while it settles derived state is never drawn). */
function Probe({ open }: { open: boolean }) {
  const offer = useJamPublicOffer("channel-1", true, open);
  useEffect(() => {
    seen.push(offer);
  });
  return null;
}

const ON: JamPublicChannelOffer = { offered: true, defaultOn: true, showOriginDefault: false };
const OFF: JamPublicChannelOffer = { offered: true, defaultOn: false, showOriginDefault: false };

const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

beforeEach(() => {
  seen.length = 0;
  api.fetchJamPublicChannelOffer.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
});

describe("the offer of a start sheet", () => {
  it("asks nothing until the sheet opens, and says nothing until the answer is in", async () => {
    await act(async () => root!.render(<Probe open={false} />));
    expect(api.fetchJamPublicChannelOffer).not.toHaveBeenCalled();
    let answer!: (offer: JamPublicChannelOffer) => void;
    api.fetchJamPublicChannelOffer.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await act(async () => root!.render(<Probe open />));
    expect(seen.at(-1)).toBeNull();
    await act(async () => answer(ON));
    expect(seen.at(-1)).toEqual(ON);
  });

  it("never hands the last opening's answer to the next one: no offer while the new read is out", async () => {
    api.fetchJamPublicChannelOffer.mockResolvedValueOnce(ON);
    await act(async () => root!.render(<Probe open />));
    await flush();
    expect(seen.at(-1)).toEqual(ON);
    // Closed: the closing sheet still has what it had.
    await act(async () => root!.render(<Probe open={false} />));
    expect(seen.at(-1)).toEqual(ON);
    // The operator flips the default off. The next opening starts with NO offer, then gets the new one.
    let answer!: (offer: JamPublicChannelOffer) => void;
    api.fetchJamPublicChannelOffer.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const before = seen.length;
    await act(async () => root!.render(<Probe open />));
    expect(seen.at(-1)).toBeNull();
    // Not one render of the new opening was handed the old answer.
    expect(seen.slice(before)).not.toContain(ON);
    await act(async () => answer(OFF));
    expect(seen.at(-1)).toEqual(OFF);
  });

  it("says nothing when the read fails", async () => {
    api.fetchJamPublicChannelOffer.mockRejectedValueOnce(new Error("offline"));
    await act(async () => root!.render(<Probe open />));
    await flush();
    expect(seen.at(-1)).toBeNull();
  });
});
