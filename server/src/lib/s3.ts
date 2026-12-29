import { createHash, createHmac } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { MAX_SIGNED_URL_SECONDS } from "./stable-image-read.js";

/**
 * S3-compatible object storage: presigned URLs for the browser, plus the two
 * operations the server performs itself (HEAD to find out how big an upload
 * really was, DELETE to sweep an orphan).
 *
 * Signed by hand with AWS SigV4 over node:crypto rather than pulled from
 * `@aws-sdk/client-s3`, which is roughly fifty packages in the Railway image
 * for four operations, in a server that otherwise runs raw node:http with no
 * framework. The algorithm is fixed and public; the dependency is not.
 *
 * No object bytes ever pass through this process — the browser PUTs and GETs
 * directly — so Railway pays neither the egress nor the memory for a 10 MiB
 * upload. That is the whole reason presigning exists here.
 *
 * A signature that is wrong in a single byte produces a perfectly well-formed
 * URL and fails at the bucket as `SignatureDoesNotMatch`, which reads like a
 * credentials problem and is not one. `s3.test.ts` pins the canonical request
 * directly for that reason, and carries an opt-in round trip against a real
 * MinIO.
 */

const ALGORITHM = "AWS4-HMAC-SHA256";
const SERVICE = "s3";

/** SigV4 rejects a presigned URL outside this window; callers are clamped. */
const MIN_EXPIRES_SECONDS = 1;
const MAX_EXPIRES_SECONDS = MAX_SIGNED_URL_SECONDS;

/** The server's own HEAD/DELETE URLs are spent milliseconds after minting. */
const INTERNAL_URL_TTL_SECONDS = 60;

/** A hung bucket must not hold a request — or the sweeper — open forever. */
const REQUEST_TIMEOUT_MS = 10_000;

/** The request deadline, joined with a caller's own cancellation when it has one. */
function withTimeout(signal?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([deadline, signal]) : deadline;
}

/** Storage reachable but unusable, or not configured at all. */
export class StorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageError";
  }
}

export interface StorageConfig {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Where the bytes live. Uploads and server-side calls always go here. */
  endpoint: URL;
  forcePathStyle: boolean;
  /** Custom domain bound to the bucket. Reads only; see `objectTarget`. */
  publicBaseUrl: URL | null;
}

/**
 * Builds a `StorageConfig` from already-validated fields, for a bucket that
 * is not the attachments one (e.g. the separate Live HLS bucket in
 * `voice/hls-egress.ts` and `voice/hls-cleanup.ts`, which uses its own
 * `LIVE_HLS_S3_*` env set). Returns null the same way `readConfig` does when
 * a required field is missing, so callers can treat "not configured" the
 * same way regardless of which bucket they mean.
 */
export function buildStorageConfig(raw: {
  bucket: string | undefined;
  accessKeyId: string | undefined;
  secretAccessKey: string | undefined;
  endpoint: string | undefined;
  region?: string;
  forcePathStyle?: boolean;
  publicBaseUrl?: string;
}): StorageConfig | null {
  const bucket = raw.bucket?.trim();
  const accessKeyId = raw.accessKeyId?.trim();
  const secretAccessKey = raw.secretAccessKey?.trim();
  const endpoint = parseUrl(raw.endpoint);
  if (!bucket || !accessKeyId || !secretAccessKey || !endpoint) {
    return null;
  }
  return {
    bucket,
    accessKeyId,
    secretAccessKey,
    endpoint,
    region: raw.region?.trim() || "auto",
    forcePathStyle: raw.forcePathStyle === true,
    publicBaseUrl: parseUrl(raw.publicBaseUrl),
  };
}

function parseUrl(raw: string | undefined): URL | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  try {
    return new URL(trimmed);
  } catch {
    return null;
  }
}

