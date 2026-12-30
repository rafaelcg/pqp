/**
 * What a picture in a message or a Baú post is sent without: the notes a camera or an editor writes
 * around the pixels. The pixels are never decoded or encoded again. This walks
 * the file's own blocks and leaves some out, so the picture is bit for bit the
 * one that was picked, and usually a little smaller.
 *
 * KEPT, because the picture looks different without it: the orientation (as an
 * EXIF block holding that one number, and only when the picture is turned), the
 * colour profile, the JFIF header, Adobe's colour marker, animation.
 *
 * LEFT OUT: the rest of EXIF, XMP, IPTC, comments, maker notes, previews, and
 * whatever follows the end of the picture (a motion photo's clip, a second
 * image). That last one is also where a phone keeps an HDR gain map, so an HDR
 * photo arrives as its ordinary version. A PNG keeps its text notes that are
 * not one of these: people do share pictures for them.
 *
 * GO BY THE BYTES, NOT THE NAME. A PNG called `photo.jpg` is common and works
 * everywhere, so the declared type is not what decides how a file is read.
 *
 * GIF and AVIF pass as they are: no camera writes the first and practically
 * none the second.
 */

export type CleanedPicture =
  /** Nothing to leave out, or not a kind this reads. Send the file as it is. */
  | { kind: "same" }
  /** The file again, in pieces, ready for `new Blob(parts)`. */
  | { kind: "cleaned"; parts: Uint8Array<ArrayBuffer>[] }
  /** The blocks do not add up, so nothing can be said about what is in it. */
  | { kind: "unreadable" };

type Bytes = Uint8Array<ArrayBuffer>;

const SAME: CleanedPicture = { kind: "same" };
const UNREADABLE: CleanedPicture = { kind: "unreadable" };

export function cleanPictureBytes(bytes: Bytes, declaredType: string): CleanedPicture {
  try {
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      return cleanJpeg(bytes);
    }
    if (hasText(bytes, 0, "\x89PNG\r\n\x1a\n")) {
      return cleanPng(bytes);
    }
    if (hasText(bytes, 0, "RIFF") && hasText(bytes, 8, "WEBP")) {
      return cleanWebp(bytes);
    }
  } catch {
    // A length that runs past the end throws out of `DataView`.
    return UNREADABLE;
  }
  // Says it is one of the three and is not (a HEIC called `.jpg`).
  return /^image\/(jpeg|png|webp)$/.test(declaredType) ? UNREADABLE : SAME;
}

