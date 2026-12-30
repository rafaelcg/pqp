import { describe, expect, it } from "vitest";
import vm from "node:vm";
import { scriptBody } from "@/test/inline-script-env";
import { deferEntryLoader } from "./defer-entry";
import { pageStartProblem, pageStartScript, placePageStart } from "./page-start";

const ID = { build: "20183f6c", builtAt: 1798607766566 };
const START = pageStartScript(ID, { ownWords: true });
const STYLES = '<link rel="stylesheet" crossorigin href="/assets/src-a.css">';
const page = (head: string) => `<!doctype html><html><head><meta charset="UTF-8" />${head}</head><body></body></html>`;

describe("where the page start sits", () => {
  it("goes in front of the title, so in front of everything Vite adds", () => {
    const html = placePageStart(page(`<title>x</title>${STYLES}${deferEntryLoader("/a.js")}`), START);
    expect(html.indexOf(START)).toBeLessThan(html.indexOf("<title>"));
    expect(html.indexOf('charset="UTF-8"')).toBeLessThan(html.indexOf(START));
    expect(pageStartProblem(html)).toBeNull();
  });

  it.each([
    ["a stylesheet", STYLES],
    ["the loader", deferEntryLoader("/a.js")],
    ["the import map", '<script type="importmap">{}</script>'],
    ["a module", '<script type="module" crossorigin src="/a.js"></script>'],
  ])("refuses a build where %s comes first", (_name, first) => {
    expect(pageStartProblem(page(first + START + STYLES))).toContain("can start without knowing");
  });

  it("refuses a page that does not say its build", () => {
    expect(pageStartProblem(page(STYLES))).toContain("does not say");
  });
});

interface Node {
  textContent: string;
  children: Node[];
}

function open(opts: { path?: string; language?: string; stored?: string; importMaps?: boolean; css?: string[]; ownWords?: boolean }) {
  const node = (): Node & Record<string, unknown> => {
    const made = { textContent: "", style: {}, children: [] as Node[], appendChild: (c: Node) => (made.children.push(c), c) };
    return made;
  };
  const body = node();
  const listeners: Record<string, () => void> = {};
  let stopped = 0;
  const window: Record<string, unknown> = { stop: () => (stopped += 1) };
  vm.runInNewContext(scriptBody(pageStartScript(ID, { ownWords: opts.ownWords ?? true })), {
    window,
    document: { body, documentElement: node(), createElement: node },
    location: { pathname: opts.path ?? "/app" },
    navigator: { language: opts.language ?? "en" },
    localStorage: { getItem: () => opts.stored ?? null },
    HTMLScriptElement: { supports: (what: string) => what === "importmap" && (opts.importMaps ?? false) },
    CSS: { supports: (rule: string) => (opts.css ?? []).includes(rule) },
    addEventListener: (name: string, run: () => void) => (listeners[name] = run),
  });
  return { window, stopped: () => stopped, ready: () => listeners.DOMContentLoaded?.(), said: () => body.children[0]?.children.map((c) => c.textContent) ?? [] };
}

describe("a browser that is too old", () => {
  it("is told so on /app, and nothing more is loaded", () => {
    const old = open({});
    expect(old.said()[0]).toBe("This browser is too old for pqp");
    expect(old.stopped()).toBe(1);
    expect(old.window.__pqpTooOld).toBe(1);
  });

  it("is told in the person's language", () => {
    expect(open({ language: "pt-PT" }).said()[0]).toContain("antigo demais");
    expect(open({ language: "es-MX" }).said()[0]).toContain("demasiado antiguo");
    expect(open({ language: "en", stored: "pt-BR" }).said()[1]).toContain("Atualiza o navegador");
  });

  it("is told on every other page too, with the page left whole underneath", () => {
    const home = open({ path: "/" });
    expect(home.said()).toEqual([]);
    home.ready();
    expect(home.said()).toHaveLength(2);
    expect(home.stopped()).toBe(0);
  });

  it("is told on the Jam site at any address", () => {
    expect(open({ path: "/", ownWords: false }).said()).toHaveLength(2);
  });

  it("counts Chrome 96 to 104, which has import maps and no import.meta.resolve", () => {
    expect(open({ importMaps: true }).said()).toHaveLength(2);
  });

  it.each([["Chrome and Safari", "container-type:inline-size"], ["Firefox 108", "-moz-appearance:none"]])(
    "is not %s",
    (_name, rule) => {
      const current = open({ importMaps: true, css: [rule] });
      expect(current.said()).toEqual([]);
      expect(current.window.__pqpTooOld).toBeUndefined();
      expect(current.window.__PQP_PAGE_BUILD__).toEqual(ID);
    },
  );
});
