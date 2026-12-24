/**
 * Server-side meta injection for the marketing routes, and the reason
 * `/vs-discord` can rank for anything at all.
 *
 * THE SAME PROBLEM `profile-meta.ts` SOLVES, aimed at the product's own pages.
 * This is a static SPA: `/vs-discord`, `/garanta` and the rest are all served
 * the same `index.html`, whose head describes the landing page — title, og
 * tags, and, worst of all, `<link rel="canonical" href="https://pqp.gg/">`.
 * `Seo` fixes that in the browser, which is worth nothing to any crawler that
 * does not run the script: Bing, most unfurlers, and Google's first pass all
 * read the bytes. To them every marketing URL is a duplicate of the homepage
 * that *says so in its own head* — so the one page built for the queries this
 * product can win was telling search engines to fold it into `/`.
 *
 * UNLIKE THE PROFILE AND COMMUNITY INJECTORS, THIS ONE FETCHES NOTHING. The
 * marketing pages' titles and descriptions are constants, so the middleware
 * branch is a pure string rewrite — no API call, no timeout, no new failure
 * mode beyond "the document has no <head>", which serves the page unchanged
 * exactly as the other two injectors do.
 *
 * THE CANONICAL ORIGIN IS PINNED to https://pqp.gg rather than taken from the
 * request, on purpose: the same build is served at pqp-3yr.pages.dev, and a
 * request-derived canonical would put the twin into the index as a competitor.
 * With the pin, every copy of the site that runs this middleware votes for
 * pqp.gg. (Self-hosts serve the SPA from their own server, not from Pages, so
 * this middleware never runs there.)
 *
 * DELIBERATELY DEPENDENCY-FREE, like its two siblings: wrangler's esbuild
 * bundles this outside the pnpm workspace, so it cannot import the i18n
 * JSON. The strings below are duplicates of `landing.seo.*` (the two keys
 * the home page keeps for its title and description),
 * `vsDiscord.seo.*`, `tela.seo.*`, `claim.seo.*`, `betaPage.seo.*`,
 * `androidPage.seo.*`, `downloadPage.seo.*`, `vsDiscord.faq.*` and
 * `tela.faq.*`, `home.faq.*`, `streamersPage.seo.*`,
 * `streamersPage.faq.*`, `contactPage.seo.*`, and
 * `marketing-meta.test.ts` pins each pair against the JSON catalogues, so the
 * duplication cannot drift without failing the suite.
 *
 * Its one import is `./server-bots-launch`, the homepage's bot launch
 * switches, which has no imports of its own: the bot question joins the "/"
 * FAQ JSON-LD only while those switches say so (`landingFaq`).
 */

import { botFaqAnswer, type BotFaqAnswerKey, type ServerBotClaims, serverBotClaims } from "./server-bots-launch";
import { FACTS_CHECKED } from "../content/compare-facts";

/** One address for the index, wherever the bytes were served from. */
const CANONICAL_ORIGIN = "https://pqp.gg";

export type MarketingPage =
  | "/"
  | "/vs-discord"
  | "/compare"
  | "/compare/stoat"
  | "/compare/teamspeak"
  | "/compare/slack"
  | "/tela"
  | "/vem"
  | "/beta"
  | "/android"
  | "/download"
  | "/garanta"
  | "/claim"
  | "/watch-party"
  | "/watchparty"
  | "/streamers"
  | "/criadores"
  | "/privacy"
  | "/terms"
  | "/cookies"
  | "/contact"
  | "/contato"
  | "/status";

export type MarketingLocale = "pt-BR" | "en" | "es";

/**
 * Portuguese and English are required on every page. Spanish is present on
 * every page that has catalogue copy and falls back to English on the ones
 * that do not (the policies and the status page, whose prose is not Spanish).
 */
type LocalizedText = Record<"pt-BR" | "en", string> & { es?: string };

function pick(text: LocalizedText, locale: MarketingLocale): string {
  return text[locale] ?? text.en;
}

const MARKETING_PATHS: ReadonlySet<string> = new Set([
  "/",
  "/vs-discord",
  "/compare",
  "/compare/stoat",
  "/compare/teamspeak",
  "/compare/slack",
  "/tela",
  "/vem",
  "/beta",
  "/android",
  "/download",
  "/garanta",
  "/claim",
  "/watch-party",
  "/watchparty",
  "/streamers",
  "/criadores",
  "/privacy",
  "/terms",
  "/cookies",
  "/contact",
  "/contato",
  "/status",
] satisfies MarketingPage[]);

/**
 * The marketing page behind a path, or null for every other path.
 *
 * Null is the middleware's "not my business" answer and it has to be exactly
 * that: this runs in front of EVERY request to the site — most importantly
 * every hashed asset under `/assets/` — so membership is an exact-match set
 * lookup, never a prefix test.
 */
export function marketingPageFromMetaPath(
  pathname: string,
): MarketingPage | null {
  const normalized =
    pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return MARKETING_PATHS.has(normalized)
    ? (normalized as MarketingPage)
    : null;
}

interface PageCopy {
  /**
   * Where the canonical points. `/claim` canonicalises to `/garanta` because
   * they are one page under two names and the client `Seo` already says so
   * (`claim-page.tsx` passes `path="/garanta"` from both routes).
   */
  canonicalPath: string;
  title: LocalizedText;
  description: LocalizedText;
  /**
   * Paste-card title. When omitted, `title` is reused for og and twitter.
   * `/tela` is the only page that splits search words from the card.
   */
  ogTitle?: LocalizedText;
  /**
   * Paste-card description. When omitted, `description` is reused.
   */
  ogDescription?: LocalizedText;
  /**
   * Site-relative share-card path per locale. When omitted, the product card.
   * `/vem` is the only page with its own art, one card per language.
   */
  image?: LocalizedText;
  /**
   * Size and alt text of `image`, for a card drawn at the product card's own
   * 1200 x 630 (`client/og/share.html`). Without it a custom card says
   * nothing about its size, which is right for `/vem`'s art.
   */
  imageMeta?: { width: number; height: number; alt: LocalizedText };
}

/**
 * Titles and descriptions per page. The landing, vs-discord and claim strings
 * are catalogue duplicates (see the file comment); the policy and status pages
 * have no catalogue SEO keys, so their strings live only here.
 */
/**
 * `/watch-party` and `/watchparty`: one page under two spellings, canonical
 * `/watch-party`, same arrangement as `/garanta` and `/claim`. Duplicates of
 * `watchPartyPage.seo.*`, pinned by `marketing-meta.test.ts`.
 */
const WATCH_PARTY_COPY: PageCopy = {
  canonicalPath: "/watch-party",
  title: {
      "pt-BR": "Watch party no pqp | Assistam juntos, com o servidor inteiro",
      en: "Watch party on pqp | Watch together with your whole server",
      es: "Watch party en pqp | Miren juntos con todo el servidor",
    },
  description: {
      "pt-BR": "Compartilha a tela e deixa centenas de pessoas assistirem no navegador, com baixa latência, a tua câmera no palco e o chat do lado. Entra na lista do acesso antecipado.",
      en: "Share your screen and let hundreds watch in the browser, with low latency, your camera on stage and the chat beside it. Join the early access waitlist.",
      es: "Comparte tu pantalla y deja que cientos miren en el navegador, con baja latencia, tu cámara en el escenario y el chat al lado. Entra a la lista de acceso anticipado.",
    },
};

/**
 * `/streamers` and `/criadores`: one page under two names, canonical
 * `/streamers`, the `/watch-party` arrangement. "Streamer" is the word a
 * Brazilian streamer uses too, so the English one is the address; the
 * Portuguese one exists for whoever types it. Duplicates of
 * `streamersPage.seo.*`, pinned by `marketing-meta.test.ts`. The card is the
 * product card's template with its own words and capture (`og/share.html`).
 */
const STREAMERS_COPY: PageCopy = {
  canonicalPath: "/streamers",
  title: {
    "pt-BR": "pqp pra streamers | Tua comunidade assistindo junto",
    en: "pqp for streamers | Your community watching together",
    es: "pqp para streamers | Tu comunidad viendo junta",
  },
  description: {
    "pt-BR":
      "Compartilha a tela numa sala do pqp e a tua comunidade assiste no navegador, sem instalar nada e sem o teto de 50 pessoas. A reação continua na tua live. Pede acesso.",
    en: "Share your screen in a pqp room and your community watches in the browser, with nothing to install and no 50-person cap. Your reaction stays on your stream. Ask for access.",
    es: "Comparte tu pantalla en una sala de pqp y tu comunidad la ve en el navegador, sin instalar nada y sin el tope de 50 personas. Tu reacción sigue en tu stream. Pide acceso.",
  },
  image: {
    "pt-BR": "/images/og-streamers.jpg",
    en: "/images/og-streamers-en.jpg",
    es: "/images/og-streamers-es.jpg",
  },
  imageMeta: {
    width: 1200,
    height: 630,
    alt: {
      "pt-BR": "pqp pra streamers: tua comunidade assistindo junto, no navegador",
      en: "pqp for streamers: your community watching together, in the browser",
      es: "pqp para streamers: tu comunidad viendo junta, en el navegador",
    },
  },
};

/**
 * `/contact` and `/contato`: one page under two names, canonical `/contact`,
 * the `/watch-party` arrangement. Who makes pqp, the one email address and the
 * independence statement. Duplicates of `contactPage.seo.*`, pinned by
 * `marketing-meta.test.ts`. The description names no person, place or
 * company; the page says the rest.
 */
const CONTACT_COPY: PageCopy = {
  canonicalPath: "/contact",
  title: {
    "pt-BR": "Sobre e contato | pqp",
    en: "About and contact | pqp",
    es: "Acerca de y contacto | pqp",
  },
  description: {
    "pt-BR":
      "O pqp é um app gratuito e de código aberto para voz, compartilhamento de tela e chat de texto, feito por dois irmãos. Como falar com a gente, e as políticas e o código por trás do serviço.",
    en: "pqp is a free, open source app for voice, screen sharing and text chat, made by two brothers. How to reach us, and the policies and source code behind the service.",
    es: "pqp es una app gratuita y de código abierto para voz, pantalla compartida y chat de texto, hecha por dos hermanos. Cómo contactarnos, y las políticas y el código detrás del servicio.",
  },
};

