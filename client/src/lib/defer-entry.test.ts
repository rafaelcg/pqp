import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inlineEnv, scriptBody } from "@/test/inline-script-env";
import { INTERACTIONS } from "./boot-gate";
import { deferEntryLoader, deferEntryScript, placeImportMap, startEntryByScript } from "./defer-entry";

const ENTRY = '<script type="module" crossorigin src="/assets/index-abc123.js"></script>';

describe("startEntryByScript", () => {
  const html = `<head>${ENTRY}\n<link rel="modulepreload" crossorigin href="/assets/dep.js">\n<link rel="stylesheet" href="/x.css"></head>`;
  const run = (tooOld?: number) => {
    const asked: Record<string, unknown>[] = [];
    const document = { head: { appendChild: (e: Record<string, unknown>) => asked.push(e) }, createElement: (tag: string) => ({ tag }) };
    new Function("window", "document", scriptBody(startEntryByScript(html)))({ __pqpTooOld: tooOld }, document);
    return asked;
  };

  it("leaves no tag for the preload scanner to act on, and starts at once", () => {
    const out = startEntryByScript(html);
    expect(out).not.toMatch(/<script type="module"|<link rel="modulepreload"/);
    expect(out).toContain('href="/x.css"');
    expect(run()).toEqual([
      { tag: "script", type: "module", crossOrigin: "", src: "/assets/index-abc123.js" },
      { tag: "link", rel: "modulepreload", crossOrigin: "", href: "/assets/dep.js" },
    ]);
  });

  it("asks for nothing in a browser that is too old", () => {
    expect(run(1)).toEqual([]);
  });

  it("is found by the import map", () => {
    const map = '<script type="importmap">{}</script>';
    const out = placeImportMap(`${map}\n<!doctype html>${startEntryByScript(html)}`);
    expect(out.startsWith("<!doctype html>")).toBe(true);
    expect(out.indexOf(map)).toBeLessThan(out.indexOf("__pqpTooOld"));
  });
});

describe("deferEntryScript", () => {
  it("swaps the entry tag for the loader and keeps the file name", () => {
    const html = `<head>${ENTRY}<link rel="stylesheet" href="/x.css"></head>`;
    const out = deferEntryScript(html);
    expect(out).not.toContain(ENTRY);
    expect(out).toContain("/assets/index-abc123.js");
    expect(out).toContain('<link rel="stylesheet" href="/x.css">');
  });

  it("leaves a document with no entry tag alone", () => {
    const html = "<head><title>x</title></head>";
    expect(deferEntryScript(html)).toBe(html);
  });

  it("listens for the same first interactions as the boot gate", () => {
    expect(deferEntryLoader("/a.js")).toContain(`${JSON.stringify(INTERACTIONS)}.forEach(`);
  });

  it("cannot be closed early by a hostile file name", () => {
    const out = deferEntryLoader('/a</script><script>alert(1)//.js');
    expect(out.match(/<\/script>/g)).toHaveLength(1);
  });
});

describe("the entry's own preloads (Vite 8 splits the shared code out of it)", () => {
  const A = '<link rel="modulepreload" crossorigin href="/assets/react-dom-aaa.js">';
  const B = '<link rel="modulepreload" crossorigin href="/assets/api-bbb.js">';

  it("takes them out of the head, where the browser would fetch them first", () => {
    const out = deferEntryScript(`<head>\n    ${ENTRY}\n    ${A}\n    ${B}\n</head>`);
    expect(out).not.toContain("<link");
    expect(out).toContain("/assets/react-dom-aaa.js");
    expect(out).toContain("/assets/api-bbb.js");
  });

  const source = scriptBody(
    deferEntryLoader("/assets/index-abc123.js", undefined, [
      "/assets/react-dom-aaa.js",
      "/assets/api-bbb.js",
    ]),
  );

  it("requests them together with the entry, ahead of it, on every route but the home page", () => {
    const env = inlineEnv({ route: "other", path: "/vem" });
    env.run(source);
    expect(env.appended.map((node) => node.href ?? node.src)).toEqual([
      "/assets/react-dom-aaa.js",
      "/assets/api-bbb.js",
      "/assets/index-abc123.js",
    ]);
    expect(env.appended.map((node) => node.rel ?? node.type)).toEqual([
      "modulepreload",
      "modulepreload",
      "module",
    ]);
  });

  it("requests nothing on the home page until the first screen has settled", () => {
    const env = inlineEnv({ route: "home" });
    env.run(source);
    expect(env.appended).toHaveLength(0);
    env.fire("pointerdown");
    expect(env.appended).toHaveLength(3);
  });

  it("changes nothing for a build that has none", () => {
    expect(deferEntryLoader("/assets/index-abc123.js")).not.toContain("deps");
  });
});

describe("a browser that is too old for the bundle", () => {
  it("is not sent it", () => {
    const env = inlineEnv({ route: "other", path: "/beta" });
    env.run("window.__pqpTooOld=1");
    env.run(scriptBody(deferEntryLoader("/assets/index-abc123.js", "/assets/App-x.js", ["/d.js"])));
    expect(env.appended).toHaveLength(0);
  });
});

