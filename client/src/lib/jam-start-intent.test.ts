import { afterEach, describe, expect, it } from "vitest";
import {
  JAM_START_INTENT_TTL_MS,
  jamStartWanted,
  requestJamStart,
  resetJamStartForTests,
  takeJamStart,
} from "./jam-start-intent";

afterEach(resetJamStartForTests);

describe("the wish to land on the start sheet", () => {
  it("is for one channel, and taking it spends it", () => {
    requestJamStart("jam-1", 1000);
    expect(jamStartWanted("jam-1", 2000)).toBe(true);
    expect(jamStartWanted("jam-2", 2000)).toBe(false);
    expect(takeJamStart("jam-2", 2000)).toBe(false);
    expect(takeJamStart("jam-1", 2000)).toBe(true);
    // Spent: a later visit to the channel does not reopen the sheet.
    expect(takeJamStart("jam-1", 2000)).toBe(false);
    expect(jamStartWanted("jam-1", 2000)).toBe(false);
  });

  it("expires when nobody took it", () => {
    requestJamStart("jam-1", 0);
    expect(jamStartWanted("jam-1", JAM_START_INTENT_TTL_MS)).toBe(true);
    expect(takeJamStart("jam-1", JAM_START_INTENT_TTL_MS + 1)).toBe(false);
    expect(jamStartWanted("jam-1", 1)).toBe(false);
  });

  it("asking again refreshes it", () => {
    requestJamStart("jam-1", 0);
    requestJamStart("jam-1", JAM_START_INTENT_TTL_MS);
    expect(takeJamStart("jam-1", JAM_START_INTENT_TTL_MS * 2 - 1)).toBe(true);
  });
});
