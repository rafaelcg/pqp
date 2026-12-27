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
  /** Since when, when one date is true for every number. */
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
 * Instagram lays its own bar over the top of a story, so nothing that has to
 * be read starts above HEAD.
 */
const HEAD = 176;
const ART_TOP = 240;
const ART_HEIGHT = (CARD_WIDTH * 224) / 270;
const STRIPE = 14;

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
    card.address,
    card.note,
    ...card.stats.flatMap((stat) => [stat.value, stat.label, stat.note]),
  ].join(" ");
  const [picture] = await Promise.all([
    pictureOf(art),
    ...[`800 100px ${DISPLAY}`, `500 40px ${TEXT}`, `700 50px ${HANDLE}`].map((font) =>
      document.fonts.load(font, everything).catch(() => []),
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
  /** The size at which `text` fits. */
  const fitted = (text: string, style: Line): number => {
    const { size, min = size, width = INNER } = style;
    const wide = (px: number) => {
      set(style, px);
      return context.measureText(text).width;
    };
    // A guess, then a look: a face drawn wider at small sizes does not shrink evenly.
    let px = Math.min(size, Math.floor((size * width) / Math.max(1, wide(size))));
    while (px > min && wide(px) > width) {
      px -= 1;
    }
    return Math.max(min, px);
  };
  const write = (text: string, x: number, baseline: number, style: Line) => {
    const { width = INNER, align = "left" } = style;
    set(style, fitted(text, style));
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
  const mark = 72 / PQP_WORDMARK_SIZE.height;
  context.save();
  context.translate(EDGE, HEAD);
  context.scale(mark, mark);
  context.fill(new Path2D(PQP_WORDMARK_PATH), "evenodd");
  context.restore();
  write(card.title, CARD_WIDTH - EDGE, HEAD + 40, {
    weight: 700,
    family: DISPLAY,
    size: 44,
    align: "right",
    width: 640,
    min: 30,
  });

  let y = ART_TOP + ART_HEIGHT;
  hues.forEach((hue) => {
    context.fillStyle = colour(hue);
    context.fillRect(0, y, CARD_WIDTH, STRIPE);
    y += STRIPE;
  });
  context.fillStyle = paper;
  context.fillRect(0, y, CARD_WIDTH, CARD_HEIGHT - y);

  context.fillStyle = ink;
  write(card.eyebrow, EDGE, y + 88, { weight: 500, family: TEXT, size: 44, min: 34 });
  write(card.genre, EDGE - 6, y + 270, {
    weight: 800,
    family: DISPLAY,
    size: 176,
    min: 90,
    tracking: -0.03,
  });

  if (card.stats.length > 0) {
    context.fillRect(EDGE, y + 336, INNER, 6);
    const gap = 36;
    const column = (INNER - gap * 2) / 3;
    const row = (lines: string[], baseline: number, style: Line) => {
      // One size for the row: the size the longest of them needs.
      const each = { ...style, width: column };
      const size = Math.min(...lines.map((text) => fitted(text, each)));
      lines.forEach((text, at) =>
        write(text, EDGE + at * (column + gap), baseline, { ...each, size, min: size }),
      );
    };
    const { stats } = card;
    row(stats.map((stat) => stat.value), y + 442, {
      weight: 800,
      family: DISPLAY,
      size: 96,
      min: 50,
      tracking: -0.02,
    });
    row(stats.map((stat) => stat.label), y + 494, { weight: 500, family: TEXT, size: 36, min: 28 });
    row(stats.map((stat) => stat.note ?? ""), y + 534, { weight: 500, family: TEXT, size: 28, min: 22 });
  }
  const foot = CARD_HEIGHT - 82;
  let taken = 0;
  if (card.note) {
    const note: Line = { weight: 500, family: TEXT, size: 32, align: "right" };
    write(card.note, CARD_WIDTH - EDGE, foot, note);
    taken = context.measureText(card.note).width + 32;
  }
  // Small rather than cut: half an address goes nowhere.
  write(card.address, EDGE, foot, {
    weight: 700,
    family: HANDLE,
    size: 52,
    min: 20,
    width: INNER - taken,
  });

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("toBlob failed"))), "image/png");
  });
}
