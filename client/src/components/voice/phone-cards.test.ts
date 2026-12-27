import { describe, expect, it } from "vitest";
import {
  fitPhoneCards,
  phoneCardCapacity,
  phonePictureHeight,
  PHONE_CARD_NAME_PX,
  PHONE_PICTURE_ROW_PX,
  PHONE_SIGNAL_PX,
  phoneCornerInset,
  phoneCornerOffStage,
  phoneFace,
  phoneQueueHeight,
  PHONE_CARD_MIN,
  planRoomCards,
} from "./stage-layout";

const PHONES = [
  { width: 366, height: 560 },
  { width: 336, height: 380 },
];

describe("fitPhoneCards", () => {
  it("stacks two people as two halves of an upright phone", () => {
    const fit = fitPhoneCards(2, PHONES[0]!, 8);
    expect(fit.columns).toBe(1);
    expect(fit.height).toBe(276);
    expect(fit.width).toBe(366);
  });

  it("pairs five people, and gives ten the grid with the largest faces", () => {
    expect(fitPhoneCards(5, PHONES[0]!, 8).columns).toBe(2);
    expect(fitPhoneCards(10, PHONES[0]!, 8).columns).toBe(3);
  });

  it("keeps every cell inside the box and big enough for a name", () => {
    for (const box of PHONES) {
      for (let cells = 1; cells <= phoneCardCapacity(box, 8); cells += 1) {
        const fit = fitPhoneCards(cells, box, 8);
        const rows = Math.ceil(cells / fit.columns);
        expect(fit.columns * fit.width + 8 * (fit.columns - 1)).toBeLessThanOrEqual(box.width);
        expect(rows * fit.height + 8 * (rows - 1)).toBeLessThanOrEqual(box.height);
        expect(fit.height).toBeGreaterThanOrEqual(PHONE_CARD_MIN.height - 1);
      }
    }
  });
});

describe("phonePictureHeight", () => {
  it("takes the picture's shape, and never most of the page", () => {
    const box = { width: 366, height: 560 };
    expect(phonePictureHeight(box, 16 / 9)).toBe(205);
    expect(phonePictureHeight(box, 9 / 16)).toBe(347);
    expect(phonePictureHeight(box, null)).toBe(347);
  });
});

describe("our own camera in the corner", () => {
  it("stays off their buttons, their name and their signal bars", () => {
    const picture = phoneCornerInset(true);
    expect(picture.bottom).toBeGreaterThan(PHONE_PICTURE_ROW_PX);
    expect(picture.top.right).toBeGreaterThan(PHONE_SIGNAL_PX);
    expect(phoneCornerInset(false).bottom).toBeGreaterThan(PHONE_CARD_NAME_PX);
    // Inside the card, not on its edge: the page's own gutter is 12.
    expect(picture.side).toBe(24);
  });

  it("stays with the people when a share leads, whichever corner it is dropped in", () => {
    const all = ["tl", "tr", "bl", "br"] as const;
    expect(all.map((c) => phoneCornerOffStage(c, false))).toEqual(["bl", "br", "bl", "br"]);
    expect(all.map((c) => phoneCornerOffStage(c, true))).toEqual(["tr", "tr", "br", "br"]);
  });
});

describe("phoneFace", () => {
  it("is one number, so a tall narrow card has a circle and not an oval", () => {
    expect(phoneFace({ width: 124, height: 266 })).toBe(89);
    expect(phoneFace({ width: 366, height: 200 })).toBe(112);
    expect(phoneFace({ width: 366, height: 620 })).toBe(160);
    expect(phoneFace({ width: 100, height: 50 })).toBe(40);
  });
});

describe("phoneQueueHeight", () => {
  it("leaves one row of faces under the queue, and none on a small phone", () => {
    expect(phoneQueueHeight({ height: 560 }, 8)).toBe(464);
    expect(phoneQueueHeight({ height: 380 }, 8)).toBe(380);
  });
});

describe("who is beside a picture on a phone", () => {
  it("shows friends before our own face, even when we are the one speaking", () => {
    const people = [
      { key: "bia", isSelf: false, speaking: false },
      { key: "dudu", isSelf: false, speaking: false },
      { key: "me", isSelf: true, speaking: true, camera: true },
    ];
    const plan = planRoomCards(people, { aloneCard: false, limit: 1, selfLast: true });
    expect(plan.shown.map((one) => one.key)).toEqual(["bia"]);
    expect(plan.overflow).toBe(2);
    expect(
      planRoomCards(people, { aloneCard: false, limit: 1 }).shown.map((one) => one.key),
    ).toEqual(["me"]);
  });
});
