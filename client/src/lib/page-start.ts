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
 * So it is asked here, before anything loads. On `/app` and the Jam site, which
 * are nothing without the bundle, the answer is the whole page and nothing else
 * is requested; whatever of the document did arrive is taken out of the way, so
 * Tab cannot reach a link nobody sees. Elsewhere it depends on the document. The
 * home page, the blog and the marketing pages carry their own words and links
 * (`prerender-hero.ts`, `static-pages.ts`), so they get a strip at the bottom and
 * stay there to be read: `#pre-page` is brought back, since the stylesheet hides
 * it from every browser that runs scripts. A community, an invite or a profile is an empty page
 * without the bundle, so it gets the full message, with the way to the home page
 * and to the apps.
 *
 * Plain ES5 text with no dependencies: it has to run where the bundle cannot. Its
 * colours are the system's, because the tokens are in the stylesheet.
 */

const COPY = {
  "pt-BR": [
    "Este navegador é antigo demais pro pqp",
    "Atualiza o navegador e abre o pqp de novo. Chrome, Edge, Firefox e Safari funcionam nas versões atuais.",
    "Página inicial",
    "Baixar o app",
  ],
  en: [
    "This browser is too old for pqp",
    "Update it and open pqp again. Current versions of Chrome, Edge, Firefox and Safari all work.",
    "Home page",
    "Download the app",
  ],
  es: [
    "Este navegador es demasiado antiguo para pqp",
    "Actualízalo y abre pqp de nuevo. Chrome, Edge, Firefox y Safari funcionan en sus versiones actuales.",
    "Página de inicio",
    "Descargar la app",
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
function show(full,links){var w=words(),d=document,b=d.body||d.documentElement.appendChild(d.createElement("body")),m=d.createElement("div"),h=d.createElement(full?"h1":"strong"),p=d.createElement("p"),s;m.id="pqp-too-old";m.style.cssText="position:fixed;right:0;bottom:0;left:0;z-index:2147483647;overflow:auto;box-sizing:border-box;text-align:center;background:Canvas;color:CanvasText;color-scheme:dark;"+(full?"top:0;padding:25vh 24px 24px;font:17px/1.5 system-ui,-apple-system,sans-serif":"max-height:40vh;padding:12px 16px;border-top:1px solid GrayText;font:15px/1.4 system-ui,-apple-system,sans-serif");h.textContent=w[0];h.style.cssText="display:block;margin:0 auto "+(full?"12px;max-width:26em;font-size:24px;line-height:1.3":"2px");p.textContent=w[1];p.style.cssText="margin:0 auto;max-width:"+(full?"32em":"60em");m.appendChild(h);m.appendChild(p);if(links){s=d.createElement("p");s.style.cssText="margin:20px 0 0";[["/",2],["/download",3]].forEach(function(x){var a=d.createElement("a");a.href=x[0];a.textContent=w[x[1]];a.style.cssText="display:inline-block;padding:12px;color:LinkText";s.appendChild(a)});m.appendChild(s)}if(full){s=d.createElement("style");s.textContent="body>:not(#pqp-too-old){display:none!important}";m.appendChild(s)}else m.setAttribute("role","status");b.appendChild(m);if(!full)b.style.paddingBottom=m.offsetHeight+"px"}
if(STOP||/^\\/app(\\/|$)/.test(location.pathname)){window.stop();show(true);return}
addEventListener("DOMContentLoaded",function(){var p=document.getElementById("pre-page"),e;if(p)p.style.display="block";e=!document.body.innerText.trim();show(e,e)})})()}`;

export interface PageStart {
  build: string;
  builtAt: number;
}

export function pageStartScript(id: PageStart, options: { ownWords: boolean }): string {
  return `<script>window.__PQP_PAGE_BUILD__=${json({ build: id.build, builtAt: id.builtAt })};${TOO_OLD_JS.replace("STOP", String(!options.ownWords))}</script>`;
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
