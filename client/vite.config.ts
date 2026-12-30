import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import faroUploader from "@grafana/faro-rollup-plugin";
import { apiPreconnect } from "./src/lib/api-preconnect";
import { APP_IMPORTS_ENTRY, APP_VOICE_ENTRY, appFiles } from "./src/lib/app-parts";
import { deferEntryScript, placeImportMap } from "./src/lib/defer-entry";
import { deferredScriptTag } from "./src/lib/deferred-tag";
import { pageStartProblem, pageStartScript, placePageStart } from "./src/lib/page-start";
import { googleAds } from "./src/lib/google-ads-tag";
import {
  injectPrerenderHero,
  PRERENDER_LOCALES,
  renderPrerenderHero,
} from "./src/lib/prerender-hero";
import { NAVIGATE_DENYLIST, swBuildScript } from "./src/lib/sw-build-script";
import { edgeConfigFrom } from "./src/lib/edge-config";
import {
  EMULATOR_ASSET_PREFIX,
  emulatorAssetBytes,
  emulatorAssets,
} from "./src/lib/emulator-assets";
import {
  assertMarketingBodies,
  buildBlogStaticFiles,
  renderMarkdownToHtml,
} from "./src/lib/static-pages";
import { FEEDS, releaseNoteFeed, renderSitemap } from "./src/lib/seo-files";
import { sitemapPages } from "./src/lib/sitemap-pages";
import { marketingLastmod, realProbe } from "./src/lib/source-dates";

/**
 * Build-time source-map upload to Grafana Faro, so a production stack trace is
 * de-obfuscated (`App-Db_vfGSK.js:852` becomes a real file and line) instead of
 * pointing at a minified chunk.
 *
 * OFF UNLESS FULLY CONFIGURED, and it never fails the build when it is not. The
 * upload needs four values from the Faro app's "Source maps" settings page:
 * `FARO_SOURCEMAP_API_KEY` (a CI secret — see `docs/MONITORING.md` and
 * `.github/workflows/deploy-web.yml`), plus `FARO_SOURCEMAP_ENDPOINT`,
 * `FARO_SOURCEMAP_APP_ID` and `FARO_SOURCEMAP_STACK_ID`. With the API key unset
 * this returns null and nothing is generated or uploaded; with the key set but
 * a companion missing it prints one line and still skips, rather than throwing
 * during a deploy. `appName` follows `VITE_FARO_APP_NAME` so the maps land under
 * the same app the runtime SDK reports to (`src/lib/faro.ts`).
 */
function faroSourceMaps(): Plugin | null {
  const apiKey = process.env.FARO_SOURCEMAP_API_KEY?.trim();
  if (!apiKey) {
    return null;
  }
  const endpoint = process.env.FARO_SOURCEMAP_ENDPOINT?.trim();
  const appId = process.env.FARO_SOURCEMAP_APP_ID?.trim();
  const stackId = process.env.FARO_SOURCEMAP_STACK_ID?.trim();
  if (!endpoint || !appId || !stackId) {
    console.warn(
      "[faro] FARO_SOURCEMAP_API_KEY is set but FARO_SOURCEMAP_ENDPOINT / _APP_ID / _STACK_ID are not — skipping source-map upload.",
    );
    return null;
  }
  return faroUploader({
    appName: process.env.VITE_FARO_APP_NAME?.trim() || "pqp-web",
    endpoint,
    appId,
    stackId,
    apiKey,
    gzipContents: true,
  }) as unknown as Plugin;
}

// Computed once: it also decides whether Vite emits source maps at all. `hidden`
// generates them for the uploader to read and send, then does NOT reference them
// from the shipped bundles, so the `.map` files are not served to the public.
const faroSourcemapPlugin = faroSourceMaps();

