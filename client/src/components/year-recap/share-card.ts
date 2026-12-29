import { PQP_WORDMARK_PATH, PQP_WORDMARK_SIZE } from "@/components/ui/pqp-mark";

/**
 * The card people post: one 1080 by 1920 PNG, drawn in this browser. Nothing
 * is uploaded, so nobody has a copy of it until its owner shares one.
 *
 * Only what is passed in is drawn, and a friend's name is never passed in.
 */

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1920;

export interface ShareCard {
  /** "Retrospectiva 2026" */
  title: string;
  /** "O ano de Duda no pqp" */
  eyebrow: string;
  genre: string;
  /** Up to three. `note` says since when, when they do not all agree. */
  stats: { value: string; label: string; note: string | null }[];
  /** What is said about the year in the numbers' place, when there are none. */
  tagline: string | null;
  /** Since when: every number, when one date is true for all, or the person. */
  note: string | null;
  /** "pqp.gg/@duda" */
  address: string;
}

const EDGE = 80;
const INNER = CARD_WIDTH - EDGE * 2;
const DISPLAY = '"Parkinsans", "Onest", sans-serif';
const TEXT = '"Onest", system-ui, sans-serif';
const HANDLE = '"Bricolage Grotesque", "Parkinsans", sans-serif';

/*
 * Instagram lays its own bars over a story: about 250 pixels at the top, and
 * at the bottom an amount that depends on the phone. Nothing that has to be
 * read starts above HEAD, and what the bottom bar can cover is stripes.
 */
const HEAD = 250;
const ART_TOP = 322;
const ART_HEIGHT = 700;
/** The drawing is 270 wide. The rest of the card's width is its own ground, half on each side. */
const ART_VIEW = (224 * CARD_WIDTH) / ART_HEIGHT;
const STRIPE = 14;
const LAST_STRIPE = 32;
/** A font that has not arrived by then is drawn with its fallback. */
const FONT_MS = 2500;

/** The biggest whole size, from `size` down to `min`, at which the text is no wider than `width`. */
export function fitSize(
  widthAt: (px: number) => number,
  size: number,
  min: number,
  width: number,
): number {
  // A guess, then a look: a face drawn wider at small sizes does not shrink evenly.
  let px = Math.min(size, Math.floor((size * width) / Math.max(1, widthAt(size))));
  while (px > min && widthAt(px) > width) {
    px -= 1;
  }
  return Math.max(min, px);
}

const GAP_MIN = 44;
const GAP_MAX = 140;

/**
 * Where each number starts. Every column is as wide as what is in it and the
 * gaps are equal, so nothing is cut and nothing runs into its neighbour. When
 * they do not fit, the whole row gets smaller together.
 */
export function placeColumns(
  widthsAt: (scale: number) => number[],
  total: number,
): { scale: number; at: number[] } {
  let scale = 1;
  let widths = widthsAt(scale);
  const gaps = Math.max(1, widths.length - 1);
  const sum = () => widths.reduce((a, b) => a + b, 0);
  while (scale > 0.5 && sum() + GAP_MIN * (widths.length - 1) > total) {
    scale = Math.round((scale - 0.05) * 100) / 100;
    widths = widthsAt(scale);
  }
  const gap = Math.max(GAP_MIN, Math.min(GAP_MAX, (total - sum()) / gaps));
  let x = 0;
  const at = widths.map((width) => {
    const start = x;
    x += width + gap;
    return start;
  });
  return { scale, at };
}

const within = <T,>(work: Promise<T>, ms: number) =>
  Promise.race([work, new Promise<null>((resolve) => window.setTimeout(() => resolve(null), ms))]);

interface Line {
  weight: number;
  family: string;
  size: number;
  /** As small as it may get to fit `width`. Cut with an ellipsis after that. */
  min?: number;
  width?: number;
  /** Letter spacing, in em. */
  tracking?: number;
  align?: CanvasTextAlign;
}

/** A drawing on the page as a picture: its colours are tokens, which a picture cannot look up. */
async function pictureOf(art: SVGSVGElement): Promise<HTMLImageElement> {
  const style = getComputedStyle(art);
  const copy = art.cloneNode(true) as SVGSVGElement;
  copy.setAttribute("viewBox", `${(270 - ART_VIEW) / 2} 0 ${ART_VIEW} 224`);
  // Firefox draws nothing from a picture with no size of its own.
  copy.setAttribute("width", String(CARD_WIDTH));
  copy.setAttribute("height", String(ART_HEIGHT));
  const markup = new XMLSerializer()
    .serializeToString(copy)
    .replace(/var\((--[\w-]+)\)/g, (_, token: string) => style.getPropertyValue(token).trim());
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  await image.decode();
  return image;
}

/**
 * `art` is the genre's drawing, already on the page, inside something that
 * has the Retrospectiva's colours. `hues` are the five stripes, as tokens.
 */