function hasText(bytes: Bytes, at: number, text: string): boolean {
  if (at + text.length > bytes.length) {
    return false;
  }
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[at + i] !== text.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

function viewOf(bytes: Bytes): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

// ------------------------------------------------------------- orientation

const EXIF_HEADER = "Exif\0\0";

/**
 * The orientation (1 to 8) a TIFF block states. A block too broken to read has
 * none: no viewer turns the picture by it either.
 */
function orientationOf(tiff: Bytes): number {
  try {
    return readOrientation(tiff);
  } catch {
    return 1;
  }
}

function readOrientation(tiff: Bytes): number {
  const view = viewOf(tiff);
  const order = view.getUint16(0);
  if (order !== 0x4949 && order !== 0x4d4d) {
    return 1;
  }
  const little = order === 0x4949;
  const directory = view.getUint32(4, little);
  const count = view.getUint16(directory, little);
  for (let i = 0; i < count; i += 1) {
    const entry = directory + 2 + i * 12;
    if (view.getUint16(entry, little) === 0x0112) {
      const value =
        view.getUint16(entry + 2, little) === 4
          ? view.getUint32(entry + 8, little)
          : view.getUint16(entry + 8, little);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/** A TIFF block that says the orientation and nothing else. 26 bytes. */
function orientationTiff(orientation: number): Bytes {
  const tiff = new Uint8Array(26);
  const view = viewOf(tiff);
  view.setUint16(0, 0x4d4d);
  view.setUint16(2, 42);
  view.setUint32(4, 8);
  view.setUint16(8, 1);
  view.setUint16(10, 0x0112);
  view.setUint16(12, 3);
  view.setUint32(14, 1);
  view.setUint16(18, orientation);
  return tiff;
}

function withoutExifHeader(block: Bytes): Bytes {
  return hasText(block, 0, EXIF_HEADER) ? block.subarray(EXIF_HEADER.length) : block;
}

/** Collects what stays, and knows whether that is still the whole file. */
class Pieces {
  readonly parts: Bytes[] = [];
  private changed = false;
  constructor(private readonly source: Bytes) {}
  keep(start: number, end: number) {
    if (end > start) {
      this.parts.push(this.source.subarray(start, end));
    }
  }
  replace(old: Bytes, next: Bytes) {
    this.parts.push(next);
    this.changed ||= next.length !== old.length || next.some((byte, i) => byte !== old[i]);
  }
  drop() {
    this.changed = true;
  }
  result(): CleanedPicture {
    return this.changed ? { kind: "cleaned", parts: this.parts } : SAME;
  }
}

// -------------------------------------------------------------------- JPEG

function cleanJpeg(bytes: Bytes): CleanedPicture {
  const view = viewOf(bytes);
  const out = new Pieces(bytes);
  out.keep(0, 2);
  let at = 2;
  let sawPicture = false;
  let sawExif = false;

  while (at < bytes.length) {
    if (bytes[at] !== 0xff) {
      return UNREADABLE;
    }
    const start = at;
    // Any number of 0xFF may pad a marker.
    while (bytes[at] === 0xff) {
      at += 1;
    }
    if (at >= bytes.length) {
      break;
    }
    const marker = bytes[at]!;
    at += 1;

    if (marker === 0xd9) {
      out.keep(start, at);
      if (at < bytes.length) {
        out.drop();
      }
      return sawPicture ? out.result() : UNREADABLE;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.keep(start, at);
      continue;
    }
    if (marker === 0x00 || marker === 0xd8) {
      return UNREADABLE;
    }

    const length = view.getUint16(at);
    const end = at + length;
    if (length < 2 || end > bytes.length) {
      return UNREADABLE;
    }
    const block = bytes.subarray(at + 2, end);
    at = end;

    if (marker === 0xda) {
      sawPicture = true;
      at = endOfScan(bytes, end);
      out.keep(start, at);
    } else if (marker === 0xe1 && hasText(block, 0, EXIF_HEADER)) {
      // A reader goes by the first one, so a second must not be able to turn it.
      const orientation = sawExif ? 1 : orientationOf(block.subarray(EXIF_HEADER.length));
      sawExif = true;
      if (orientation === 1) {
        out.drop();
      } else {
        out.replace(bytes.subarray(start, end), jpegExif(orientation));
      }
    } else if (marker === 0xe0 && hasText(block, 0, "JFIF\0") && block.length >= 14) {
      if (block.length > 14) {
        // The header can carry a preview of its own.
        const header = new Uint8Array([0xff, 0xe0, 0, 16, ...block.subarray(0, 14)]);
        header[16] = 0;
        header[17] = 0;
        out.replace(bytes.subarray(start, end), header);
      } else {
        out.keep(start, end);
      }
    } else if (
      (marker === 0xe2 && hasText(block, 0, "ICC_PROFILE\0")) ||
      (marker === 0xee && hasText(block, 0, "Adobe"))
    ) {
      out.keep(start, end);
    } else if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      out.drop();
    } else {
      out.keep(start, end);
    }
  }
  // Cut short, which browsers still draw. Everything up to here was read.
  return sawPicture ? out.result() : UNREADABLE;
}

/** Where the compressed pixels stop: the first 0xFF that is a real marker. */
function endOfScan(bytes: Bytes, from: number): number {
  let at = bytes.indexOf(0xff, from);
  while (at !== -1 && at + 1 < bytes.length) {
    const next = bytes[at + 1]!;
    if (next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) {
      return at;
    }
    at = bytes.indexOf(0xff, next === 0xff ? at + 1 : at + 2);
  }
  return bytes.length;
}

function jpegExif(orientation: number): Bytes {
  const tiff = orientationTiff(orientation);
  const segment = new Uint8Array(4 + EXIF_HEADER.length + tiff.length);
  segment.set([0xff, 0xe1, 0, segment.length - 2, 0x45, 0x78, 0x69, 0x66, 0, 0]);
  segment.set(tiff, 10);
  return segment;
}

// --------------------------------------------------------------------- PNG

/** Text notes that are one of the left-out blocks under another name. */
const PNG_NOTES = /^(XML:com\.adobe\.xmp|Raw profile type |exif:)/;

function cleanPng(bytes: Bytes): CleanedPicture {
  const view = viewOf(bytes);
  const out = new Pieces(bytes);
  out.keep(0, 8);
  let at = 8;
  let sawPicture = false;

  while (at < bytes.length) {
    if (at + 12 > bytes.length) {
      break;
    }
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (!/^[A-Za-z]{4}$/.test(type)) {
      return UNREADABLE;
    }
    const start = at;
    const end = at + 12 + length;
    if (end > bytes.length) {
      if (type === "IDAT") {
        sawPicture = true;
      }
      break;
    }
    const block = bytes.subarray(at + 8, at + 8 + length);
    at = end;

    if (type === "eXIf") {
      const orientation = orientationOf(withoutExifHeader(block));
      if (orientation === 1) {
        out.drop();
      } else {
        out.replace(bytes.subarray(start, end), pngChunk("eXIf", orientationTiff(orientation)));
      }
    } else if (type === "tIME" || (/^(tEXt|zTXt|iTXt)$/.test(type) && isPngNote(block))) {
      out.drop();
    } else {
      sawPicture ||= type === "IDAT";
      out.keep(start, end);
    }
    if (type === "IEND") {
      if (at < bytes.length) {
        out.drop();
      }
      return sawPicture ? out.result() : UNREADABLE;
    }
  }
  if (!sawPicture) {
    return UNREADABLE;
  }
  // Cut short: keep the unfinished pixels, which still draw. An unfinished
  // block of any other kind is not worth sending.
  if (at < bytes.length) {
    if (hasText(bytes, at + 4, "IDAT")) {
      out.keep(at, bytes.length);
    } else {
      out.drop();
    }
  }
  return out.result();
}

function isPngNote(block: Bytes): boolean {
  return PNG_NOTES.test(String.fromCharCode(...block.subarray(0, 40)));
}

function pngChunk(type: string, data: Bytes): Bytes {
  const chunk = new Uint8Array(12 + data.length);
  const view = viewOf(chunk);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  return chunk;
}

function crc32(bytes: Bytes): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// -------------------------------------------------------------------- WebP

const WEBP_HAS_EXIF = 0x08;
const WEBP_HAS_XMP = 0x04;

function cleanWebp(bytes: Bytes): CleanedPicture {
  const view = viewOf(bytes);
  const riffEnd = Math.min(8 + view.getUint32(4, true), bytes.length);
  const parts: Bytes[] = [];
  let flags: Bytes | null = null;
  let orientation = 1;
  let sawExif = false;
  let changed = riffEnd < bytes.length;
  let sawPicture = false;
  let at = 12;

  while (at + 8 <= riffEnd) {
    const type = String.fromCharCode(...bytes.subarray(at, at + 4));
    const length = view.getUint32(at + 4, true);
    const end = at + 8 + length + (length % 2);
    if (at + 8 + length > riffEnd) {
      return UNREADABLE;
    }
    if (type === "EXIF") {
      if (!sawExif) {
        orientation = orientationOf(withoutExifHeader(bytes.subarray(at + 8, at + 8 + length)));
      }
      sawExif = true;
      changed = true;
    } else if (type === "XMP ") {
      changed = true;
    } else {
      const chunk = bytes.slice(at, Math.min(end, riffEnd));
      if (type === "VP8X" && !flags) {
        flags = chunk;
      }
      sawPicture ||= type === "VP8 " || type === "VP8L" || type === "ANMF";
      parts.push(chunk);
    }
    at = end;
  }
  if (!sawPicture) {
    return UNREADABLE;
  }
  if (!changed) {
    return SAME;
  }
  // Without the extended header a reader looks for neither, so there was no
  // orientation in force to keep.
  if (flags && flags.length > 8) {
    const turned = orientation !== 1 && (flags[8]! & WEBP_HAS_EXIF) !== 0;
    flags[8]! &= ~(WEBP_HAS_EXIF | WEBP_HAS_XMP);
    if (turned) {
      flags[8]! |= WEBP_HAS_EXIF;
      const tiff = orientationTiff(orientation);
      const chunk = new Uint8Array(8 + tiff.length);
      chunk.set([0x45, 0x58, 0x49, 0x46, tiff.length]);
      chunk.set(tiff, 8);
      parts.push(chunk);
    }
  }
  const header = bytes.slice(0, 12);
  viewOf(header).setUint32(4, 4 + parts.reduce((sum, part) => sum + part.length, 0), true);
  return { kind: "cleaned", parts: [header, ...parts] };
}

/**
 * The picture as it goes up. One whose blocks cannot be read is drawn again, and
 * null is one the browser cannot draw either, which nobody could see.
 */
export async function pictureToSend(
  file: Blob,
  contentType: string,
): Promise<{ file: Blob; contentType: string } | null> {
  const cleaned = cleanPictureBytes(new Uint8Array(await file.arrayBuffer()), contentType);
  if (cleaned.kind === "same") {
    return { file, contentType };
  }
  if (cleaned.kind === "cleaned") {
    return { file: new Blob(cleaned.parts, { type: contentType }), contentType };
  }
  const redrawn = await redrawPicture(file, contentType);
  // A browser that cannot write the type asked for answers with a PNG.
  return redrawn && { file: redrawn, contentType: redrawn.type };
}

// ------------------------------------------------------------ the last resort

/**
 * The picture drawn again at its own size, for a file whose blocks could not be
 * read but which the browser can still show. Null when it cannot.
 */
async function redrawPicture(file: Blob, type: string): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) {
      return null;
    }
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return await new Promise((resolve) => canvas.toBlob(resolve, type, 0.92));
  } catch {
    return null;
  }
}