/**
 * `/edge-config.json` — the only thing the Cloudflare Pages middleware needs to
 * know, written by the build that already knows it.
 *
 * The middleware in `client/functions/` fetches a profile from the API so it can
 * put real Open Graph tags on `/@handle`. It runs at the edge, so it cannot read
 * `import.meta.env`, and asking an operator to also set `PQP_API_URL` in the
 * Pages dashboard is a second place for the API URL to live and therefore a
 * second place for it to be wrong. Emitting it as an asset means the middleware
 * and the SPA are pointed at the same API by construction, with no new secret
 * and no dashboard step.
 *
 * Empty when `VITE_API_URL` is unset (a self-host serving the SPA from the API's
 * own origin, or a local build). The middleware treats that as "no unfurl" and
 * serves the page unchanged, which is what it did before this existed.
 *
 * It also carries the two build switches the marketing footer reads, so the
 * no-JS footer the edge writes shows the same links (`edge-config.ts`).
 */
function edgeConfig(): Plugin {
  // The env the bundle itself is built with (`.env` files included), so the
  // footer switches agree with `import.meta.env`.
  let bundleEnv: Record<string, string> = {};
  return {
    name: "pqp-edge-config",
    apply: "build",
    configResolved(config) {
      bundleEnv = config.env as Record<string, string>;
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "edge-config.json",
        source: JSON.stringify(
          edgeConfigFrom({ ...bundleEnv, VITE_API_URL: process.env.VITE_API_URL }),
        ),
      });
    },
  };
}

/**
 * WHICH BUILD IS THIS, stated twice by the same build: written into the page
 * (`window.__PQP_PAGE_BUILD__`, read through `src/lib/build-info.ts`) and beside
 * it as `/version.json`.
 *
 * IN THE PAGE, NEVER IN A BUNDLE FILE. A file's name carries a hash of what is in
 * it, and every file that imports it carries that name. The commit and the time
 * used to be compiled in, so every deploy, a server-only one included, renamed
 * the app and everything around it, and every browser downloaded 1.5 MB that had
 * not changed. The page names its own files, so its id is theirs too.
 * `generateBundle` below refuses a build that puts the commit back in a file.
 *
 * A running page compares the first to a fresh read of the second. That is how a
 * window that has been open for a week finds out it is a week old, which nothing
 * in the service worker's own update check can tell it: the worker only looks
 * when the page navigates, and an always-open window (the desktop app, a pinned
 * tab) never does. See `src/lib/version-watch.ts` and `docs/PWA.md`.
 *
 * The id is the deployed commit. CI already passes it as `VITE_FARO_APP_VERSION`
 * (so a Faro stack trace and this agree on what "the release" is);
 * `VITE_PQP_BUILD_ID` overrides it (the stale-bundle e2e builds two of these from
 * one tree), and a local build falls back to the current commit, then to "dev",
 * which the client reads as "never compare me".
 */
