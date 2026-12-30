/**
 * The first script of every built page: which build this is, and whether this
 * browser can run it at all. Written by `client/vite.config.ts`.
 *
 * FIRST, AHEAD OF THE STYLESHEET. An inline script waits for every stylesheet
 * linked above it, and the app's module does not. The build id used to sit below
 * the link, so on a slow stylesheet the app started before the page had said
 * which build it is, took itself for a developer's own and never looked for a
 * new version again, a forced one included. `assertPageStart` refuses a build
 * where that order comes back.
 *
 * A BROWSER THAT IS TOO OLD. The bundle needs import maps and
 * `import.meta.resolve` (Chrome 105, Firefox 108, Safari 16.4). Below that it
 * starts and breaks on its first lazy file, which reads as a pqp that is broken.
 * So it is asked here, before anything loads, and answered with one calm page.
 * On `/app` and the Jam site nothing else is even requested. Elsewhere the
 * document carries words a crawler reads (`prerender-hero.ts`,
 * `static-pages.ts`), so it is left whole underneath the message.
 *
 * Plain ES5 text with no dependencies: it has to run where the bundle cannot. Its
 * colours are the system's, because the tokens are in the stylesheet.
 */

const COPY = {
  "pt-BR": [
    "Este navegador é antigo demais pro pqp",
    "Atualiza o navegador e abre o pqp de novo. Chrome, Edge, Firefox e Safari funcionam nas versões atuais.",
  ],
  en: [
    "This browser is too old for pqp",
    "Update it and open pqp again. Current versions of Chrome, Edge, Firefox and Safari all work.",
  ],
  es: [
    "Este navegador es demasiado antiguo para pqp",
    "Actualízalo y abre pqp de nuevo. Chrome, Edge, Firefox y Safari funcionan en sus versiones actuales.",
  ],
};

const json = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

/**
 * `container-type` stands in for `import.meta.resolve`, which a classic script
 * cannot ask about: Chrome got both in 105. Firefox had `resolve` before import
 * maps, and Safari got the two together, so the map alone answers for them.
 */
const CAN_RUN = `(function(){try{return HTMLScriptElement.supports("importmap")&&(CSS.supports("container-type:inline-size")||CSS.supports("-moz-appearance:none"))}catch(e){return false}})()`;

const TOO_OLD_JS = `if(!${CAN_RUN}){window.__pqpTooOld=1;(function(){
function words(){var c=${json(COPY)},l="";try{l=localStorage.getItem("pqp:locale")||""}catch(e){}l=(l||navigator.language||"en").toLowerCase();return l.indexOf("pt")===0?c["pt-BR"]:l.indexOf("es")===0?c.es:c.en}
function show(){var w=words(),d=document,b=d.body||d.documentElement.appendChild(d.createElement("body")),m=d.createElement("div"),h=d.createElement("h1"),p=d.createElement("p");m.id="pqp-too-old";m.style.cssText="position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483647;overflow:auto;box-sizing:border-box;padding:25vh 24px 24px;text-align:center;font:17px/1.5 system-ui,-apple-system,sans-serif;background:Canvas;color:CanvasText;color-scheme:dark";h.textContent=w[0];h.style.cssText="margin:0 auto 12px;max-width:26em;font-size:24px;line-height:1.3";p.textContent=w[1];p.style.cssText="margin:0 auto;max-width:32em";m.appendChild(h);m.appendChild(p);b.appendChild(m)}
if(STOP||/^\\/app(\\/|$)/.test(location.pathname)){window.stop();show();return}
addEventListener("DOMContentLoaded",show)})()}`;

export interface PageStart {
  build: string;
  builtAt: number;
  /** The name of what a person runs (`build-files.ts`). */
  files?: string;
}

export function pageStartScript(id: PageStart, options: { ownWords: boolean }): string {
  return `<script>window.__PQP_PAGE_BUILD__=${json(id)};${TOO_OLD_JS.replace("STOP", String(!options.ownWords))}</script>`;
}

/** Right after the two metas a page has to open with, in front of the title. */
export function placePageStart(html: string, script: string): string {
  const title = html.indexOf("<title>");
  return title < 0 ? html : `${html.slice(0, title)}${script}\n    ${html.slice(title)}`;
}

/** What is wrong with where the page start sits, or null when nothing is. */
export function pageStartProblem(html: string): string | null {
  const at = html.indexOf("window.__PQP_PAGE_BUILD__=");
  if (at < 0) {
    return "does not say which build it is";
  }
  // Anything that can start the app, or make an inline script wait.
  const rest = /<link[^>]*rel="(?:stylesheet|modulepreload)"|<script[^>]*(?:type="(?:module|importmap)"|\bsrc=)|createElement\("script"\)/;
  const other = rest.exec(html);
  if (!other) {
    return "starts no app";
  }
  return other.index < at
    ? `says which build it is after ${other[0]}, so the app can start without knowing`
    : null;
}
