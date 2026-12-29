import { Heart as FromIndex, IconContext } from "@phosphor-icons/react";
import { Heart as FromFile } from "@phosphor-icons/react/dist/csr/Heart";
import { describe, expect, it } from "vitest";
import { rewritePhosphorImports } from "../../vitest-phosphor-direct";

// Not written out below: the rewrite reads this file too.
const PKG = "@phosphor-icons/react";
const rewrite = (code: string) =>
  rewritePhosphorImports(code, (name) => name !== "IconContext");

describe("the icon imports the unit tests see", () => {
  it("sends each icon to its own file, and keeps the line count", () => {
    expect(
      rewrite(`import {\n  Heart,\n  X as Close,\n} from "${PKG}";\nrest();`),
    ).toBe(
      `import { Heart } from "${PKG}/dist/csr/Heart"; ` +
        `import { X as Close } from "${PKG}/dist/csr/X"\n\n\n;\nrest();`,
    );
  });

  it("leaves types, and names with no file, on the index", () => {
    expect(
      rewrite(`import { type Icon, IconContext } from "${PKG}"`),
    ).toBe(
      `import type { Icon } from "${PKG}"; ` +
        `import { IconContext } from "${PKG}"`,
    );
  });

  it("gives the real component", () => {
    expect(FromIndex).toBe(FromFile);
    expect(IconContext).toBeDefined();
  });
});
