/**
 * On the home page, start the app bundle after the first paint, not before it.
 *
 * Vite writes the entry as `<script type="module" src="/assets/index-….js">` in
 * the head. Its 300 kB is discovered and requested at the very top of the
 * response, at the same priority as the stylesheet, so on a slow link the
 * bundle and the things the first screen is drawn from (stylesheet, fonts,
 * pictures) share one narrow pipe, and the first screen waits for a script it
 * does not need in order to be drawn: the home page is already plain HTML
 * (`prerender-hero.ts`).
 *
 * This replaces that tag with a small inline loader. On every other route it
 * creates the same module script at once, in the same place in the document, so
 * `/app` and the rest boot exactly as before (a script inserted by an inline
 * script during parsing is fetched immediately). On the home route it waits
 * until the first screen has settled (`first-screen-gate.ts`: the `load` event
 * and every largest-contentful-paint candidate, then 300 ms of quiet, with a
 * three second ceiling), or for the visitor's first touch, click, key press or
 * wheel turn (the same list as `INTERACTIONS` in `boot-gate.ts`), then requests
 * the bundle.
 *
 * WHAT THIS COSTS. On a slow link the app becomes interactive a little later
 * than it would have (by however long the picture takes), and until then the
 * calls to action are plain links to `/app`. What it buys is that the
 * stylesheet, the fonts and the pictures have the pipe to themselves while the
 * first screen is being built.
 *
 * A browser that cannot run the bundle (`page-start.ts`) is not sent it.
 *
 * Nothing else changes: the same file, the same `type="module"` and CORS mode,
 * and the app still decides for itself when to render (`boot-gate.ts`).
 */

import { AFTER_FIRST_SCREEN_JS } from "./first-screen-gate";

/** The single module entry tag Vite emits, as it emits it. */
const ENTRY_TAG = /<script type="module" crossorigin src="([^"]+)"><\/script>/;

/**
 * Vite 8 (Rolldown) splits the code the entry shares with the lazy chunks into
 * several small files and writes a `<link rel="modulepreload">` for each into
 * the head, where the browser requests them at the very top of the response:
 * sixteen files, react-dom among them, in front of the stylesheet and the
 * hero picture, which is exactly what this loader exists to prevent. Vite 6
 * put all of that in the entry file and wrote none. The tags are taken out of
 * the head here and the loader adds them when it starts the entry.
 */
const VITE_PRELOAD = /[ \t]*<link rel="modulepreload" crossorigin href="([^"]+)">\r?\n?/g;

export function deferEntryLoader(
  src: string,
  appChunk?: string,
  deps: readonly string[] = [],
): string {
  const url = JSON.stringify(src).replace(/</g, "\\u003c");
  // The entry's own static imports, requested at the moment the entry is and
  // never earlier, which is the whole point of the loader.
  const depPreload = deps.length
    ? `var deps=${JSON.stringify(deps).replace(/</g, "\\u003c")};deps.forEach(function(h){var l=document.createElement("link");l.rel="modulepreload";l.crossOrigin="";l.href=h;document.head.appendChild(l)});`
    : "";
  // On `/app` the shell is about to import the chat client (`App-*.js`, 2 MB with
  // everything it imports). The entry only discovers that when it has downloaded
  // and run, which on a first visit is one full round trip later than it could
  // be: the preload starts the same download beside the entry instead. Nothing
  // else changes (a returning visitor has it in the service worker's precache
  // and the preload is answered from there).
  const preload = appChunk
    ? `var app=${JSON.stringify(appChunk).replace(/</g, "\\u003c")};if(/^\\/app(\\/|$)/.test(location.pathname)){var link=document.createElement("link");link.rel="modulepreload";link.crossOrigin="";link.href=app;document.head.appendChild(link)}`
    : "";
  return `<script>(function(){if(window.__pqpTooOld)return;${AFTER_FIRST_SCREEN_JS}${preload}var src=${url};function load(){if(load.d)return;load.d=1;${depPreload}var s=document.createElement("script");s.type="module";s.crossOrigin="";s.src=src;document.head.appendChild(s)}if(document.documentElement.getAttribute("data-route")!=="home"){load();return}afterFirstScreen(load);["pointerdown","keydown","touchstart","wheel"].forEach(function(e){addEventListener(e,load,{once:true,passive:true,capture:true})})})();</script>`;
}

/**
 * Swap the entry tag for the loader. Returns the html unchanged when there is
 * no such tag (or more than one shape of it), which keeps a custom build alive.
 *
 * `appChunkFile` is the file name of the chat client chunk (`assets/App-x.js`),
 * when the build has one: it is preloaded beside the entry on \`/app\` routes,
 * from the same directory the entry is served from.
 */
export function deferEntryScript(html: string, appChunkFile?: string): string {
  const match = ENTRY_TAG.exec(html);
  if (!match) {
    return html;
  }
  const entry = match[1];
  const appChunk = appChunkFile
    ? entry.slice(0, entry.lastIndexOf("/") + 1) +
      appChunkFile.slice(appChunkFile.lastIndexOf("/") + 1)
    : undefined;
  const deps: string[] = [];
  const without = html.replace(VITE_PRELOAD, (_all, href: string) => {
    deps.push(href);
    return "";
  });
  return without.replace(match[0], () => deferEntryLoader(entry, appChunk, deps));
}

const IMPORT_MAP = /[ \t]*<script type="importmap">[\s\S]*?<\/script>\r?\n?/;

/**
 * Put the import map (`build.chunkImportMap`) right in front of the loader.
 *
 * Vite writes it before the first module tag, and the loader leaves no such tag,
 * so Vite falls back to the very top of the file, before the doctype, which
 * would put the page in quirks mode. A map only has to come before the first
 * module is asked for, and the loader is what asks: here it also stays out of
 * the way of the first screen, which is drawn from what comes above it.
 */
export function placeImportMap(html: string): string {
  const map = IMPORT_MAP.exec(html);
  if (!map) {
    return html;
  }
  const without = html.replace(map[0], "");
  const inside = without.indexOf(AFTER_FIRST_SCREEN_JS);
  const loader = inside < 0 ? -1 : without.lastIndexOf("<script>", inside);
  if (loader < 0) {
    return html;
  }
  return without.slice(0, loader) + map[0].trim() + "\n    " + without.slice(loader);
}