const PAGE_COPY: Record<MarketingPage, PageCopy> = {
  "/": {
    canonicalPath: "/",
    title: {
      "pt-BR": "pqp: voz, tela e chat pra tua galera, código aberto",
      en: "pqp: voice, screen share and chat, open source",
      es: "pqp: voz, pantalla compartida y chat, código abierto",
    },
    description: {
      "pt-BR":
        "Voz, tela compartilhada e chat no navegador. De graça, código aberto, e já rolou watch party com mais de cem pessoas. Cria a comunidade e manda o link.",
      en: "Voice, screen share and chat in the browser. Free, open source, and a watch party of 100+ people already ran on it. Make a community, send the link.",
      es: "Voz, pantalla compartida y chat en el navegador. Gratis, código abierto, y ya aguantó una watch party de 100+ personas. Crea una comunidad y manda el link.",
    },
  },
  "/vs-discord": {
    canonicalPath: "/vs-discord",
    title: {
      "pt-BR":
        "Alternativa ao Discord: pqp vs Discord, recurso por recurso | pqp",
      en:
        "A Discord alternative: pqp vs Discord, feature by feature | pqp",
      es:
        "Una alternativa a Discord: pqp vs Discord, función por función | pqp",
    },
    description: {
      "pt-BR":
        "Tela com som, watch party e importação do layout do Discord, de graça e em código aberto. Comparação por recurso, com fonte e data em cada linha.",
      en:
        "Screen share with sound, watch party and Discord layout import, free and open source. A feature-by-feature comparison, with a source and a date on every line.",
      es:
        "Pantalla compartida con sonido, watch party e importación del layout de Discord, gratis y de código abierto. Comparación función por función, con fuente y fecha en cada línea.",
    },
  },
  "/tela": {
    canonicalPath: "/tela",
    title: {
      "pt-BR":
        "Compartilhar tela com som no navegador | pqp",
      en:
        "Share your screen with sound in the browser | pqp",
      es:
        "Comparte tu pantalla con sonido en el navegador | pqp",
    },
    description: {
      "pt-BR":
        "Compartilha a tela com som direto do navegador, sem instalar nada. Manda o link e a galera entra. De graça e com código aberto.",
      en:
        "Share your screen with sound, straight from the browser. Nothing to install. Send the link and people join. Free and open source.",
      es:
        "Comparte tu pantalla con sonido, directo desde el navegador. Sin instalar nada. Manda el link y la gente entra. Gratis y de código abierto.",
    },
    ogTitle: {
      "pt-BR":
        "Compartilhar tela com som, no navegador",
      en:
        "Share your screen with sound, in the browser",
      es:
        "Comparte tu pantalla con sonido, en el navegador",
    },
    ogDescription: {
      "pt-BR":
        "Abre no navegador. Sem instalar. A galera entra pelo link.",
      en:
        "Opens in the browser. Nothing to install. People join from the link.",
      es:
        "Se abre en el navegador. Sin instalar nada. La gente entra desde el link.",
    },
  },
  "/compare": {
    canonicalPath: "/compare",
    title: {
      "pt-BR":
        "Alternativas ao Discord comparadas: pqp, Stoat, TeamSpeak, Slack | pqp",
      en:
        "Discord alternatives compared: pqp, Stoat, TeamSpeak, Slack | pqp",
      es:
        "Alternativas a Discord comparadas: pqp, Stoat, TeamSpeak, Slack | pqp",
    },
    description: {
      "pt-BR":
        "Tabela por recurso com pqp, Discord, Stoat, TeamSpeak 6 e huddles do Slack: tela com som, watch party, código aberto e importação de layout. Com fonte e data.",
      en:
        "A feature table for pqp, Discord, Stoat, TeamSpeak 6 and Slack huddles: screen share with sound, watch party, open source and layout import. With sources and dates.",
      es:
        "Tabla por función con pqp, Discord, Stoat, TeamSpeak 6 y los huddles de Slack: pantalla con sonido, watch party, código abierto e importación de layout. Con fuente y fecha.",
    },
  },
  "/compare/stoat": {
    canonicalPath: "/compare/stoat",
    title: {
      "pt-BR":
        "pqp vs Stoat: comparação por recurso | pqp",
      en:
        "pqp vs Stoat: feature by feature | pqp",
      es:
        "pqp vs Stoat: función por función | pqp",
    },
    description: {
      "pt-BR":
        "Como o pqp e o Stoat se comparam em tela compartilhada, watch party, código aberto e mais, com fonte e data em cada linha.",
      en:
        "How pqp and Stoat compare on screen share, watch party, open source and more, with a source and a date on every line.",
      es:
        "Cómo se comparan pqp y Stoat en pantalla compartida, watch party, código abierto y más, con fuente y fecha en cada línea.",
    },
  },
  "/compare/teamspeak": {
    canonicalPath: "/compare/teamspeak",
    title: {
      "pt-BR":
        "pqp vs TeamSpeak 6: comparação por recurso | pqp",
      en:
        "pqp vs TeamSpeak 6: feature by feature | pqp",
      es:
        "pqp vs TeamSpeak 6: función por función | pqp",
    },
    description: {
      "pt-BR":
        "Como o pqp e o TeamSpeak 6 se comparam em tela compartilhada, watch party, código aberto e mais, com fonte e data em cada linha.",
      en:
        "How pqp and TeamSpeak 6 compare on screen share, watch party, open source and more, with a source and a date on every line.",
      es:
        "Cómo se comparan pqp y TeamSpeak 6 en pantalla compartida, watch party, código abierto y más, con fuente y fecha en cada línea.",
    },
  },
  "/compare/slack": {
    canonicalPath: "/compare/slack",
    title: {
      "pt-BR":
        "pqp vs Slack huddles: comparação por recurso | pqp",
      en:
        "pqp vs Slack huddles: feature by feature | pqp",
      es:
        "pqp vs Slack huddles: función por función | pqp",
    },
    description: {
      "pt-BR":
        "Como o pqp e o Slack huddles se comparam em tela compartilhada, watch party, código aberto e mais, com fonte e data em cada linha.",
      en:
        "How pqp and Slack huddles compare on screen share, watch party, open source and more, with a source and a date on every line.",
      es:
        "Cómo se comparan pqp y Slack huddles en pantalla compartida, watch party, código abierto y más, con fuente y fecha en cada línea.",
    },
  },
  "/vem": {
    canonicalPath: "/vem",
    title: {
      "pt-BR": "Vem pra pqp: traz a galera e a estrutura do teu Discord em dois minutos",
      en: "Come to pqp: bring your crew and your Discord layout in two minutes",
      es: "Ven a pqp: trae a tu banda y la estructura de tu Discord en dos minutos",
    },
    description: {
      "pt-BR":
        "Cola o link do template do teu Discord e a sala nasce igual no pqp: categorias, canais, cargos. Voz, tela com som e chat no navegador. De graça, código aberto, servidores de voz em São Paulo, Miami e Londres.",
      en: "Paste your Discord template link and your server's layout shows up on pqp: categories, channels, roles. Voice, screen share with sound and chat in the browser. Free, open source, voice servers in São Paulo, Miami and London.",
      es: "Pega el link de la plantilla de tu Discord y tu servidor aparece igualito en pqp: categorías, canales, roles. Voz, pantalla compartida con sonido y chat en el navegador. Gratis, de código abierto, con servidores de voz en São Paulo, Miami y Londres.",
    },
    image: {
      "pt-BR": "/images/og-vem.png",
      en: "/images/og-vem-en.png",
      es: "/images/og-vem-es.png",
    },
  },
  "/beta": {
    canonicalPath: "/beta",
    title: {
      "pt-BR": "Beta do iOS · pqp no iPhone",
      en: "iOS beta · pqp on iPhone",
      es: "Beta de iOS · pqp en iPhone",
    },
    description: {
      "pt-BR":
        "Acesso antecipado ao pqp no iPhone. Voz, texto e as telas que o pessoal compartilha, direto do bolso. Vagas pelo TestFlight, de graça e em beta aberto.",
      en: "Early access to pqp on iPhone. Voice, text, and the screens other people are sharing, from your pocket. Spots via TestFlight, free and in open beta.",
      es: "Acceso anticipado a pqp en iPhone. Voz, texto y las pantallas que comparte la gente, desde tu bolsillo. Lugares por TestFlight, gratis y en beta abierta.",
    },
  },
  "/android": {
    canonicalPath: "/android",
    title: {
      "pt-BR": "pqp no Android · Google Play",
      en: "pqp on Android · Google Play",
      es: "pqp en Android · Google Play",
    },
    description: {
      "pt-BR":
        "O pqp já está na Google Play. Baixa, autoriza as permissões de sempre e tá dentro. A voz funciona em toda sala, das pequenas às watch parties grandes. De graça.",
      en: "pqp is live on Google Play. Download it, allow the usual permissions, and you're in. Voice works in every room, from small ones to big watch parties. Free.",
      es: "pqp ya está en Google Play. Descárgalo, permite los permisos de siempre y ya estás dentro. La voz funciona en todas las salas, de las chiquitas a las watch parties grandes. Gratis.",
    },
  },
  "/download": {
    canonicalPath: "/download",
    title: {
      "pt-BR": "Baixar o pqp",
      en: "Download pqp",
      es: "Descargar pqp",
    },
    description: {
      "pt-BR":
        "App de desktop pra Windows, Mac e Linux, um beta de iPhone pelo TestFlight, e o app de Android na Google Play. O navegador continua funcionando sem instalar nada.",
      en: "Desktop app for Windows, Mac, and Linux, an iPhone beta on TestFlight, and the Android app on Google Play. The browser still works with nothing to install.",
      es: "App de escritorio para Windows, Mac y Linux, una beta para iPhone en TestFlight y la app de Android en Google Play. El navegador sigue funcionando sin instalar nada.",
    },
  },
  "/garanta": {
    canonicalPath: "/garanta",
    title: {
      "pt-BR": "Garante teu @ no pqp",
      en: "Claim your @ on pqp",
      es: "Asegura tu @ en pqp",
    },
    description: {
      "pt-BR":
        "pqp.gg/@tu, um nome só, quem chegar primeiro leva. De graça, e é teu.",
      en: "pqp.gg/@you, one name, first come, first served. Free, and yours.",
      es: "pqp.gg/@tú, un solo nombre, el primero que llega se lo queda. Gratis, y tuyo.",
    },
  },
  "/claim": {
    canonicalPath: "/garanta",
    title: {
      "pt-BR": "Garante teu @ no pqp",
      en: "Claim your @ on pqp",
      es: "Asegura tu @ en pqp",
    },
    description: {
      "pt-BR":
        "pqp.gg/@tu, um nome só, quem chegar primeiro leva. De graça, e é teu.",
      en: "pqp.gg/@you, one name, first come, first served. Free, and yours.",
      es: "pqp.gg/@tú, un solo nombre, el primero que llega se lo queda. Gratis, y tuyo.",
    },
  },
  "/watch-party": WATCH_PARTY_COPY,
  "/watchparty": WATCH_PARTY_COPY,
  "/streamers": STREAMERS_COPY,
  "/criadores": STREAMERS_COPY,
  "/privacy": {
    canonicalPath: "/privacy",
    title: {
      "pt-BR": "Política de privacidade · pqp",
      en: "Privacy policy · pqp",
    },
    description: {
      "pt-BR":
        "Como o pqp trata os seus dados: o que guardamos, por quê, e os seus direitos.",
      en: "How pqp handles your data: what we store, why, and your rights.",
    },
  },
  "/terms": {
    canonicalPath: "/terms",
    title: {
      "pt-BR": "Termos de uso · pqp",
      en: "Terms of service · pqp",
    },
    description: {
      "pt-BR": "Os termos para usar o serviço hospedado do pqp em pqp.gg.",
      en: "The terms for using the hosted pqp service at pqp.gg.",
    },
  },
  "/contact": CONTACT_COPY,
  "/contato": CONTACT_COPY,
  "/cookies": {
    canonicalPath: "/cookies",
    title: {
      "pt-BR": "Cookies · pqp",
      en: "Cookies · pqp",
    },
    description: {
      "pt-BR": "Quais cookies o pqp usa e para que servem.",
      en: "What cookies pqp uses and what they are for.",
    },
  },
  "/status": {
    canonicalPath: "/status",
    title: {
      "pt-BR": "Status · pqp",
      en: "Status · pqp",
    },
    description: {
      "pt-BR": "Status operacional do serviço hospedado do pqp, ao vivo.",
      en: "Live operational status for the hosted pqp service.",
    },
  },
};