describe("the chat client preload", () => {
  const APP = "assets/App-xyz789.js";

  it("names the App chunk in the loader, from the directory the entry is served from", () => {
    const out = deferEntryScript(`<head>${ENTRY}</head>`, APP);
    expect(out).toContain("/assets/App-xyz789.js");
    // A build with no such chunk (a custom build, the dev server) gets no preload.
    expect(deferEntryScript(`<head>${ENTRY}</head>`)).not.toContain('.rel="modulepreload"');
  });

  it("cannot be closed early by a hostile chunk name", () => {
    const out = deferEntryLoader("/assets/index-abc123.js", "/a</script><script>alert(1)//.js");
    expect(out.match(/<\/script>/g)).toHaveLength(1);
  });

  const source = scriptBody(deferEntryLoader("/assets/index-abc123.js", "/assets/App-xyz789.js"));

  it("preloads the chat client beside the entry on /app and every route under it", () => {
    for (const path of ["/app", "/app/", "/app/server/abc/channel/def", "/app/invite/xyz", "/app/dm"]) {
      const env = inlineEnv({ route: "other", path });
      env.run(source);
      expect(env.appended.map((node) => node.rel ?? node.type), path).toEqual([
        "modulepreload",
        "module",
      ]);
      expect(env.appended[0], path).toMatchObject({
        href: "/assets/App-xyz789.js",
        crossOrigin: "",
      });
      // The preload is in the document BEFORE the entry is requested.
      expect(env.appended[1]?.src).toBe("/assets/index-abc123.js");
    }
  });

  it("does not preload it anywhere else: the landing page and the marketing routes never need it", () => {
    for (const [route, path] of [
      ["home", "/"],
      ["other", "/vem"],
      ["other", "/c/valorant"],
      ["other", "/@rafa"],
      ["other", "/apple"],
      ["other", "/application"],
    ] as const) {
      const env = inlineEnv({ route, path });
      env.run(source);
      env.fire("pointerdown");
      expect(
        env.appended.filter((node) => node.rel === "modulepreload"),
        path,
      ).toHaveLength(0);
    }
  });
});

describe("the loader, run as the browser would", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const source = scriptBody(deferEntryLoader("/assets/index-abc123.js"));

  it("starts the bundle at once on every route but the home page", () => {
    const env = inlineEnv({ route: "other" });
    env.run(source);
    expect(env.appended).toHaveLength(1);
    expect(env.appended[0]).toMatchObject({
      src: "/assets/index-abc123.js",
      type: "module",
      crossOrigin: "",
    });
  });

  it("does not start it at parse time on the home page", () => {
    const env = inlineEnv({ route: "home" });
    env.run(source);
    expect(env.appended).toHaveLength(0);
  });

  it("starts it 300 ms after the first screen has settled", () => {
    const env = inlineEnv({ route: "home" });
    env.run(source);
    env.paint([{ url: "" }]);
    env.fire("load");
    vi.advanceTimersByTime(299);
    expect(env.appended).toHaveLength(0);
    vi.advanceTimersByTime(2);
    expect(env.appended).toHaveLength(1);
  });

  it("waits again when a later picture is painted", () => {
    const env = inlineEnv({ route: "home" });
    env.run(source);
    env.paint([{}]);
    vi.advanceTimersByTime(200);
    env.paint([{ url: "hero.webp" }]);
    vi.advanceTimersByTime(200);
    expect(env.appended).toHaveLength(0);
    vi.advanceTimersByTime(101);
    expect(env.appended).toHaveLength(1);
  });

  it("starts on the first touch, click, key press or wheel turn", () => {
    for (const name of ["pointerdown", "keydown", "touchstart", "wheel"]) {
      const env = inlineEnv({ route: "home" });
      env.run(source);
      env.fire(name);
      expect(env.appended, name).toHaveLength(1);
    }
  });

  it("starts by the ceiling when nothing else happens", () => {
    const env = inlineEnv({ route: "home", hasObserver: false });
    env.run(source);
    vi.advanceTimersByTime(2999);
    expect(env.appended).toHaveLength(0);
    vi.advanceTimersByTime(2);
    expect(env.appended).toHaveLength(1);
  });

  it("starts the bundle exactly once", () => {
    const env = inlineEnv({ route: "home" });
    env.run(source);
    env.fire("pointerdown");
    env.fire("keydown");
    env.paint([{}]);
    env.fire("load");
    vi.advanceTimersByTime(10_000);
    expect(env.appended).toHaveLength(1);
  });
});

describe("the import map (build.chunkImportMap)", () => {
  const MAP = '<script type="importmap">{"imports":{"/assets/a-1.js":"/assets/a-2.js"}}</script>';
  const page = deferEntryScript(`<!doctype html>\n<head>\n    ${ENTRY}\n</head>`);

  it("goes in front of the loader, never in front of the doctype", () => {
    const out = placeImportMap(`${MAP}\n${page}`);
    expect(out.startsWith("<!doctype html>")).toBe(true);
    expect(out.match(/type="importmap"/g)).toHaveLength(1);
    expect(out.indexOf(MAP)).toBeLessThan(out.indexOf("<script>(function(){"));
  });

  it("leaves a page alone that has no map, or no loader to put it before", () => {
    expect(placeImportMap(page)).toBe(page);
    const plain = `${MAP}\n<!doctype html>\n<head></head>`;
    expect(placeImportMap(plain)).toBe(plain);
  });
});
