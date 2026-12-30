import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { applyDocumentLocale, detectLocale, type Locale } from "@/lib/locale";
import { getDesktop } from "@/lib/desktop";
import { useRedesign } from "@/lib/redesign";
import {
  catalogueVersion,
  hasCatalogue,
  isLocaleLoaded,
  loadLocale,
  onCatalogueChange,
  translateMessage,
  type MessageKey,
  type MessageVars,
} from "./instance";

export type { MessageKey, MessageVars } from "./instance";
export {
  i18n,
  isLocaleLoaded,
  loadLocale,
  setActiveCatalogue,
  translateMessage,
} from "./instance";

/**
 * The app's language, decided once and shared.
 *
 * `lib/locale.ts` stays the only thing that answers "what language is this" —
 * this provider calls `detectLocale()` and then everything downstream reads the
 * answer from context rather than asking again. Clerk's localization is wired to
 * the same value in `main.tsx` for exactly that reason.
 */

export interface Translator {
  locale: Locale;
  t: (key: MessageKey, vars?: MessageVars) => string;
}

const I18nContext = createContext<Translator | null>(null);

/**
 * The reader's catalogue is here before the app is (`first-copy.ts`), so the
 * first render is already in their language. When its file did not arrive the
 * page starts in English, and this asks for theirs once more. A reload is the
 * recovery after that, not a request loop: only a page with no words at all
 * (English did not arrive either) keeps asking.
 */
const NO_WORDS_RETRY_MS = 3000;

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale] = useState(detectLocale);
  // Moves when a catalogue arrives after the first render.
  const copy = useSyncExternalStore(onCatalogueChange, catalogueVersion, catalogueVersion);
  const ready = isLocaleLoaded(locale);

  useEffect(() => {
    applyDocumentLocale(locale);
    void getDesktop()?.setLocale?.(locale);
  }, [locale]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () =>
      loadLocale(locale).catch(() => {
        // With no words at all there is nothing to read, so keep asking.
        if (!hasCatalogue()) {
          timer = setTimeout(ask, NO_WORDS_RETRY_MS);
        }
      });
    void ask();
    return () => clearTimeout(timer);
  }, [locale]);

  // A new `t` when the look flips, so copy with a `_redesign` variant redraws,
  // and when a catalogue arrives.
  const redesign = useRedesign();
  const value = useMemo<Translator>(
    () => ({
      locale: ready ? locale : "en",
      t: (key, vars) => translateMessage(key, vars),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale, ready, redesign, copy],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

const ENGLISH_FALLBACK: Translator = {
  locale: "en",
  t: (key, vars) => translateMessage(key, vars),
};

export function useTranslation(): Translator {
  return useContext(I18nContext) ?? ENGLISH_FALLBACK;
}
