import { AVATAR_IMAGE_SIZE } from "@pqp/shared";
import { regionToRect, type CropRegion } from "@/lib/image-crop";
import { getApiBaseUrl } from "@/lib/utils";

/**
 * Turning a stored `avatarUrl` into something an `<img>` may be pointed at.
 *
 * Three shapes arrive here and only three:
 *
 *  - `/api/avatars/…` — an avatar uploaded to this deployment. Root-relative,
 *    because the server does not know its own public origin (see `avatarPath`
 *    in `@pqp/shared`), so the API base is prefixed here. The SPA and the API
 *    are routinely two different origins — Cloudflare Pages and Railway — and a
 *    bare relative path would resolve against the wrong one in production. This
 *    is the same treatment `EmbedCard` gives `/api/embeds/…`.
 *  - an `https://` URL — a Clerk picture, a preset, or one somebody typed.
 *  - anything else, which is refused.
 *
 * HTTPS ONLY for the absolute case, matching the channel-image hardening
 * (`isChannelImageUrl` accepts `http://` for historical reasons; nothing needs
 * that here, and a mixed-content image is a blocked request on every hosted
 * deployment anyway). `javascript:` and `data:` are refused by the same rule —
 * the value is a string an account holder typed, and this is the only place it
 * becomes an `src`.
 */
export function resolveUploadedImageUrl(
  value: string | null | undefined,
): string | null {
  if (!value) {
    return null;
  }
  if (value.startsWith("/")) {
    // Not just `/api/avatars/`: `updateProfileSchema` has always accepted any
    // root-relative path, and one that 404s is handled the same way a dead
    // remote URL is — the monogram takes over on error.
    return `${getApiBaseUrl()}${value}`;
  }
  return value.startsWith("https://") ? value : null;
}

/**
 * The same rule, under the name every existing call site uses.
 *
 * Kept as an alias rather than as a second implementation because a server's
 * icon and banner arrive in exactly the same three shapes for exactly the same
 * reasons, and the day the https-only rule needs revisiting there must be one
 * place to revisit it.
 */
export const resolveAvatarUrl = resolveUploadedImageUrl;

/** Tailwind's spacing step, in CSS pixels: `h-8` is 32. */
const SPACING_STEP_PX = 4;

/**
 * How big an avatar with these classes is drawn, in CSS pixels, or null when
 * the classes do not say (`h-full`, a CSS variable, a percentage, no size).
 *
 * The largest size named wins, so `h-8 sm:h-20` is 80.
 */
export function drawnAvatarPx(className: string): number | null {
  let largest: number | null = null;
  for (const token of className.split(/\s+/)) {
    const size = /(?:^|:)!?(?:h|w|size)-(\S+)$/.exec(token)?.[1];
    if (!size) {
      continue;
    }
    const px = /^\[(\d+(?:\.\d+)?)(px|rem)\]$/.exec(size);
    const pixels = px
      ? Number(px[1]) * (px[2] === "rem" ? 16 : 1)
      : /^\d+(?:\.\d+)?$/.test(size)
        ? Number(size) * SPACING_STEP_PX
        : null;
    if (pixels === null) {
      return null;
    }
    largest = Math.max(largest ?? 0, pixels);
  }
  return largest;
}

/**
 * The picture to ask for, given how big it will be drawn.
 *
 * A picture that came with the sign-in (Google, Discord, X) lives on Clerk's
 * image host, which sends the original, often 1000 pixels wide, unless the
 * address says a size, and the browser decodes all of it for a 32 pixel
 * circle. https://clerk.com/docs/guides/development/image-optimization
 *
 * Two sizes and no more, so that the message row, the member list and the
 * call share one download. Each is at least three times the drawn size, for a
 * phone's screen. An unknown size keeps the original: the failure to
 * avoid is a blurred face, not a big file. Any other host is left alone,
 * because only Clerk's is known to understand the question.
 */
export function avatarAtDrawnSize(url: string, drawn: number | null): string {
  if (!url.startsWith("https://img.clerk.com/") || url.includes("?")) {
    return url;
  }
  const size = drawn === null || drawn > 80 ? null : drawn > 40 ? 256 : 128;
  return size === null ? url : `${url}?width=${size}&height=${size}&fit=crop`;
}

/**
 * Where to cut a rectangle to get the biggest centred square out of it.
 *
 * Split out from the canvas work so it is testable without a DOM: the whole
 * failure mode of a crop is arithmetic — an off-by-one that shaves a pixel is
 * invisible, and a transposed width and height silently crops a portrait photo
 * to somebody's forehead.
 */
export function centerCropRect(
  width: number,
  height: number,
): { x: number; y: number; size: number } {
  const size = Math.min(width, height);
  return {
    x: Math.round((width - size) / 2),
    y: Math.round((height - size) / 2),
    size,
  };
}

/**
 * The same cut, generalised to any target shape — the biggest centred rectangle
 * of ratio `aspect` (width ÷ height) that fits inside the source.
 *
 * Written when server banners arrived rather than folded into `centerCropRect`,
 * which stays as the square case every avatar path already calls. Split out
 * from the canvas work for exactly the reason that one was: the whole failure
 * mode of a crop is arithmetic. A banner cut wrong is not a subtle defect —
 * pick the wrong branch and a portrait photo becomes a 2.85:1 strip of
 * somebody's forehead, which looks deliberate enough that nobody files a bug.
 *
 * Both branches round *after* dividing, so a one-pixel source that cannot be
 * halved evenly loses its pixel from the far edge rather than from both.
 */