function resolveBuildId(): string {
  const fromEnv =
    process.env.VITE_PQP_BUILD_ID?.trim() ||
    process.env.VITE_FARO_APP_VERSION?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  try {
    return execSync("git rev-parse HEAD", {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return "dev";
  }
}

const BUILD_ID = resolveBuildId();
const BUILD_TIME = Date.now();

/**
 * The service worker's own build stamp, a script the worker imports. It gives
 * the page a way to ask "which build are YOU?" (`PQP_BUILD` message, answered
 * below), which is what lets `src/lib/apply-update.ts` tell a worker that is
 * current from one that only looks idle: a stale `sw.js` served by a CDN finds
 * nothing to install, and from the page that is indistinguishable from "already
 * up to date" without this. The name carries the build so the URL changes with
 * it and no cache can hand back another build's stamp.
 */
/**
 * TEST ONLY: `PQP_TEST_LEGACY_WORKER=1` builds the worker the way it was before
 * this existed (waits instead of taking over, no network-first navigation), so
 * the stale-bundle e2e can stand up "a person on the old worker, then the fix is
 * deployed". Never set in CI deploys.
 */
const LEGACY_WORKER = process.env.PQP_TEST_LEGACY_WORKER === "1";

const SW_BUILD_FILE = `sw-build-${BUILD_ID.replace(/[^a-zA-Z0-9]/g, "").slice(0, 16) || "dev"}.js`;

function versionManifest(): Plugin {
  return {
    name: "pqp-version-manifest",
    apply: "build",
    transformIndexHtml: (html, ctx) =>
      placePageStart(
        html,
        pageStartScript(
          { build: BUILD_ID, builtAt: BUILD_TIME },
          { ownWords: ctx.path === "/index.html" },
        ),
      ),
    // After every plugin that writes into a page.
    writeBundle(_options, bundle) {
      for (const page of ["index.html", "jam-site/index.html"]) {
        const file = bundle[page];
        const problem =
          file?.type === "asset" ? pageStartProblem(String(file.source)) : "is missing";
        if (problem) {
          this.error(`${page} ${problem} (src/lib/page-start.ts).`);
        }
      }
    },
    generateBundle(_options, bundle) {
      if (/^[0-9a-f]{40}$/.test(BUILD_ID)) {
        for (const file of Object.values(bundle)) {
          if (file.type === "chunk" && file.code.includes(BUILD_ID)) {
            this.error(
              `${file.fileName} has the commit id in it, so every deploy would make every browser download it and whatever imports it again. Read it from src/lib/build-info.ts.`,
            );
          }
        }
      }
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: JSON.stringify({ build: BUILD_ID, builtAt: BUILD_TIME }),
      });
      this.emitFile({
        type: "asset",
        fileName: SW_BUILD_FILE,
        source: swBuildScript(BUILD_ID, { navigation: !LEGACY_WORKER }),
      });
    },
  };
}

/**
 * The Umami tag, injected only when this build was told which site it is.
 *
 * WHY THIS IS NOT JUST A `<script>` IN index.html. pqp is AGPL and meant to be
 * self-hosted, and `index.html` ships to every self-hoster. A hardcoded tag
 * would silently send *their* visitors' page views to *our* analytics account:
 * wrong on its own terms, and a flat contradiction of the pitch that you keep
 * your own keys. So the tag exists only when `VITE_UMAMI_WEBSITE_ID` is set,
 * which is only on the pqp.gg build.
 *
 * The website id is not a secret. It is visible in the page source of every
 * site running Umami, which is why it travels as a plain build var rather than
 * as a repository secret pretending otherwise.
 *
 * `VITE_UMAMI_SRC` exists so a self-hoster who wants their own Umami can point
 * at their own instance instead of Umami Cloud. Default is the hosted script.
 */
function umami(): Plugin {
  const websiteId = process.env.VITE_UMAMI_WEBSITE_ID?.trim();
  const src =
    process.env.VITE_UMAMI_SRC?.trim() || "https://cloud.umami.is/script.js";
  return {
    name: "pqp-umami",
    apply: "build",
    transformIndexHtml(_html, ctx) {
      // The public jam site carries no third-party tag.
      if (!websiteId || ctx.path !== "/index.html") {
        return [];
      }
      return [deferredScriptTag(src, { attrs: { "data-website-id": websiteId } })];
    },
  };
}

/** Opens the connection to the API early. See `src/lib/api-preconnect.ts`. */
function preconnectApi(): Plugin {
  let apiUrl: string | undefined;
  return {
    name: "pqp-api-preconnect",
    apply: "build",
    configResolved(config) {
      apiUrl = (config.env as Record<string, string>).VITE_API_URL;
    },
    transformIndexHtml(_html, ctx) {
      return ctx.path === "/index.html" ? apiPreconnect(apiUrl) : [];
    },
  };
}

/**
 * Writes the landing page's first screen into `index.html`.
 *
 * The block is built from the locale catalogues at build time, so the words
 * are the same ones the React page prints and a copy edit needs no second
 * change. Build only: the dev server keeps the empty `#root` (and so keeps its
 * instant, unprerendered boot). See `src/lib/prerender-hero.ts` for the reasoning
 * and for the contract with `main.tsx`.
 */
