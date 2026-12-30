/**
 * When the page's own files stop arriving while it is still loading (a phone
 * leaves Wi-Fi, a tunnel, a site that is down for a moment), nothing of the app
 * exists yet to say so: the script that would is the one that did not come. The
 * tab stayed blank, or showed the home page's first screen without its styles,
 * for good, even after the connection returned.
 *
 * This is a few lines of plain script written into the page itself, ahead of the
 * bundle (`defer-entry.ts` places it). `window.__pqpWait()` puts a short message
 * on screen, asks the site for `/version.json` until it answers, and then
 * reloads. The same function serves `chunk-reload.ts` for the app's own chunk.
 *
 * NEVER A LOOP. A reload is taken only when the site has just answered, and at
 * most once every 30 seconds when it answers and the page still does not load
 * (a broken deploy), with the same `sessionStorage` note `chunk-reload.ts`
 * keeps. Coming back from no answer at all is a new chance and does not wait.
 * Where that note cannot be kept, it never reloads on its own: the button does.
 *
 * SAFARI REMEMBERS THE FAILURE. After a reload WebKit answers the files that did
 * not arrive from memory, as failed, without asking the network, so the reload
 * changed nothing. There (`GestureEvent`) they are asked for afresh first, which
 * also leaves them in the cache for the reload to find.
 *
 * Its three strings live here because the language catalogue is in the files
 * that did not arrive, and its colours are the system's because the tokens are in
 * the stylesheet. Keep it free of dependencies and of modern syntax.
 */

/** Shared with `chunk-reload.ts`. */
export const RELOADED_AT_KEY = "pqp:stale-chunk-reload-at";
export const RELOAD_COOLDOWN_MS = 30_000;

/** Seconds between two questions; the last one repeats. */
const WAITS_S = [1, 2, 4, 8, 15];

const COPY = {
  "pt-BR": ["Sem conexão com o pqp", "A gente continua tentando e abre assim que voltar.", "Tentar de novo"],
  en: ["Can't reach pqp", "We keep trying and open it as soon as it is back.", "Try again"],
  es: ["Sin conexión con pqp", "Seguimos intentando y se abre en cuanto vuelva.", "Intentar de nuevo"],
};

/** Defines `window.__pqpWait`. Plain ES5, run inside the loader's own function. */
export const BOOT_RECOVERY_JS = `var waiting=0,heard=0,tries=0,timer=0,asking=0,box=null,lost=0,stop=null,note=${JSON.stringify(RELOADED_AT_KEY)},opened=Date.now();
function words(){var c=${JSON.stringify(COPY).replace(/</g, "\\u003c")},l="";try{l=localStorage.getItem("pqp:locale")||""}catch(e){}l=(l||navigator.language||"en").toLowerCase();return l.indexOf("pt")===0?c["pt-BR"]:l.indexOf("es")===0?c.es:c.en}
function show(){if(box||!document.body)return;var w=words(),scheme=document.documentElement.getAttribute("data-theme")==="light"?"light":"dark";box=document.createElement("div");box.id="pqp-wait";box.setAttribute("role","alert");box.style.cssText="position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:32px;text-align:center;font:16px/1.5 system-ui,sans-serif;background:Canvas;color:CanvasText;color-scheme:"+scheme;var h=document.createElement("strong"),p=document.createElement("span"),b=document.createElement("button");h.textContent=w[0];h.style.cssText="font-size:20px";p.textContent=w[1];b.type="button";b.textContent=w[2];b.style.cssText="min-height:44px;margin-top:8px;padding:0 20px;border-radius:12px;border:1px solid;background:none;color:inherit;font:inherit;font-weight:600;cursor:pointer";b.onclick=function(){b.style.opacity=".5";setTimeout(function(){b.style.opacity=""},600);ask(1)};box.appendChild(h);box.appendChild(p);box.appendChild(b);document.body.appendChild(box)}
function later(ms){clearTimeout(timer);timer=setTimeout(function(){ask(0)},ms)}
function reload(){var done=function(){if(stop&&stop()){if(box)box.remove();box=null;waiting=0;return}location.reload()};if(!window.GestureEvent||!window.Promise){done();return}var l=document.querySelectorAll('link[rel="modulepreload"],link[rel="stylesheet"],script[type="module"][src]'),all=[];for(var i=0;i<l.length;i++){all.push(fetch(l[i].href||l[i].src,{cache:"reload"}).catch(function(){}))}Promise.all(all).then(done)}
function answered(tap){if(tap){reload();return}var now=Date.now(),at=0;try{at=Number(sessionStorage.getItem(note))||0;if(!lost&&at<opened&&now-at<${RELOAD_COOLDOWN_MS}){show();later(at+${RELOAD_COOLDOWN_MS}-now);return}sessionStorage.setItem(note,String(now))}catch(e){show();return}reload()}
function ask(tap){if(asking)return;asking=1;clearTimeout(timer);var ac=window.AbortController?new AbortController():null,limit=setTimeout(function(){if(ac)ac.abort()},8000);fetch("/version.json?t="+Date.now(),{cache:"no-store",signal:ac?ac.signal:undefined}).then(function(r){if(r.status>=500)throw 0;clearTimeout(limit);asking=0;answered(tap)}).catch(function(){clearTimeout(limit);asking=0;lost=1;show();var s=${JSON.stringify(WAITS_S)};later(s[Math.min(tries++,s.length-1)]*(800+Math.random()*400))})}
window.__pqpWait=function(s){if(s)stop=s;if(waiting)return;waiting=1;if(!heard){heard=1;addEventListener("online",function(){if(waiting)ask(0)})}ask(0)};`;

declare global {
  interface Window {
    /** Absent in a dev server and in tests: there is no loader there. */
    /** `stop` is asked at the moment of the reload; true means leave the page alone. */
    __pqpWait?: (stop?: () => boolean) => void;
  }
}
