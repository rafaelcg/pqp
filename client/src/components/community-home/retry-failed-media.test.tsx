// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { CommunityHomeMedia } from "@pqp/shared";
import { RetryFailedMedia } from "./retry-failed-media";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const URL_A = "https://bucket.example/clip.mp4?sig=1";
/** What a feed refresh delivers: a new object carrying the same address. */
const delivery = () =>
  ({ kind: "video", name: "clip.mp4", url: URL_A }) as CommunityHomeMedia;

let root: Root | null = null;
let host: HTMLElement;

async function render(media: CommunityHomeMedia) {
  if (!root) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => {
    root!.render(
      <RetryFailedMedia media={media}>
        <video src={media.url!}>
          <track kind="captions" />
        </video>
      </RetryFailedMedia>,
    );
  });
  return host.querySelector("video")!;
}

async function fail(el: Element) {
  await act(async () => {
    el.dispatchEvent(new Event("error"));
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
});

describe("RetryFailedMedia", () => {
  it("leaves a video that is fine alone when the feed refreshes", async () => {
    const before = await render(delivery());
    expect(await render(delivery())).toBe(before);
  });

  it("mounts a failed video afresh on the next delivery, once", async () => {
    const before = await render(delivery());
    await fail(before);
    // No loop: nothing happens until the feed brings the post again.
    expect(host.querySelector("video")).toBe(before);
    const second = await render(delivery());
    expect(second).not.toBe(before);
    expect(await render(delivery())).toBe(second);
  });

  it("does not restart a video because its subtitles failed", async () => {
    const before = await render(delivery());
    await fail(before.querySelector("track")!);
    expect(await render(delivery())).toBe(before);
  });
});
