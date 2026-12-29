import { existsSync } from "node:fs";
import path from "node:path";

/**
 * Loads each Phosphor icon from its own file in the unit tests.
 *
 * `import { Heart } from "@phosphor-icons/react"` goes through the package's
 * index, which imports every icon it has: about 4,500 small files. A bundler
 * drops the ones nobody asked for; Node does not, and every test file runs in a
 * fresh worker, so each file that reached one icon paid for all of them again.
 * That was most of the suite's import time.
 *
 * The rewrite is `import { Heart } from "@phosphor-icons/react/dist/csr/Heart"`,
 * a path the package exports: the same component from the same file. A name with
 * no file of its own (`IconContext`) keeps the index, so nothing can go missing.
 */
const PACKAGE = "@phosphor-icons/react";
const IMPORT = /import\s*\{([^}]*)\}\s*from\s*["']@phosphor-icons\/react["']/g;

export function rewritePhosphorImports(
  code: string,
  hasOwnFile: (name: string) => boolean,
): string {
  return code.replace(IMPORT, (whole: string, names: string) =>
    names
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean)
      .map((name) => {
        const imported = name.replace(/^type\s+/, "").split(/\s+as\s+/)[0]!;
        const from =
          !name.startsWith("type ") && hasOwnFile(imported)
            ? `${PACKAGE}/dist/csr/${imported}`
            : PACKAGE;
        return name.startsWith("type ")
          ? `import type { ${name.slice(5)} } from "${from}"`
          : `import { ${name} } from "${from}"`;
      })
      // One line in, one line out, so a stack trace still names the right line.
      .join("; ") + "\n".repeat(whole.split("\n").length - 1),
  );
}

export function phosphorDirect() {
  const dir = path.resolve(
    import.meta.dirname,
    "node_modules/@phosphor-icons/react/dist/csr",
  );
  const known = new Map<string, boolean>();
  const hasOwnFile = (name: string) => {
    let found = known.get(name);
    if (found === undefined) {
      found = existsSync(path.join(dir, `${name}.es.js`));
      known.set(name, found);
    }
    return found;
  };
  return {
    name: "phosphor-direct",
    enforce: "pre" as const,
    transform(code: string, id: string) {
      if (id.includes("/node_modules/") || !code.includes(PACKAGE)) {
        return;
      }
      return { code: rewritePhosphorImports(code, hasOwnFile), map: null };
    },
  };
}