/**
 * The homepage FAQ, duplicated from `home.faq.*` in the JSON catalogues and
 * served as FAQPage JSON-LD, in the page's own order (the `FAQ` list in
 * `pages/home/perguntas.tsx`): friends, history, free, phone, install, data,
 * future. Each answer is the plain text the page shows, so the page and the
 * search snippet say the same thing. Links sit on their own line under an
 * answer on the page (`home.faq.<id>.link`) and are not part of it. The phone
 * answer is `home.faq.phone.a.play`: the hosted site links its Google Play
 * listing (`playStoreUrl()` has a code default), and this middleware only
 * runs on the hosted site. Same truth rules as the other FAQs: product claims
 * only. The suite pins every string here against its JSON twin
 * (`marketing-meta.test.ts`), and `pages/home/faq-parity.test.tsx` pins it
 * against the rendered page.
 */
export const LANDING_FAQ: Record<
  MarketingLocale,
  { question: string; answer: string }[]
> = {
  "pt-BR": [
    {
      question: "E meus amigos que não saem do Discord?",
      answer:
        "Não precisam sair. Dá pra usar os dois ao mesmo tempo, e o Discord continua igual. Tu manda o link do convite no grupo, e quem clicar cria a conta em um minuto e entra pelo navegador, sem instalar nada.",
    },
    {
      question: "Perco o histórico?",
      answer:
        "O histórico continua no Discord, onde sempre esteve. A importação traz a estrutura do servidor: nome e ícone, categorias, canais na mesma ordem, cargos e permissões. Mensagens, anexos e membros não vêm junto, então a conversa no pqp começa do zero.",
    },
    {
      question: "É grátis mesmo?",
      answer:
        "Sim, é de graça, e não tem plano pago.",
    },
    {
      question: "Funciona no celular?",
      answer:
        "Funciona no navegador do celular. No Android, tem app na Google Play. No iPhone, o app está em beta pelo TestFlight.",
    },
    {
      question: "Precisa instalar alguma coisa?",
      answer:
        "Não. O pqp roda no navegador. Se preferir um app, tem pra Mac, Windows e Linux.",
    },
    {
      question: "O que o pqp coleta e onde ficam meus dados?",
      answer:
        "O pqp.gg hospedado usa análise de visitas sem cookies (Umami e Cloudflare Web Analytics), relatório de erros (Grafana Faro) e a tag do Google Ads, que usa cookies. Essa tag conta cadastros e informa as visualizações de página ao Google, que pode usar isso para remarketing. No pqp.gg, os dados ficam no nosso banco em São Paulo, com backups na América do Norte. Tu exporta os teus quando quiser e apaga a conta de dentro do app.",
    },
    {
      question: "E se o pqp acabar?",
      answer:
        "O código é aberto, sob a AGPL, e está público no GitHub. Tu pode exportar teus dados e rodar uma cópia do pqp na tua máquina.",
    },
  ],
  en: [
    {
      question: "What about my friends who won't leave Discord?",
      answer:
        "They don't have to leave. You can use both at the same time, and Discord stays exactly as it is. Drop the invite link in the group chat: whoever clicks it makes an account in a minute and joins from the browser, with nothing to install.",
    },
    {
      question: "Do I lose our chat history?",
      answer:
        "Your history stays on Discord, where it always was. The import brings the server's layout: name and icon, categories, channels in the same order, roles and permissions. Messages, attachments and members don't come along, so the conversation on pqp starts fresh.",
    },
    {
      question: "Is it really free?",
      answer:
        "Yes, it's free, and there's no paid plan.",
    },
    {
      question: "Does it work on my phone?",
      answer:
        "It works in your phone's browser. On Android, there's an app on Google Play. On iPhone, the app is in beta on TestFlight.",
    },
    {
      question: "Do I have to install anything?",
      answer:
        "No. pqp runs in the browser. If you'd rather have an app, there's one for Mac, Windows and Linux.",
    },
    {
      question: "What does pqp collect, and where does my data live?",
      answer:
        "Hosted pqp.gg uses cookie-less visit analytics (Umami and Cloudflare Web Analytics), error reports (Grafana Faro) and the Google Ads tag, which uses cookies. That tag counts sign-ups and reports page views to Google, which can use them for remarketing. On pqp.gg, your data lives in our database in São Paulo, with backups in North America. You can export yours whenever you want, and delete your account from inside the app.",
    },
    {
      question: "What if pqp shuts down?",
      answer:
        "The code is open source under the AGPL, and it's public on GitHub. You can export your data and run your own copy of pqp on your machine.",
    },
  ],
  "es": [
    {
      question: "¿Y mis amigos que no quieren salir de Discord?",
      answer:
        "No tienen que salirse. Pueden usar los dos al mismo tiempo, y Discord sigue igual. Mandas el link de invitación al grupo, y quien le dé clic crea su cuenta en un minuto y entra desde el navegador, sin instalar nada.",
    },
    {
      question: "¿Pierdo el historial?",
      answer:
        "El historial se queda en Discord, donde siempre estuvo. La importación trae la estructura del servidor: nombre e ícono, categorías, canales en el mismo orden, roles y permisos. Los mensajes, los archivos adjuntos y los miembros no vienen, así que la conversación en pqp empieza de cero.",
    },
    {
      question: "¿De verdad es gratis?",
      answer:
        "Sí, es gratis, y no hay plan de pago.",
    },
    {
      question: "¿Funciona en el celular?",
      answer:
        "Funciona en el navegador del celular. En Android, hay app en Google Play. En iPhone, la app está en beta a través de TestFlight.",
    },
    {
      question: "¿Hay que instalar algo?",
      answer:
        "No. pqp corre en el navegador. Si prefieres una app, hay para Mac, Windows y Linux.",
    },
    {
      question: "¿Qué recopila pqp y dónde quedan mis datos?",
      answer:
        "El pqp.gg alojado usa analítica de visitas sin cookies (Umami y Cloudflare Web Analytics), reportes de errores (Grafana Faro) y la etiqueta de Google Ads, que usa cookies. Esa etiqueta cuenta registros e informa a Google de las páginas vistas, y Google puede usarlas para remarketing. En pqp.gg, tus datos viven en nuestra base de datos en São Paulo, con respaldos en Norteamérica. Puedes exportar los tuyos cuando quieras y eliminar tu cuenta desde la app.",
    },
    {
      question: "¿Y si pqp se acaba?",
      answer:
        "El código es abierto, bajo la AGPL, y es público en GitHub. Puedes exportar tus datos y correr una copia de pqp en tu máquina.",
    },
  ],
};

/**
 * The homepage's server-bot question, duplicated from `home.faq.bot.*`: the
 * question and the four sentences its answer is built from (one of
 * `.a.actions` / `.a.replies`, then one of `.a.gradual` / `.a.everyone`,
 * joined by `botFaqAnswer`, the same join the page uses). It is served only
 * while the launch switches are on (`landingFaq`). Pinned against the
 * catalogues in `marketing-meta.test.ts`.
 */
// depends on PR#1188 shipping
export const LANDING_BOT_FAQ: Record<
  MarketingLocale,
  { question: string; answers: Record<BotFaqAnswerKey, string> }
