import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Jam mode offers "Abrir o pqp" and "Sair" in ONE place, the account entries of the song's own more menu
 * (`lib/jam-mode-menu.ts`, provided by `components/jam/jam-mode-app.tsx`), and nowhere else: no strip, no card, no link
 * in a page. Read from the source, because what is asked is that no other surface mentions them.
 */
const SRC = path.resolve(__dirname, "../..");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name) ? [full] : [];
  });
}

describe("jam mode's account entries", () => {
  it("are named in the app's code by exactly the provider and the menu that shows them", () => {
    const users = (key: string) =>
      walk(SRC)
        .filter((file) => readFileSync(file, "utf8").includes(key))
        .map((file) => path.relative(SRC, file))
        .sort();
    expect(users("jam.mode.openPqp")).toEqual(["components/jam/jam-mode-app.tsx"]);
    expect(users("jam.mode.signOut")).toEqual(["components/jam/jam-mode-app.tsx"]);
    // The menu that shows them takes them from the context and adds nothing of its own.
    expect(users("useJamModeMenuItems")).toEqual(["components/jam/jam-song-panel.tsx", "lib/jam-mode-menu.ts"]);
  });
});