function prerenderHero(): Plugin {
  return {
    name: "pqp-prerender-hero",
    apply: "build",
    transformIndexHtml: {
      order: "pre",
      handler(html, ctx) {
        if (ctx.path !== "/index.html") {
          return html;
        }
        const catalogues = Object.fromEntries(
          PRERENDER_LOCALES.map((locale) => [
            locale,
            JSON.parse(
              fs.readFileSync(
                path.resolve(__dirname, `src/locales/${locale}/translation.json`),
                "utf8",
              ),
            ) as Record<string, string>,
          ]),
        ) as Parameters<typeof renderPrerenderHero>[0];
        return injectPrerenderHero(html, renderPrerenderHero(catalogues));
      },
    },
  };
}

/**
 * The words of every blog page, for readers that run no JavaScript: a fragment
 * per page and language that the Pages middleware writes into `#root`, and a
 * markdown twin per page and language. Build only. See `src/lib/static-pages.ts`
 * for what is written and why, and `src/lib/page-registry.ts` for which pages.
 *
 * It THROWS when a registered page has no prose or renders to an empty body:
 * the empty `#root` this exists to remove looks exactly like a successful build.
 * It also writes `sitemap.xml` and the release-note Atom feeds.
 */
function staticPages(): Plugin {
  const read = (file: string): string | null => {
    try {
      return fs.readFileSync(path.resolve(__dirname, file), "utf8");
    } catch {
      return null;
    }
  };
  const catalogue = (locale: string): Record<string, string> => ({
    ...JSON.parse(read("src/locales/en/translation.json") ?? "{}"),
    ...JSON.parse(read(`src/locales/${locale}/translation.json`) ?? "{}"),
  });
  return {
    name: "pqp-static-pages",
    apply: "build",
    generateBundle() {
      assertMarketingBodies();
      const files = buildBlogStaticFiles({
        body: (slug, locale) => read(`src/content/blog/${slug}.${locale}.md`),
        catalogue,
      });
      for (const file of files) {
        this.emitFile({ type: "asset", fileName: file.path, source: file.content });
      }
      // The sitemap and the release-note feeds come from the same registry and
      // the same prose (`src/lib/seo-files.ts`), so they are written here, in
      // the one place that has both. `public/sitemap.xml` no longer exists.
      const probe = realProbe(__dirname);
      this.emitFile({
        type: "asset",
        fileName: "sitemap.xml",
        source: renderSitemap(sitemapPages((page) => marketingLastmod(probe, page))),
      });
      for (const locale of ["pt-BR", "en"] as const) {
        this.emitFile({
          type: "asset",
          fileName: FEEDS[locale].path.slice(1),
          source: releaseNoteFeed(
            locale,
            (slug, l) => read(`src/content/blog/${slug}.${l}.md`),
            renderMarkdownToHtml,
          ),
        });
      }
    },
  };
}

/**
 * The emulator room's files, from npm to our own origin (`/emulator/ejs/`).
 * The frontend and the two cores are installed packages, so nothing is fetched
 * from a CDN. Served by a middleware in dev and emitted as assets in a build.
 * What is shipped, and what is refused and why: `docs/EMULATOR_ROOM.md`.
 */
function emulatorRoom(): Plugin {
  return {
    name: "pqp-emulator-room",
    configureServer(server) {
      const assets = emulatorAssets();
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? "").split("?")[0] ?? "";
        if (!pathname.startsWith(EMULATOR_ASSET_PREFIX)) {
          next();
          return;
        }
        const asset = assets.get(pathname.slice(EMULATOR_ASSET_PREFIX.length));
        if (!asset) {
          next();
          return;
        }
        res.setHeader("Content-Type", asset.type);
        res.setHeader("Cache-Control", "no-cache");
        // The frame is sandboxed into an opaque origin, so it fetches these
        // public files with CORS (the `_headers` rule does the same in prod).
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.end(emulatorAssetBytes(asset));
      });
    },
    generateBundle() {
      for (const [key, asset] of emulatorAssets()) {
        this.emitFile({
          type: "asset",
          fileName: `${EMULATOR_ASSET_PREFIX.slice(1)}${key}`,
          source: emulatorAssetBytes(asset),
        });
      }
    },
  };
}

