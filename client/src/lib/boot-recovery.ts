/**
 * When the page's own files stop arriving while it is still loading (a phone
 * leaves Wi-Fi, a tunnel, a site that is down for a moment), nothing of the app
 * exists yet to say so: the script that would is the one that did not come. The
 * tab stayed blank, or showed the home page's first screen without its styles,
 * for good, even after the connection returned.
 *
 * This is a few lines of plain script written into the page itself, ahead of the
 * bundle (`defer-entry.ts` places it). `window.__pqpWait()` asks the site for
 * `/version.json`, and then one of two things is true:
 *
 *  - NO ANSWER. It says so and keeps asking. When the site answers, it reloads.
 *  - AN ANSWER, so the site is up and one file is missing: a deploy that
 *    replaced it, one dropped request, an ad blocker. It reloads at once, once
 *    more two seconds later, and after that it stops reloading and asks for the
 *    missing file instead. When the file is there, it reloads.
 *
 * NEVER A LOOP. At most two reloads in five minutes while a file is missing, and
 * four when the file keeps being there and the page still does not start. Then
 * only the button reloads. The count is in `sessionStorage`; where it cannot be
 * kept, it never reloads on its own. Coming back from no answer starts over.
 *
 * NEVER OVER AN APP THAT WORKS. When all that is missing is a stylesheet and the
 * reloads did not bring it, the page is left as it is, with one small button in
 * a corner that asks again (`window.__pqpOffer`).
 *
 * SAFARI REMEMBERS THE FAILURE. After a reload WebKit answers the files that did
 * not arrive from memory, as failed, without asking the network, so the reload
 * changed nothing. Asking for the files afresh first, which every reload here
 * does, leaves them in the cache for the reload to find.
 *
 * Its strings live here because the language catalogue is in the files that did
 * not arrive, and its colours are the system's because the tokens are in the
 * stylesheet. Keep it free of dependencies and of modern syntax.
 */

/** Shared with `chunk-reload.ts`. */
export const RELOADED_AT_KEY = "pqp:stale-chunk-reload-at";
export const RELOAD_COOLDOWN_MS = 30_000;

/** `<reloads>:<time of the last one>`, for the count above. */
export const BOOT_RELOADS_KEY = "pqp:boot-reloads";
const COUNT_FOR_MS = 5 * 60_000;
/** Reloads taken while a file is still missing. */
export const MAX_BLIND_RELOADS = 2;
/** Reloads taken in all, when the missing file is there again. */
const MAX_RELOADS = 4;

/** Seconds between two questions; the last one repeats. */
const NO_ANSWER_WAITS_S = [1, 2, 4, 8, 15];
/** The same for the missing file, while the site answers. */
const FILE_WAITS_S = [1, 2, 3, 5, 5, 5, 5, 5, 10, 15];

/** No answer: title, line. One file missing: title, line. The button. Only the styles missing. */
const COPY = {
  "pt-BR": [
    "Sem conexão com o pqp",
    "A gente continua tentando e abre assim que voltar.",
    "Uma parte do pqp não carregou",
    "O site está no ar, mas um arquivo não chegou. Tenta de novo daqui a pouco. Um bloqueador de anúncios também pode causar isso.",
    "Tentar de novo",
    "O visual não carregou.",
  ],
  en: [
    "Can't reach pqp",
    "We keep trying and open it as soon as it is back.",
    "Part of pqp didn't load",
    "The site is up, but one of its files didn't arrive. Try again in a moment. An ad blocker can also cause this.",
    "Try again",
    "The styles didn't load.",
  ],
  es: [
    "Sin conexión con pqp",
    "Seguimos intentando y se abre en cuanto vuelva.",
    "Una parte de pqp no cargó",
    "El sitio está en línea, pero un archivo no llegó. Intenta de nuevo en un momento. Un bloqueador de anuncios también puede causarlo.",
    "Intentar de nuevo",
    "El diseño no cargó.",
  ],
};

const json = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