/**
 * Read on every call rather than cached at import, matching `isGifSearchConfigured`.
 * It is four string reads and a URL parse against a per-request presign, and
 * caching would freeze the answer for the whole process — which is exactly
 * wrong for a test that configures storage per case.
 */
function readConfig(): StorageConfig | null {
  const endpoint = parseUrl(process.env.S3_ENDPOINT);
  const bucket = process.env.S3_BUCKET?.trim();
  const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim();

  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }

  return {
    bucket,
    // R2 ignores the region but still signs with it, and "auto" is the literal
    // its own console hands out. An empty region would sign a malformed scope.
    region: process.env.S3_REGION?.trim() || "auto",
    accessKeyId,
    secretAccessKey,
    endpoint,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
    publicBaseUrl: parseUrl(process.env.S3_PUBLIC_BASE_URL),
  };
}

/** False turns the whole attachments feature off, the way a missing GIF key does. */
export function isStorageConfigured(): boolean {
  return readConfig() !== null;
}

function requireConfig(): StorageConfig {
  const config = readConfig();
  if (!config) {
    throw new StorageError("Object storage is not configured");
  }
  return config;
}

// ------------------------------------------------------------------ encoding

const UNRESERVED = /[A-Za-z0-9\-._~]/;

/**
 * RFC 3986 percent-encoding, which is *not* what `encodeURIComponent` does: it
 * leaves `!'()*` alone, and every one of those is a legal character in an S3
 * object key. A key containing one would be signed one way and requested
 * another.
 *
 * `encodeSlash` is the entire difference between the two places this is used.
 * The canonical URI keeps `/` as a path separator; the canonical query string
 * encodes it, which is why the credential scope arrives as `%2F`-separated.
 * S3 is also the one SigV4 service that does not double-encode its path, so
 * the canonical URI is this and nothing further.
 */
