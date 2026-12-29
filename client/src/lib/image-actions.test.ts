// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { downloadImage } from "./image-actions";

afterEach(() => vi.unstubAllGlobals());

// Chrome answers a plain `fetch` with the copy the `<img>` cached without CORS
// headers, and refuses it: Save and Copy would stop working on every picture
// the bucket lets the browser keep.
it("does not read the picture from the browser's cache", async () => {
  const fetchMock = vi.fn(async () => new Response("x", { status: 404 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("open", vi.fn());
  await downloadImage("https://bucket.example/a.png?sig=1", "a.png");
  expect(fetchMock).toHaveBeenCalledWith("https://bucket.example/a.png?sig=1", {
    cache: "no-store",
  });
});
