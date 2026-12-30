// @vitest-environment jsdom
/**
 * The page asks for the reader's language before any of the app has run, so it
 * decides which one with a copy of `detectLocale()`. Both are run here over the
 * same readers and must agree.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { scriptBody } from "@/test/inline-script-env";
import { deferEntryLoader } from "./defer-entry";
import { detectLocale } from "./locale";

const FILES = { en: "/assets/a.js", "pt-BR": "/assets/b.js", es: "/assets/c.js" };

/** Runs the page's loader, with `import()` played by the test. */
function runLoader(answer: (url: string) => Promise<unknown> = () => new Promise(() => {})) {
  document.documentElement.setAttribute("data-route", "other");
  const asked: string[] = [];
  const body = scriptBody(deferEntryLoader("/assets/index.js", undefined, ["/assets/dep.js"], FILES));
  new Function("ask", body.replace("return import(", "return ask("))((url: string) => {
    asked.push(url);
    return answer(url);
  });
  return asked;
}

const askedFor = () => runLoader()[0];
const preloads = () => [...document.head.querySelectorAll("link[rel=modulepreload]")].map((one) => one.getAttribute("href"));
const entry = () => document.head.querySelector("script[type=module]");

afterEach(() => {
  document.head.innerHTML = "";
  localStorage.clear();
  globalThis.__pqpCopy = undefined;
  history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

const TAGS = [null, "", "pt", "PT-br", "pt-PT", "ptx", "en", "en-GB", "es", "es-419", "est", "fr", "de-DE"];

describe("the language the page asks for", () => {
  it.each([
    ["?lang=", (tag: string) => history.replaceState(null, "", `/app?lang=${tag}`)],
    ["the saved choice", (tag: string) => localStorage.setItem("pqp:locale", tag)],
    ["the edge's answer", (tag: string) => {
      document.head.innerHTML = `<meta name="pqp:locale" content="${tag}">`;
    }],
    ["the browser's list", (tag: string) => {
      vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr", tag, "es"]);
    }],
  ])("is the one the app will read, by %s", (_name, set) => {
    for (const tag of TAGS) {
      document.head.innerHTML = "";
      vi.restoreAllMocks();
      vi.spyOn(navigator, "languages", "get").mockReturnValue(["pt-BR"]);
      if (tag !== null) {
        set(tag);
      }
      expect(askedFor(), String(tag)).toBe(FILES[detectLocale()]);
    }
  });

  it("prefers the most explicit, as the app does", () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["en"]);
    localStorage.setItem("pqp:locale", "pt-BR");
    history.replaceState(null, "", "/app?lang=es");
    expect(askedFor()).toBe(FILES.es);
    expect(detectLocale()).toBe("es");
  });

  it("is still answered when storage is blocked", () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["es-MX"]);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(askedFor()).toBe(FILES.es);
  });
});

describe("starting the app", () => {
  const settle = () => new Promise((done) => setTimeout(done, 0));

  it("asks for everything at once and starts when the words are here", async () => {
    localStorage.setItem("pqp:locale", "es");
    let arrive = (_: unknown) => {};
    runLoader(() => new Promise((done) => (arrive = done)));
    expect(preloads()).toEqual(["/assets/dep.js", "/assets/index.js"]);
    await settle();
    expect(entry()).toBeNull();
    arrive({ default: { hello: "Hola" } });
    await settle();
    expect(entry()?.getAttribute("src")).toBe("/assets/index.js");
    expect(globalThis.__pqpCopy).toEqual({ locale: "es", messages: { hello: "Hola" } });
  });

  it("starts in English when the reader's file does not arrive", async () => {
    localStorage.setItem("pqp:locale", "pt-BR");
    const asked = runLoader((url) =>
      url === FILES.en ? Promise.resolve({ default: { hello: "Hello" } }) : Promise.reject(new Error("offline")),
    );
    await settle();
    expect(asked).toEqual([FILES["pt-BR"], FILES.en]);
    expect(globalThis.__pqpCopy).toEqual({ locale: "en", messages: { hello: "Hello" } });
    expect(entry()).not.toBeNull();
  });

  it("starts all the same when neither does", async () => {
    runLoader(() => Promise.reject(new Error("offline")));
    await settle();
    expect(globalThis.__pqpCopy).toBeUndefined();
    expect(document.head.querySelectorAll("script[type=module]")).toHaveLength(1);
  });
});
