import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BAU_PUBLIC_MEDIA_TTL_SECONDS } from "@pqp/shared";
import { toPublicAttachment } from "../services/attachments.js";
import { buildMedia } from "../services/community-home.js";
import { presignGet } from "./s3.js";
import { MAX_SIGNED_URL_SECONDS, stablePrivateRead } from "./stable-image-read.js";

/**
 * The rule these addresses live under: one handed out now must never work for
 * longer than the per-request signature it replaced, which ended exactly one
 * TTL after the request. Real signer, no database, a clock we move.
 */

const HOUR = 60 * 60;
const ENV = {
  S3_ENDPOINT: "http://localhost:9000",
  S3_BUCKET: "bucket",
  S3_REGION: "auto",
  S3_ACCESS_KEY_ID: "id",
  S3_SECRET_ACCESS_KEY: "secret",
};

beforeEach(() => {
  for (const [name, value] of Object.entries(ENV)) vi.stubEnv(name, value);
  vi.stubEnv("ATTACHMENT_URL_TTL_SECONDS", "");
  vi.stubEnv("BAU_MOBILE_RENDITION", "true");
  vi.stubEnv("STABLE_MEDIA_URLS", undefined);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function query(url: string) {
  return new URL(url).searchParams;
}
/** When the bucket stops honouring an address, in ms. */
function endsAt(url: string): number {
  const q = query(url);
  const signed = q
    .get("X-Amz-Date")!
    .replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z");
  return Date.parse(signed) + Number(q.get("X-Amz-Expires")) * 1000;
}

type AttachmentRow = Parameters<typeof toPublicAttachment>[0];
type PostRow = Parameters<typeof buildMedia>[0];

const attachment = (contentType: string) =>
  toPublicAttachment({
    id: "a",
    filename: "shot",
    content_type: contentType,
    byte_size: 10,
    width: null,
    height: null,
    remote_url: null,
    storage_key: "att/a",
  } as unknown as AttachmentRow).url;

const post = (kind: string) =>
  ({
    server_id: "s",
    media_kind: kind,
    media_name: "clip",
    media_content_type: null,
    media_byte_size: null,
    media_storage_key: "home/main",
    mobile_media_storage_key: "home/phone",
    poster_storage_key: "home/cover",
  }) as unknown as PostRow;

const bau = (kind: string, publicTtl?: number) => buildMedia(post(kind), true, publicTtl)!;

const READS = [
  { name: "chat picture", ttl: 12 * HOUR, window: 6 * HOUR, mint: () => attachment("image/png") },
  { name: "Baú picture", ttl: 12 * HOUR, window: 3 * HOUR, mint: () => bau("image").url! },
  { name: "Baú video", ttl: 12 * HOUR, window: 3 * HOUR, mint: () => bau("video").url! },
  { name: "Baú phone cut", ttl: 12 * HOUR, window: 3 * HOUR, mint: () => bau("video").mobile!.url! },
  { name: "Baú cover", ttl: 12 * HOUR, window: 3 * HOUR, mint: () => bau("video").posterUrl! },
];

// A window boundary for both lengths.
const START = Date.parse("2026-08-01T06:00:00.000Z");

describe.each(READS)("$name", ({ ttl, window, mint }) => {
  const moments = [
    ["the first instant", 0],
    ["the start", 1],
    ["the middle", (window * 1000) / 2],
    ["the last instant", window * 1000 - 1],
  ] as const;

  it.each(moments)("never outlives a per-request address, at %s of a window", (_, offset) => {
    const now = START + offset;
    vi.setSystemTime(now);
    const url = mint();
    const perRequest = presignGet("k", { ttlSeconds: ttl });
    expect(endsAt(url)).toBeLessThanOrEqual(endsAt(perRequest));
    expect(endsAt(url) - now).toBeLessThanOrEqual(ttl * 1000);
    // And never one that is about to die in the viewer's hands.
    expect(endsAt(url) - now).toBeGreaterThan((ttl - window) * 1000);
  });

  it("is one address inside a window and another in the next", () => {
    const at = (offset: number) => {
      vi.setSystemTime(START + offset);
      return mint();
    };
    const first = at(0);
    expect(at((window * 1000) / 2)).toBe(first);
    expect(at(window * 1000 - 1)).toBe(first);
    expect(at(window * 1000)).not.toBe(first);
  });

  it("lets only the viewer's own browser keep the bytes", () => {
    vi.setSystemTime(START);
    expect(query(mint()).get("response-cache-control")).toBe(`private, max-age=${window}`);
  });
});

describe("with an unusual ATTACHMENT_URL_TTL_SECONDS", () => {
  // 30 days is past what SigV4 allows: the bucket honours seven, and a window
  // cut from the thirty would hand out addresses that are already dead.
  it.each([1, 2, 7, 60, 3601, MAX_SIGNED_URL_SECONDS, 30 * 24 * HOUR])(
    "%i seconds: never longer than per-request, never already dead",
    (ttl) => {
      vi.stubEnv("ATTACHMENT_URL_TTL_SECONDS", String(ttl));
      const life = Math.min(ttl, MAX_SIGNED_URL_SECONDS);
      const window = Math.max(1, Math.floor(life / 2));
      const start = Math.ceil(START / 1000 / window) * window * 1000;
      for (const offset of [0, (window * 1000) / 2, window * 1000 - 1]) {
        const now = start + offset;
        vi.setSystemTime(now);
        const url = attachment("image/png");
        expect(endsAt(url)).toBeLessThanOrEqual(endsAt(presignGet("k", { ttlSeconds: ttl })));
        expect(endsAt(url)).toBeGreaterThan(now);
      }
    },
  );

  it("falls back to per-request when there is no room for a window", () => {
    expect(stablePrivateRead(1)).toEqual({ ttlSeconds: 1 });
  });
});

describe.each(READS)("with stable_media_urls off: $name", ({ ttl, mint }) => {
  it("is signed per request, a new address each time, as before", () => {
    vi.stubEnv("STABLE_MEDIA_URLS", "false");
    vi.setSystemTime(START + HOUR * 1000);
    const url = mint();
    expect(endsAt(url)).toBe(START + (HOUR + ttl) * 1000);
    expect(query(url).get("response-cache-control")).toBeNull();
    vi.setSystemTime(START + (HOUR + 1) * 1000);
    expect(mint()).not.toBe(url);
  });
});

describe("what stays signed per request", () => {
  const LATE = START + 2 * HOUR * 1000;
  it.each([
    ["a chat file", () => attachment("application/pdf"), 12 * HOUR],
    ["a chat video", () => attachment("video/mp4"), 12 * HOUR],
    ["a Baú file", () => bau("file").url!, 12 * HOUR],
    ["the public Baú video", () => bau("video", BAU_PUBLIC_MEDIA_TTL_SECONDS).url!, 600],
    ["the public Baú phone cut", () => bau("video", BAU_PUBLIC_MEDIA_TTL_SECONDS).mobile!.url!, 600],
    ["the public Baú cover", () => bau("video", BAU_PUBLIC_MEDIA_TTL_SECONDS).posterUrl!, 600],
  ] as const)("%s", (_, mint, ttl) => {
    vi.setSystemTime(LATE);
    const url = mint();
    expect(endsAt(url)).toBe(LATE + ttl * 1000);
    expect(query(url).get("response-cache-control")).toBeNull();
  });
});