/**
 * The public jam site's addresses, for the dev and preview servers. In
 * production the Pages middleware does this (`functions/_middleware.ts`): it
 * answers `jam.pqp.gg/` and `/m/<id>`, and `/jam`, `/jam/`, `/jam/m/<id>` on any
 * host, with `jam-site/index.html`. Here the same decision is a rewrite of the
 * request URL before Vite's own HTML handling, so `jam.localhost:5173` and
 * `localhost:5173/jam` behave like the real thing.
 */
function jamSiteRouting(): Plugin {
  const rewrite = (req: { url?: string; headers: { host?: string } }, _res: unknown, next: () => void) => {
    const url = req.url ?? "/";
    const [pathname = "/"] = url.split("?");
    const search = url.includes("?") ? url.slice(url.indexOf("?")) : "";
    const host = (req.headers.host ?? "").split(":")[0] ?? "";
    const onJamHost = /^jam\./i.test(host);
    const isJamPath = /^\/jam(\/(m\/[^/]+)?)?$/.test(pathname);
    const isHostPath = onJamHost && (pathname === "/" || /^\/m\/[^/]+\/?$/.test(pathname));
    if (isJamPath || isHostPath) {
      req.url = `/jam-site/index.html${search}`;
    }
    next();
  };
  return {
    name: "pqp-jam-site-routing",
    configureServer(server) {
      server.middlewares.use(rewrite);
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewrite);
    },
  };
}

const APP = path.resolve(__dirname, "src/App.tsx");
const APP_IMPORTS = "virtual:app-imports";
let importedByApp: readonly string[] = [];

/** Everything `App.tsx` imports, as an entry (`src/lib/app-parts.ts`). */
function appImports(): Plugin {
  return {
    name: "pqp-app-imports",
    apply: "build",
    resolveId: (id) => (id === APP_IMPORTS ? `\0${APP_IMPORTS}` : undefined),
    async load(id) {
      if (id !== `\0${APP_IMPORTS}`) {
        return undefined;
      }
      const app = await this.load({ id: APP });
      importedByApp = app.importedIds;
      return { code: app.importedIds.map((one) => `import ${JSON.stringify(one)};`).join("\n"), moduleSideEffects: "no-treeshake" };
    },
  };
}

/**
 * The dev server's half of `src/lib/i18n/first-copy.ts`: the page's loader is
 * only in a build, and module scripts run in the order they are written.
 */
function firstCopyInDev(): Plugin {
  return {
    name: "pqp-first-copy-in-dev",
    apply: "serve",
    transformIndexHtml: (_html, ctx) =>
      ctx.path === "/index.html" ? [{ tag: "script", attrs: { type: "module", src: "/src/lib/i18n/first-copy-dev.ts" }, injectTo: "head-prepend" }] : [],
  };
}

/**
 * Starts the app bundle after the first paint on the home page (and at once
 * everywhere else). Runs last, when Vite has already written the entry tag.
 * See `src/lib/defer-entry.ts`.
 */