export function centerCropRectForAspect(
  width: number,
  height: number,
  aspect: number,
): { x: number; y: number; width: number; height: number } {
  // Source is wider than the target shape: keep the full height, cut the sides.
  if (width / height > aspect) {
    const cropWidth = Math.round(height * aspect);
    return {
      x: Math.round((width - cropWidth) / 2),
      y: 0,
      width: cropWidth,
      height,
    };
  }
  // Source is taller: keep the full width, cut top and bottom.
  const cropHeight = Math.round(width / aspect);
  return {
    x: 0,
    y: Math.round((height - cropHeight) / 2),
    width,
    height: cropHeight,
  };
}

/**
 * A chosen rectangle as the square `cropImageToSquare` draws from. Rounding
 * can leave a chosen square a pixel off true; the shorter side wins, so the
 * face is never stretched by that pixel.
 */
function squareOf(rect: { x: number; y: number; width: number; height: number }): {
  x: number;
  y: number;
  size: number;
} {
  return { x: rect.x, y: rect.y, size: Math.min(rect.width, rect.height) };
}

/** JPEG quality for the upload. High enough that a 512px face holds up. */
const AVATAR_JPEG_QUALITY = 0.85;

/**
 * What a crop draws from: a file to decode, or a picture the crop step already
 * decoded (`ImageCropDialog` hands its bitmap on, so a phone photo is never
 * decoded twice). A bitmap passed in is the crop's to close.
 */
export type CropSource = Blob | ImageBitmap;

function decodeForCrop(source: CropSource): Promise<ImageBitmap> {
  if (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap) {
    return Promise.resolve(source);
  }
  return createImageBitmap(source, { imageOrientation: "from-image" });
}

/**
 * A picked file, centre-cropped to a square and scaled to 512, as a JPEG.
 *
 * Done in the browser rather than on the server, and deliberately: the API
 * never decodes an uploaded image — decoding attacker-controlled bytes in the
 * process that holds the database connection is the thing the whole
 * presigned-upload design exists to avoid. So the client is what turns a 12 MB
 * phone photo into 40 KB, and the server's byte cap is what stops a client that
 * does not.
 *
 * Always JPEG, whatever went in. A HEIC from an iPhone cannot be displayed by a
 * browser and a PNG of a photograph is many times the size for no gain; the one
 * thing lost is transparency, which an avatar drawn inside a circle does not
 * have.
 *
 * `createImageBitmap` rather than an `Image` element because it decodes off the
 * main thread and — the part that matters — it honours EXIF orientation with
 * `imageOrientation: "from-image"`, without which every photo taken in portrait
 * on an iPhone uploads rotated ninety degrees.
 *
 * `region` is what the person chose in the crop step (`ImageCropDialog`), as
 * fractions of the oriented picture. Without one the centre crop above is
 * used, which is also what the crop step starts from. `source` may be the
 * crop step's own bitmap, decoded the same way (`CropSource`).
 */
export async function cropImageToSquare(
  source: CropSource,
  size: number = AVATAR_IMAGE_SIZE,
  region: CropRegion | null = null,
): Promise<Blob> {
  const bitmap = await decodeForCrop(source);
  try {
    const crop = region
      ? squareOf(regionToRect(region, bitmap.width, bitmap.height))
      : centerCropRect(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Could not prepare the image");
    }
    context.drawImage(
      bitmap,
      crop.x,
      crop.y,
      crop.size,
      crop.size,
      0,
      0,
      size,
      size,
    );
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, "image/jpeg", AVATAR_JPEG_QUALITY);
    });
    if (!blob) {
      throw new Error("Could not prepare the image");
    }
    return blob;
  } finally {
    // A bitmap holds decoded pixels — a 48 MP photo is ~190 MB of them — and
    // nothing else releases it until GC gets round to it.
    bitmap.close();
  }
}

/**
 * A picked file, centre-cropped to `width`×`height` and encoded as a JPEG.
 *
 * The rectangle counterpart of `cropImageToSquare`, and everything that
 * function's comment says applies here unchanged: done in the browser because
 * the API never decodes an uploaded image, always JPEG whatever went in, and
 * `createImageBitmap` rather than an `Image` element so EXIF orientation is
 * honoured and a phone photo does not upload rotated ninety degrees.
 *
 * The one addition is `imageSmoothingQuality`. A banner is the only image in
 * the app that is *downscaled by a large factor and then drawn wide* — a 4000px
 * phone photo into 1024px — and the default box filter leaves visible aliasing
 * on any hard edge at that ratio, which an avatar at 40px never shows.
 *
 * `region` and `source` are the crop step's, exactly as for
 * `cropImageToSquare`.
 */
export async function cropImageToRect(
  source: CropSource,
  width: number,
  height: number,
  region: CropRegion | null = null,
  /**
   * What a transparent pixel becomes. A JPEG has no alpha, and the canvas
   * default is black, so a PNG logo with a clear background came out as a logo
   * on black. Left out, nothing changes (the avatar and the banner).
   */
  background: string | null = null,
): Promise<Blob> {
  const bitmap = await decodeForCrop(source);
  try {
    const crop = region
      ? regionToRect(region, bitmap.width, bitmap.height)
      : centerCropRectForAspect(bitmap.width, bitmap.height, width / height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Could not prepare the image");
    }
    context.imageSmoothingQuality = "high";
    if (background) {
      context.fillStyle = background;
      context.fillRect(0, 0, width, height);
    }
    context.drawImage(
      bitmap,
      crop.x,
      crop.y,
      crop.width,
      crop.height,
      0,
      0,
      width,
      height,
    );
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, "image/jpeg", AVATAR_JPEG_QUALITY);
    });
    if (!blob) {
      throw new Error("Could not prepare the image");
    }
    return blob;
  } finally {
    bitmap.close();
  }
}