> = {
  "pt-BR": {
    question: "O bot do servidor lê as nossas conversas?",
    answers: {
      "home.faq.bot.a.replies":
        "Só se quem cuida do servidor criar um bot, e só nos canais onde ele foi colocado. Quando alguém chama, ele lê as mensagens recentes daquele canal. Isso pode incluir imagens e, se a transcrição estiver ligada e quem gravou tiver permitido, mensagens de voz. Canal que o cargo dele não vê fica de fora. Quem processa é a Anthropic (Claude), e nada disso treina modelos.",
      "home.faq.bot.a.actions":
        "Só se quem cuida do servidor criar um bot, e só nos canais onde ele foi colocado. Quando alguém chama, ele lê as mensagens recentes daquele canal. Isso pode incluir imagens e, se a transcrição estiver ligada e quem gravou tiver permitido, mensagens de voz. Se tu pedir, ele também lê outros canais que tu e ele podem ver. Canal que o cargo dele não vê fica de fora. Quem processa é a Anthropic (Claude), e nada disso treina modelos.",
      "home.faq.bot.a.gradual": "Ele é novo, está em beta e chega servidor por servidor.",
      "home.faq.bot.a.everyone": "Ele é novo e está em beta.",
    },
  },
  en: {
    question: "Does the server bot read our chats?",
    answers: {
      "home.faq.bot.a.replies":
        "Only if whoever runs the server creates a bot, and only in the channels where it was added. When someone calls it, it reads that channel's recent messages. That can include images and, if transcription is on and whoever recorded them allowed it, voice messages. A channel its role can't see stays out. Anthropic (Claude) processes it, and none of it trains models.",
      "home.faq.bot.a.actions":
        "Only if whoever runs the server creates a bot, and only in the channels where it was added. When someone calls it, it reads that channel's recent messages. That can include images and, if transcription is on and whoever recorded them allowed it, voice messages. If you ask, it also reads other channels that both you and it can see. A channel its role can't see stays out. Anthropic (Claude) processes it, and none of it trains models.",
      "home.faq.bot.a.gradual": "It's new, in beta, and rolling out server by server.",
      "home.faq.bot.a.everyone": "It's new and in beta.",
    },
  },
  es: {
    question: "¿El bot del servidor lee nuestras conversaciones?",
    answers: {
      "home.faq.bot.a.replies":
        "Solo si quien administra el servidor crea un bot, y solo en los canales donde lo agregaron. Cuando alguien lo llama, lee los mensajes recientes de ese canal. Eso puede incluir imágenes y, si la transcripción está activada y quien grabó lo permitió, mensajes de voz. El canal que su rol no ve queda fuera. Lo procesa Anthropic (Claude), y nada de eso entrena modelos.",
      "home.faq.bot.a.actions":
        "Solo si quien administra el servidor crea un bot, y solo en los canales donde lo agregaron. Cuando alguien lo llama, lee los mensajes recientes de ese canal. Eso puede incluir imágenes y, si la transcripción está activada y quien grabó lo permitió, mensajes de voz. Si se lo pides, también lee otros canales que tú y él pueden ver. El canal que su rol no ve queda fuera. Lo procesa Anthropic (Claude), y nada de eso entrena modelos.",
      "home.faq.bot.a.gradual": "Es nuevo, está en beta y llega servidor por servidor.",
      "home.faq.bot.a.everyone": "Es nuevo y está en beta.",
    },
  },
};

/** Where the bot question goes in `LANDING_FAQ`: right after the data question (index 5). */
const LANDING_BOT_FAQ_AT = 6;

/**
 * The "/" FAQ as the JSON-LD serves it: `LANDING_FAQ`, plus the server-bot
 * question after the data question while the launch switches are on. The
 * claims are read at call time, so the edge and the tests follow the switch.
 */
export function landingFaq(
  locale: MarketingLocale,
  claims: ServerBotClaims | null = serverBotClaims(),
): { question: string; answer: string }[] {
  const faq = LANDING_FAQ[locale];
  if (!claims) return faq;
  const bot = LANDING_BOT_FAQ[locale];
  return [
    ...faq.slice(0, LANDING_BOT_FAQ_AT),
    { question: bot.question, answer: botFaqAnswer((key) => bot.answers[key], claims) },
    ...faq.slice(LANDING_BOT_FAQ_AT),
  ];
}

/**
 * The `/vs-discord` FAQ, duplicated from `vsDiscord.faq.*` in the JSON
 * catalogues and served as FAQPage JSON-LD, in the page's own order. Same truth
 * rules as the page: product claims only, nothing about another company's
 * conduct. The test suite pins every string here against its JSON twin.
 */
export const VS_DISCORD_FAQ: Record<
  MarketingLocale,
  { question: string; answer: string }[]
> = {
  "pt-BR": [
    {
      question: "Dá pra trazer o meu servidor do Discord?",
      answer:
        "Dá pra trazer o layout: cola um link de template discord.new e o pqp recria categorias, canais e permissões principais. Mensagens, membros e emojis personalizados não vêm junto.",
    },
    {
      question: "Posso usar o pqp e o Discord ao mesmo tempo?",
      answer:
        "Pode. Muita turma fica com os dois: o Discord pro que já era, o pqp pra call e pra tela. Nada do que tu faz no pqp mexe no teu Discord.",
    },
    {
      question: "Como compartilho a tela com som?",
      answer:
        "No Chrome ou no Edge, compartilha uma aba e marca a opção de compartilhar o áudio da aba. No Windows a tela inteira também leva o som. No navegador do Mac a tela inteira vai sem som, e no Firefox e no Safari também. O app de desktop manda o som do computador no Windows 11, no macOS 14.2 ou mais novo e no Linux.",
    },
    {
      question: "O pqp é grátis mesmo? Qual é a pegadinha?",
      answer:
        "Grátis e de código aberto (AGPL-3.0), sem plano pago. Dá pra usar o serviço hospedado no pqp.gg ou rodar a tua cópia, que hoje precisa de Postgres e de uma conta Clerk tua. A pegadinha é ser beta: vai ter aresta, o ecossistema de bots é pequeno e o app de iPhone ainda está no TestFlight.",
    },
  ],
  en: [
    {
      question: "Can I bring my Discord server?",
      answer:
        "You can bring the layout: paste a discord.new template link and pqp recreates categories, channels and the main permissions. Messages, members and custom emoji do not come along.",
    },
    {
      question: "Can I use pqp and Discord at the same time?",
      answer:
        "You can. Plenty of groups keep both: Discord for what it already was, pqp for the call and the screen. Nothing you do on pqp touches your Discord.",
    },
    {
      question: "How do I share a screen with sound?",
      answer:
        "In Chrome or Edge, share a tab and tick the option to share the tab's audio. On Windows a whole screen carries sound too. In the browser, a whole screen on a Mac has no sound, and neither do Firefox and Safari. The desktop app sends the computer's sound on Windows 11, macOS 14.2 or newer and Linux.",
    },
    {
      question: "Is pqp really free? What's the catch?",
      answer:
        "Free and open source (AGPL-3.0), with no paid plan. Use the hosted service at pqp.gg or run your own copy, which today needs Postgres and your own Clerk account. The catch is that it is a beta: expect rough edges, the bot ecosystem is small and the iPhone app is still on TestFlight.",
    },
  ],
  es: [
    {
      question: "¿Puedo traer mi servidor de Discord?",
      answer:
        "Puedes traer el layout: pega un link de plantilla de discord.new y pqp recrea categorías, canales y permisos principales. Los mensajes, los miembros y los emojis personalizados no se vienen.",
    },
    {
      question: "¿Puedo usar pqp y Discord al mismo tiempo?",
      answer:
        "Claro. Muchos grupos se quedan con los dos: Discord para lo de siempre, pqp para la llamada y la pantalla. Nada de lo que haces en pqp toca tu Discord.",
    },
    {
      question: "¿Cómo comparto la pantalla con sonido?",
      answer:
        "En Chrome o Edge, comparte una pestaña y activa la opción de compartir el audio de la pestaña. En Windows la pantalla completa también lleva el sonido. En el navegador, la pantalla completa en Mac va sin sonido, y en Firefox y Safari también. La app de escritorio manda el sonido de la computadora en Windows 11, macOS 14.2 o más nuevo y Linux.",
    },
    {
      question: "¿pqp de verdad es gratis? ¿Cuál es el truco?",
      answer:
        "Gratis y de código abierto (AGPL-3.0), sin plan de pago. Usa el servicio alojado en pqp.gg o corre tu propia copia, que hoy necesita Postgres y tu propia cuenta de Clerk. El truco es que es beta: va a haber detalles, el ecosistema de bots es chico y la app de iPhone sigue en TestFlight.",
    },
  ],
};

/**
 * The `/tela` FAQ, duplicated from `tela.faq.*` in the JSON catalogues and
 * served as FAQPage JSON-LD, in the page's own order. Same truth rules as the
 * page: product claims only, no App Store claim. The suite pins every string
 * here against its JSON twin.
 */
export const TELA_FAQ: Record<
  MarketingLocale,
  { question: string; answer: string }[]
