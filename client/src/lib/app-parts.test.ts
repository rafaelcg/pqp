import { describe, expect, it } from "vitest";
import { appFiles } from "./app-parts";

const chunk = (modules: Record<string, number>, more = {}) => ({
  type: "chunk",
  modules: Object.fromEntries(Object.entries(modules).map(([id, renderedLength]) => [id, { renderedLength }])),
  ...more,
});

describe("appFiles", () => {
  const bundle = {
    "App.js": chunk({ "/App.tsx": 400 }),
    "voice.js": chunk({ "/use-voice.ts": 300 }, { isEntry: true, name: "app-voice" }),
    "app-imports.js": chunk({}, { isEntry: true, name: "app-imports" }),
    "rest.js": chunk({ "/list.tsx": 200, "/rail.tsx": 100, "/deep.ts": 50 }),
    "shared.js": chunk({ "/button.tsx": 100, "/phosphor.js": 900 }),
    "app.css": { type: "asset" },
  };
  const imported = ["/use-voice.ts", "/list.tsx", "/rail.tsx", "/button.tsx"];

  it("is the app, what holds most of its imports, and the voice engine", () => {
    expect(appFiles(bundle, "App.js", imported)).toEqual(["App.js", "rest.js", "voice.js"]);
  });

  it("does not take the biggest file for it: most of a shared file is not the app's", () => {
    expect(appFiles(bundle, "App.js", imported)).not.toContain("shared.js");
  });

  it("is the app alone in a build with no parts", () => {
    expect(appFiles({ "App.js": bundle["App.js"] }, "App.js", imported)).toEqual(["App.js"]);
  });
});
