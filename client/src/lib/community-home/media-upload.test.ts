import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mint = vi.fn();
const claim = vi.fn();
vi.mock("@/lib/api", () => ({
  createCommunityHomeMediaUpload: (...args: unknown[]) => mint(...args),
  claimCommunityHomeMediaUpload: (...args: unknown[]) => claim(...args),
}));

const { uploadHomeMedia } = await import("./media");

/** The smallest thing that walks as a JPEG: a comment, a scan, the end. */
const jpeg = (comment: string) =>
  new Uint8Array([
    0xff, 0xd8,
    ...(comment ? [0xff, 0xfe, 0, comment.length + 2, ...new TextEncoder().encode(comment)] : []),
    0xff, 0xda, 0, 3, 1, 7, 0xff, 0xd9,
  ]);
const JPEG = jpeg("");
const putTypes: string[] = [];
const putBodies: Blob[] = [];

class FakeXhr {
  upload: Record<string, unknown> = {};
  status = 200;
  onload: (() => void) | null = null;
  open() {}
  setRequestHeader(name: string, value: string) {
    if (name === "Content-Type") {
      putTypes.push(value);
    }
  }
  send(body: Blob) {
    putBodies.push(body);
    queueMicrotask(() => this.onload?.());
  }
  abort() {}
}

describe("uploadHomeMedia", () => {
  beforeEach(() => {
    putTypes.length = 0;
    putBodies.length = 0;
    mint.mockReset().mockResolvedValue({ uploadId: "u1", uploadUrl: "http://s/u1" });
    claim.mockReset().mockResolvedValue({ uploadId: "u1", kind: "image" });
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("signs a real JPEG named .png as a JPEG", async () => {
    const file = new File([JPEG], "meme.png", { type: "image/png" });
    await uploadHomeMedia("s1", file);
    expect(mint.mock.calls[0]?.[1]).toMatchObject({ contentType: "image/jpeg" });
    expect(putTypes).toEqual(["image/jpeg"]);
  });

  it("sends a picture without its camera notes, and signs the size it sends", async () => {
    await uploadHomeMedia("s1", new File([jpeg("note")], "a.jpg", { type: "image/jpeg" }));
    expect(new Uint8Array(await putBodies[0]!.arrayBuffer())).toEqual(JPEG);
    expect(mint.mock.calls[0]?.[1]).toMatchObject({ byteSize: JPEG.length });
  });

  it("does not post a picture nothing can read", async () => {
    const file = new File([JPEG.slice(0, 5)], "a.jpg", { type: "image/jpeg" });
    await expect(uploadHomeMedia("s1", file)).rejects.toThrow(/could not be opened/i);
    expect(mint).not.toHaveBeenCalled();
  });

  it("leaves a video as it is", async () => {
    const file = new File(["film"], "a.mp4", { type: "video/mp4" });
    await uploadHomeMedia("s1", file);
    expect(putBodies[0]).toBe(file);
  });

  it("refuses a text file named .png before minting anything", async () => {
    const file = new File(["not an image"], "x.png", { type: "image/png" });
    await expect(uploadHomeMedia("s1", file)).rejects.toThrow(/not a real image/i);
    expect(mint).not.toHaveBeenCalled();
  });
});