function deferEntry(): Plugin {
  return {
    name: "pqp-defer-entry",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler: (html, ctx) => {
        if (ctx.path !== "/index.html") {
          return html;
        }
        // The chat client's chunk, when this is a production build: preloaded
        // beside the entry on `/app` routes (see `src/lib/defer-entry.ts`).
        const appChunk = Object.values(ctx.bundle ?? {}).find(
          (output) =>
            output.type === "chunk" &&
            output.isDynamicEntry &&
            /[\\/]src[\\/]App\.tsx$/.test(output.facadeModuleId ?? ""),
        );
        const catalogues: Record<string, string> = {};
        for (const output of Object.values(ctx.bundle ?? {})) {
          const locale =
            output.type === "chunk" &&
            /[\\/]src[\\/]locales[\\/]([^\\/]+)[\\/]translation\.json$/.exec(output.facadeModuleId ?? "")?.[1];
          if (locale) {
            catalogues[locale] = output.fileName;
          }
        }
        if (ctx.bundle && Object.keys(catalogues).length !== 3) {
          // Something imports a catalogue statically, so it is in everybody's
          // first download again, and the page cannot ask for it by name.
          throw new Error(`Expected one file per language, found ${Object.keys(catalogues).join(", ") || "none"} (src/lib/i18n/instance.ts).`);
        }
        const own = appChunk ? appFiles(ctx.bundle ?? {}, appChunk.fileName, importedByApp) : [];
        if (appChunk && own.length !== 3) {
          throw new Error(`The chat client came out in ${own.length} files, not 3 (src/lib/app-parts.ts).`);
        }
        return deferEntryScript(html, own, catalogues);
      },
    },
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const page = bundle["index.html"];
        if (page?.type !== "asset") {
          return;
        }
        page.source = placeImportMap(String(page.source));
        if (!page.source.startsWith("<!doctype html>")) {
          this.error("index.html no longer starts with its doctype: the import map was not moved (src/lib/defer-entry.ts).");
        }
      },
    },
  };
}

