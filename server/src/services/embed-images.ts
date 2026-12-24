import { safeFetch } from "../lib/safe-fetch.js";

/**
 * The picture behind a link preview, as this server last downloaded it.
 *
 * The proxy route needs no sign-in and a browser's copy only helps that
 * browser, so without this every reader of a message was one more download
 * from the same site. One download per picture at a time, kept for a while in
 * a bounded amount of memory; a site that failed is left alone for a minute.
 */
export interface EmbedImage {
  contentType: string;
  body: Buffer;
}

const HIT_TTL_MS = 10 * 60_000;
const MISS_TTL_MS = 60_000;
const MAX_BYTES = 32 * 1024 * 1024;
/** A miss has no bytes to count, so the entries are bounded as well. */
const MAX_ENTRIES = 2_000;

/** Least recently used first: a read moves its entry to the end. */
const kept = new Map<string, { image: EmbedImage | null; expiresAt: number }>();
let keptBytes = 0;
const inFlight = new Map<string, Promise<EmbedImage | null>>();

function forget(url: string): void {
  const entry = kept.get(url);
  if (entry) {
    kept.delete(url);
    keptBytes -= entry.image?.body.length ?? 0;
  }
}

function keep(url: string, image: EmbedImage | null): void {
  forget(url);
  kept.set(url, {
    image,
    expiresAt: Date.now() + (image ? HIT_TTL_MS : MISS_TTL_MS),
  });
  keptBytes += image?.body.length ?? 0;
  for (const oldest of kept.keys()) {
    if (keptBytes <= MAX_BYTES && kept.size <= MAX_ENTRIES) {
      return;
    }
    forget(oldest);
  }
}

async function download(url: string): Promise<EmbedImage | null> {
  try {
    const response = await safeFetch(url, { accept: "image/*" });
    const contentType = (response.headers["content-type"] ?? "")
      .split(";")[0]!
      .trim();
    return response.statusCode >= 200 &&
      response.statusCode < 300 &&
      contentType.startsWith("image/")
      ? { contentType, body: response.body }
      : null;
  } catch {
    return null;
  }
}

/** Null when the site did not answer with a picture. */
export async function readEmbedImage(url: string): Promise<EmbedImage | null> {
  const entry = kept.get(url);
  if (entry && entry.expiresAt > Date.now()) {
    kept.delete(url);
    kept.set(url, entry);
    return entry.image;
  }
  const running = inFlight.get(url);
  if (running) {
    return running;
  }
  const work = download(url)
    .then((image) => {
      keep(url, image);
      return image;
    })
    .finally(() => inFlight.delete(url));
  inFlight.set(url, work);
  return work;
}

export function resetEmbedImagesForTests(): void {
  kept.clear();
  keptBytes = 0;
  inFlight.clear();
}
