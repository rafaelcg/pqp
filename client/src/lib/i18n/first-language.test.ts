// @vitest-environment jsdom
/**
 * What a reader gets when only their own language was downloaded.
 *
 * Every other test runs with English loaded, which hides exactly what matters
 * here: a key that falls through to English looks fine until English is not
 * there. So these start the module the way the page does, in one language.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Locale } from "@/lib/locale";
import en from "@/locales/en/translation.json";
import es from "@/locales/es/translation.json";
import ptBR from "@/locales/pt-BR/translation.json";

const CATALOGUES: Record<Locale, Record<string, string>> = { en, es, "pt-BR": ptBR };
const PLURAL = /_(?:zero|one|two|few|many|other)$/;
const COUNTS = [0, 1, 2, 5, 1_000_000];

async function startIn(locale: Locale | undefined, messages = locale && CATALOGUES[locale]!) {
  globalThis.__pqpCopy = locale && messages ? { locale, messages } : undefined;
  vi.stubEnv("VITEST", "");
  vi.resetModules();
  return import("./instance");
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  globalThis.__pqpCopy = { locale: "en", messages: en };
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(["en", "pt-BR", "es"] as const)("a page that starts in %s", (locale) => {
  const own = CATALOGUES[locale]!;

  it("has that language from the first call, and no other", async () => {
    const { isLocaleLoaded, translateMessage } = await startIn(locale);
    expect(translateMessage("nav.signIn")).toBe(own["nav.signIn"]);
    expect(["en", "pt-BR", "es"].filter((one) => isLocaleLoaded(one as "en"))).toEqual([locale]);
  });

  it("has words of its own for every key English has, at every count", async () => {
    const { translateMessage } = await startIn(locale);
    const words = new Set(Object.values(own));
    const wrong: string[] = [];
    for (const key of Object.keys(en)) {
      const base = key.replace(PLURAL, "");
      const asked = base === key ? [undefined] : COUNTS;
      for (const count of asked) {
        // No other variables, so the placeholders stay and the sentence can be
        // looked up as it is written in the file.
        const text = translateMessage(base as "nav.signIn", count === undefined ? {} : { count });
        const known =
          count === undefined
            ? words.has(text)
            : Object.keys(own).some(
                (one) =>
                  one.replace(PLURAL, "") === base &&
                  own[one]!.replaceAll("{count}", String(count)) === text,
              );
        if (!known) {
          wrong.push(`${base} (${count ?? "-"}): ${text || "nothing"}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(console.error).not.toHaveBeenCalled();
  });
});

describe("a key the reader's language does not have", () => {
  it("is never shown: nothing is, and then the English for it", async () => {
    const { "nav.signIn": _gone, ...rest } = ptBR;
    const { translateMessage, onCatalogueChange, isLocaleLoaded } = await startIn("pt-BR", rest);
    const redrawn = vi.fn();
    onCatalogueChange(redrawn);
    expect(isLocaleLoaded("en")).toBe(false);
    expect(translateMessage("nav.signIn")).toBe("");
    await vi.waitFor(() => expect(redrawn).toHaveBeenCalledTimes(1));
    expect(translateMessage("nav.signIn")).toBe(en["nav.signIn"]);
    expect(translateMessage("nav.features")).toBe(ptBR["nav.features"]);
  });

  it("is never shown when no language has it", async () => {
    const { translateMessage } = await startIn("es");
    expect(translateMessage("not.a.key" as "nav.signIn")).toBe("");
  });
});

it("shows nothing, and then the words, when the page could not hand any over", async () => {
  const { loadLocale, translateMessage } = await startIn(undefined);
  expect(translateMessage("nav.signIn")).toBe("");
  await loadLocale("es");
  expect(translateMessage("nav.signIn")).toBe(es["nav.signIn"]);
});
