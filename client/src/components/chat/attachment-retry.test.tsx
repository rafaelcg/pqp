// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Attachment } from "@pqp/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchAttachmentUrl = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  fetchAttachmentUrl,
}));

const { AttachmentGrid } = await import("./attachment-grid");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const STABLE = "https://bucket.example/a.png?sig=window";

/** What a refetched history delivers: a new object carrying the same address. */
const delivery = () =>
  ({
    id: "a",
    filename: "a.png",
    contentType: "image/png",
    byteSize: 2048,
    width: 800,
    height: 600,
    url: STABLE,
  }) as Attachment;

let root: Root;
let host: HTMLElement;
const img = () => host.querySelector("img");

async function deliver(attachment = delivery()) {
  await act(async () => root.render(<AttachmentGrid attachments={[attachment]} />));
}
async function fail() {
  await act(async () => {
    img()!.dispatchEvent(new Event("error"));
  });
}

beforeEach(() => {
  let minted = 0;
  fetchAttachmentUrl.mockReset();
  fetchAttachmentUrl.mockImplementation(async () => ({
    url: `https://bucket.example/a.png?sig=fresh${++minted}`,
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("a picture that fails to load", () => {
  it("heals with a different address after one failure", async () => {
    await deliver();
    await fail();
    expect(img()!.src).toContain("sig=fresh1");
    // The same message again does not throw the healed address away.
    await deliver();
    expect(img()!.src).toContain("sig=fresh1");
  });

  it("gives up after two, and tries again when the message is delivered again", async () => {
    const first = delivery();
    await deliver(first);
    await fail();
    await fail();
    expect(img()).toBeNull();
    // Drawn again with the same message: no new attempt, so no loop.
    await deliver(first);
    expect(img()).toBeNull();
    expect(fetchAttachmentUrl).toHaveBeenCalledTimes(1);

    await deliver();
    expect(img()!.src).toBe(STABLE);
    await fail();
    expect(img()!.src).toContain("sig=fresh2");
  });

  it("stays given up, without asking again, when it is truly gone", async () => {
    fetchAttachmentUrl.mockRejectedValue(new Error("404"));
    await deliver();
    await fail();
    expect(img()).toBeNull();
    expect(fetchAttachmentUrl).toHaveBeenCalledTimes(1);
  });
});
