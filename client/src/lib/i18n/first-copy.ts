import type { Locale } from "@/lib/locale";

/**
 * The reader's catalogue, put on `window` before the app starts. Three hands
 * put it there: the page's loader in a build (`defer-entry.ts`), a script the
 * dev server adds (`firstCopyInDev` in `vite.config.ts`), and `test/setup.ts`.
 */
export interface FirstCopy {
  locale: Locale;
  messages: Record<string, string>;
}

declare global {
  var __pqpCopy: FirstCopy | undefined;
}

/**
 * Nothing when neither the reader's file nor English arrived, or on a page that
 * has no loader. `I18nProvider` then asks again, and draws when it is here.
 */
export function firstCopy(): FirstCopy | undefined {
  return globalThis.__pqpCopy;
}