export async function drawShareCard(
  card: ShareCard,
  art: SVGSVGElement,
  hues: readonly string[],
): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("no 2d context");
  }
  const style = getComputedStyle(art);
  const colour = (token: string) =>
    style.getPropertyValue(token.replace(/^var\(|\)$/g, "")).trim();
  const ink = colour("--yr-ink");
  const paper = colour("--yr-paper");

  // A canvas does not wait for a font: ask for the letters it is about to
  // draw. A face that does not arrive leaves the fallback, never no card.
  const everything = [
    card.title,
    card.eyebrow,
    card.genre,
    card.tagline,
    card.address,
    card.note,
    ...card.stats.flatMap((stat) => [stat.value, stat.label, stat.note]),
  ].join(" ");
  const [picture] = await Promise.all([
    pictureOf(art),
    ...[`800 100px ${DISPLAY}`, `500 40px ${TEXT}`, `700 50px ${HANDLE}`].map((font) =>
      within(document.fonts.load(font, everything), FONT_MS).catch(() => null),
    ),
  ]);

  const set = ({ weight, family, tracking = 0 }: Line, px: number) => {
    context.font = `${weight} ${px}px ${family}`;
    // Not in every Safari yet. Without it the letters are a hair looser.
    if ("letterSpacing" in context) {
      context.letterSpacing = `${tracking * px}px`;
      context.wordSpacing = family === DISPLAY ? `${0.08 * px}px` : "0px";
    }
  };
  const widthOf = (text: string, line: Line, px = line.size) => {
    set(line, px);
    return context.measureText(text).width;
  };
  const write = (text: string, x: number, baseline: number, style: Line) => {
    const { size, min = size, width = INNER, align = "left" } = style;
    set(style, fitSize((px) => widthOf(text, style, px), size, min, width));
    let line = text;
    const letters = Array.from(text);
    while (letters.length > 1 && context.measureText(line).width > width) {
      letters.pop();
      line = `${letters.join("").trimEnd()}…`;
    }
    context.textAlign = align;
    context.fillText(line, x, baseline);
  };

  context.fillStyle = ink;
  context.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  context.drawImage(picture, 0, ART_TOP, CARD_WIDTH, ART_HEIGHT);

  context.fillStyle = paper;
  const mark = 64 / PQP_WORDMARK_SIZE.height;
  context.save();
  context.translate(EDGE, HEAD);
  context.scale(mark, mark);
  context.fill(new Path2D(PQP_WORDMARK_PATH), "evenodd");
  context.restore();
  write(card.title, CARD_WIDTH - EDGE, HEAD + 37, {
    weight: 700,
    family: DISPLAY,
    size: 44,
    align: "right",
    width: 640,
    min: 30,
  });

  const stripes = (top: number, height: number) => {
    hues.forEach((hue, at) => {
      context.fillStyle = colour(hue);
      context.fillRect(0, top + at * height, CARD_WIDTH, height);
    });
    return top + hues.length * height;
  };
  const y = stripes(ART_TOP + ART_HEIGHT, STRIPE);
  context.fillStyle = paper;
  context.fillRect(0, y, CARD_WIDTH, CARD_HEIGHT - y);
  stripes(CARD_HEIGHT - hues.length * LAST_STRIPE, LAST_STRIPE);

  context.fillStyle = ink;
  write(card.eyebrow, EDGE, y + 78, { weight: 500, family: TEXT, size: 44, min: 34 });
  write(card.genre, EDGE - 6, y + 246, {
    weight: 800,
    family: DISPLAY,
    size: 168,
    min: 90,
    tracking: -0.03,
  });

  context.fillRect(EDGE, y + 304, INNER, 6);
  if (card.tagline !== null) {
    write(card.tagline, EDGE, y + 392, { weight: 700, family: DISPLAY, size: 56, min: 34 });
    write(card.note ?? "", EDGE, y + 454, { weight: 500, family: TEXT, size: 40, min: 30 });
  }
  if (card.stats.length > 0) {
    const lines = (scale: number) => {
      const text = (size: number, min: number): Line => ({
        weight: 500,
        family: TEXT,
        size: Math.max(min, Math.round(size * scale)),
      });
      const value: Line = {
        weight: 800,
        family: DISPLAY,
        size: Math.round(92 * scale),
        tracking: -0.02,
      };
      return { value, label: text(36, 30), note: text(30, 26) };
    };
    const { scale, at } = placeColumns((tried) => {
      const { value, label, note } = lines(tried);
      return card.stats.map((stat) =>
        Math.max(widthOf(stat.value, value), widthOf(stat.label, label), widthOf(stat.note ?? "", note)),
      );
    }, INNER);
    const { value, label, note } = lines(scale);
    card.stats.forEach((stat, index) => {
      const x = EDGE + at[index]!;
      write(stat.value, x - 2, y + 404, value);
      write(stat.label, x, y + 452, label);
      write(stat.note ?? "", x, y + 494, note);
    });
    // Under the numbers it is about, not beside the name.
    write(card.note ?? "", EDGE, y + 508, { weight: 500, family: TEXT, size: 32 });
  }
  write(card.address, EDGE, y + 592, {
    weight: 700,
    family: HANDLE,
    size: 52,
    min: 34,
  });

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("toBlob failed"))), "image/png");
  });
}
