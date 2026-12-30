import { describe, expect, it } from "vitest";
import { cleanPictureBytes } from "./clean-picture";

type Part = string | number[] | Uint8Array;
const NOTE = "CAMERA-NOTE-1234";

function join(...parts: Part[]): Uint8Array<ArrayBuffer> {
  return new Uint8Array(
    parts.flatMap((part) =>
      typeof part === "string" ? [...part].map((c) => c.charCodeAt(0)) : [...part],
    ),
  );
}
const text = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");
const u16 = (n: number, little = false) => (little ? [n & 255, n >> 8] : [n >> 8, n & 255]);
const u32 = (n: number, little = false) => {
  const big = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  return little ? big.reverse() : big;
};

/** A camera's TIFF block: two entries and a note after them. */
function tiff(orientation: number, little = false) {
  return join(
    little ? "II" : "MM", u16(42, little), u32(8, little), u16(2, little),
    u16(0x010f, little), u16(2, little), u32(NOTE.length, little), u32(38, little),
    u16(0x0112, little), u16(3, little), u32(1, little), u16(orientation, little), [0, 0],
    u32(0, little), NOTE,
  );
}
/** Reads it back the way a viewer does, for the small block we write. */
function orientationIn(bytes: Uint8Array): number | null {
  const at = text(bytes).indexOf("MM\0*");
  return at === -1 ? null : bytes[at + 19]!;
}

function run(bytes: Uint8Array<ArrayBuffer>, type: string) {
  const result = cleanPictureBytes(bytes, type);
  return result.kind === "cleaned" ? join(...result.parts) : result.kind;
}

// -------------------------------------------------------------------- JPEG

const seg = (marker: number, ...parts: Part[]) => {
  const body = join(...parts);
  return join([0xff, marker], u16(body.length + 2), body);
};
const SOI = [0xff, 0xd8];
const EOI = [0xff, 0xd9];
const JFIF = seg(0xe0, "JFIF\0", [1, 1, 0, 0, 1, 0, 1, 0, 0]);
const ICC = seg(0xe2, "ICC_PROFILE\0", [1, 1], "colours");
const ADOBE = seg(0xee, "Adobe", [0, 100, 0, 0, 0, 0, 1]);
const TABLES = join(seg(0xdb, [0, 1, 2]), seg(0xc2, [8, 0, 1, 0, 1]));
// Progressive: two scans with a table between, a stuffed zero, a restart mark.
const SCANS = join(
  seg(0xda, [1, 2]), [9, 0xff, 0, 7, 0xff, 0xd0, 8],
  seg(0xc4, [5]), seg(0xda, [3]), [1, 2, 0xff, 0, 3],
);

describe("cleanPictureBytes, JPEG", () => {
  const camera = (orientation: number, little = false) =>
    join(
      SOI, JFIF, seg(0xe1, "Exif\0\0", tiff(orientation, little)), seg(0xe1, "http://ns.adobe.com/xap/1.0/\0", NOTE),
      ICC, seg(0xe2, "MPF\0", NOTE), seg(0xed, "Photoshop 3.0\0", NOTE), ADOBE, seg(0xfe, NOTE),
      TABLES, SCANS, EOI, SOI, seg(0xe1, "Exif\0\0", tiff(1)), EOI, "ftypmp42", NOTE,
    );

  it("leaves the notes out and keeps every byte that makes the picture", () => {
    expect(run(camera(1), "image/jpeg")).toEqual(join(SOI, JFIF, ICC, ADOBE, TABLES, SCANS, EOI));
  });

  it.each([2, 3, 4, 5, 6, 7, 8])("keeps orientation %i, in either byte order", (orientation) => {
    for (const little of [false, true]) {
      const out = run(camera(orientation, little), "image/jpeg") as Uint8Array;
      expect(orientationIn(out)).toBe(orientation);
      expect(text(out)).not.toContain(NOTE);
      expect(text(out)).toContain(text(SCANS));
      // And the block it writes reads back as one with nothing to leave out.
      expect(cleanPictureBytes(join(out), "image/jpeg").kind).toBe("same");
    }
  });

  it("hands back a file that has nothing to leave out", () => {
    expect(run(join(SOI, JFIF, TABLES, SCANS, EOI), "image/jpeg")).toBe("same");
  });

  it("drops the preview inside the JFIF header", () => {
    const preview = seg(0xe0, "JFIF\0", [1, 1, 0, 0, 1, 0, 1, 1, 1], [7, 7, 7]);
    expect(run(join(SOI, preview, TABLES, SCANS, EOI), "image/jpeg")).toEqual(
      join(SOI, JFIF, TABLES, SCANS, EOI),
    );
  });

  it("reads a picture that was cut short", () => {
    expect(run(join(SOI, seg(0xfe, NOTE), TABLES, SCANS), "image/jpeg")).toEqual(
      join(SOI, TABLES, SCANS),
    );
  });

  it("drops an EXIF block too broken to state an orientation", () => {
    for (const broken of ["??????????", "MM", join("II", [42, 0, 255, 255, 0, 0])]) {
      expect(run(join(SOI, seg(0xe1, "Exif\0\0", broken), TABLES, SCANS, EOI), "image/jpeg")).toEqual(
        join(SOI, TABLES, SCANS, EOI),
      );
    }
  });

  it("says so when the blocks do not add up", () => {
    expect(run(join(SOI, [0xff, 0xe1, 0xff, 0xff], NOTE), "image/jpeg")).toBe("unreadable");
    expect(run(join(SOI, NOTE), "image/jpeg")).toBe("unreadable");
    expect(run(join([0, 0, 0, 24], "ftypheic", NOTE), "image/jpeg")).toBe("unreadable");
  });
});

