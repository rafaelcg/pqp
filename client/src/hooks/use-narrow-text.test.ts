import { describe, expect, it } from "vitest";
import { isNarrowText } from "./use-narrow-text";

describe("isNarrowText", () => {
  it("is never on at the default text size", () => {
    for (const width of [240, 320, 390, 1280]) {
      expect(isNarrowText(width, 16)).toBe(false);
    }
  });
  it("is on where large text leaves a name no room", () => {
    expect(isNarrowText(320, 32)).toBe(true);
    expect(isNarrowText(390, 32)).toBe(true);
    expect(isNarrowText(320, 24)).toBe(true);
    expect(isNarrowText(768, 32)).toBe(false);
  });
});