> = {
  "pt-BR": [
    {
      question: "O som do que eu compartilho vai junto?",
      answer:
        "Vai no Chrome e no Edge: ao compartilhar uma aba, marca a opção de compartilhar o áudio. No Windows a tela inteira também leva o som. No navegador do Mac a tela inteira vai sem som, e no Firefox e no Safari também. O app de desktop manda o som do computador no Windows 11, no macOS 14.2 ou mais novo e no Linux.",
    },
    {
      question: "Precisa baixar alguma coisa?",
      answer:
        "Não. O pqp roda no navegador, no computador e no celular. Se quiser app, tem pra desktop, pra Android na Google Play e um beta de iPhone pelo TestFlight. Nenhum é obrigatório.",
    },
    {
      question: "Quantas pessoas podem compartilhar tela numa sala?",
      answer:
        "Numa call direta, duas ao mesmo tempo. No servidor de voz, pra onde vão as salas maiores, não tem número fixo. Cada tela tem o seu botão de tela cheia. Na voz cabe a galera toda: já rodou watch party com mais de cem pessoas na mesma sala.",
    },
    {
      question: "É de graça?",
      answer:
        "Sim. O pqp é código aberto sob a AGPL (github.com/rafaelcg/pqp). Usa o serviço hospedado no pqp.gg de graça, ou roda a tua própria cópia.",
    },
    {
      question: "Tem no celular?",
      answer:
        "O app de Android já está na Google Play, em pqp.gg/android. No iPhone, pelo TestFlight em pqp.gg/beta. O navegador continua funcionando nos dois.",
    },
    {
      question: "O que o pqp guarda sobre mim?",
      answer:
        "Menos do que tu imagina, e tudo está listado em linguagem simples na política de privacidade em pqp.gg/privacy. O pqp.gg hospedado usa analytics sem cookie (Umami e Cloudflare Web Analytics), relatório de erros (Grafana Faro) e a tag do Google Ads, que conta cadastros e informa as visualizações de página ao Google, que pode usar isso para remarketing.",
    },
  ],
  en: [
    {
      question: "Does the sound of what I share go along?",
      answer:
        "It does in Chrome and Edge: when you share a tab, tick the option to share the audio. On Windows a whole screen carries sound too. In the browser, a whole screen on a Mac has no sound, and neither do Firefox and Safari. The desktop app sends the computer's sound on Windows 11, macOS 14.2 or newer and Linux.",
    },
    {
      question: "Do I need to download anything?",
      answer:
        "No. pqp runs in the browser, on a computer and on a phone. If you want an app, there is one for desktop, Android on Google Play, and an iPhone beta on TestFlight. None of them is required.",
    },
    {
      question: "How many people can share a screen in one room?",
      answer:
        "Two at the same time in a direct call. On the voice server, where bigger rooms go, there is no fixed number. Each screen has its own fullscreen button. Voice holds the whole room: one has already run a watch party with more than a hundred people in it.",
    },
    {
      question: "Is it free?",
      answer:
        "Yes. pqp is open source under the AGPL (github.com/rafaelcg/pqp). Use the hosted service at pqp.gg for free, or run your own copy.",
    },
    {
      question: "Does it work on a phone?",
      answer:
        "The Android app is live on Google Play, at pqp.gg/android. On iPhone, TestFlight at pqp.gg/beta. The browser still works on both.",
    },
    {
      question: "What do you keep about me?",
      answer:
        "Less than you would expect, and all of it is listed in plain language in the privacy policy at pqp.gg/privacy. Hosted pqp.gg uses cookie-less analytics (Umami and Cloudflare Web Analytics), error reports (Grafana Faro), and the Google Ads tag, which counts sign-ups and reports page views to Google, which can use them for remarketing.",
    },
  ],
  es: [
    {
      question: "¿Se escucha el sonido de lo que comparto?",
      answer:
        "Sí, en Chrome o en Edge: cuando compartes una pestaña, activa la opción de compartir el audio. En Windows la pantalla completa también lleva el sonido. En el navegador, la pantalla completa en Mac va sin sonido, y en Firefox y Safari también. La app de escritorio manda el sonido de la computadora en Windows 11, macOS 14.2 o más nuevo y Linux.",
    },
    {
      question: "¿Tengo que descargar algo?",
      answer:
        "No. pqp corre en el navegador, en la computadora y en el celular. Si quieres una app, hay para escritorio, Android en Google Play y una beta de iPhone en TestFlight. Ninguna es obligatoria.",
    },
    {
      question: "¿Cuántas personas pueden compartir pantalla en una sala?",
      answer:
        "En una llamada directa, dos al mismo tiempo. En el servidor de voz, adonde van las salas más grandes, no hay un número fijo. Cada pantalla tiene su botón de pantalla completa. En la voz cabe toda la sala: ya hubo una watch party con más de cien personas.",
    },
    {
      question: "¿Es gratis?",
      answer:
        "Sí. pqp es de código abierto bajo la AGPL (github.com/rafaelcg/pqp). Usa gratis el servicio alojado en pqp.gg, o corre tu propia copia.",
    },
    {
      question: "¿Funciona en el celular?",
      answer:
        "La app de Android ya está en Google Play, en pqp.gg/android. En iPhone, TestFlight en pqp.gg/beta. El navegador sigue funcionando en los dos.",
    },
    {
      question: "¿Qué guardan sobre mí?",
      answer:
        "Menos de lo que te imaginas, y todo está explicado en lenguaje sencillo en la política de privacidad en pqp.gg/privacy. El pqp.gg alojado usa analítica sin cookies (Umami y Cloudflare Web Analytics), reportes de errores (Grafana Faro) y la etiqueta de Google Ads, que cuenta registros e informa a Google de las páginas vistas, y Google puede usarlas para remarketing.",
    },
  ],
};

/**
 * The `/compare` FAQ, duplicated from `compare.faq.*` in the JSON catalogues and
 * served as FAQPage JSON-LD, in the page's own order (`COMPARE_FAQ_IDS` in
 * `pages/compare-page.tsx`). Features only, with the day the sources were read.
 * The suite pins every string here against its JSON twin.
 */
export const COMPARE_FAQ: Record<
  MarketingLocale,
  { question: string; answer: string }[]
> = {
  "pt-BR": [
    {
      question: "Qual é a melhor alternativa ao Discord?",
      answer:
        "Depende do que tu precisa. Se é ecossistema de bots e apps em todas as plataformas, o próprio Discord segue na frente. Se é código aberto com foco em auto-hospedagem, olha o Stoat. Se é tela compartilhada com som no navegador, watch party e trazer o layout do Discord, o pqp, que é grátis, de código aberto e ainda é beta. A tabela tem cada recurso com fonte e data.",
    },
    {
      question: "Qual dessas alternativas compartilha a tela com som?",
      answer:
        "O pqp leva o som da aba no Chrome e no Edge, e o da tela inteira no Windows; o app de desktop também manda o som do computador no macOS 14.2 ou mais novo e no Linux. O Stoat tem a opção Compartilhar áudio. O TeamSpeak 6 tem ajuste de áudio no compartilhamento, que está em beta. Os huddles do Slack deixam levar o áudio do sistema no desktop. Do Discord não conseguimos verificar: a central de ajuda não abriu pra gente em 16 de outubro de 2026.",
    },
    {
      question: "Alguma importa o layout de um servidor do Discord?",
      answer:
        "O pqp importa: cola um link de template discord.new e ele recria categorias, canais e as permissões principais, sem mensagens nem membros. Para o Stoat só achamos uma ferramenta de terceiros. Outros projetos fora da tabela, como o Armada, também têm importação (post do Soapbox de 4 de agosto de 2026). TeamSpeak e Slack: não verificado.",
    },
    {
      question: "Dá pra rodar o pqp na minha própria máquina?",
      answer:
        "Dá, mas hoje precisa de Postgres e de uma conta Clerk tua: ainda não existe um caminho sem Clerk. O serviço hospedado em pqp.gg continua sendo o jeito mais simples.",
    },
  ],
  en: [
    {
      question: "What is the best Discord alternative?",
      answer:
        "It depends on what you need. For a bot and app ecosystem on every platform, Discord itself stays ahead. For open source focused on self-hosting, look at Stoat. For screen share with sound in the browser, a watch party and bringing your Discord layout, pqp, which is free, open source and still a beta. The table has every feature with a source and a date.",
    },
    {
      question: "Which of these alternatives shares the screen with sound?",
      answer:
        "pqp carries tab sound in Chrome and Edge, and whole-screen sound on Windows; its desktop app also sends the computer's sound on macOS 14.2 or newer and Linux. Stoat has a Share Audio option. TeamSpeak 6 has an audio setting in its sharing, which is in beta. Slack huddles let you share system audio on desktop. For Discord we could not verify: its help center would not open for us on 16 October 2026.",
    },
    {
      question: "Does any of them import a Discord server's layout?",
      answer:
        "pqp does: paste a discord.new template link and it recreates categories, channels and the main permissions, without messages or members. For Stoat we only found a third-party tool. Other projects outside the table, such as Armada, also have an import (Soapbox post of 4 August 2026). TeamSpeak and Slack: not verified.",
    },
    {
      question: "Can I run pqp on my own machine?",
      answer:
        "You can, but today it needs Postgres and your own Clerk account: there is no Clerk-free path yet. The hosted service at pqp.gg is still the simplest way.",
    },
  ],
  es: [
    {
      question: "¿Cuál es la mejor alternativa a Discord?",
      answer:
        "Depende de lo que necesites. Para un ecosistema de bots y apps en todas las plataformas, el propio Discord sigue adelante. Para código abierto enfocado en el autoalojamiento, mira Stoat. Para pantalla con sonido en el navegador, watch party y traer el layout de Discord, pqp, que es gratis, de código abierto y todavía es beta. La tabla tiene cada función con fuente y fecha.",
    },
    {
      question: "¿Cuál de estas alternativas comparte la pantalla con sonido?",
      answer:
        "pqp lleva el sonido de la pestaña en Chrome y Edge, y el de la pantalla completa en Windows; su app de escritorio también manda el sonido de la computadora en macOS 14.2 o más nuevo y Linux. Stoat tiene la opción Compartir audio. TeamSpeak 6 tiene un ajuste de audio al compartir, que está en beta. Los huddles de Slack permiten llevar el audio del sistema en el escritorio. De Discord no pudimos verificar: su centro de ayuda no nos abrió el 16 de octubre de 2026.",
    },
    {
      question: "¿Alguna importa el layout de un servidor de Discord?",
      answer:
        "pqp sí: pega un link de plantilla de discord.new y recrea categorías, canales y los permisos principales, sin mensajes ni miembros. Para Stoat solo encontramos una herramienta de terceros. Otros proyectos fuera de la tabla, como Armada, también tienen importación (post de Soapbox del 4 de agosto de 2026). TeamSpeak y Slack: no verificado.",
    },
    {
      question: "¿Puedo correr pqp en mi propia máquina?",
      answer:
        "Puedes, pero hoy necesita Postgres y tu propia cuenta de Clerk: todavía no hay un camino sin Clerk. El servicio alojado en pqp.gg sigue siendo la forma más simple.",
    },
  ],
};

