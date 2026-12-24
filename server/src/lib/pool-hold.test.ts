import { expect, it } from "vitest";
import { beginPoolHold, holdingPoolClient, outsidePoolHold } from "./pool-hold.js";

// First and alone in its file: the case is a caller that never held anything.
it("leaves no hold behind in the caller of work nobody waits on", () => {
  const hold = outsidePoolHold(() => {
    const taken = beginPoolHold();
    taken.granted = true;
    expect(holdingPoolClient()).toBe(true);
    return taken;
  });
  expect(hold.released).toBe(false);
  expect(holdingPoolClient()).toBe(false);
});