/** Defines `window.__pqpWait`. Plain ES5, run inside the loader's own function. */
export const BOOT_RECOVERY_JS = `var waiting=0,need=0,heard=0,tries=0,timer=0,asking=0,polled=0,box=null,lost=0,stop=null,bad={};
function count(v){try{var k=${json(BOOT_RELOADS_KEY)};if(v===undefined){var r=(sessionStorage.getItem(k)||"").split(":");return Date.now()-r[1]<${COUNT_FOR_MS}?+r[0]:0}sessionStorage.setItem(k,v+":"+Date.now());return v}catch(e){return -1}}
function words(){var c=${json(COPY)},l="";try{l=localStorage.getItem("pqp:locale")||""}catch(e){}l=(l||navigator.language||"en").toLowerCase();return l.indexOf("pt")===0?c["pt-BR"]:l.indexOf("es")===0?c.es:c.en}
function show(part){if(!document.body)return;var w=words();if(!box){var scheme=document.documentElement.getAttribute("data-theme")==="light"?"light":"dark";box=document.createElement("div");box.id="pqp-wait";box.setAttribute("role","alert");box.style.cssText="position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:32px;text-align:center;font:16px/1.5 system-ui,sans-serif;background:Canvas;color:CanvasText;color-scheme:"+scheme;var h=document.createElement("strong"),p=document.createElement("span"),b=document.createElement("button");h.style.cssText="font-size:20px";p.style.cssText="max-width:32em";b.type="button";b.textContent=w[4];b.style.cssText="min-height:44px;margin-top:8px;padding:0 20px;border-radius:12px;border:1px solid;background:none;color:inherit;font:inherit;font-weight:600;cursor:pointer";b.onclick=function(){b.style.opacity=".5";setTimeout(function(){b.style.opacity=""},600);ask(1)};box.appendChild(h);box.appendChild(p);box.appendChild(b);document.body.appendChild(box)}if(box.firstChild.textContent!==w[part]){box.childNodes[0].textContent=w[part];box.childNodes[1].textContent=w[part+1]}}
function offer(){if(document.getElementById("pqp-look")||!document.body)return;var w=words(),o=document.createElement("div"),b=document.createElement("button");o.id="pqp-look";o.setAttribute("role","status");o.style.cssText="position:fixed;right:12px;bottom:12px;z-index:2147483647;display:flex;align-items:center;gap:12px;padding:8px 8px 8px 16px;border:1px solid GrayText;border-radius:12px;font:14px/1.4 system-ui,sans-serif;background:Canvas;color:CanvasText;color-scheme:dark";o.appendChild(document.createTextNode(w[5]));b.type="button";b.textContent=w[4];b.style.cssText="min-height:40px;padding:0 14px;border-radius:8px;border:1px solid;background:none;color:inherit;font:inherit;font-weight:600;cursor:pointer";b.onclick=function(){if(b.disabled)return;b.disabled=true;b.style.opacity=".5";get("/version.json?t="+Date.now(),"no-store",8000,function(r){if(r.status>=500)throw 0}).then(files).then(function(){location.reload()},function(){b.disabled=false;b.style.opacity=""})};o.appendChild(b);document.body.appendChild(o)}
function done(){clearTimeout(timer);if(box)box.remove();box=null;waiting=0}
function later(list){clearTimeout(timer);timer=setTimeout(function(){ask(0)},list[Math.min(tries++,list.length-1)]*(800+Math.random()*400))}
function get(url,mode,ms,read){var c=window.AbortController?new AbortController():null,limit=setTimeout(function(){if(c)c.abort()},ms);return fetch(url,{cache:mode,signal:c?c.signal:undefined}).then(read).then(function(v){clearTimeout(limit);return v},function(e){clearTimeout(limit);throw e})}
function files(){var l=Object.keys(bad),all=!l.length;if(all){var n=document.querySelectorAll('link[rel="modulepreload"],link[rel="stylesheet"],script[type="module"][src]');for(var i=0;i<n.length;i++)l.push(n[i].href||n[i].src)}return Promise.all(l.map(function(u){return get(u,all&&!window.GestureEvent?"default":"reload",30000,function(r){return r.ok&&r.blob().then(function(){return true})}).catch(function(){return false})})).then(function(a){return a.indexOf(false)<0})}
function reload(tap){if((stop&&stop())||(window.__pqpBusy&&window.__pqpBusy())){done();return}if(!tap&&count(count()+1)<0){show(2);return}try{sessionStorage.setItem(${json(RELOADED_AT_KEY)},String(Date.now()))}catch(e){}location.reload()}
function answered(tap,ok){if(tap){reload(1);return}if(lost){lost=0;tries=0;polled=0;count(0)}var n=count();if(n>=0&&(n<${MAX_BLIND_RELOADS}||(ok&&n<${MAX_RELOADS}))){if(!n||(polled&&ok)){reload();return}if(need)show(2);clearTimeout(timer);timer=setTimeout(reload,n*2000);return}if(!need){done();offer();return}show(2);polled=1;if(n>=0&&n<${MAX_RELOADS})later(${json(FILE_WAITS_S)})}
function ask(tap){if(asking)return;asking=1;clearTimeout(timer);get("/version.json?t="+Date.now(),"no-store",8000,function(r){if(r.status>=500)throw 0}).then(files).then(function(ok){asking=0;answered(tap,ok)},function(){asking=0;if(!lost)tries=0;lost=1;show(0);later(${json(NO_ANSWER_WAITS_S)})})}
window.__pqpReloads=count;window.__pqpOffer=offer;window.__pqpWait=function(s,styles){if(s)stop=s;if(!styles)need=1;if(waiting)return;waiting=1;if(!heard){heard=1;addEventListener("online",function(){if(waiting)ask(0)})}ask(0)};`;

declare global {
  interface Window {
    /**
     * Absent in a dev server and in tests: there is no loader there. `stop` is
     * asked at the moment of the reload; true means leave the page alone.
     * `onlyStyles` when the page works without what is missing.
     */
    __pqpWait?: (stop?: (() => boolean) | null, onlyStyles?: boolean) => void;
    /** Reloads taken lately because a file was missing; -1 when it cannot be known. */
    __pqpReloads?: () => number;
    /** Only the styles are missing and reloading did not help: a small way to ask again. */
    __pqpOffer?: () => void;
    /** Set by the app: something a reload would take away is going on. */
    __pqpBusy?: () => boolean;
  }
}