/**
 * The `/vem` FAQ, duplicated from `vem.faq.*` in the JSON catalogues and served
 * as FAQPage JSON-LD, in the page's own order (`VEM_FAQ_IDS` in
 * `pages/vem-page.tsx`). The suite pins every string here against its twin.
 */
export const VEM_FAQ: Record<
  MarketingLocale,
  { question: string; answer: string }[]
> = {
  "pt-BR": [
    {
      question: "Meus amigos não vão mudar.",
      answer:
        "Não precisam mudar. Precisam clicar num link. A sala deles nasce igual aqui, com os mesmos canais e os mesmos cargos, e o convite abre no navegador. Muita turma mantém os dois: o Discord pra o que já era, o pqp pra call e pra tela. Quando a call é melhor de um lado, a galera vai sozinha.",
    },
    {
      question: "Isso é seguro?",
      answer:
        "É um site: não instala nada. Chamada em DM é direta entre as pessoas, e call pequena em servidor pequeno também. O resto passa por um servidor de voz nosso, em São Paulo, Miami ou Londres, o mais perto de onde está a maioria do pessoal daquele servidor. A tua conta mora no nosso servidor em São Paulo. Tu apaga a conta de dentro do app e exporta os teus dados quando quiser. Bloqueio, denúncia e automod existem. O código é público se tu quiser olhar, e não precisa ler pra usar. O pqp é pra maiores de 18.",
    },
    {
      question: "É de graça mesmo? Qual é a pegadinha?",
      answer:
        "Não tem plano pago hoje e não tem limite artificial de sala. O projeto é código aberto sob AGPL, então o que existe continua existindo pra quem roda a própria cópia. Dá pra doar pra ajudar na hospedagem, e doar não desbloqueia nada. A pegadinha é ser beta: vai ter aresta, e a gente conserta em público.",
    },
    {
      question: "E os bots?",
      answer:
        "Webhook de entrada compatível com o do Discord (o que posta lá, posta aqui), webhook de saída pra quem quer automatizar, e comandos nativos: /roll, /flip, /draw, /poll, fila de música. Loja de bots ainda não tem. Se o teu servidor vive de bot, é a coisa mais honesta que a gente pode te dizer.",
    },
    {
      question: "E as minhas mensagens?",
      answer:
        "Ficam no Discord. O template não carrega mensagem, e o pqp não pede login na tua conta de lá. O que nasce aqui é a estrutura; a conversa começa do zero, com a galera que chegar. As mensagens do pqp são tuas: busca, exporta, apaga.",
    },
    {
      question: "Preciso instalar alguma coisa?",
      answer:
        "Não. Funciona no navegador, no computador e no celular. Tem app de desktop pra Mac, Windows e Linux, o app de Android na Google Play, e um beta de iPhone pelo TestFlight, se tu preferir.",
    },
    {
      question: "Quantas pessoas cabem numa call?",
      answer:
        "A sala inteira. Centenas de pessoas já assistiram junto numa sala só no pqp.gg. Uma cópia auto-hospedada sem servidor de mídia fica em torno de oito por canal.",
    },
    {
      question: "E se eu quiser voltar?",
      answer:
        "Volta. O Discord não mudou em nada. E a tua comunidade do pqp exporta quando tu quiser.",
    },
  ],
  en: [
    {
      question: "My friends won't move.",
      answer:
        "They don't have to move. They have to click a link. Their room is born here with the same channels and the same roles, and the invite opens in the browser. Plenty of groups keep both: Discord for what it already was, pqp for the call and the screen. When the call is better on one side, people drift there on their own.",
    },
    {
      question: "Is it safe?",
      answer:
        "It is a website: nothing to install. DM calls go direct between people, and so do small calls in small servers. The rest go through a voice server we run, in São Paulo, Miami or London, whichever is closest to where most of that server's people are. Your account lives on our server in São Paulo. You delete your account from inside the app and export your data whenever you want. Blocking, reports and automod exist. The code is public if you want to look, and you don't need to read it to use it. pqp is for adults, 18 and over.",
    },
    {
      question: "Is it really free? What's the catch?",
      answer:
        "There is no paid plan today and no artificial room limit. The project is open source under the AGPL, so what exists keeps existing for anyone who runs their own copy. You can donate to help with hosting, and donating unlocks nothing. The catch is that it is a beta: there will be rough edges, and we fix them in public.",
    },
    {
      question: "What about bots?",
      answer:
        "Incoming webhooks compatible with Discord's (what posts there posts here), outgoing webhooks for anyone who wants to automate, and built-in commands: /roll, /flip, /draw, /poll, a music queue. No bot store yet. If your server runs on bots, that is the most honest thing we can tell you.",
    },
    {
      question: "What about my messages?",
      answer:
        "They stay on Discord. A template carries no messages, and pqp never asks to log into your account there. What is born here is the structure; the conversation starts fresh with whoever shows up. Messages on pqp are yours: search them, export them, delete them.",
    },
    {
      question: "Do I have to install anything?",
      answer:
        "No. It works in the browser, on the computer and on the phone. There is a desktop app for Mac, Windows and Linux, the Android app on Google Play, and an iPhone beta on TestFlight, if you prefer.",
    },
    {
      question: "How many people fit in a call?",
      answer:
        "The whole room. Hundreds of people have already watched together in one room on pqp.gg. A self-hosted copy with no media server sits around eight per channel.",
    },
    {
      question: "What if I want to go back?",
      answer:
        "Go back. Discord was never touched. And your pqp community exports whenever you want.",
    },
  ],
  es: [
    {
      question: "Mis amigos no se van a cambiar.",
      answer:
        "No tienen que cambiarse. Tienen que darle clic a un link. Su sala aparece igualita aquí, con los mismos canales y los mismos roles, y la invitación abre en el navegador. Muchos grupos se quedan con los dos: Discord para lo de siempre, pqp para la llamada y la pantalla. Cuando la llamada está mejor de un lado, la gente se va solita.",
    },
    {
      question: "¿Es seguro?",
      answer:
        "Es un sitio web: no instalas nada. Las llamadas de mensajes directos son directas entre las personas, y las llamadas chicas de servidores chicos también. El resto pasa por un servidor de voz nuestro, en São Paulo, Miami o Londres, el más cercano a donde está la mayoría de la gente de ese servidor. Tu cuenta vive en nuestro servidor en São Paulo. Borras tu cuenta desde la app y exportas tus datos cuando quieras. Hay bloqueo, reportes y automod. El código es público si quieres echarle un ojo, y no necesitas leerlo para usarlo. pqp es para mayores de 18.",
    },
    {
      question: "¿De verdad es gratis? ¿Cuál es el truco?",
      answer:
        "Hoy no hay plan de pago ni límite artificial de sala. El proyecto es de código abierto bajo AGPL, así que lo que existe sigue existiendo para quien corra su propia copia. Puedes donar para ayudar con el hosting, y donar no desbloquea nada. El truco es que es beta: va a haber detalles, y los arreglamos en público.",
    },
    {
      question: "¿Y los bots?",
      answer:
        "Webhooks de entrada compatibles con los de Discord (lo que publica allá, publica aquí), webhooks de salida para quien quiera automatizar, y comandos integrados: /roll, /flip, /draw, /poll, cola de música. Tienda de bots todavía no hay. Si tu servidor vive de bots, esto es lo más honesto que te podemos decir.",
    },
    {
      question: "¿Y mis mensajes?",
      answer:
        "Se quedan en Discord. La plantilla no trae mensajes, y pqp nunca te pide entrar a tu cuenta de allá. Lo que nace aquí es la estructura; la conversación empieza de cero, con la banda que vaya llegando. Tus mensajes en pqp son tuyos: búscalos, expórtalos, bórralos.",
    },
    {
      question: "¿Tengo que instalar algo?",
      answer:
        "No. Funciona en el navegador, en la computadora y en el celular. Hay una app de escritorio para Mac, Windows y Linux, la app de Android en Google Play, y una beta para iPhone en TestFlight, si prefieres.",
    },
    {
      question: "¿Cuántas personas caben en una llamada?",
      answer:
        "La sala entera. Cientos de personas ya vieron algo juntas en una sola sala en pqp.gg. Una copia autoalojada sin servidor de medios anda por las ocho personas por canal.",
    },
    {
      question: "¿Y si me quiero regresar?",
      answer:
        "Te regresas. Tu Discord no cambió en nada. Y tu comunidad de pqp se exporta cuando quieras.",
    },
  ],
};

/**
 * The `/streamers` FAQ, duplicated from `streamersPage.faq.*` in the JSON
 * catalogues and served as FAQPage JSON-LD, in the page's own order
 * (`STREAMERS_FAQ_IDS` in `pages/streamers-page.tsx`). The answers say what is
 * true today, and about what a person shows they say only "what you have the
 * right to": the presenter is responsible for it, as the terms say. The suite
 * pins every string here against its twin.
 */
export const STREAMERS_FAQ: Record<
  MarketingLocale,
  { question: string; answer: string }[]
