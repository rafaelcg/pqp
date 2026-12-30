/**
 * React-free i18next instance.
 *
 * Transports (`realtime.ts`, voice hooks) look up copy without a React
context, and some modules call `t()` while they are being evaluated. So the
 * reader's own catalogue has to be here before the first line of the app runs.
 * The page sees to that: it asks for that file beside the entry, hands it over
 * in `window.__pqpCopy`, and only then starts the entry (`defer-entry.ts`; the
 * dev server and the tests hand it over their own way, see `first-copy.ts`).
 *
 * Every language is a file of its own, English included. None is imported
 * statically from this file, or every visitor would download it.
 */

import i18n from "i18next";
import { DEFAULT_LOCALE, type Locale } from "@/lib/locale";
import { firstCopy } from "./first-copy";
import type en from "@/locales/en/translation.json";

const isTest = Boolean(
  (globalThis as { process?: { env?: { VITEST?: string } } }).process?.env
    ?.VITEST,
);

const PLURAL_OR_CONTEXT_SUFFIX =
  /_(?:zero|one|two|few|many|other|desktop|redesign)$/;

type ResourceKey = keyof typeof en;
type StripSuffix<K extends string> = K extends `${infer Base}_${
  | "zero"
  | "one"
  | "two"
  | "few"
  | "many"
  | "other"
  | "desktop"
  | "redesign"}`
  ? Base
  : K;

/** Keys `t()` accepts: English resource keys plus plural/context bases. */
export type MessageKey = ResourceKey | StripSuffix<ResourceKey & string>;

export type MessageVars = Record<string, string | number | undefined> & {
  count?: number;
  context?: string;
};

type Catalogue = Record<string, string>;

/**
 * One dynamic import per language, each path written out literally so Vite
 * splits one chunk per catalogue.
 */
const LOADERS: Record<Locale, () => Promise<unknown>> = {
  en: () => import("@/locales/en/translation.json"),
  "pt-BR": () => import("@/locales/pt-BR/translation.json"),
  es: () => import("@/locales/es/translation.json"),
};

async function fetchCatalogue(locale: Locale): Promise<Catalogue> {
  const module = (await LOADERS[locale]()) as { default?: Catalogue };
  return module.default ?? (module as Catalogue);
}

const first = firstCopy();

const loaded = new Set<Locale>(first ? [first.locale] : []);

const listeners = new Set<() => void>();
let version = 0;

/** Told when a catalogue arrives, so what is already drawn is drawn again. */
export function onCatalogueChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function catalogueVersion(): number {
  return version;
}

function announce(): void {
  version += 1;
  listeners.forEach((listener) => listener());
}

const reported = new Set<string>();

/**
 * A key the reader's language does not have. `i18n:check` fails CI on one, so
 * this is for a key put together at runtime. The key itself is never shown:
 * nothing is, until English arrives and the screen is drawn again.
 */
function onMissingKey(key: string): string {
  if (isTest) {
    throw new Error(`missing i18n key: ${key}`);
  }
  if (!reported.has(key)) {
    reported.add(key);
    console.error(`missing i18n key: ${key}`);
    void addCatalogue(DEFAULT_LOCALE).then(announce, () => reported.delete(key));
  }
  return "";
}

void i18n.init({
  lng: first?.locale ?? DEFAULT_LOCALE,
  fallbackLng: DEFAULT_LOCALE,
  initAsync: false,
  returnNull: false,
  returnEmptyString: false,
  keySeparator: false,
  nsSeparator: false,
  pluralSeparator: "_",
  contextSeparator: "_",
  interpolation: {
    prefix: "{",
    suffix: "}",
    escapeValue: false,
  },
  resources: first ? { [first.locale]: { translation: first.messages } } : {},
  parseMissingKeyHandler: onMissingKey,
});

/** Whether this catalogue is here. */
export function isLocaleLoaded(locale: Locale): boolean {
  return loaded.has(locale);
}

/** Whether there is any language to draw with. */
export function hasCatalogue(): boolean {
  return loaded.size > 0;
}

async function addCatalogue(locale: Locale): Promise<void> {
  if (loaded.has(locale)) {
    return;
  }
  i18n.addResourceBundle(locale, "translation", await fetchCatalogue(locale), true, true);
  loaded.add(locale);
}

export async function loadLocale(locale: Locale): Promise<void> {
  if (loaded.has(locale) && i18n.language === locale) {
    return;
  }
  await addCatalogue(locale);
  await i18n.changeLanguage(locale);
  announce();
}

/**
 * Under the redesign a key with a `_redesign` variant reads that one, so the
 * new look can reword copy while the old look keeps the words it had. An
 * explicit `context` (the desktop variants) wins. It reads the attribute
 * `applyRedesign` puts on `<html>`, which is cheap enough for every call.
 */
function redesignDrawn(): boolean {
  return typeof document !== "undefined" && document.documentElement.hasAttribute("data-redesign");
}

function withRedesignContext(vars?: MessageVars): MessageVars | undefined {
  if (vars?.context !== undefined || !redesignDrawn()) {
    return vars;
  }
  return { ...vars, context: "redesign" };
}

export function translateMessage(key: MessageKey, vars?: MessageVars): string {
  const result = i18n.t(String(key), withRedesignContext(vars) ?? {});
  return typeof result === "string" ? result : String(result);
}

const TEST_LNG = "test";

/**
 * Test-only overlay, same job as the old `setActiveCatalogue`. Missing keys
 * still fall through to English. Pass `undefined` to restore English.
 *
 * In-memory bundles apply before the returned promise settles, so tests can
 * call this and read `t()` on the next line.
 */
export function setActiveCatalogue(
  messages: Partial<Record<string, string>> | undefined,
): void {
  if (!messages) {
    if (i18n.hasResourceBundle(TEST_LNG, "translation")) {
      i18n.removeResourceBundle(TEST_LNG, "translation");
    }
    void i18n.changeLanguage("en");
    return;
  }
  i18n.addResourceBundle(TEST_LNG, "translation", messages, true, true);
  void i18n.changeLanguage(TEST_LNG);
}

export { i18n };

export function isPluralOrContextKey(key: string): boolean {
  return PLURAL_OR_CONTEXT_SUFFIX.test(key);
}