export default defineConfig(() => ({
  plugins: [
    react(),
    appImports(),
    jamSiteRouting(),
    edgeConfig(),
    prerenderHero(),
    staticPages(),
    emulatorRoom(),
    deferEntry(),
    firstCopyInDev(),
    versionManifest(),
    umami(),
    preconnectApi(),
    // Same gate as Umami above, same reason. See `src/lib/google-ads-tag.ts`;
    // it lives under `src/` so `vitest` can prove the gate holds.
    googleAds(process.env),
    // Uploads source maps to Faro when fully configured; null (skipped) here
    // otherwise, so a self-host or an unconfigured CI build carries no upload.
    ...(faroSourcemapPlugin ? [faroSourcemapPlugin] : []),
    tailwindcss(),
    VitePWA({
      // `prompt`: the PAGE is never reloaded behind the user's back by the
      // plugin. This client holds live WebSocket state, unsent drafts and
      // possibly a call, so the moment to reload is chosen in
      // `src/lib/update-policy.ts`, not by the plugin's `autoUpdate` reload.
      //
      // That is the page. The WORKER is a different thing and is told below to
      // take over as soon as it is installed (`skipWaiting` + `clientsClaim`).
      // Before, a new worker sat WAITING for every window of the origin to close,
      // and until it took over, a plain reload was answered from the OLD
      // precache: three reloads in a row served the previous bundle
      // (reproduced in `e2e/stale-bundle/`). An always-open desktop window never
      // closes, so it was stranded for as long as it lived.
      registerType: "prompt",
      // The marketing pages are prerendered-ish static routes people may reach
      // first; `/app` is the thing worth installing.
      includeAssets: ["icons/*.png", "robots.txt"],
      manifest: {
        name: "pqp",
        short_name: "pqp",
        // The site's default language is Portuguese (`landing.seo.*`), and a
        // manifest is one static file, so it says the same thing the default
        // head does.
        lang: "pt-BR",
        description:
          "Voz, tela compartilhada e chat pra sua galera. De graça e de código aberto.",
        start_url: "/app",
        scope: "/",
        display: "standalone",
        orientation: "portrait-primary",
        background_color: "#090e12",
        theme_color: "#090e12",
        categories: ["social", "communication"],
        icons: [
          { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
          {
            src: "/icons/icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
        shortcuts: [
          { name: "Open chat", url: "/app" },
          { name: "Direct messages", url: "/app/dm" },
        ],
      },
      workbox: {
        // The shell only. Everything dynamic — messages, avatars, uploads —
        // lives on a different origin in production and is deliberately not
        // cached: a chat app serving yesterday's messages from a cache is worse
        // than one that says it is offline.
        //
        // HTML is `index.html` only, never `**/*.html`. Every precache entry
        // must answer 200 or the whole install fails and the new worker is
        // discarded, on every deploy, in every browser. A standalone page in
        // `public/` (the share diagnostics) is served by Pages at a pretty URL
        // (`/x.html` is a 308 to `/x`), and the edge middleware 404s a path no
        // SPA route knows. From 2026-09-30 to 2026-10-10 that kept every new
        // visitor without a worker (so without web push) and every existing
        // worker on its old build: a plain reload showed the old site, a hard
        // reload the new one. `docs/PWA.md` §"A precache entry that 404s".
        globPatterns: ["**/*.{js,css,woff2}", "index.html"],
        // The RNNoise worklet is a `.js` file and would otherwise be swept
        // into the shell precache, which is 63 kB downloaded by every install
        // for a setting almost nobody turns on — and useless besides, since
        // the wasm beside it is not a `.js` and is never precached, so the
        // advanced suppressor could not start offline either way. It is
        // fetched on demand, like the wasm.
        //
        // The fonts are self-hosted now (`src/fonts.css`), one file per
        // unicode-range subset. Only the Latin ones are the shell's: Vietnamese,
        // Cyrillic and Greek are fetched on demand like the RNNoise wasm, so the
        // install does not download files nobody on this site reads.
        globIgnores: [
          // The emulator room's frontend and cores: megabytes, fetched on
          // demand when somebody opens the room, never part of the shell.
          "emulator/**",
          "**/workletProcessor-*.js",
          // The voice gate's worklet (`src/lib/voice-gate/`) is loaded only by
          // a Voz limpa microphone, beside the RNNoise worklet above.
          "**/voice-gate-worklet-*.js",
          // The jam capture worklet (`src/lib/jam/`), loaded only by the jam
          // engine, which nothing in the shell imports yet.
          "**/capture-worklet-*.js",
          "**/sw-build-*.js",
          // The new pqp look's faces: only somebody who picked it fetches them.
          "**/onest-*.woff2",
          "**/parkinsans-*.woff2",
          "**/*-vietnamese-*.woff2",
          "**/*-cyrillic-*.woff2",
          "**/*-greek-*.woff2",
        ],
        // Vite emits hashed chunks and the emoji-data chunk is large; the
        // default 2 MiB ceiling silently drops files past it.
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        // Workbox's own navigation route (precached shell for every navigation)
        // is OFF, and the network-first handler in the imported `sw-build-*.js`
        // (`src/lib/sw-build-script.ts`) does that job with the shell as its
        // fallback. Two fetch listeners that both call `respondWith` on the same
        // navigation make the second throw `InvalidStateError`, so exactly one
        // may handle it. Only the legacy e2e fixture, which stands in for a
        // worker from before the handler existed, keeps Workbox's route.
        navigateFallback: LEGACY_WORKER ? "/index.html" : undefined,
        // Anything the server answers must never be served from the shell
        // fallback — a navigation to /status.json or an API path is not a route.
        //
        // `/r/*` is in here for a different reason: those are the short
        // referral links, and they are not routes at all. They exist only to be
        // 302'd at the edge to `/?ref=...` by client/public/_redirects, which
        // is what puts the channel in the acquisition report. A returning
        // visitor already has this worker installed, so without the denylist
        // the navigation never reaches Cloudflare, the shell is served for
        // /r/x, the router matches nothing and drops the person on `/` with no
        // ref recorded. Verified happening in a real browser on 22 Aug 2026.
        //
        // The machine-readable files are in here for a third reason: they are
        // real files, not routes, and a returning visitor with this worker
        // installed who opens /llms.txt or /.well-known/agent-skills/index.json
        // would otherwise be handed the SPA shell. Nothing that grades this
        // site runs a service worker, so this is for the human who clicks one
        // of these links.
        // The same list, `NAVIGATE_DENYLIST`, is what the network-first handler
        // leaves alone (`src/lib/sw-build-script.ts`).
        ...(LEGACY_WORKER ? { navigateFallbackDenylist: NAVIGATE_DENYLIST } : {}),
        cleanupOutdatedCaches: true,
        // See `registerType` above. Safe for the open tabs this swaps under
        // because the page keeps running the code it already loaded; the price
        // is that a lazy chunk an old tab has not fetched yet may be gone, and
        // `src/lib/chunk-reload.ts` already recovers from exactly that.
        skipWaiting: !LEGACY_WORKER,
        clientsClaim: !LEGACY_WORKER,
        // Adds the notificationclick handler. Android Chrome only permits
        // notifications raised from a worker, and their clicks arrive here
        // rather than in the page — without it, tapping one does nothing.
        importScripts: ["sw-notification-click.js", SW_BUILD_FILE],
      },
      devOptions: {
        // Off by default: a service worker in dev caches the very assets Vite
        // is trying to hot-reload. Flip on to test the install/update flow.
        enabled: false,
      },
    }),
  ],
  // Source maps are emitted only when the Faro uploader is active, and `hidden`
  // so the `.map` files are generated for upload without being served publicly.
  build: {
    // Files call each other by a name that does not change, and a map in the page
    // says which file each name is. Without it a changed file changes its own
    // name, which changes every file that imports it, and so on up: one line in
    // the app and every browser downloaded a hundred files again.
    chunkImportMap: true,
    sourcemap: faroSourcemapPlugin ? "hidden" : false,
    rollupOptions: {
      // Two pages. `index.html` is the app and every marketing route; the public
      // jam site (jam.pqp.gg, `/jam`) is `jam-site/index.html`, an entry of its
      // own with no Clerk, no router and no socket (`src/jam-site/entry.tsx`).
      // The Pages middleware serves it for those addresses.
      input: {
        main: path.resolve(__dirname, "index.html"),
        "jam-site": path.resolve(__dirname, "jam-site/index.html"),
        // Not pages: they split the chat client's own file (`src/lib/app-parts.ts`).
        [APP_IMPORTS_ENTRY]: APP_IMPORTS,
        [APP_VOICE_ENTRY]: path.resolve(__dirname, "src/hooks/use-voice.ts"),
      },
      output: {
        // Every lucide icon is its own tiny module, and one imported by two lazy
        // chunks became a chunk of its own: about 60 files of 0 to 2 KB requested
        // one hop after the shell on every cold start. One icons chunk is one
        // request. (`experimentalMinChunkSize` was tried first and folded the chat
        // client into an unrelated panel's chunk, which silently drops the `/app`
        // preload in `deferEntry`.)
        //
        // React's own runtime is a chunk apart from the icons, so the public jam
        // site, which needs React and none of the app's icons, does not download
        // every icon the app uses (about 28 kB gzipped) to get 7 kB of React.
        // Under Vite 8 this has to be `codeSplitting.groups`: the same split as
        // a `manualChunks` function left React's CommonJS wrapper in the icons
        // chunk (measured: the jam site's first load was 22 kB gzipped larger).
        codeSplitting: {
          groups: [
            { name: "react-core", test: /node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?(?:react|scheduler)[\\/]/, priority: 20 },
            { name: "icons", test: /node_modules[\\/]lucide-react[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  // The dev server's dependency scan crawls every `.html` under the client, and
  // `e2e/app-frame/frames/coop.html` imports `@pqp/app-sdk`, which the client
  // does not depend on (that suite aliases it in its own build). The scan threw
  // on it ("imported but could not be resolved") on every cold start and fell
  // back to discovering dependencies page by page, each discovery reloading the
  // open pages: the Locadora e2e suites ran into it in CI. The app has one entry.
  optimizeDeps: { entries: ["index.html", "jam-site/index.html"] },
  server: {
    port: 5173,
    // `.localhost` so `jam.localhost:5173` (the jam site's host mount) is served.
    allowedHosts: [".ngrok-free.app", ".localhost"],
    proxy: {
      "/api": {
        target: "http://localhost:3001",
        changeOrigin: true,
      },
      // Served next to /health rather than under /api (it must skip auth), so
      // it needs its own proxy entry or local dev cannot reach it at all.
      "/status.json": {
        target: "http://localhost:3001",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://localhost:3001",
        ws: true,
      },
    },
  },
}));