> = {
  "pt-BR": [
    {
      question: "O que eu posso mostrar?",
      answer:
        "O que tu tem direito de mostrar. Quem apresenta é responsável pelo que compartilha, como está nos termos de uso.",
    },
    {
      question: "Como o que eu vou mostrar entra na sessão?",
      answer:
        "Pelo compartilhamento de tela, como numa call. No Chrome ou no Edge, compartilha uma aba e marca a opção de compartilhar o áudio da aba, que é o que leva o som pra quem assiste. No navegador do Mac, só a aba leva o som; o app de desktop também manda o som do computador no macOS 14.2 ou mais novo.",
    },
    {
      question: "Faço live na Twitch ao mesmo tempo. Como acerto o OBS?",
      answer:
        "A imagem no pqp chega uns segundos depois do que tu vê, e a tua live também tem atraso. Pra tua reação não chegar antes da cena, coloca um atraso no OBS, em Configurações, Avançado, Atraso da transmissão. Começa com uns 9 segundos e pede pra alguém da moderação olhar a live e a sala lado a lado nos primeiros minutos. Esse atraso só muda com o OBS fora do ar. Se quiser a sala do pqp na cena, adiciona a janela do navegador como Captura de janela.",
    },
    {
      question: "Quanta gente aguenta?",
      answer:
        "Quem assiste não ocupa lugar na call, então o tamanho da sala não é o limite. A maior sessão até agora passou de cem pessoas assistindo junto.",
    },
    {
      question: "Quanto custa?",
      answer:
        "Nada. O pqp é de graça e de código aberto, sem plano pago. Dá pra apoiar o projeto com uma doação, e doar não libera nada, nem a watch party.",
    },
    {
      question: "Do que eu preciso pra apresentar?",
      answer:
        "De um computador com Chrome ou Edge. Quem assiste pode estar no celular.",
    },
    {
      question: "Como eu peço ajuda?",
      answer:
        "Manda um e-mail pra contato@pqp.gg. Respondemos por lá, e se for a tua primeira sessão dá pra combinar um ensaio antes.",
    },
  ],
  en: [
    {
      question: "What can I show?",
      answer:
        "What you have the right to show. Whoever presents is responsible for what they share, as the terms of service say.",
    },
    {
      question: "How does what I show get into the session?",
      answer:
        "Through screen sharing, the same as in a call. In Chrome or Edge, share a tab and tick the option to share the tab's audio, which is what carries the sound to the people watching. In a Mac browser only a tab carries sound; the desktop app also sends the computer's sound on macOS 14.2 or newer.",
    },
    {
      question: "I stream on Twitch at the same time. How do I set up OBS?",
      answer:
        "The picture on pqp arrives a few seconds after you see it, and your stream has its own delay too. So your reaction does not land before the scene, add a delay in OBS under Settings, Advanced, Stream Delay. Start with about 9 seconds and ask one of your mods to watch the stream and the room side by side for the first few minutes. That delay only changes while OBS is not live. If you want the pqp room in your scene, add the browser window as a Window Capture.",
    },
    {
      question: "How many people can watch?",
      answer:
        "People watching do not take a seat in the call, so the size of the room is not the limit. The biggest session so far went past a hundred people watching together.",
    },
    {
      question: "What does it cost?",
      answer:
        "Nothing. pqp is free and open source, with no paid plan. You can support the project with a donation, and donating unlocks nothing, watch parties included.",
    },
    {
      question: "What do I need to present?",
      answer:
        "A computer with Chrome or Edge. The people watching can be on a phone.",
    },
    {
      question: "How do I get help?",
      answer:
        "Email contato@pqp.gg. We answer there, and if it is your first session we can set up a rehearsal before it.",
    },
  ],
  es: [
    {
      question: "¿Qué puedo mostrar?",
      answer:
        "Lo que tengas derecho a mostrar. Quien presenta es responsable de lo que comparte, como dicen los términos de uso.",
    },
    {
      question: "¿Cómo entra a la sesión lo que voy a mostrar?",
      answer:
        "Con compartir pantalla, igual que en una llamada. En Chrome o en Edge, comparte una pestaña y activa la opción de compartir el audio de la pestaña, que es lo que lleva el sonido a quien mira. En el navegador de Mac, solo la pestaña lleva el sonido; la app de escritorio también manda el sonido de la computadora en macOS 14.2 o más nuevo.",
    },
    {
      question: "Hago stream en Twitch al mismo tiempo. ¿Cómo configuro OBS?",
      answer:
        "La imagen en pqp llega unos segundos después de lo que tú ves, y tu stream también tiene retraso. Para que tu reacción no llegue antes de la escena, pon un retraso en OBS, en Configuración, Avanzado, Retraso de la transmisión. Empieza con unos 9 segundos y pídele a alguien de tu moderación que mire el stream y la sala lado a lado los primeros minutos. Ese retraso solo cambia con OBS fuera del aire. Si quieres la sala de pqp en tu escena, agrega la ventana del navegador como Captura de ventana.",
    },
    {
      question: "¿Cuánta gente aguanta?",
      answer:
        "Quien mira no ocupa lugar en la llamada, así que el tamaño de la sala no es el límite. La sesión más grande hasta ahora pasó de cien personas viendo juntas.",
    },
    {
      question: "¿Cuánto cuesta?",
      answer:
        "Nada. pqp es gratis y de código abierto, sin plan de pago. Puedes apoyar el proyecto con una donación, y donar no desbloquea nada, tampoco la watch party.",
    },
    {
      question: "¿Qué necesito para presentar?",
      answer:
        "Una computadora con Chrome o Edge. Quien mira puede estar en el celular.",
    },
    {
      question: "¿Cómo pido ayuda?",
      answer:
        "Escribe a contato@pqp.gg. Te respondemos por ahí, y si es tu primera sesión podemos hacer un ensayo antes.",
    },
  ],
};

/** `&`, `<`, `>` and `"` — everything that can escape an attribute. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * The structured data a page can honestly claim.
 *
 * Every page carries the WebSite node, and now an Organization node beside
 * it: one stable identity for the publisher, independent of which page a
 * crawler landed on first, with `sameAs` pointing at the other place the same
 * product answers for itself: the source repository this codebase lives in,
 * and the Play listing (the same URL as `PLAY_STORE_LISTING_URL` in
 * `lib/play-store.ts`), public since 2026-09-28.
 * `sameAs` is for pages anyone can already land on, so the App Store is
 * absent: TestFlight is a beta enrollment, not a public listing.
 *
 * The home page adds SoftwareApplication (the page is the product), mirroring
 * what the shipped `index.html` says (`applicationCategory`, a zero-price
 * Offer), with the same `sameAs`. It also adds a FAQPage whose questions are
 * the ones its FAQ section renders (`landingFaq`: the seven of `LANDING_FAQ`,
 * plus the server-bot question only while the launch switches are on). `/vs-discord` adds
 * FAQPage too, built the same way: the questions are the FAQ section actually
 * rendered on the page. That is schema for copy a visitor can read, never
 * schema alone. `/tela` does the same with its own seven.
 */
const ORGANIZATION_SAME_AS = [
  "https://github.com/rafaelcg/pqp",
  "https://play.google.com/store/apps/details?id=gg.pqp.app",
];

/**
 * Where pqp runs, for `SoftwareApplication.operatingSystem`. The home page's
 * install and phone answers (`home.faq.install.a`, `home.faq.phone.a.play`)
 * name the same set: the browser, the Electron builds for Mac, Windows and
 * Linux, the iPhone TestFlight beta and the Android app on Google Play.
 * `client/index.html` carries the same string for every page the edge does
 * not rewrite, and `marketing-meta.test.ts` keeps the two equal.
 */
export const SOFTWARE_OPERATING_SYSTEMS = "Web, Windows, macOS, Linux, Android, iOS";

/** `compare.matrix.caption`, duplicated; pinned by `marketing-meta.test.ts`. */
const COMPARE_TABLE_NAME: LocalizedText = {
  "pt-BR":
    "Comparação por recurso entre pqp, Discord, Stoat, TeamSpeak 6 e huddles do Slack, com fonte e data",
  en: "Feature comparison of pqp, Discord, Stoat, TeamSpeak 6 and Slack huddles, with sources and dates",
  es: "Comparación por función entre pqp, Discord, Stoat, TeamSpeak 6 y los huddles de Slack, con fuente y fecha",
};

/** The products each comparison page's table covers, for `Table.about`. */
const COMPARE_ABOUT: Record<string, string[]> = {
  "/compare": ["pqp", "Discord", "Stoat", "TeamSpeak 6", "Slack huddles"],
  "/compare/stoat": ["pqp", "Stoat"],
  "/compare/teamspeak": ["pqp", "TeamSpeak 6"],
  "/compare/slack": ["pqp", "Slack huddles"],
};

function jsonLdFor(page: MarketingPage, locale: MarketingLocale): string {
  const graph: Record<string, unknown>[] = [
    {
      "@type": "WebSite",
      name: "pqp",
      url: `${CANONICAL_ORIGIN}/`,
      inLanguage: ["pt-BR", "en", "es"],
    },
    {
      "@type": "Organization",
      name: "pqp",
      url: `${CANONICAL_ORIGIN}/`,
      logo: `${CANONICAL_ORIGIN}/icons/icon-512.png`,
      sameAs: ORGANIZATION_SAME_AS,
      // The one address the site gives for anybody (`/contact`). No person,
      // no place: see `pages/contact-page.tsx`.
      contactPoint: {
        "@type": "ContactPoint",
        contactType: "customer support",
        email: "contato@pqp.gg",
        availableLanguage: ["pt-BR", "en", "es"],
      },
    },
  ];
  if (page === "/") {
    graph.push({
      "@type": "SoftwareApplication",
      name: "pqp",
      applicationCategory: "CommunicationApplication",
      operatingSystem: SOFTWARE_OPERATING_SYSTEMS,
      url: `${CANONICAL_ORIGIN}/`,
      description: pick(PAGE_COPY["/"].description, locale),
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      sameAs: ORGANIZATION_SAME_AS,
    });
  }
  if (page === "/compare" || page.startsWith("/compare/")) {
    const copy = PAGE_COPY[page];
    const { canonical } = marketingUrlsFor(page, locale);
    const tableId = `${canonical}#matrix`;
    graph.push(
      {
        "@type": "WebPage",
        "@id": `${canonical}#webpage`,
        url: canonical,
        name: pick(copy.title, locale),
        description: pick(copy.description, locale),
        inLanguage: locale,
        dateModified: FACTS_CHECKED,
        isPartOf: { "@type": "WebSite", url: `${CANONICAL_ORIGIN}/` },
        hasPart: { "@id": tableId },
      },
      {
        "@type": "Table",
        "@id": tableId,
        name:
          page === "/compare"
            ? pick(COMPARE_TABLE_NAME, locale)
            : pick(copy.title, locale),
        about: (COMPARE_ABOUT[page] ?? []).map((name) => ({
          "@type": "SoftwareApplication",
          name,
        })),
      },
    );
  }
  const faq =
    page === "/"
      ? landingFaq(locale)
      : page === "/compare"
        ? COMPARE_FAQ[locale]
      : page === "/vs-discord"
        ? VS_DISCORD_FAQ[locale]
        : page === "/tela"
          ? TELA_FAQ[locale]
          : page === "/vem"
            ? VEM_FAQ[locale]
            : page === "/streamers" || page === "/criadores"
              ? STREAMERS_FAQ[locale]
              : null;
  if (faq) {
    graph.push({
      "@type": "FAQPage",
      mainEntity: faq.map((item) => ({
        "@type": "Question",
        name: item.question,
        acceptedAnswer: { "@type": "Answer", text: item.answer },
      })),
    });
  }
  // `</script>` inside a JSON string would close the block early. It cannot
  // occur in any field above today; the replace is what keeps that true when
  // somebody adds a field later.
  return JSON.stringify({
    "@context": "https://schema.org",
    "@graph": graph,
  }).replace(/</g, "\\u003c");
}