// --------------------------------------------------------------------- PNG

const chunk = (type: string, ...parts: Part[]) => {
  const body = join(...parts);
  return join(u32(body.length), type, body, [1, 2, 3, 4]);
};
const PNG = "\x89PNG\r\n\x1a\n";

describe("cleanPictureBytes, PNG", () => {
  const head = join(PNG, chunk("IHDR", [1]), chunk("iCCP", "colours"), chunk("acTL", [1]));
  const body = join(chunk("IDAT", [1, 2]), chunk("fdAT", [3]), chunk("IEND"));

  it("leaves out EXIF, XMP and the time, and keeps ordinary text", () => {
    const kept = chunk("tEXt", "Title\0Boss fight");
    const file = join(
      head, chunk("eXIf", tiff(1)), chunk("iTXt", "XML:com.adobe.xmp\0", NOTE), chunk("tIME", [1]),
      chunk("zTXt", "Raw profile type exif\0", NOTE), chunk("tEXt", "exif:Model\0", NOTE), kept, body, NOTE,
    );
    expect(run(file, "image/png")).toEqual(join(head, kept, body));
  });

  it("keeps the orientation, with a checksum that is right", () => {
    const out = run(join(head, chunk("eXIf", tiff(6, true)), body), "image/png") as Uint8Array;
    expect(orientationIn(out)).toBe(6);
    const at = text(out).indexOf("eXIf");
    // zlib.crc32 of this exact chunk.
    expect(new DataView(out.buffer).getUint32(at + 4 + 26)).toBe(0xd6674b69);
  });

  it("goes by the bytes when the name says JPEG, and passes a clean one", () => {
    expect(run(join(head, body), "image/jpeg")).toBe("same");
    expect(run(join(head, chunk("tIME", [1]), body), "image/jpeg")).toEqual(join(head, body));
  });
});

// -------------------------------------------------------------------- WebP

const riff = (...parts: Part[]) => {
  const body = join("WEBP", ...parts);
  return join("RIFF", u32(body.length, true), body);
};
const wchunk = (type: string, ...parts: Part[]) => {
  const body = join(...parts);
  return join(type, u32(body.length, true), body, body.length % 2 ? [0] : []);
};
const vp8x = (flags: number) => wchunk("VP8X", [flags, 0, 0, 0, 1, 0, 0, 1, 0, 0]);

describe("cleanPictureBytes, WebP", () => {
  const picture = join(wchunk("ICCP", "colours"), wchunk("VP8 ", [1, 2, 3]));

  it("leaves EXIF and XMP out and says so in the header", () => {
    const file = join(riff(vp8x(0x2c), picture, wchunk("EXIF", tiff(1)), wchunk("XMP ", NOTE)), NOTE);
    expect(run(file, "image/webp")).toEqual(riff(vp8x(0x20), picture));
  });

  it("keeps the orientation", () => {
    const out = run(riff(vp8x(0x2c), picture, wchunk("EXIF", "Exif\0\0", tiff(8)), wchunk("XMP ", NOTE)), "image/webp") as Uint8Array;
    expect(orientationIn(out)).toBe(8);
    expect(text(out)).not.toContain(NOTE);
    expect(text(out)).toContain(text(join(vp8x(0x28), picture)));
    expect(new DataView(out.buffer).getUint32(4, true)).toBe(out.length - 8);
  });

  it("passes a clean one, and a GIF", () => {
    expect(run(riff(picture), "image/webp")).toBe("same");
    expect(run(join("GIF89a", NOTE), "image/gif")).toBe("same");
  });
});
