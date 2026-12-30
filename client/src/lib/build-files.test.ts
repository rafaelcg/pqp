import { describe, expect, it } from "vitest";
import { isRunByAPage, nameOfFiles } from "./build-files";

describe("nameOfFiles", () => {
  const base: [string, string][] = [
    ["index.html", "<a>"],
    ["assets/a.js", "1"],
  ];

  it("is the same whatever order the files come in", () => {
    expect(nameOfFiles([...base].reverse())).toBe(nameOfFiles(base));
  });

  it("changes when a file changes, moves, comes or goes", () => {
    const name = nameOfFiles(base);
    expect(nameOfFiles([base[0]!, ["assets/a.js", "2"]])).not.toBe(name);
    expect(nameOfFiles([base[0]!, ["assets/b.js", "1"]])).not.toBe(name);
    expect(nameOfFiles([...base, ["sounds/x.mp3", ""]])).not.toBe(name);
    expect(nameOfFiles([base[0]!])).not.toBe(name);
  });
});

it("counts what an open page can run or show, and not what only readers and the edge see", () => {
  for (const file of ["index.html", "assets/a.js", "assets/a.css", "sounds/join.mp3", "emulator/frame.html", "sw-notification-click.js"]) {
    expect(isRunByAPage(file), file).toBe(true);
  }
  for (const file of ["sitemap.xml", "feed.en.xml", "blog/x.html", "blog.md", "llms.txt", "edge-config.json", "importmap.json", "prerender/vem.html"]) {
    expect(isRunByAPage(file), file).toBe(false);
  }
});