/**
 * What the product share card (`/images/og-image.jpg`, 1200 x 630) is, for
 * `og:image:alt` and `twitter:image:alt`. Written for the card's job (the pqp
 * name and what it is), not for its artwork, so it stays true when the picture
 * is redrawn.
 */
const PRODUCT_CARD_ALT: LocalizedText = {
  "pt-BR": "pqp: voz, tela compartilhada e chat pra tua galera",
  en: "pqp: voice, screen share and chat for your crew",
  es: "pqp: voz, pantalla compartida y chat para tu gente",
};

/**
 * The pages that answer for themselves, in registry order: every marketing path
 * whose canonical is itself. The aliases (`/claim`, `/watchparty`, `/criadores`,
 * `/contato`) canonicalise elsewhere and are left out. A page added to
 * `PAGE_COPY` appears here, and in the sitemap, with nothing else to touch.
 */
export function canonicalMarketingPages(): MarketingPage[] {
  return (Object.keys(PAGE_COPY) as MarketingPage[]).filter(
    (page) => PAGE_COPY[page].canonicalPath === page,
  );
}

/**
 * The canonical URL and the hreflang set for one page in one language.
 *
 * SELF-REFERENCING PER LOCALE. Portuguese is the site's default and lives at
 * the bare path; English and Spanish live at `?lang=en` and `?lang=es`, and
 * each of those declares ITSELF canonical. Before, every variant pointed its
 * canonical at the bare path while hreflang pointed the alternates at the
 * `?lang=` URLs, which is a contradiction Google resolves by ignoring the
 * hreflang set (and Lighthouse reports as "canonical points to another
 * hreflang location"). Now the three URLs each answer for themselves and each
 * lists the same three, with the bare path as `x-default` and as Portuguese.
 *
 * A page with no Spanish copy (the policies, the status page) serves the
 * English text at `?lang=es`. That document is English, so it canonicalises to
 * `?lang=en` and does not advertise an `es` alternate, rather than claiming a
 * Spanish URL for English words.
 *
 * Shared with the client `Seo`, so the head the edge writes and the head the
 * browser leaves behind cannot disagree.
 */
export function marketingUrlsFor(
  page: MarketingPage,
  locale: MarketingLocale,
): { canonical: string; alternates: { hreflang: string; href: string }[] } {
  const copy = PAGE_COPY[page];
  const base = `${CANONICAL_ORIGIN}${copy.canonicalPath === "/" ? "/" : copy.canonicalPath}`;
  const hasSpanish = copy.title.es !== undefined;
  const contentLocale: MarketingLocale =
    locale === "es" && !hasSpanish ? "en" : locale;
  const withLang = (l: MarketingLocale) =>
    l === "pt-BR" ? base : `${base}?lang=${l}`;
  const alternates = [
    { hreflang: "x-default", href: base },
    { hreflang: "pt-BR", href: withLang("pt-BR") },
    { hreflang: "en", href: withLang("en") },
    ...(hasSpanish ? [{ hreflang: "es", href: withLang("es") }] : []),
  ];
  return { canonical: withLang(contentLocale), alternates };
}

/**
 * Every tag the rewrite manages, as one string.
 *
 * The same vocabulary the profile and community injectors emit, minus the
 * image decisions neither of which apply here: the marketing card image is the
 * site's own, so `summary_large_image` is always right.
 */
export function renderMarketingHead(
  page: MarketingPage,
  locale: MarketingLocale,
): string {
  const copy = PAGE_COPY[page];
  const { canonical: url, alternates } = marketingUrlsFor(page, locale);
  const title = pick(copy.title, locale);
  const description = pick(copy.description, locale);
  const ogTitle = copy.ogTitle ? pick(copy.ogTitle, locale) : title;
  const ogDescription = copy.ogDescription
    ? pick(copy.ogDescription, locale)
    : description;
  const image = `${CANONICAL_ORIGIN}${copy.image ? pick(copy.image, locale) : "/images/og-image.jpg"}`;
  // The size and alt a card can honestly state: the product card's, a custom
  // card's own when it declares them, or nothing at all.
  const imageMeta = copy.image
    ? copy.imageMeta
    : { width: 1200, height: 630, alt: PRODUCT_CARD_ALT };
  const e = escapeHtml;

  return [
    `<title>${e(title)}</title>`,
    `<meta name="description" content="${e(description)}" />`,
    `<link rel="canonical" href="${e(url)}" />`,
    ...alternates.map(
      (a) =>
        `<link rel="alternate" hreflang="${a.hreflang}" href="${e(a.href)}" />`,
    ),
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="pqp" />`,
    `<meta property="og:url" content="${e(url)}" />`,
    `<meta property="og:title" content="${e(ogTitle)}" />`,
    `<meta property="og:description" content="${e(ogDescription)}" />`,
    `<meta property="og:image" content="${e(image)}" />`,
    // The product card is exactly 1200 x 630 (1.91:1, what X and Facebook
    // crop to). The per-locale `/vem` art has its own size, so it says
    // nothing rather than something wrong.
    ...(imageMeta
      ? [
          `<meta property="og:image:width" content="${imageMeta.width}" />`,
          `<meta property="og:image:height" content="${imageMeta.height}" />`,
          `<meta property="og:image:alt" content="${e(pick(imageMeta.alt, locale))}" />`,
        ]
      : []),
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${e(ogTitle)}" />`,
    `<meta name="twitter:description" content="${e(ogDescription)}" />`,
    `<meta name="twitter:image" content="${e(image)}" />`,
    ...(imageMeta
      ? [
          `<meta name="twitter:image:alt" content="${e(pick(imageMeta.alt, locale))}" />`,
        ]
      : []),
    `<meta name="robots" content="index, follow" />`,
    // The locale this document was negotiated in, for the client bundle to
    // read back. `detectLocale()` prefers it over `navigator.languages`,
    // which is what stops a crawler's English renderer overwriting this
    // head with the English one. See `lib/locale.ts`.
    `<meta name="pqp:locale" content="${locale}" />`,
    `<script type="application/ld+json">${jsonLdFor(page, locale)}</script>`,
  ].join("\n    ");
}

/**
 * Tags the shipped `index.html` already carries that describe the PRODUCT.
 *
 * Removed rather than left in place, because a document with two `og:title`
 * tags is one where the crawler picks one and it is usually the first. The
 * pattern is the same narrow one `profile-meta.ts` uses: it names only the
 * social/SEO vocabulary, so the icons, the theme colour, the viewport, the
 * pre-paint theme script and the font preconnects all survive untouched.
 */
const MANAGED_TAGS =
  /[ \t]*(?:<title>[\s\S]*?<\/title>|<meta\s+(?:name|property)="(?:description|robots|pqp:locale|og:[a-zA-Z:_]+|twitter:[a-zA-Z:_]+|profile:[a-zA-Z:_]+)"[\s\S]*?\/>|<link\s+rel="canonical"[^>]*\/>|<link\s+rel="alternate"[^>]*\/>|<script type="application\/ld\+json">[\s\S]*?<\/script>)\n?/g;

/**
 * Rewrite a document's head for one marketing page.
 *
 * Also corrects `<html lang="en">` when the head is being written in
 * Portuguese — a pt-BR title on a document that declares itself English is a
 * mixed signal to exactly the readers this rewrite exists for. The match is
 * the literal attribute the shipped `index.html` carries; if the document does
 * not contain it, nothing changes, which is the right failure.
 *
 * Returns the html unchanged when it has no `<head>` — which cannot happen
 * with our own index.html, and is the correct answer if it ever does: serving
 * the page unmodified is a working page, and that is the bar every failure
 * path in this feature is held to.
 */
export function injectMarketingHead(
  html: string,
  page: MarketingPage,
  locale: MarketingLocale,
): string {
  return injectHeadTags(html, renderMarketingHead(page, locale), locale);
}

/**
 * The rewrite itself, for any page that brings its own tags: strip what the
 * shipped document says about the product, write `tags` at the top of
 * `<head>`, and say the document's language. Shared with `apps-meta.ts`, whose
 * pages are flag-gated and so cannot live in the marketing registry (which the
 * sitemap reads).
 */
export function injectHeadTags(
  html: string,
  tags: string,
  locale: MarketingLocale,
): string {
  const headIndex = html.indexOf("<head>");
  if (headIndex === -1) {
    return html;
  }
  let stripped = html.replace(MANAGED_TAGS, "");
  if (locale !== "en") {
    stripped = stripped.replace('<html lang="en">', `<html lang="${locale}">`);
  }
  const insertAt = stripped.indexOf("<head>") + "<head>".length;
  return (
    stripped.slice(0, insertAt) +
    "\n    " +
    tags +
    stripped.slice(insertAt)
  );
}
