/** Dev server only (`firstCopyInDev` in `vite.config.ts`), so all three are here. */
import { detectLocale } from "@/lib/locale";
import en from "@/locales/en/translation.json";
import es from "@/locales/es/translation.json";
import ptBR from "@/locales/pt-BR/translation.json";

const locale = detectLocale();
globalThis.__pqpCopy = { locale, messages: { en, es, "pt-BR": ptBR }[locale] };