function uriEncode(value: string, encodeSlash: boolean): string {
  let encoded = "";
  for (const byte of Buffer.from(value, "utf8")) {
    const char = String.fromCharCode(byte);
    if (UNRESERVED.test(char) || (char === "/" && !encodeSlash)) {
      encoded += char;
    } else {
      encoded += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return encoded;
}

/**
 * Sorted by the *encoded* name, byte order. Every name here is ASCII after
 * encoding, so JavaScript's UTF-16 comparison and a byte comparison agree.
 */
function canonicalQueryString(params: Record<string, string>): string {
  return Object.entries(params)
    .map(
      ([name, value]) =>
        [uriEncode(name, true), uriEncode(value, true)] as const,
    )
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
}

/** RFC 5987 attr-char. Everything outside it is percent-encoded. */
const ATTR_CHAR = /[A-Za-z0-9!#$&+\-.^_`|~]/;

/**
 * `attachment; filename="..."; filename*=UTF-8''...`
 *
 * Two spellings of the same name because the plain one is the fallback for
 * clients that never implemented RFC 5987, and it sits inside double quotes —
 * a quote or a backslash in it would close the parameter early and let the
 * rest of the filename be read as header syntax. Non-ASCII survives only in
 * the `filename*` form, so the fallback is flattened to printable ASCII.
 */
function contentDisposition(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");

  let encoded = "";
  for (const byte of Buffer.from(filename, "utf8")) {
    const char = String.fromCharCode(byte);
    encoded += ATTR_CHAR.test(char)
      ? char
      : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }

  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

// ------------------------------------------------------------------- signing

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac("sha256", key).update(value, "utf8").digest();
}

/**
 * `20260801T124500Z` and its `20260801` prefix. SigV4 accepts these two
 * formats and nothing else — a stray millisecond field or a `:` invalidates
 * the signature, since the same strings appear in both the query and the
 * credential scope.
 */
function timestamps(now: Date): { amzDate: string; date: string } {
  const amzDate = `${now.toISOString().replace(/[-:]/g, "").split(".")[0]}Z`;
  return { amzDate, date: amzDate.slice(0, 8) };
}

function signingKey(config: StorageConfig, date: string): Buffer {
  const kDate = hmac(`AWS4${config.secretAccessKey}`, date);
  const kRegion = hmac(kDate, config.region);
  const kService = hmac(kRegion, SERVICE);
  return hmac(kService, "aws4_request");
}

/**
 * A presigned URL's lifetime, clamped rather than rejected. A non-finite TTL
 * is a caller bug, and collapsing it to one second fails immediately and
 * visibly instead of minting a week-long grant nobody meant to hand out.
 */
function clampExpires(ttlSeconds: number): number {
  if (!Number.isFinite(ttlSeconds)) {
    return MIN_EXPIRES_SECONDS;
  }
  return Math.min(
    Math.max(Math.floor(ttlSeconds), MIN_EXPIRES_SECONDS),
    MAX_EXPIRES_SECONDS,
  );
}

/**
 * The two addressing styles an S3 client must choose between.
 *
 * MinIO puts the bucket in the path (`http://host:9000/bucket/key`); R2 and
 * modern AWS put it in the hostname (`https://bucket.host/key`). Choosing
 * wrong does not 404: the canonical URI is part of the signature, so the
 * request comes back `SignatureDoesNotMatch` and looks like bad credentials.
 *
 * A custom domain is bound to exactly one bucket at the DNS layer, so on that
 * host the bucket name appears in neither place — but any path the base URL
 * carries is kept as a prefix, since that is the operator saying the bucket is
 * mounted under a subpath.
 */
function objectTarget(
  config: StorageConfig,
  key: string,
  forRead: boolean,
): { origin: string; host: string; canonicalUri: string } {
  const useCustomDomain = forRead && config.publicBaseUrl !== null;
  const base = useCustomDomain ? config.publicBaseUrl! : config.endpoint;
  const prefix = base.pathname.replace(/\/+$/, "");

  let host = base.host;
  let path = `${prefix}/${key}`;

  if (!useCustomDomain) {
    if (config.forcePathStyle) {
      path = `${prefix}/${config.bucket}/${key}`;
    } else {
      host = `${config.bucket}.${base.host}`;
    }
  }

  return {
    // `URL.host` carries the port when there is a non-default one, and the
    // signed `host` header must match what the client actually sends.
    origin: `${base.protocol}//${host}`,
    host,
    canonicalUri: uriEncode(path, false),
  };
}

export interface PresignRequest {
  method: "GET" | "PUT" | "HEAD" | "DELETE";
  /** Storage key, no leading slash. Empty string signs the bucket root
   * (used for `ListObjectsV2`, which is a query against the bucket, not an
   * object). */
  key: string;
  ttlSeconds: number;
  /** Extra query parameters to sign in, e.g. S3 `response-*` overrides. */
  query?: Record<string, string>;
  /** Headers beyond `host` that the eventual request must send verbatim. */
  headers?: Record<string, string>;
  /** Reads may be signed for the custom domain; writes never are. */
  forRead?: boolean;
  /** Injectable clock. Tests only. */
  now?: Date;
  /** Sign against this bucket instead of the attachments `S3_*` one. */
  config?: StorageConfig;
}

export interface SignedRequest {
  /** The finished URL, signature included. */
  url: string;
  /** Exactly what was hashed into the signature. */
  canonicalRequest: string;
  stringToSign: string;
}

/**
 * SigV4 query presigning.
 *
 * Exported whole — rather than only the URL — because the canonical request is
 * the artefact a signing bug actually corrupts, and the URL it produces looks
 * fine either way. `s3.test.ts` asserts on these strings.
 */
export function signRequest(request: PresignRequest): SignedRequest {
  const config = request.config ?? requireConfig();
  const { origin, host, canonicalUri } = objectTarget(
    config,
    request.key,
    request.forRead ?? false,
  );
  const { amzDate, date } = timestamps(request.now ?? new Date());
  const scope = `${date}/${config.region}/${SERVICE}/aws4_request`;

  // Header names are matched case-insensitively and signed lowercase; `host`
  // is always signed because it is the only header a browser cannot be talked
  // out of sending.
  const headers = new Map<string, string>([["host", host]]);
  for (const [name, value] of Object.entries(request.headers ?? {})) {
    headers.set(name.toLowerCase(), value);
  }
  const signedHeaders = [...headers.keys()].sort();
  const canonicalHeaders = signedHeaders
    .map((name) => `${name}:${headers.get(name)!.trim().replace(/\s+/g, " ")}\n`)
    .join("");

  const query: Record<string, string> = {
    ...(request.query ?? {}),
    "X-Amz-Algorithm": ALGORITHM,
    "X-Amz-Credential": `${config.accessKeyId}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(clampExpires(request.ttlSeconds)),
    "X-Amz-SignedHeaders": signedHeaders.join(";"),
  };
  const signedQuery = canonicalQueryString(query);

  // Query-presigned S3 requests hash the payload as the literal string
  // `UNSIGNED-PAYLOAD`. The empty-payload digest (`e3b0c442…`) is what a
  // *header*-signed request with no body uses; substituting it here signs a
  // different canonical request and every URL comes back 403. It is also why
  // HEAD and DELETE below go out as presigned URLs rather than signed headers
  // — one signing path, one chance to get this wrong.
  const canonicalRequest = [
    request.method,
    canonicalUri,
    signedQuery,
    canonicalHeaders,
    signedHeaders.join(";"),
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    ALGORITHM,
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const signature = createHmac("sha256", signingKey(config, date))
    .update(stringToSign, "utf8")
    .digest("hex");

  // Assembled by hand: `URLSearchParams` encodes a space as `+`, which is form
  // encoding rather than RFC 3986, so the query on the wire would no longer be
  // the query that was signed.
  return {
    url: `${origin}${canonicalUri}?${signedQuery}&X-Amz-Signature=${signature}`,
    canonicalRequest,
    stringToSign,
  };
}

// ---------------------------------------------------------------- operations

/**
 * Upload URL. `Content-Type` and `Content-Length` are both signed, so the
 * bucket itself rejects a PUT that sends either one differently.
 *
 * The type is signed because that is the difference between a bucket that can
 * only hold the allowlist and one that will happily accept `text/html`. The
 * length is signed because without it the grant is unbounded: a row that
 * declared one byte could be used to store 5 GiB, and since nothing ever
 * claims that row, the claim-time HEAD never runs and the object sits there
 * for the sweeper's full grace period.
 *
 * Browsers set `Content-Length` from the body themselves and forbid a script
 * from touching it, so the value on the wire is exactly the value signed here.
 *
 * Residual, deliberately left open: the URL stays valid for its whole TTL and
 * an S3 PUT is an unconditional overwrite, so the object can still be replaced
 * by a *different body of the same length* — including after the row is
 * claimed, where no sweeper predicate will ever look at it again. That is
 * bounded and cannot blow up storage. Closing it fully would take a
 * conditional PUT (`If-None-Match: *`) or a server-side key rotation at claim
 * time, and neither is worth its cost here.
 */
export function presignPut(
  key: string,
  contentType: string,
  byteSize: number,
  ttlSeconds: number,
): string {
  return signRequest({
    method: "PUT",
    key,
    ttlSeconds,
    headers: {
      "content-type": contentType,
      "content-length": String(byteSize),
    },
  }).url;
}

/**
 * PUT bytes this process already holds.
 *
 * The rest of storage is presign-and-forget so a 10 MiB attachment never
 * enters Railway. Discord import icons are the exception: they are a few
 * hundred kilobytes, fetched from a URL we constructed (not a paste), and
 * there is no browser on that path to do the PUT. The signed headers are
 * the same ones `presignPut` already binds.
 */
export async function putObject(
  key: string,
  body: Buffer,
  contentType: string,
): Promise<void> {
  const url = presignPut(
    key,
    contentType,
    body.length,
    INTERNAL_URL_TTL_SECONDS,
  );
  let response: Response;
  try {
    response = await fetch(url, {
      method: "PUT",
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(body.length),
      },
      body: new Uint8Array(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new StorageError(
      error instanceof Error ? error.message : "Storage unreachable",
    );
  }
  if (!response.ok) {
    throw new StorageError(`Storage returned HTTP ${response.status} for PUT`);
  }
}

/**
 * `putObject` for a file on disk, streamed: the bytes never sit in memory, which
 * is the point for a media job's output (a Jam camera video is up to 100 MiB).
 * Same signing, same headers (`Content-Length` is the file's size, signed into
 * the URL), but a longer deadline than a small PUT, since 100 MiB is not 10 s.
 */
export async function putObjectFromFile(
  key: string,
  path: string,
  contentType: string,
  timeoutMs = 5 * 60_000,
): Promise<void> {
  const { size } = await stat(path);
  const url = presignPut(key, contentType, size, INTERNAL_URL_TTL_SECONDS);
  const stream = createReadStream(path);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": contentType, "Content-Length": String(size) },
      body: Readable.toWeb(stream) as unknown as ReadableStream,
      // A streamed request body must say so (Node's fetch rejects it otherwise).
      duplex: "half",
      signal: AbortSignal.timeout(timeoutMs),
    } as RequestInit & { duplex: "half" });
  } catch (error) {
    stream.destroy();
    throw new StorageError(error instanceof Error ? error.message : "Storage unreachable");
  }
  // A response body nobody reads holds its connection (undici wants it consumed
  // or cancelled), and a refused upload may have left the file stream open.
  await response.body?.cancel().catch(() => undefined);
  stream.destroy();
  if (!response.ok) {
    throw new StorageError(`Storage returned HTTP ${response.status} for PUT`);
  }
}

export interface PresignGetOptions {
  ttlSeconds: number;
  /**
   * Set to force a download instead of inline rendering. Everything that is
   * not an image gets one: a stored `application/pdf` or `text/plain` opened
   * as a top-level document renders in the bucket's own origin.
   */
  downloadFilename?: string;
  /**
   * Sign at the start of the current window of this many seconds instead of at
   * this instant, so every address minted inside the window is identical (and a
   * browser's cache can recognise it). `ttlSeconds` must then cover the window
   * AND however long the address is meant to stay good after its last use.
   * Take it from `stable-image-read.ts`, which says which reads may use one.
   */
  stableWindowSeconds?: number;
  /** A `Cache-Control` the bucket sends with the bytes, signed into the query. */
  cacheControl?: string;
  /** Injectable clock. Tests only. */
  now?: Date;
}

/** An object in the bucket and a signed address for it: what a route that may redirect OR serve needs. */
export interface StoredImage {
  key: string;
  signedUrl: string;
}

export function presignGet(key: string, options: PresignGetOptions): string {
  const query: Record<string, string> = {};
  if (options.downloadFilename) {
    query["response-content-disposition"] = contentDisposition(
      options.downloadFilename,
    );
  }
  if (options.cacheControl) {
    query["response-cache-control"] = options.cacheControl;
  }
  let now: Date | undefined = options.now;
  if (options.stableWindowSeconds && options.stableWindowSeconds > 0) {
    const windowMs = options.stableWindowSeconds * 1000;
    now = new Date(Math.floor((options.now ?? new Date()).getTime() / windowMs) * windowMs);
  }
  return signRequest({
    method: "GET",
    key,
    ttlSeconds: options.ttlSeconds,
    forRead: true,
    ...(Object.keys(query).length > 0 ? { query } : {}),
    ...(now ? { now } : {}),
  }).url;
}

export interface ObjectHead {
  contentLength: number;
  /** Lowercased, parameters stripped — `text/plain; charset=utf-8` is `text/plain`. */
  contentType: string;
}

/**
 * The only honest answer to "how big is this object". Returns null when the
 * object is not there; throws for anything else, so a caller can tell "never
 * uploaded" apart from "storage is down" and refuse the upload either way.
 */
export async function headObject(
  key: string,
  /** Lets a caller that stopped waiting stop the request too. */
  signal?: AbortSignal,
): Promise<ObjectHead | null> {
  const url = signRequest({
    method: "HEAD",
    key,
    ttlSeconds: INTERNAL_URL_TTL_SECONDS,
  }).url;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "HEAD",
      signal: withTimeout(signal),
    });
  } catch (error) {
    throw new StorageError(
      error instanceof Error ? error.message : "Storage unreachable",
    );
  }

  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new StorageError(`Storage returned HTTP ${response.status} for HEAD`);
  }

  const contentLength = Number(response.headers.get("content-length"));
  if (!Number.isFinite(contentLength)) {
    // Without a length there is no size enforcement at all, and accepting the
    // client's claimed size instead is exactly the hole HEAD exists to close.
    throw new StorageError("Storage returned no Content-Length");
  }

  return {
    contentLength,
    contentType: (response.headers.get("content-type") ?? "")
      .split(";")[0]!
      .trim()
      .toLowerCase(),
  };
}

/**
 * The first `length` bytes of an object, for a caller that has to look at what
 * was actually stored (a HEAD only reports what the uploader claimed).
 *
 * A ranged GET, so a 10 MiB video is never pulled into this process. A store
 * that ignores `Range` and answers 200 with the whole body is handled by
 * reading only the prefix and cancelling the stream. Returns null when the
 * object is not there; throws for anything else, like `headObject`.
 */
export async function getObjectPrefix(
  key: string,
  length: number,
  /** Lets a caller that stopped waiting stop the request too. */
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  const url = signRequest({
    method: "GET",
    key,
    ttlSeconds: INTERNAL_URL_TTL_SECONDS,
  }).url;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: { Range: `bytes=0-${length - 1}` },
      signal: withTimeout(signal),
    });
  } catch (error) {
    throw new StorageError(
      error instanceof Error ? error.message : "Storage unreachable",
    );
  }

  if (response.status === 404 || !response.ok || !response.body) {
    // Cancel an error body instead of leaving it for the collector: undici
    // keeps the connection checked out until the body is consumed or cancelled.
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 404) {
      return null;
    }
    throw new StorageError(`Storage returned HTTP ${response.status} for GET`);
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  try {
    while (total < length) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      chunks.push(value);
      total += value.length;
    }
  } catch (error) {
    throw new StorageError(
      error instanceof Error ? error.message : "Storage unreachable",
    );
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).subarray(0, length);
}

/**
 * An object's bytes as a stream, for a route that serves them itself (the
 * public Baú cover, which a link crawler reads and a redirect to a signed URL
 * on another domain does not satisfy). `range` is an inclusive byte span, passed
 * to the store as `Range: bytes=a-b`; a store that honours it answers 206, and
 * the caller must check `status` rather than assume it did.
 *
 * Returns the fetch `Response` untouched on 200 / 206 so the caller can pipe
 * `body` and forward the length headers, and null when the object is not
 * there. Anything else throws a `StorageError`, with the body cancelled first
 * (undici keeps the connection checked out until a body is consumed or
 * cancelled). THE CALLER OWNS THE BODY: it must pipe it or `cancel()` it.
 */
export async function openObject(
  key: string,
  range?: { start: number; end: number },
): Promise<Response | null> {
  const url = signRequest({
    method: "GET",
    key,
    ttlSeconds: INTERNAL_URL_TTL_SECONDS,
  }).url;

  // The deadline covers getting a RESPONSE, not delivering it. A body that is
  // piped to a viewer on a slow link is paced by that viewer (backpressure), and
  // a fixed clock over the whole stream would cut a valid 5 MB image off
  // mid-picture for anyone slower than ~4 Mbit/s. A bucket that stalls after its
  // headers is still bounded by the fetch client's own body timeout, and a
  // viewer that leaves cancels the read.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      ...(range ? { headers: { Range: `bytes=${range.start}-${range.end}` } } : {}),
      signal: controller.signal,
    });
  } catch (error) {
    throw new StorageError(
      error instanceof Error ? error.message : "Storage unreachable",
    );
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    throw new StorageError(`Storage returned HTTP ${response.status} for GET`);
  }
  return response;
}

/**
 * A whole object, streamed to a file on disk, for a job that has to hand the
 * bytes to ffmpeg (a Baú video's sound, for subtitles). Never buffered in
 * memory. Refuses past `maxBytes` (the file is left for the caller's
 * temporary directory to remove). Null when the object is not there; throws
 * a `StorageError` for anything else.
 */
export async function downloadObjectToFile(
  key: string,
  path: string,
  maxBytes: number,
  timeoutMs = 5 * 60_000,
): Promise<{ bytes: number } | null> {
  const url = signRequest({
    method: "GET",
    key,
    ttlSeconds: INTERNAL_URL_TTL_SECONDS,
  }).url;
  let response: Response;
  try {
    response = await fetch(url, { method: "GET", signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new StorageError(error instanceof Error ? error.message : "Storage unreachable");
  }
  if (response.status === 404 || !response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 404) {
      return null;
    }
    throw new StorageError(`Storage returned HTTP ${response.status} for GET`);
  }
  const out = createWriteStream(path);
  // A disk error must reject this call, not crash the process as an
  // unhandled 'error' event.
  let writeError: Error | null = null;
  out.on("error", (error) => {
    writeError = error;
  });
  const reader = response.body.getReader();
  let bytes = 0;
  try {
    while (true) {
      if (writeError) throw writeError;
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > maxBytes) {
        throw new StorageError(`object is larger than ${maxBytes} bytes`);
      }
      if (!out.write(value)) {
        await new Promise<void>((resolve) => {
          out.once("drain", resolve);
          out.once("error", () => resolve());
        });
      }
    }
  } catch (error) {
    throw error instanceof StorageError
      ? error
      : new StorageError(error instanceof Error ? error.message : "Storage unreachable");
  } finally {
    await reader.cancel().catch(() => undefined);
    await new Promise<void>((resolve) => {
      if (out.destroyed) resolve();
      else out.end(() => resolve());
    });
  }
  if (writeError) {
    throw new StorageError((writeError as Error).message);
  }
  return { bytes };
}

/**
 * Server-side copy (`CopyObject`) of one key onto another in the same bucket.
 * The bytes never pass through this process.
 *
 * This is the "server-side key rotation at claim time" the `presignPut`
 * comment names: a key this process copies to has never had a presigned PUT
 * signed for it, so nobody can overwrite it afterwards. The Baú claim uses it
 * to pin the exact bytes the image scanner judges.
 *
 * Content-Type is carried over (the default metadata directive is COPY).
 * S3 can answer a copy with HTTP 200 and an `<Error>` body when it fails late,
 * so the body is read and checked too.
 */
export async function copyObject(
  sourceKey: string,
  destinationKey: string,
): Promise<void> {
  const config = requireConfig();
  const copySource = `/${config.bucket}/${sourceKey
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`;
  const url = signRequest({
    method: "PUT",
    key: destinationKey,
    ttlSeconds: INTERNAL_URL_TTL_SECONDS,
    headers: { "x-amz-copy-source": copySource },
    config,
  }).url;

  let response: Response;
  let body: string;
  try {
    response = await fetch(url, {
      method: "PUT",
      headers: { "x-amz-copy-source": copySource },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    body = await response.text();
  } catch (error) {
    throw new StorageError(
      error instanceof Error ? error.message : "Storage unreachable",
    );
  }

  if (!response.ok || body.includes("<Error>")) {
    throw new StorageError(`Storage returned HTTP ${response.status} for COPY`);
  }
}

/** Idempotent: an object that is already gone is a success, not an error. */
export async function deleteObject(
  key: string,
  config?: StorageConfig,
): Promise<void> {
  const url = signRequest({
    method: "DELETE",
    key,
    ttlSeconds: INTERNAL_URL_TTL_SECONDS,
    config,
  }).url;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "DELETE",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new StorageError(
      error instanceof Error ? error.message : "Storage unreachable",
    );
  }

  if (!response.ok && response.status !== 404) {
    throw new StorageError(
      `Storage returned HTTP ${response.status} for DELETE`,
    );
  }
}

/** One row of a `ListObjectsV2` answer. */
export interface StorageObject {
  key: string;
  /** `<Size>` in bytes, as the bucket reports it. */
  size: number;
}

/**
 * `ListObjectsV2` under one prefix, paginated. Used by the Live HLS
 * retention sweep (`voice/hls-cleanup.ts`) to enumerate a session's own
 * segment and playlist objects before deleting them, and by the past-broadcast
 * download (`voice/hls-history.ts`) to price one before offering it. Never by
 * attachments, which always knows its key up front.
 *
 * A minimal hand-rolled XML read (`<Contents>` blocks and the continuation
 * markers) for the same reason `signRequest` is hand-rolled SigV4: this is a
 * handful of operations, not a reason to add an XML parser dependency. Keys
 * are read INSIDE a `<Contents>` block rather than by scanning for `<Key>`
 * across the whole body, because a size only means anything paired with the
 * key it belongs to.
 */
export async function listObjects(
  prefix: string,
  config: StorageConfig,
): Promise<StorageObject[]> {
  const objects: StorageObject[] = [];
  let continuationToken: string | undefined;
  for (;;) {
    const query: Record<string, string> = {
      "list-type": "2",
      prefix,
    };
    if (continuationToken) {
      query["continuation-token"] = continuationToken;
    }
    const url = signRequest({
      method: "GET",
      key: "",
      ttlSeconds: INTERNAL_URL_TTL_SECONDS,
      query,
      config,
    }).url;

    let response: Response;
    try {
      response = await fetch(url, {
        method: "GET",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new StorageError(
        error instanceof Error ? error.message : "Storage unreachable",
      );
    }
    if (!response.ok) {
      throw new StorageError(
        `Storage returned HTTP ${response.status} for ListObjectsV2`,
      );
    }
    const body = await response.text();
    for (const block of body.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const contents = block[1]!;
      const key = contents.match(/<Key>([^<]*)<\/Key>/);
      if (!key) {
        continue;
      }
      const size = Number(contents.match(/<Size>(\d+)<\/Size>/)?.[1] ?? NaN);
      objects.push({
        key: decodeXmlEntities(key[1]!),
        size: Number.isFinite(size) ? size : 0,
      });
    }
    const truncated = /<IsTruncated>true<\/IsTruncated>/.test(body);
    if (!truncated) {
      break;
    }
    const tokenMatch = body.match(
      /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/,
    );
    if (!tokenMatch) {
      // Truncated with no token to resume from is a malformed response, not
      // a reason to loop forever or silently drop the rest of the listing.
      throw new StorageError(
        "Storage returned a truncated ListObjectsV2 with no continuation token",
      );
    }
    continuationToken = decodeXmlEntities(tokenMatch[1]!);
  }
  return objects;
}

/** `listObjects` for callers that only care which objects are there. */
export async function listObjectKeys(
  prefix: string,
  config: StorageConfig,
): Promise<string[]> {
  return (await listObjects(prefix, config)).map((object) => object.key);
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}
