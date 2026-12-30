/**
 * The redesigned operator dashboard: fetching, routing and drawing.
 *
 * Every sentence and number comes from `novo-model.js` (pure, tested) or from
 * `insights.js` (the verdicts, shared with the classic page). This file only
 * decides when to read and how to draw.
 *
 * CADENCE, same as the classic page: /metrics and /health every 30 s,
 * /occupancy on load and at most every five minutes, /activity when Hoje or
 * Crescimento opens, the feedback queue when Fila opens, the flags when
 * Sistema opens. The minute-level heatmap reads 21 days once per session.
 *
 * MOTION. The entrance plays once per screen per session: `#root.enter` is
 * removed after it, so a 30 s poll updates text in place instead of replaying
 * anything. A number that changed tweens and flashes once. Charts draw at
 * their container's real width and redraw, without animation, on resize.
 */
(function () {
  "use strict";

  var M = window.PQPNovo;
  var I = window.PQPInsights;
  var REFRESH_MS = 30000;
  var OCC_REFRESH_MS = 300000;
  var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var S = {
    screen: "hoje", visited: {}, metrics: null, prevMetrics: null, health: null,
    occupancy: null, occupancyAt: 0, activity: null, activityDays: 90, heat: null, heatLoading: false, heatError: null,
    feed: [], fb: { kind: "", status: "open", items: [], next: null, sel: null, counts: null, busy: false, loaded: false, seq: 0 },
    flags: null, flagBusy: false, open: {}, numbers: {}, firstDraw: {}
  };

  // ---------------------------------------------------------------- helpers
  function $(id) { return document.getElementById(id); }
  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === "class") el.className = v;
        else if (k === "text") el.textContent = v;
        else if (k === "style") el.setAttribute("style", v);
        else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? "" : v);
      });
    }
    (kids || []).forEach(function (c) { if (c != null) el.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return el;
  }
  var SVGNS = "http://www.w3.org/2000/svg";
  function s(tag, attrs) {
    var el = document.createElementNS(SVGNS, tag);
    Object.keys(attrs || {}).forEach(function (k) { if (attrs[k] != null) el.setAttribute(k, attrs[k]); });
    return el;
  }
  /**
   * The deadline covers the whole read, body included: a response that
   * sends its headers and then stalls must not hang a poll forever.
   */
  function fetchJson(path, init) {
    var ctrl = "AbortController" in window ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 9000);
    return fetch(path, Object.assign({ cache: "no-store", credentials: "same-origin", signal: ctrl ? ctrl.signal : undefined }, init || {}))
      .then(function (r) {
        if (!r.ok) {
          var err = new Error("http " + r.status);
          err.status = r.status;
          err.retryAfter = Number(r.headers.get("Retry-After")) || null;
          throw err;
        }
        return r.json();
      })
      .then(function (body) { clearTimeout(timer); return body; }, function (e) { clearTimeout(timer); throw e; });
  }
  function color(key) { return { accent: "var(--accent)", series: "var(--series)", warn: "var(--warn)", bad: "var(--bad)", ok: "var(--ok)", faint: "var(--faint)" }[key] || key; }
  function fmt(n) { return M.fmt(n); }
  function stamp(iso) {
    try { return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)); } catch { return ""; }
  }
  function ago(iso) {
    var s0 = (Date.now() - Date.parse(iso)) / 1000;
    if (!isFinite(s0)) return "";
    if (s0 < 60) return "agora";
    if (s0 < 3600) return "há " + Math.round(s0 / 60) + " min";
    if (s0 < 86400) return "há " + Math.round(s0 / 3600) + " h";
    var d = Math.round(s0 / 86400);
    return d === 1 ? "há 1 dia" : "há " + d + " dias";
  }
  /** A latency, with a sub-millisecond reading shown as such rather than as 0. */
  function ms(v) { return v == null ? "—" : v < 1 ? "<1 ms" : fmt(v) + " ms"; }
  function clear(el) { while (el && el.firstChild) el.removeChild(el.firstChild); return el; }
  /** "toque" on touch screens, "passe o mouse" where there is a mouse. */
  var POINT = window.matchMedia && window.matchMedia("(hover: none)").matches ? "toque" : "passe o mouse";
  function firstTime(key) { if (S.firstDraw[key]) return false; S.firstDraw[key] = true; return !reduceMotion; }

  /** Tween a number in place. First sight counts up from zero; a change flashes once. */
  function setNumber(el, key, value, format) {
    format = format || fmt;
    if (value == null || typeof value !== "number") { el.textContent = value == null ? "—" : String(value); return; }
    var prev = S.numbers[key];
    S.numbers[key] = value;
    if (reduceMotion) { el.textContent = format(value); return; }
    var from = prev == null ? 0 : prev;
    if (prev != null && prev === value) { el.textContent = format(value); return; }
    var start = performance.now(), dur = prev == null ? 950 : 600;
    if (prev != null) { el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); }
    cancelAnimationFrame(el._raf);
    var step = function (now) {
      var p = Math.min(1, (now - start) / dur), e = 1 - Math.pow(1 - p, 3);
      el.textContent = format(from + (value - from) * e);
      if (p < 1) el._raf = requestAnimationFrame(step);
    };
    el._raf = requestAnimationFrame(step);
  }

  function sparkline(series, key, colorKey, label) {
    var w = 108, hgt = 36;
    var svg = s("svg", { class: "spark", viewBox: "0 0 " + w + " " + hgt, role: "img", "aria-label": label || "tendência" });
    if (!series || series.length < 2) return svg;
    var real = series.filter(function (v) { return typeof v === "number"; });
    if (real.length < 2) return svg;
    var gaps = real.length < series.length;
    var mx = Math.max.apply(null, real), mn = Math.min.apply(null, real), rng = (mx - mn) || 1;
    var at = function (v, i) { return [i * (w / (series.length - 1)), hgt - 3 - (v - mn) / rng * (hgt - 6)]; };
    var segs = [], cur = [], pts = [];
    series.forEach(function (v, i) {
      if (typeof v !== "number") { if (cur.length) segs.push(cur); cur = []; return; }
      var p = at(v, i); cur.push(p); pts.push(p);
    });
    if (cur.length) segs.push(cur);
    var animate = firstTime("spark:" + key);
    var str = function (seg) { return seg.map(function (p) { return p[0].toFixed(1) + "," + p[1].toFixed(1); }).join(" "); };
    // The shaded area only under an unbroken line: under a gappy one it
    // would claim readings that were never taken.
    if (!gaps) svg.appendChild(s("polygon", { points: "0," + hgt + " " + str(pts) + " " + w + "," + hgt, fill: color(colorKey), opacity: "0.13", class: animate ? "fadein" : null }));
    segs.forEach(function (seg) {
      if (seg.length === 1) { svg.appendChild(s("circle", { cx: seg[0][0].toFixed(1), cy: seg[0][1].toFixed(1), r: "1.4", fill: color(colorKey) })); return; }
      svg.appendChild(s("polyline", { points: str(seg), fill: "none", stroke: color(colorKey), "stroke-width": "1.8", "stroke-linejoin": "round", "stroke-linecap": "round", pathLength: gaps ? null : "1", class: gaps ? null : (animate ? "draw" : "drawn") }));
    });
    var last = pts[pts.length - 1];
    svg.appendChild(s("circle", { cx: last[0].toFixed(1), cy: last[1].toFixed(1), r: "3", fill: color(colorKey), class: animate ? "pop" : null, style: animate ? "animation-delay:1000ms" : null }));
    return svg;
  }

  /** KPI cards, keyed: created once, then updated in place on every poll. */
  function renderKpis(host, list, prefix) {
    list.forEach(function (k, i) {
      var id = prefix + k.key;
      var card = document.getElementById(id);
      if (!card) {
        card = h("div", { class: "kpi rise", id: id, style: "animation-delay:" + (120 + i * 60) + "ms" }, [
          h("div", { class: "k-top" }, [h("span", { class: "k-label" }), h("span", { class: "badge" })]),
          h("div", { class: "k-mid" }, [h("span", { class: "k-value num" }), h("span", { class: "k-spark" })]),
          h("span", { class: "k-note" })
        ]);
        host.appendChild(card);
      }
      card.querySelector(".k-label").textContent = k.label;
      var b = card.querySelector(".badge");
      b.textContent = k.badge ? k.badge.text : "";
      b.className = "badge " + (k.badge ? k.badge.tone : "");
      b.hidden = !k.badge || !k.badge.text;
      var v = card.querySelector(".k-value");
      if (k.value != null) setNumber(v, id, k.value, k.format);
      else v.textContent = k.text != null ? k.text : "—";
      // A money or long text value steps down a size instead of wrapping.
      v.classList.toggle("long", k.value == null && String(v.textContent).length > 5);
      card.querySelector(".k-note").textContent = k.note || "";
      var sp = card.querySelector(".k-spark");
      clear(sp).appendChild(sparkline(k.series, id, k.color, k.series ? "tendência de " + k.label + (k.seriesNote ? ", " + k.seriesNote : "") : null));
      if (!k.series) sp.firstChild.setAttribute("aria-hidden", "true");
      if (k.series) sp.title = k.seriesNote || "";
    });
  }

  /** A details panel whose rows keep their open state across polls. */
  function details(host, id, note, rows) {
    var panel = document.getElementById(id);
    if (!panel) {
      panel = h("section", { class: "details rise", id: id, style: "animation-delay:500ms", "aria-label": "detalhes" }, [
        h("header", null, [h("h2", { text: "detalhes" }), h("span", { class: "dnote" })])
      ]);
      host.appendChild(panel);
    }
    panel.querySelector(".dnote").textContent = note;
    rows.forEach(function (r) {
      var rid = id + "-" + r.id;
      var row = document.getElementById(rid);
      if (!row) {
        var btn = h("button", { type: "button", "aria-expanded": "false", "aria-controls": rid + "-b" }, [
          h("span", { class: "dt" }), h("span", { class: "ds" }),
          (function () { var c = s("svg", { class: "chev", width: "16", height: "16", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }); c.appendChild(s("polyline", { points: "6 9 12 15 18 9" })); return c; })()
        ]);
        row = h("div", { class: "drow", id: rid }, [btn, h("div", { class: "dbody", id: rid + "-b" }, [h("div", null, [h("div", { class: "dinner" })])])]);
        btn.addEventListener("click", function () {
          S.open[rid] = !S.open[rid];
          row.classList.toggle("open", !!S.open[rid]);
          btn.setAttribute("aria-expanded", S.open[rid] ? "true" : "false");
        });
        if (r.openByDefault && S.open[rid] == null) S.open[rid] = true;
        row.classList.toggle("open", !!S.open[rid]);
        btn.setAttribute("aria-expanded", S.open[rid] ? "true" : "false");
        panel.appendChild(row);
      }
      row.querySelector(".dt").textContent = r.title;
      row.querySelector(".ds").textContent = r.summary;
      var inner = clear(row.querySelector(".dinner"));
      (r.body || []).forEach(function (el) { if (el) inner.appendChild(el); });
    });
  }
  /** Open a details row and bring it into view (used by "ver leitura"). */
  function openRow(rid) {
    var row = document.getElementById(rid); if (!row) return;
    S.open[rid] = true;
    row.classList.add("open");
    var btn = row.querySelector("button"); if (btn) btn.setAttribute("aria-expanded", "true");
    row.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    if (btn) btn.focus({ preventScroll: true });
  }
  function stats(list) {
    return h("div", { class: "stats" }, list.map(function (x) {
      return h("div", { class: "stat" }, [h("span", { class: "sk", text: x[0] }), h("span", { class: "sv num", text: x[1] }), h("span", { class: "sn", text: x[2] || "" })]);
    }));
  }
  function table(head, rows, right) {
    right = right || [];
    return h("div", { style: "overflow-x:auto" }, [h("table", { class: "t" }, [
      h("thead", null, [h("tr", null, head.map(function (c, i) { return h("th", { class: right.indexOf(i) >= 0 ? "r" : null, text: c }); }))]),
      h("tbody", null, rows.map(function (r) {
        return h("tr", null, r.map(function (c, i) { return h("td", { class: (right.indexOf(i) >= 0 ? "r num " : "") + (i > 0 && right.indexOf(i) < 0 ? "m" : ""), text: c == null ? "—" : String(c) }); }));
      }))
    ])]);
  }
  function para(text) { return h("p", { class: "foot", style: "margin:0;font-size:13px;line-height:1.6;color:var(--muted);max-width:900px", text: text }); }
  // A deep link visits the classic view once; only the header's "visão
  // clássica" button changes which view "/" opens.
  function classicLink(hash, text) { return h("a", { href: "/?classico=1&visita=1#" + hash, style: "font-size:13px;font-weight:600;text-decoration:none", text: text + " →" }); }

  // ---------------------------------------------------------------- charts

  /** Bars at the container's real width, with a hover tooltip. */
  function barChart(host, values, labels, opts) {
    var W = Math.max(280, host.clientWidth || 600), H = opts.height || 190;
    // A 30 s poll with the same numbers must not tear down an open tooltip.
    var key = W + "|" + values.join(",") + "|" + labels.join(",");
    if (host._key === key) return;
    host._key = key;
    clear(host);
    var n = values.length; if (!n) { host.appendChild(h("p", { class: "empty", text: opts.empty || "sem dados ainda" })); return; }
    var max = Math.max.apply(null, values.concat([1]));
    var peakIdx = values.lastIndexOf(max);
    var animate = firstTime("bars:" + host.id);
    var wrap = h("div", { style: "position:relative;height:" + (H + 24) + "px" });
    [0.5, 1].forEach(function (f) { wrap.appendChild(h("span", { style: "position:absolute;left:0;right:0;top:" + Math.round(H - f * (H - 12)) + "px;border-top:1px dashed var(--line)" })); });
    wrap.appendChild(h("span", { style: "position:absolute;left:0;right:0;top:" + H + "px;border-top:1px solid var(--line2)" }));
    wrap.appendChild(h("span", { class: "axis", style: "position:absolute;left:0;top:" + (12 - 16) + "px;font-size:10.5px;color:var(--faint)", text: fmt(max) }));
    var row = h("div", { role: "img", "aria-label": opts.label, style: "position:absolute;left:0;right:0;top:0;height:" + H + "px;display:flex;align-items:flex-end" });
    var tip = h("div", { class: "tip" });
    var bars = [];
    values.forEach(function (v, i) {
      var bh = Math.max(v > 0 ? 2 : 0, v / max * (H - 12));
      var bar = h("div", { class: animate ? "grow" : null, style: "width:100%;height:" + bh.toFixed(1) + "px;border-radius:4px 4px 2px 2px;background:" + (i === peakIdx ? "var(--accent)" : "var(--series)") + ";opacity:" + (i === peakIdx ? 1 : 0.72) + ";transition:opacity 160ms;animation-delay:" + (i * 18) + "ms" });
      bars.push(bar);
      var col = h("div", { style: "flex:1;height:" + H + "px;display:flex;align-items:flex-end;padding:0 " + (W / n > 14 ? 2 : 1) + "px" }, [bar]);
      col.addEventListener("mouseenter", function () {
        bars.forEach(function (b, j) { b.style.opacity = j === i ? 1 : 0.28; });
        clear(tip).appendChild(h("span", null, [h("b", { class: "num", style: "font-size:14px", text: fmt(v) }), " " + (opts.unit || "")]));
        tip.appendChild(h("span", { class: "tt", text: (i === n - 1 ? (opts.lastLabel === "agora" ? "hora em curso" : "hoje, em curso") : labels[i]) || "" }));
        tip.classList.add("on");
        // Beside the bar, never over it: to its right on the left half of the
        // chart, to its left on the right half, level with its top.
        var slotW = W / n, x = i * slotW;
        var tw = tip.offsetWidth || 130;
        tip.style.left = (i < n / 2 ? x + slotW + 6 : Math.max(0, x - tw - 6)) + "px";
        tip.style.top = Math.min(H - 56, Math.max(0, H - bh - 10)) + "px";
      });
      row.appendChild(col);
    });
    row.addEventListener("mouseleave", function () {
      bars.forEach(function (b, j) { b.style.opacity = j === peakIdx ? 1 : 0.72; });
      tip.classList.remove("on");
    });
    wrap.appendChild(row);
    var lab = h("div", { style: "position:absolute;left:0;right:0;top:" + (H + 6) + "px;display:flex" });
    labels.forEach(function (t, i) {
      var show = i === 0 || i === n - 1 || i % Math.ceil(n / 5) === 0;
      lab.appendChild(h("span", { style: "flex:1;text-align:center;font-size:10.5px;color:var(--faint);white-space:nowrap;overflow:visible", text: show ? (i === n - 1 ? (opts.lastLabel || "hoje") : t) : "" }));
    });
    wrap.appendChild(lab);
    wrap.appendChild(tip);
    host.appendChild(wrap);
  }

  /** Lines at real width; null values break the line. Crosshair tooltip on hover. */
  function lineChart(host, series, labels, opts) {
    clear(host);
    var W = Math.max(300, host.clientWidth || 700), H = opts.height || 230;
    var n = labels.length;
    if (n < 2) { host.appendChild(h("p", { class: "empty", text: "sem dados ainda" })); return; }
    var max = 1;
    series.forEach(function (sr) { sr.values.forEach(function (v) { if (typeof v === "number" && v > max) max = v; }); });
    max *= 1.08;
    var X = function (i) { return i * (W / (n - 1)); };
    var Y = function (v) { return H - v / max * H; };
    var animate = firstTime("line:" + host.id + ":" + n);
    var svg = s("svg", { width: W, height: H, viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": opts.label });
    [0.25, 0.5, 0.75].forEach(function (f) { svg.appendChild(s("line", { x1: 0, x2: W, y1: H * f, y2: H * f, stroke: "var(--line)", "stroke-dasharray": "3 5" })); });
    svg.appendChild(s("line", { x1: 0, x2: W, y1: H, y2: H, stroke: "var(--line2)" }));
    var ylab = s("text", { x: 0, y: 12, class: "axis" }); ylab.textContent = fmt(max / 1.08); svg.appendChild(ylab);
    series.forEach(function (sr, si) {
      var segs = [], cur = [];
      sr.values.forEach(function (v, i) {
        if (typeof v !== "number") { if (cur.length) segs.push(cur); cur = []; return; }
        cur.push(X(i).toFixed(1) + "," + Y(v).toFixed(1));
      });
      if (cur.length) segs.push(cur);
      segs.forEach(function (pts) {
        if (pts.length < 2) return;
        if (sr.area) svg.appendChild(s("polygon", { points: pts[0].split(",")[0] + "," + H + " " + pts.join(" ") + " " + pts[pts.length - 1].split(",")[0] + "," + H, fill: sr.color, opacity: "0.10", class: animate ? "fadein" : null }));
        svg.appendChild(s("polyline", { points: pts.join(" "), fill: "none", stroke: sr.color, "stroke-width": sr.dashed ? "1.6" : "2", "stroke-dasharray": sr.dashed ? "4 4" : null, "stroke-linejoin": "round", pathLength: sr.dashed ? null : "1", class: sr.dashed ? (animate ? "fadein" : null) : (animate ? "draw" : "drawn"), style: animate ? "animation-delay:" + (si * 150) + "ms" : null }));
      });
    });
    if (opts.marker != null && opts.marker > 0 && opts.marker < n) {
      svg.appendChild(s("line", { x1: X(opts.marker), x2: X(opts.marker), y1: 0, y2: H, stroke: "var(--faint)", "stroke-dasharray": "2 4" }));
      var mt = s("text", { x: X(opts.marker) + 6, y: 14, class: "axis" }); mt.textContent = opts.markerLabel || ""; svg.appendChild(mt);
    }
    var wrap = h("div", { style: "position:relative;height:" + (H + 24) + "px" }, [svg]);
    var xl = h("div", { style: "position:absolute;left:0;right:0;top:" + (H + 6) + "px;display:flex;justify-content:space-between;font-size:10.5px;color:var(--faint)" });
    [0, Math.floor(n / 3), Math.floor(2 * n / 3), n - 1].forEach(function (i, k) { xl.appendChild(h("span", { text: k === 3 ? (opts.lastLabel || "hoje") : labels[i] })); });
    wrap.appendChild(xl);
    var cross = h("span", { style: "position:absolute;top:0;width:1px;height:" + H + "px;background:var(--muted);pointer-events:none;opacity:0;transition:opacity 120ms" });
    var tip = h("div", { class: "tip" });
    var dots = series.map(function (sr) { var d = h("span", { style: "position:absolute;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:50%;background:" + sr.color + ";border:2px solid var(--bg);pointer-events:none;opacity:0;transition:opacity 120ms" }); wrap.appendChild(d); return d; });
    wrap.appendChild(cross); wrap.appendChild(tip);
    var hit = h("div", { style: "position:absolute;left:0;top:0;width:100%;height:" + H + "px;cursor:crosshair" });
    hit.addEventListener("mousemove", function (ev) {
      // Measure the chart as displayed: while a window shrinks, the svg is
      // scaled down until the redraw, and drawn pixels are not screen pixels.
      var r = hit.getBoundingClientRect();
      var k = r.width ? r.width / W : 1;
      var i = Math.max(0, Math.min(n - 1, Math.round((ev.clientX - r.left) / (r.width / (n - 1)))));
      var x = X(i) * k;
      cross.style.left = x + "px"; cross.style.opacity = 1;
      clear(tip).appendChild(h("span", { class: "tt", text: i === n - 1 ? labels[i] + (opts.lastLabel ? " · " + opts.lastLabel : " · hoje, em curso") : labels[i] }));
      series.forEach(function (sr, si) {
        var v = sr.values[i];
        dots[si].style.opacity = typeof v === "number" ? 1 : 0;
        if (typeof v === "number") { dots[si].style.left = x + "px"; dots[si].style.top = Y(v) * k + "px"; }
        tip.appendChild(h("span", null, [h("b", { class: "num", style: "color:" + sr.color, text: typeof v === "number" ? fmt(v) : "—" }), " " + sr.label]));
      });
      tip.classList.add("on");
      tip.style.left = Math.max(0, Math.min(r.width - 190, x + 14)) + "px"; tip.style.top = "8px";
    });
    hit.addEventListener("mouseleave", function () { cross.style.opacity = 0; tip.classList.remove("on"); dots.forEach(function (d) { d.style.opacity = 0; }); });
    wrap.appendChild(hit);
    host.appendChild(wrap);
  }

  // ---------------------------------------------------------------- routing
  var SCREENS = ["hoje", "crescimento", "produto", "fila", "apps", "sistema"];
  var TO_CLASSIC = { hoje: "agora", crescimento: "tempo", produto: "pessoas", fila: "moderacao", apps: "controles", sistema: "controles" };
  function show(name) {
    if (SCREENS.indexOf(name) < 0) {
      name = "hoje";
      try { history.replaceState(null, "", "#hoje"); } catch { /* keep the stale hash */ }
    }
    $("toClassic").setAttribute("href", "/?classico=1#" + TO_CLASSIC[name]);
    S.screen = name;
    SCREENS.forEach(function (n) { $("screen-" + n).hidden = n !== name; });
    document.querySelectorAll(".tabs a").forEach(function (a) {
      if (a.getAttribute("data-tab") === name) {
        a.setAttribute("aria-current", "page");
        if (a.scrollIntoView && a.parentNode.scrollWidth > a.parentNode.clientWidth) a.scrollIntoView({ block: "nearest", inline: "center" });
      } else a.removeAttribute("aria-current");
    });
    try { localStorage.setItem("pqp-admin-view", "novo"); } catch { /* storage blocked */ }
    if (!S.visited[name]) {
      S.visited[name] = true;
      var root = $("root");
      root.classList.remove("enter"); void root.offsetWidth; root.classList.add("enter");
      clearTimeout(S.enterTimer);
      S.enterTimer = setTimeout(function () { root.classList.remove("enter"); }, 1700);
    }
    if (name === "hoje" || name === "crescimento") loadActivity(false);
    if (name === "hoje") loadHeat();
    if (name === "fila" && !S.fb.loaded) loadFeedback(false);
    if (name === "sistema" && !S.flags) loadFlags();
    if (name === "apps") { loadApps(false); renderApps(); }
    renderScreen(name);
  }
  window.addEventListener("hashchange", function () { show(location.hash.slice(1)); });

  /**
   * Lists here are rebuilt on every 30 s poll and after every action, which
   * would drop keyboard focus to the page each time. Remember what had focus
   * (its list, its tag, and its id or label with the numbers taken out, since
   * counts change between polls) and put focus back on the rebuilt twin.
   */
  function focusKey(el) {
    if (!el || el === document.body || !el.closest) return null;
    var host = el.id ? null : el.closest("[id]");
    var label = el.getAttribute("data-id") || el.getAttribute("aria-label") || (el.textContent || "").trim().replace(/\d[\d.,]*/g, "#").slice(0, 80);
    return { id: el.id || null, hostId: host ? host.id : null, tag: el.tagName, label: label };
  }
  function withFocus(fn) {
    var a = document.activeElement, k = focusKey(a);
    fn();
    // The render may have placed focus itself (a confirm step opening).
    if (!k || (a && document.contains(a)) || (document.activeElement && document.activeElement !== document.body)) return;
    var target = null;
    if (k.id) target = document.getElementById(k.id);
    else if (k.hostId && document.getElementById(k.hostId)) {
      var list = document.getElementById(k.hostId).querySelectorAll(k.tag);
      for (var i = 0; i < list.length && !target; i++) { var c = focusKey(list[i]); if (c && c.label === k.label) target = list[i]; }
    }
    if (target) target.focus({ preventScroll: true });
  }
  function renderScreen(name) {
    withFocus(function () { renderScreenNow(name); });
  }
  function renderScreenNow(name) {
    try {
      if (name === "hoje") renderHoje();
      else if (name === "crescimento") renderCrescimento();
      else if (name === "produto") renderProduto();
      else if (name === "fila") renderFila();
      // A poll never rebuilds an opened app: its forms hold what somebody is typing.
      else if (name === "apps") { if (!A.open && !A.dialog) renderApps(); }
      else if (name === "sistema") renderSistema();
    } catch (e) {
      if (window.console) console.error("[novo] render " + name, e);
    }
  }

  // ---------------------------------------------------------------- loading
  function refresh() {
    var metricsReq = fetchJson("/metrics").then(function (d) {
      if (!d || !d.users) throw new Error("payload inesperado");
      var at = new Date().toISOString();
      if (S.metrics) {
        var evs = M.feedDiff(S.metrics, d, at);
        if (evs.length) S.feed = evs.map(function (e) { e.fresh = true; return e; }).concat(S.feed.map(function (e) { e.fresh = false; return e; })).slice(0, 8);
      }
      S.prevMetrics = S.metrics; S.metrics = d;
      var readAt = new Date(d.generatedAt || at);
      $("readAt").textContent = "lido às " + (function () { try { return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(readAt); } catch { return ""; } })();
      $("readAt").title = "lido " + stamp(readAt.toISOString()) + " · relê a cada 30 s";
    });
    // A failed health read clears the old one: showing the last answer as
    // current during an outage is worse than saying there is no answer.
    // Activity changes once a day; loadActivity itself limits how often it
    // actually reads, so calling it every poll is what lets "ontem" roll
    // over at midnight on a page left open.
    if (S.screen === "hoje" || S.screen === "crescimento") loadActivity(false);
    if (S.screen === "hoje") loadHeat();
    // The apps list re-reads on the poll only while it is the list: an opened app holds forms.
    if (S.screen === "apps" && !A.open && !A.dialog && !A.busy) loadApps(true);
    var healthReq = fetchJson("/health").then(function (d) { S.health = d; }).catch(function (e) {
      S.health = { _err: e && e.message ? e.message : "erro", components: [] };
    });
    if (!S.occupancy || Date.now() - S.occupancyAt > OCC_REFRESH_MS) {
      fetchJson("/occupancy?days=30").then(function (r) { S.occupancy = r; S.occupancyAt = Date.now(); renderScreen(S.screen); }).catch(function () {});
    }
    return Promise.all([metricsReq, healthReq]).then(function () {
      updateStatus();
      renderScreen(S.screen);
    }).catch(function (e) {
      $("statusText").textContent = "sem leitura da api · " + (e && e.message ? e.message : "erro");
      $("status").className = "status bad";
      fitHeader();
      if ((e && e.status === 429) || !S.metrics) { clearTimeout(S.retryTimer); S.retryTimer = setTimeout(refresh, (((e && e.retryAfter) || 5) + 1) * 1000); }
    });
  }
  function loadActivity(force) {
    if (!force && S.activity && S.activity._days === S.activityDays && Date.now() - S.activity._at < OCC_REFRESH_MS) return;
    var days = S.activityDays;
    fetchJson("/activity?days=" + days + "&weeks=12").then(function (r) {
      // The reader may have picked another window while this was in flight.
      if (days !== S.activityDays) return;
      r._days = days; r._at = Date.now(); S.activity = r; renderScreen(S.screen);
    }).catch(function (e) {
      if (days !== S.activityDays) return;
      // Keep a good report for the same window on screen, and try again
      // later; only an empty screen turns into an error.
      if (S.activity && !S.activity._err && S.activity._days === days) { S.activity._at = Date.now() - OCC_REFRESH_MS + 60000; }
      else { S.activity = { _err: e && e.message ? e.message : "erro", _days: days, _at: Date.now() }; renderScreen(S.screen); }
      clearTimeout(S.activityRetry);
      S.activityRetry = setTimeout(function () { if (S.activity && S.activity._err) loadActivity(true); }, ((e && e.retryAfter) || 15) * 1000);
    });
  }
  /**
   * The heatmap is one aggregate read. It is refreshed with the occupancy
   * history (it changes by the minute, not by the poll), and a failed read
   * retries after its Retry-After instead of leaving the card loading.
   */
  function loadHeat() {
    if (S.heatLoading || (S.heat && Date.now() - S.heat._at < OCC_REFRESH_MS)) return;
    S.heatLoading = true;
    fetchJson("/occupancy?shape=weekday-hour").then(function (r) {
      S.heatLoading = false; S.heatError = null;
      S.heat = M.heatmap(r); S.heat._at = Date.now();
      if (S.screen === "hoje") renderHeat();
    }, function (e) {
      S.heatLoading = false; S.heatError = e && e.message ? e.message : "erro";
      if (S.screen === "hoje") renderHeat();
      clearTimeout(S.heatRetry);
      S.heatRetry = setTimeout(loadHeat, ((e && e.retryAfter) || 15) * 1000);
    });
  }
  function updateStatus() {
    var m = S.metrics; if (!m) return;
    var verdicts = I ? I.buildInsights({ runtime: m.runtime, components: S.health && S.health.components, history: m.statusHistory, names: NAMES, occupancy: S.occupancy && S.occupancy.points }) : [];
    S.verdicts = verdicts;
    // The pill is the system and nothing else: queue workload has the Fila
    // tab count, and a pool peak that has passed is history, not a fault.
    var st = M.systemStatus(m, verdicts, S.health);
    $("status").className = "status " + (st.tone === "ok" ? "" : st.tone);
    $("statusText").textContent = st.text;
    var open = ((m.moderation || {}).feedback || {}).open + ((m.moderation || {}).reports || {}).open;
    $("tabCount").hidden = !open; $("tabCount").textContent = String(open || 0);
    var env = $("envChip");
    if (m.apiHost) {
      env.hidden = false;
      env.textContent = m.apiHost === "api.pqp.gg" ? "produção" : m.apiHost;
      env.title = "lendo " + m.apiHost;
      env.classList.toggle("other", m.apiHost !== "api.pqp.gg");
    }
    fitHeader();
  }
  var NAMES = { api: "api", database: "postgres", storage: "storage (r2)", voice: "voz", gifs: "gifs" };

  /**
   * The header's contents change with what it reports (a longer status, a
   * staging host in the environment chip), so no fixed breakpoint can know
   * when they stop fitting. Measure instead: lay the header out on one row,
   * and if it overflows, move the tabs to a row of their own.
   */
  function fitHeader() {
    var top = document.querySelector(".top"); if (!top) return;
    top.classList.remove("stack");
    if (top.scrollWidth > top.clientWidth + 1) top.classList.add("stack");
  }

  // ---------------------------------------------------------------- HOJE
  function renderHoje() {
    var m = S.metrics; if (!m) return;
    var attn = M.attention(m, S.verdicts, S.health);
    var now = new Date();
    var eyebrow = "";
    try { eyebrow = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(now); } catch { eyebrow = ""; }
    $("hEyebrow").textContent = eyebrow;
    var voice = m.voice || {}, msgs = m.messages || {};
    var d = M.deltaLabel(msgs.last24h, msgs.previous24h);
    var hl = $("hHeadline"); clear(hl);
    // A watch party's audience watches the stream and is not in the call, so
    // it gets its own clause instead of vanishing from the sentence.
    var liveParties = M.liveNow(m).rows.filter(function (r) { return r.kind === "party"; });
    var parties = liveParties.length;
    var watching = liveParties.reduce(function (n, r) { return n + r.audience; }, 0);
    var msgPart = fmt(msgs.last24h) + (msgs.last24h === 1 ? "\u00a0mensagem" : "\u00a0mensagens") + " em 24\u00a0h" + (d.text !== "estável" && d.text !== "novo" ? ", " + d.text + " contra o dia anterior." : ".");
    if (voice.participants) {
      hl.appendChild(h("em", { text: fmt(voice.participants) + (voice.participants === 1 ? "\u00a0pessoa" : "\u00a0pessoas") }));
      hl.appendChild(document.createTextNode(" em chamada agora, em " + fmt(voice.activeRooms) + (voice.activeRooms === 1 ? "\u00a0sala" : "\u00a0salas") + (watching ? ", e " : ". ")));
      if (watching) {
        hl.appendChild(h("em", { text: fmt(watching) + "\u00a0assistindo" }));
        hl.appendChild(document.createTextNode(" " + (parties === 1 ? "uma watch\u00a0party" : fmt(parties) + " watch\u00a0parties") + ". "));
      }
      hl.appendChild(document.createTextNode(msgPart));
    } else {
      hl.appendChild(document.createTextNode(watching ? "Ninguém em chamada, mas " + fmt(watching) + " assistindo " + (parties === 1 ? "uma watch\u00a0party" : fmt(parties) + " watch\u00a0parties") + ". " : "Ninguém em chamada agora. "));
      hl.appendChild(h("em", { text: msgPart.charAt(0).toUpperCase() + msgPart.slice(1) }));
    }
    var pressing = attn.filter(function (a) { return a.tone === "bad" || a.tone === "warn"; });
    $("hLede").textContent = pressing.length
      ? (pressing.length === 1 ? "Uma coisa pede atenção: " : pressing.length + " coisas pedem atenção: ") + pressing.slice(0, 3).map(function (a) { return a.title.charAt(0).toLowerCase() + a.title.slice(1); }).join("; ") + "."
      : "Nada pede atenção agora. O sistema, as filas e as chamadas estão dentro do normal.";

    renderLive(m);
    renderKpis($("hKpis"), M.hojeKpis(m, S.occupancy, S.activity), "hk-");

    var at = clear($("hAttn"));
    var anim = firstTime("attn");
    attn.forEach(function (a, i) {
      var parts = a.target ? a.target.split(":") : [];
      var target = parts[0] ? "#" + parts[0] : null;
      var el = h(target ? "a" : "div", { class: "rowlink" + (anim ? " rise" : ""), href: target, style: "animation-delay:" + (320 + i * 60) + "ms",
        onclick: parts[1] ? function (ev) { ev.preventDefault(); openRow("hd-" + parts[1]); } : null }, [
        h("span", { class: "sev " + a.tone }),
        h("span", { class: "t" }, [h("b", { text: a.title }), h("span", { text: a.detail })]),
        a.action ? h("span", { class: "go", text: a.action + " →" }) : null
      ]);
      at.appendChild(el);
    });

    var feed = clear($("hFeed"));
    if (!S.feed.length) {
      feed.appendChild(h("p", { class: "empty", text: "Nada mudou desde a primeira leitura. A cada 30 s, o que mudar aparece aqui: cadastros, salas abertas, servidores, feedback, denúncias e avaliações." }));
    } else {
      S.feed.forEach(function (e) {
        feed.appendChild(h("div", { class: "ev" + (e.fresh && !reduceMotion ? " slidein" : "") }, [
          h("span", { class: "sq", style: "background:" + color(e.color) }), h("span", { class: "what", text: e.what }),
          h("span", { class: "detail", text: e.detail }), h("span", { class: "when num", text: ago(e.at) })
        ]));
      });
    }

    var occ = S.occupancy;
    var peaksHost = $("hPeaks");
    if (occ && occ.points) {
      var pts = occ.points.slice(-30);
      barChart(peaksHost, pts.map(function (p) { return p.participants; }), pts.map(function (p) { return M.shortDay(p.at); }), { label: "pico diário de pessoas em chamada", unit: "pessoas no pico" });
      var top = pts.reduce(function (b, p) { return p.participants >= b.participants ? p : b; }, pts[0] || { participants: 0 });
      $("hPeaksAside").textContent = pts.length ? "maior: " + fmt(top.participants) + " em " + M.shortDay(top.at) : "";
    } else if (!peaksHost.firstChild) {
      peaksHost.appendChild(h("p", { class: "empty", text: "lendo o histórico de chamadas…" }));
    }
    renderHeat();
    hojeDetails(m);
  }

  function renderLive(m) {
    var live = M.liveNow(m);
    var card = $("hLive"), rowsHost = clear($("hLiveRows"));
    var on = live.rows.length > 0;
    var parties = live.rows.filter(function (r) { return r.kind === "party"; }).length;
    card.classList.toggle("on", on);
    card.classList.toggle("quiet", !on);
    $("hLiveDot").className = "dot" + (on ? " live" : "");
    $("hLiveDot").style.color = on ? "var(--accent)" : "var(--faint)";
    $("hLiveTitle").textContent = on
      ? "ao vivo agora · " + [parties ? parties + (parties === 1 ? " watch party" : " watch parties") : null, live.rows.length - parties ? (live.rows.length - parties) + (live.rows.length - parties === 1 ? " sala" : " salas") + " com " + live.min + "+ pessoas" : null].filter(Boolean).join(" e ")
      : "ao vivo agora · nenhuma watch party e nenhuma sala com " + live.min + "+ pessoas";
    $("hLiveAside").textContent = on ? "relê a cada 30 s" : live.largest ? "a maior sala tem " + fmt(live.largest.total) + (live.largest.total === 1 ? " pessoa" : " pessoas") : "";
    live.rows.forEach(function (r) {
      var party = r.kind === "party";
      var who = party
        ? [r.inCall ? fmt(r.inCall) + " na chamada" : null, fmt(r.audience) + " assistindo", r.peak ? "pico " + fmt(r.peak) : null].filter(Boolean).join(" · ")
        : "na chamada";
      rowsHost.appendChild(h("div", { class: "live-row" }, [
        h("span", { class: "badge kind " + (party ? "accent" : "flat"), text: party ? "watch party" : "sala de voz" }),
        h("span", { class: "where" }, [
          h("b", { text: r.channel ? "#\u00a0" + r.channel : "conversa direta" }),
          h("span", { class: "srv" }, [h("span", { text: r.server || "sem servidor" }), communityChip(r.community)])
        ]),
        h("span", { class: "people" }, [h("span", { class: "n num", text: fmt(r.total) }), h("span", { text: who })]),
        h("span", { class: "meta" }, [
          r.since ? h("span", { text: "no ar " + ago(r.since) }) : null,
          r.sharing ? h("span", { text: r.sharing === 1 ? "compartilhando tela" : fmt(r.sharing) + " compartilhando tela" }) : null,
          r.transport ? h("span", { text: r.transport === "livekit" ? "servidor de mídia" : "ponto a ponto" }) : null
        ])
      ]));
    });
  }

  function communityChip(c) {
    var b = M.communityBadge(c);
    if (!b) return null;
    return h(b.href ? "a" : "span", { class: "badge " + b.tone, href: b.href, target: b.href ? "_blank" : null, rel: b.href ? "noopener" : null, title: b.href ? b.href.replace("https://", "") : null, text: b.text });
  }

  function renderHeat() {
    var host = $("hHeat"); if (!host) return;
    var hm = S.heat;
    if (!hm) {
      clear(host).appendChild(h("p", { class: "empty", text: S.heatError ? "Não deu para ler o mapa agora (" + S.heatError + "). Tentando de novo sozinho." : "lendo as amostras de um minuto dos últimos 21 dias…" }));
      return;
    }
    var names = ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"];
    var animate = firstTime("heat");
    clear(host);
    var grid = h("div", { class: "heat", role: "img", "aria-label": "média de pessoas em chamada por dia da semana e hora" });
    var cap = $("hHeatCap");
    hm.cells.forEach(function (row, d) {
      var r = h("div", { class: "hr" }, [h("span", { class: "dl", text: names[d] })]);
      row.forEach(function (v, hr) {
        var t = v == null ? 0 : v / (hm.max || 1);
        var c = h("span", { class: "c" + (animate ? " pop" : ""), style: "background:" + (v == null ? "var(--s2)" : "color-mix(in oklch, var(--accent) " + Math.round(8 + t * 88) + "%, transparent)") + ";animation-delay:" + ((d * 24 + hr) * 5) + "ms" });
        c.addEventListener("mouseenter", function () { cap.textContent = names[d] + ", " + hr + "h · " + (v == null ? "sem amostra" : "média de " + M.dec(v) + (Math.round(v) === 1 ? " pessoa" : " pessoas") + " em chamada"); });
        r.appendChild(c);
      });
      grid.appendChild(r);
    });
    var hours = h("div", { class: "hours" });
    for (var i = 0; i < 24; i++) hours.appendChild(h("span", { text: i % 6 === 0 ? String(i) : "" }));
    grid.appendChild(hours);
    grid.addEventListener("mouseleave", function () { cap.textContent = POINT + " num quadrado"; });
    host.appendChild(grid);
    $("hHeatAside").textContent = hm.days ? "média de " + fmt(hm.days) + (hm.days === 1 ? " dia" : " dias") : "sem amostras ainda";
  }

  function hojeDetails(m) {
    var voice = m.voice || {};
    var verdictEls = h("div", { class: "verdicts" }, (S.verdicts || []).map(function (v) {
      return h("div", { class: "verdict" }, [
        h("div", { class: "vh" }, [h("span", { class: "sev " + (v.state === "raw" ? "info" : v.state), style: "width:8px;height:8px;border-radius:50%;box-shadow:none" }), document.createTextNode(v.head || "")]),
        h("p", { text: (v.body || "").replace(/<[^>]*>/g, "") }),
        h("div", { class: "figs" }, (v.figs || []).map(function (f) { return h("span", null, [f[0] + " ", h("b", { class: "num", text: String(f[1]) })]); }))
      ]);
    }));
    var rooms = (voice.rooms || []).slice().sort(function (a, b) { return b.participants - a.participants; });
    var comps = (S.health && S.health.components) || [];
    var hist = {};
    ((m.statusHistory || {}).components || []).forEach(function (c) { hist[c.key] = c; });
    var seats = voice.seats;
    var sfu = m.sfu || {};
    var regions = (m.sfuRegions && m.sfuRegions.regions) || [];
    details($("hDetails"), "hd", "tudo que estava em “agora”, a um clique", [
      { id: "leituras", title: "Leituras do sistema", summary: "pool, latência e voz, com os números por trás de cada frase", openByDefault: true, body: [verdictEls] },
      { id: "salas", title: "Salas abertas agora", summary: fmt(voice.activeRooms) + " salas · " + fmt(voice.participants) + " pessoas · caminho de mídia e há quanto tempo cada uma está no ar",
        body: [rooms.length ? table(["sala", "servidor", "caminho", "pessoas", "compartilhando", "no ar há"], rooms.map(function (r) { return [r.channel || "conversa", (r.server || "—") + (r.community ? " · " + M.communityBadge(r.community).text : ""), r.transport === "livekit" ? "servidor de mídia" : "ponto a ponto", fmt(r.participants), fmt(r.sharingScreen), r.openedAt ? ago(r.openedAt).replace("há ", "") : "—"]; }), [3, 4]) : para("Ninguém em chamada agora.")] },
      { id: "saude", title: "Saúde dos serviços", summary: S.health && S.health._err ? "sem leitura agora · " + S.health._err : (function () { var on = comps.filter(function (c) { return c.state !== "disabled"; }); var ok = on.filter(function (c) { return c.state === "operational"; }).length; var off = comps.length - on.length; return ok + " de " + on.length + " operacionais" + (off ? " · " + off + (off === 1 ? " desligado" : " desligados") : "") + " · latência agora, normal (p50) e uptime"; })(),
        body: [table(["componente", "estado", "agora", "normal (p50)", "p95", "uptime 24 h"], comps.map(function (c) { var hc = hist[c.key] || {}; return [NAMES[c.key] || c.label, { operational: "operacional", degraded: "instável", down: "fora do ar", disabled: "desligado" }[c.state] || c.state, ms(c.latencyMs), ms(hc.p50), ms(hc.p95), c.uptime24h != null ? M.dec(c.uptime24h * 100, 2) + "%" : "—"]; }), [2, 3, 4, 5])] },
      { id: "voz", title: "Voz hoje", summary: "maior sala hoje: " + fmt(voice.peakRoomSizeToday) + " · contado desde " + (voice.peakTrackedSince ? stamp(voice.peakTrackedSince) : "—"),
        body: [stats([["pessoas agora", fmt(voice.participants), "em " + fmt(voice.activeRooms) + " salas"], ["maior sala agora", fmt(voice.largestRoomNow), ""], ["maior sala hoje", fmt(voice.peakRoomSizeToday), "zera no deploy"], ["caminho padrão", voice.backend === "livekit" ? "servidor" : "p2p", "salas pequenas ficam p2p"]])] },
      { id: "sfu", title: "Servidor de mídia e regiões", summary: (sfu.host || "sem sfu") + (sfu.rooms != null ? " · " + fmt(sfu.rooms) + " salas · " + fmt(sfu.participants) + " pessoas" : "") + (regions.length ? " · " + regions.length + " regiões" : ""),
        body: [regions.length ? table(["região", "host", "responde", "salas", "pessoas"], regions.map(function (r) { return [r.id + (r.home ? " (casa)" : ""), r.host || "—", r.reachable ? fmt(r.ms) + " ms" : "não", r.rooms != null ? fmt(r.rooms) : "—", r.participants != null ? fmt(r.participants) : "—"]; }), [3, 4]) : stats([["host", sfu.host || "—", ""], ["salas", fmt(sfu.rooms), ""], ["pessoas", fmt(sfu.participants), ""], ["sonda", sfu.ms != null ? fmt(sfu.ms) + " ms" : "—", ""]])] },
      { id: "assentos", title: "Assentos parados", summary: seats ? fmt(seats.idleOverAnHour) + " parados há mais de 1 h · " + (seats.oldestIdleMinutes != null ? "o mais antigo há " + fmt(seats.oldestIdleMinutes) + " min" : "nenhum") : "registro de voz desligado",
        body: [seats ? stats([["parados > 1 h", fmt(seats.idleOverAnHour), ""], ["fantasmas removidos", fmt(seats.ghostsSwept), "desde o boot"], ["escritas recusadas", fmt(seats.staleRowWritesRefused), ""], ["sockets com mesh-resume", fmt(seats.meshResumeSockets), "de " + fmt(seats.sockets)]]) : para("O registro de voz está desligado nesta instância.")] }
    ]);
  }

  // ---------------------------------------------------------------- CRESCIMENTO
  function isLight() { return !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches); }
  /**
   * A cohort cell's fill and text, readable at 4.5:1 in both themes. The
   * middle of the ramp is skipped on purpose: a half-lit cell is too light
   * for light text and too dark for dark text, so low values stay dim with
   * light text and high values jump to a bright fill with dark text.
   */
  function cohortTone(p) {
    if (p == null) return { bg: "transparent", ink: "var(--faint)" };
    if (isLight()) return { bg: "color-mix(in oklch, var(--accent) " + Math.round(8 + p * 47) + "%, transparent)", ink: "var(--text)" };
    if (p < 0.5) return { bg: "color-mix(in oklch, var(--accent) " + Math.round(8 + p * 48) + "%, transparent)", ink: "var(--text)" };
    return { bg: "color-mix(in oklch, var(--accent) " + Math.min(100, Math.round(70 + (p - 0.5) * 60)) + "%, transparent)", ink: "var(--bg)" };
  }

  function renderCrescimento() {
    var m = S.metrics; var a = S.activity && !S.activity._err ? S.activity : null;
    var act = M.activityHeadline(S.activity);
    var days = a ? a.days : [];
    var y = days.length >= 2 ? days[days.length - 2] : null;
    // Before a read (or after a failed one) the cards keep their real names
    // and say why they are empty, instead of quietly becoming another metric.
    var tracked = !y || y.dau != null;
    var failed = S.activity && S.activity._err;
    var missing = failed ? { text: "leitura falhou", tone: "bad" } : { text: "carregando", tone: "flat" };
    // Cards always show the last 30 finished days, whatever the chart's window.
    var done = days.slice(0, -1).slice(-30);
    var line = function (k) { var v = done.map(function (x) { return x[k]; }).filter(function (n) { return n != null; }); return v.length > 1 ? v : null; };
    var kpis = [
      { key: "dau", label: act.label, value: act.value, text: act.text, badge: act.badge, note: act.note, series: act.series, seriesNote: "30 dias", color: "accent" },
      { key: "wau", label: tracked ? "ativos na semana" : "escreveram na semana", value: y ? (tracked ? y.wau : y.postedWau) : null, badge: y ? null : missing, note: "últimos 7 dias, até ontem (wau)", series: line(tracked ? "wau" : "postedWau"), seriesNote: "30 dias", color: "accent" },
      { key: "mau", label: !y || y.mau != null ? "ativos no mês" : "escreveram no mês", value: y ? (y.mau != null ? y.mau : y.postedMau) : null, badge: y ? null : missing, note: !y || y.mau != null ? "últimos 30 dias, até ontem (mau)" : "ativos no mês depois de 30 dias de rastreio", series: line(y && y.mau == null ? "postedMau" : "mau"), seriesNote: "30 dias", color: "series" },
      { key: "signups", label: "cadastros · 30 dias", value: m && m.activation ? m.activation.window30d.signup : null, badge: m && m.activation ? { text: fmt(m.activation.window7d.signup) + " em 7 dias", tone: "flat" } : null, note: "contas humanas novas · linha dos últimos " + (m && m.userDetail ? m.userDetail.signupsByDay.length : 14) + " dias", series: m && m.userDetail ? m.userDetail.signupsByDay.map(function (x) { return x.n; }) : null, color: "series" }
    ];
    renderKpis($("cKpis"), kpis, "ck-");
    $("cLede").textContent = a && a.trackingSince
      ? "“Ativos” é quem abriu o app ou escreveu no dia. O rastreio conta desde " + M.shortDay(a.trackingSince) + "; antes disso, só quem escreveu."
      : "“Ativos” é quem abriu o app ou escreveu no dia.";
    placeRange();
    if (document.fonts && document.fonts.ready && !S.rangeFontsHooked) { S.rangeFontsHooked = true; document.fonts.ready.then(placeRange); }
    renderCrescimentoRest(m, a);
  }
  function placeRange() {
    var seg = $("cRange"), btns = seg.querySelectorAll("button"), ind = seg.querySelector(".ind");
    btns.forEach(function (b) {
      var on = Number(b.getAttribute("data-days")) === S.activityDays;
      b.setAttribute("aria-pressed", on ? "true" : "false");
      if (on) { ind.style.width = b.offsetWidth + "px"; ind.style.transform = "translateX(" + (b.offsetLeft - 4) + "px)"; }
    });
  }
  function renderCrescimentoRest(m, a) {
    // chart
    var ser = M.activitySeries(a);
    var chart = $("cChart"), legend = clear($("cLegend"));
    if (!ser) {
      clear(chart);
      if (S.activity && S.activity._err) {
        chart.appendChild(h("div", { class: "empty", style: "display:flex;flex-direction:column;align-items:flex-start;gap:10px" }, [
          h("span", { text: "Não deu para ler os ativos agora. Tentando de novo sozinho." }),
          h("span", { style: "font-size:12px;color:var(--faint)", text: "detalhe: " + S.activity._err }),
          h("button", { type: "button", class: "btn", text: "tentar agora", onclick: function () { loadActivity(true); } })
        ]));
      } else chart.appendChild(h("p", { class: "empty", text: "lendo…" }));
      $("cChartFoot").textContent = "\u00a0";
    } else {
      var series = [];
      if (ser.tracked) {
        series.push({ label: "ativos em 30 dias", values: ser.mau, color: "var(--series)", area: true });
        series.push({ label: "ativos no dia", values: ser.dau, color: "var(--accent)" });
      }
      series.push({ label: "escreveram em 30 dias", values: ser.postedMau, color: "var(--series)", dashed: true });
      series.push({ label: "escreveram no dia", values: ser.postedDau, color: "var(--accent)", dashed: true });
      var marker = ser.trackingSince ? ser.labels.indexOf(M.shortDay(ser.trackingSince)) : -1;
      lineChart(chart, series, ser.labels, { label: "ativos por dia e em 30 dias", marker: marker > 0 ? marker : null, markerLabel: "rastreio começa", height: 400, lastLabel: "ontem" });
      series.forEach(function (sr) { legend.appendChild(h("span", null, [h("i", { class: sr.dashed ? "dash" : null, style: "background:" + sr.color + ";color:" + sr.color }), sr.label])); });
      if (!ser.tracked) legend.appendChild(h("span", { style: "color:var(--faint)", text: "ativos: a partir de " + M.shortDay(ser.trackingSince) }));
      $("cChartFoot").textContent = "linha cheia: abriram o app ou escreveram · tracejada: só quem escreveu · termina ontem, o último dia completo";
    }
    // funnel
    var f = M.funnel(m && m.activation);
    var fh = clear($("cFunnel"));
    var fAnim = firstTime("funnel");
    if (!f) fh.appendChild(h("p", { class: "empty", text: "sem funil nesta api" }));
    else {
      var maxDrop = f.reduce(function (b, x, i) { return i && x.drop > (f[b].drop || 0) ? i : b; }, 1);
      f.forEach(function (x, i) {
        fh.appendChild(h("div", { style: "display:flex;flex-direction:column;gap:6px;margin-bottom:12px" }, [
          h("div", { style: "display:flex;justify-content:space-between;font-size:13.5px" }, [h("span", { text: x.label }), h("span", { class: "num", style: "font-weight:700", text: M.fmtPct(x.pct) + " · " + fmt(x.count) })]),
          h("div", { class: "meter lg" }, [h("i", { class: fAnim ? "growx" : null, style: "width:" + x.pct + "%;opacity:" + (0.35 + x.pct / 160).toFixed(2) + ";animation-delay:" + (300 + i * 90) + "ms" })]),
          i && x.drop != null ? h("span", { style: "font-size:11.5px;color:" + (i === maxDrop ? "var(--warn)" : "var(--faint)"), text: "−" + M.dec(x.drop) + " pontos" + (i === maxDrop ? " · o maior tombo" : "") }) : null
        ]));
      });
    }
    // cohort
    var ch = $("cCohort");
    var cap = $("cCohortCap");
    var cohortKey = a && a.cohorts ? a._at + ":" + (isLight() ? "l" : "d") : null;
    if (!a || !a.cohorts) clear(ch).appendChild(h("p", { class: "empty", text: "lendo…" }));
    else if (ch._key !== cohortKey) {
      ch._key = cohortKey; clear(ch);
      var cAnim = firstTime("cohort");
      var grid = h("div", { style: "display:grid;grid-template-columns:minmax(84px, auto) 56px repeat(3, minmax(0, 1fr));gap:6px;align-items:center" });
      [["semana", ""], ["cadastros", ""], ["dia 1", "o dia seguinte"], ["semana 1", "dias 7 a 13"], ["mês 1", "dias 30 a 36"]].forEach(function (t, i) {
        grid.appendChild(h("span", { style: "display:flex;flex-direction:column;gap:1px;font-size:11px;font-weight:600;color:var(--faint);text-transform:uppercase;letter-spacing:0.06em;text-align:" + (i === 1 ? "right" : i > 1 ? "center" : "left") }, [t[0], t[1] ? h("span", { style: "text-transform:none;letter-spacing:0;font-weight:500", text: t[1] }) : null]));
      });
      var brackets = ["no dia 1", "na semana 1 (dias 7 a 13)", "no mês 1 (dias 30 a 36)"];
      var rel = ["esta semana", "semana passada"];
      var sentence = function (c, b, j, r) {
        var useActive = b.activeEligible > 0;
        var elig = useActive ? b.activeEligible : b.eligible, got = useActive ? b.active : b.posted;
        var who = r < 2 ? rel[r] + " (" + M.shortDay(c.week) + ")" : "semana de " + M.shortDay(c.week);
        if (!elig) return who + ": " + brackets[j] + " ainda não terminou, então não conta como perda";
        return who + ": de " + fmt(elig) + " cadastros que já passaram " + brackets[j] + ", " + fmt(got) + " (" + Math.round(got / elig * 100) + "%)" + (useActive ? " voltaram ao app" : " escreveram de novo");
      };
      // Without hovering, the caption answers "did last week's sign-ups come
      // back?" with the newest finished cell of last week's row.
      var rows = a.cohorts.slice().reverse();
      var pick = rows[1] || rows[0];
      var restCap = pick ? (function () { var r = rows[1] ? 1 : 0; var js = [0, 1, 2].filter(function (j) { var b = [pick.d1, pick.d7, pick.d30][j]; return (b.activeEligible || b.eligible) > 0; }); var j = js.length ? js[js.length - 1] : 0; return sentence(pick, [pick.d1, pick.d7, pick.d30][j], j, r); })() : "";
      cap.textContent = restCap;
      rows.forEach(function (c, r) {
        grid.appendChild(h("span", { style: "display:flex;flex-direction:column;gap:1px;font-size:13px;color:var(--muted)" }, [M.shortDay(c.week), r < 2 ? h("span", { style: "font-size:11px;color:var(--faint)", text: rel[r] }) : null]));
        grid.appendChild(h("span", { class: "num", style: "font-size:13px;text-align:right", text: fmt(c.size) }));
        [c.d1, c.d7, c.d30].forEach(function (b, j) {
          var useActive = b.activeEligible > 0;
          var elig = useActive ? b.activeEligible : b.eligible, got = useActive ? b.active : b.posted;
          var p = elig ? got / elig : null;
          var tone = cohortTone(p);
          var cell = h("span", { class: "num" + (cAnim ? " pop" : ""), title: useActive ? "voltaram ao app" : "escreveram de novo", style: "padding:9px 0;border-radius:8px;text-align:center;font-size:13px;font-weight:700;outline:2px solid transparent;outline-offset:1px;transition:outline-color 120ms;animation-delay:" + ((r + j) * 45 + 300) + "ms;" + (p == null ? "color:var(--faint);font-weight:400;font-size:12px;border:1px dashed var(--line)" : "background:" + tone.bg + ";color:" + tone.ink + (useActive ? "" : ";box-shadow:inset 0 0 0 1.5px var(--faint);font-style:italic")), text: p == null ? "ainda não" : Math.round(p * 100) + "%" });
          cell.addEventListener("mouseenter", function () {
            cell.style.outlineColor = "var(--text)";
            cap.textContent = sentence(c, b, j, r);
          });
          cell.addEventListener("mouseleave", function () { cell.style.outlineColor = "transparent"; cap.textContent = restCap; });
          grid.appendChild(cell);
        });
      });
      ch.appendChild(grid);
    }
    // sources
    var src = M.sources(m && m.acquisition, m && m.retention);
    var sh = clear($("cSources"));
    var sAnim = firstTime("sources");
    if (!src.rows.length) sh.appendChild(h("p", { class: "empty", text: "sem cadastros com tempo de voltar ainda" }));
    src.rows.forEach(function (r, i) {
      sh.appendChild(h("div", { class: "bar-row", style: "margin-bottom:14px" }, [
        h("span", { class: "name", text: r.name }),
        h("span", { class: "meter series" }, [h("i", { class: sAnim ? "growx" : null, style: "width:" + (r.signups / (src.max || 1) * 100).toFixed(1) + "%;animation-delay:" + (400 + i * 80) + "ms" })]),
        h("span", { class: "n num", style: "text-align:right;color:var(--muted)", text: fmt(r.signups) }),
        h("span", { class: "num", style: "text-align:right;font-weight:700;color:" + (r.rate == null ? "var(--faint)" : r.rate >= 30 ? "var(--ok)" : "var(--warn)"), text: r.rate == null ? "—" : M.fmtPct(r.rate) + " ficam" })
      ]));
    });
    $("cSourcesFoot").textContent = "cadastros dos últimos 30 dias com mais de 24 h · “ficam”: escreveram nos últimos " + (src.windowDays || 7) + " dias";
    crescDetails(m);
  }

  function crescDetails(m) {
    if (!m) return;
    var acq = m.acquisition || { rows: [], landings: [] };
    var ud = m.userDetail || {};
    details($("cDetails"), "cd", "tudo que estava em “ao longo do tempo” e nos cadastros", [
      { id: "base", title: "A base", summary: "usuários, servidores, quem escreveu e o que fica fora das contagens", openByDefault: true,
        body: [stats([["usuários", fmt(m.users.total), "+" + fmt(m.users.last24h) + " em 24 h"], ["servidores", fmt(m.servers.total), "+" + fmt(m.servers.last24h) + " em 24 h"], ["escreveram · 24 h", fmt(m.distinctSenders24h), "em " + fmt(m.activeTextChannels24h) + " canais de texto"], ["automáticas · 24 h", fmt(m.messages.automated24h), "elenco da casa e webhooks, fora das contagens"]])] },
      { id: "horas", title: "Últimas 24 horas, hora a hora", summary: fmt(m.users.last24h) + " cadastros · " + fmt(m.messages.last24h) + " mensagens",
        body: [(function () { var w = h("div", { class: "grid g-half" }); var a1 = h("div", { class: "chart", id: "cdSignupsH" }), a2 = h("div", { class: "chart", id: "cdMsgsH" }); w.appendChild(h("div", null, [h("div", { class: "foot", text: "cadastros por hora" }), a1])); w.appendChild(h("div", null, [h("div", { class: "foot", text: "mensagens por hora" }), a2])); requestAnimationFrame(function () { var lab = m.users.byHour.map(function (_, i) { var ago0 = m.users.byHour.length - 1 - i; return ago0 === 0 ? "hora em curso" : "há " + ago0 + " h"; }); barChart(a1, m.users.byHour, lab, { label: "cadastros por hora", unit: "cadastros", height: 140, lastLabel: "agora" }); barChart(a2, m.messages.byHour, lab, { label: "mensagens por hora", unit: "mensagens", height: 140, lastLabel: "agora" }); }); return w; })()] },
      { id: "dias", title: "Cadastros por dia", summary: (ud.signupsByDay || []).length + " dias, fuso de São Paulo",
        body: [(function () { var c = h("div", { class: "chart", id: "cdDays" }); requestAnimationFrame(function () { barChart(c, (ud.signupsByDay || []).map(function (x) { return x.n; }), (ud.signupsByDay || []).map(function (x) { return M.shortDay(x.day); }), { label: "cadastros por dia", unit: "cadastros", height: 150 }); }); return c; })()] },
      { id: "campanha", title: "Primeiro toque, por campanha", summary: fmt(acq.total) + " cadastros em " + fmt(acq.days) + " dias",
        body: [acq.rows.length ? table(["origem", "meio", "campanha", "ref", "cadastros"], acq.rows.map(function (r) { return [r.source || "—", r.medium || "—", r.campaign || "—", r.ref || "—", fmt(r.signups)]; }), [4]) : para("Nenhum cadastro com parâmetros de campanha na janela.")] },
      { id: "entrada", title: "Página de entrada", summary: "por onde cada cadastro chegou",
        body: [(acq.landings || []).length ? table(["página", "cadastros"], acq.landings.map(function (r) { return [r.landing || r.path || "—", fmt(r.signups)]; }), [1]) : para("Sem páginas de entrada registradas na janela.")] },
      { id: "retencao7", title: "Voltaram a escrever em 7 dias", summary: fmt(ud.returning7d && ud.returning7d.active) + " de " + fmt(ud.returning7d && ud.returning7d.eligible) + " contas com mais de 24 h",
        body: [para("Conta quem criou a conta há mais de 24 h e mandou alguma mensagem nos últimos 7 dias. É a medida estrita; os ativos (quem abriu o app) estão no gráfico acima.")] },
      { id: "classico", title: "Pessoas em chamada, minuto a minuto", summary: "abra um dia dos últimos 21 na visão clássica", body: [classicLink("tempo", "abrir o histórico de chamadas na visão clássica")] }
    ]);
  }

  // ---------------------------------------------------------------- PRODUTO
  function renderProduto() {
    var m = S.metrics; if (!m) return;
    var cr = m.callRatings || {};
    var dist = (m.distribution || {});
    renderKpis($("pKpis"), [
      { key: "rating", label: "nota das chamadas · 7 dias", value: cr.average, format: function (v) { return M.dec(v); }, badge: { text: fmt(cr.total) + " avaliações", tone: "flat" }, note: "de 1 a 5, depois de cada chamada", series: null, color: "accent" },
      { key: "apk", label: "cliques no apk · total", value: dist.apkClicks != null ? dist.apkClicks : null, badge: { text: "+" + fmt(dist.apkClicksToday || 0) + " hoje", tone: dist.apkClicksToday ? "ok" : "flat" }, note: dist.apkDownloads != null ? fmt(dist.apkDownloads) + " downloads no github" : "downloads indisponíveis", series: null, color: "series" },
      { key: "channels", label: "canais de texto ativos · 24h", value: m.activeTextChannels24h, badge: { text: fmt(m.distinctSenders24h) + " pessoas", tone: "flat" }, note: "escreveram neles", series: null, color: "accent" },
      (function () {
        // Whether a call actually connects matters more than the directory
        // size, so it takes the fourth card; communities stay in the details.
        var calls = m.calls || {};
        var rate = M.pct(calls.joinConnected, calls.joinAttempts);
        var ring = M.pct(calls.ringsAnswered, calls.rings);
        return { key: "join", label: "entradas em chamada que conectaram", value: rate, format: function (v) { return M.fmtPct(v); },
          badge: calls.joinAttempts ? { text: fmt(calls.joinConnected) + " de " + fmt(calls.joinAttempts), tone: rate != null && rate < 90 ? "warn" : "ok" } : { text: "sem entradas ainda", tone: "flat" },
          note: "desde o último reinício" + (ring != null ? " · " + M.fmtPct(ring) + " dos toques atendidos" : ""), series: null, color: "series" };
      })()
    ], "pk-");
    var rd = M.ratingDistribution(cr);
    var rh = clear($("pRating"));
    var rAnim = firstTime("rating");
    rh.appendChild(h("div", { style: "display:flex;align-items:baseline;gap:10px" }, [h("span", { class: "num", style: "font-family:var(--display);font-size:44px;font-weight:600;letter-spacing:-0.03em", text: cr.average != null ? M.dec(cr.average) : "—" }), h("span", { style: "font-size:13px;color:var(--muted)", text: "de 5 · " + fmt(cr.total) + " avaliações" })]));
    if (rd) rd.rows.forEach(function (r, i) {
      rh.appendChild(h("div", { style: "display:grid;grid-template-columns:28px minmax(0,1fr) 44px;gap:10px;align-items:center;font-size:13px;margin-top:8px" }, [
        h("span", { style: "color:var(--muted)", text: r.stars + "★" }),
        h("span", { class: "meter" }, [h("i", { class: rAnim ? "growx" : null, style: "width:" + r.pct + "%;background:" + (r.stars >= 4 ? "var(--accent)" : r.stars === 3 ? "var(--warn)" : "var(--bad)") + ";animation-delay:" + (300 + i * 70) + "ms" })]),
        h("span", { class: "num", style: "text-align:right", text: M.fmtPct(r.pct) })
      ]));
    });
    var bt = h("div", { style: "display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:14px" });
    (cr.byTransport || []).forEach(function (t) {
      bt.appendChild(h("div", { class: "stat" }, [h("span", { class: "sk", text: t.transport === "livekit" || t.transport === "sfu" ? "servidor de mídia" : "ponto a ponto" }), h("span", { class: "sv num", text: t.average != null ? M.dec(t.average) : "—" }), h("span", { class: "sn", text: fmt(t.total) + " avaliações" })]));
    });
    rh.appendChild(bt);
    var nh = clear($("pNotes"));
    var notes = cr.recentNotes || [];
    if (!notes.length) nh.appendChild(h("p", { class: "empty", text: "Ninguém deixou nota escrita numa avaliação baixa." }));
    var shown = S.notesAll ? notes : notes.slice(0, 4);
    shown.forEach(function (n) {
      nh.appendChild(h("div", { class: "note" }, [
        h("div", { class: "nh" }, [h("span", { class: "stars", style: "color:" + (n.rating === 3 ? "var(--warn)" : "var(--bad)"), text: "★".repeat(n.rating) + "☆".repeat(5 - n.rating) }), h("span", { style: "color:var(--faint)", text: ago(n.createdAt) })]),
        h("p", { text: n.note })
      ]));
    });
    if (notes.length > 4) {
      nh.appendChild(h("button", { type: "button", class: "btn", style: "align-self:flex-start", "aria-expanded": S.notesAll ? "true" : "false",
        text: S.notesAll ? "mostrar só 4" : "ver as outras " + (notes.length - 4),
        onclick: function () { S.notesAll = !S.notesAll; renderProduto(); } }));
    }
    $("pNotesHead").textContent = notes.length
      ? (notes.length >= 10 ? "as 10 notas escritas mais recentes" : notes.length === 1 ? "a única nota escrita" : "as " + notes.length + " notas escritas") + " em 7 dias · só avaliações de 3 ou menos pedem texto"
      : "só avaliações de 3 ou menos pedem texto";
    var rings = clear($("pRings"));
    var ringAnim = firstTime("rings");
    var rc = ["var(--accent)", "var(--series)", "var(--warn)", "var(--ok)"];
    M.adoption(m).forEach(function (a, i) {
      var v = a.v == null ? 0 : a.v;
      var svg = s("svg", { width: "96", height: "96", viewBox: "0 0 96 96", role: "img", "aria-label": a.label + ": " + M.fmtPct(a.v) });
      svg.appendChild(s("circle", { cx: 48, cy: 48, r: 38, fill: "none", stroke: "var(--s3)", "stroke-width": 9 }));
      if (v > 0) svg.appendChild(s("circle", { cx: 48, cy: 48, r: 38, fill: "none", stroke: rc[i], "stroke-width": 9, "stroke-linecap": "round", transform: "rotate(-90 48 48)", pathLength: "100", "stroke-dasharray": v.toFixed(1) + " 100", "stroke-dashoffset": ringAnim ? v.toFixed(1) : "0", style: ringAnim ? "transition:stroke-dashoffset 1100ms var(--ease) " + (400 + i * 90) + "ms" : null }));
      var t = s("text", { x: 48, y: 54, "text-anchor": "middle" }); t.textContent = a.v == null ? "—" : Math.round(v) + "%"; svg.appendChild(t);
      rings.appendChild(h("div", { class: "ring" }, [svg, h("span", { text: a.label })]));
      if (ringAnim && v > 0) requestAnimationFrame(function () { requestAnimationFrame(function () { svg.lastChild.previousSibling.setAttribute("stroke-dashoffset", "0"); }); });
    });
    var chh = clear($("pChannels"));
    var top = (m.channelDetail && m.channelDetail.topText24h) || [];
    var mx = top.reduce(function (b, c) { return Math.max(b, c.messages24h); }, 1);
    var tAnim = firstTime("topchannels");
    if (!top.length) chh.appendChild(h("p", { class: "empty", text: "Nenhuma mensagem em canais de texto nas últimas 24 h." }));
    top.forEach(function (c, i) {
      chh.appendChild(h("div", { class: "rowlink chanrow", style: "display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(0,2fr) 110px 100px;gap:14px" }, [
        h("span", { style: "font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis", text: c.channel }),
        h("span", { style: "color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis", text: c.server }),
        h("span", { class: "meter" }, [h("i", { class: tAnim ? "growx" : null, style: "width:" + (c.messages24h / mx * 100).toFixed(1) + "%;animation-delay:" + (500 + i * 60) + "ms" })]),
        h("span", { class: "num", style: "text-align:right", text: fmt(c.messages24h) + " msgs" }),
        h("span", { class: "num", style: "text-align:right;color:var(--muted)", text: fmt(c.senders24h) + (c.senders24h === 1 ? " pessoa" : " pessoas") })
      ]));
    });
    produtoDetails(m);
  }

  function produtoDetails(m) {
    var comm = m.communities || {}, conn = m.connections || {}, ch = m.channels || {}, cd = m.channelDetail || {}, p = m.product || {}, calls = m.calls || {}, imp = (m.imports || {}).discord || {};
    var provRows = [];
    ["steam", "battlenet", "twitch"].forEach(function (k) { var v = (conn.byProvider || conn)[k]; if (v && typeof v === "object") provRows.push([{ steam: "Steam", battlenet: "Battle.net", twitch: "Twitch" }[k], fmt(v.linked), fmt(v.public)]); });
    details($("pDetails"), "pd", "tudo que estava em “pessoas e conteúdo” sobre uso", [
      { id: "servidores", title: "Servidores mais ativos", summary: "por mensagens nas últimas 24 h",
        body: [(m.topServers24h || []).length ? table(["servidor", "membros", "canais", "mensagens · 24 h"], m.topServers24h.map(function (s0) { return [s0.name, fmt(s0.members), fmt(s0.channels), fmt(s0.messages24h)]; }), [1, 2, 3]) : para("Nenhum servidor com mensagens em 24 h.")] },
      { id: "comunidades", title: "Comunidades", summary: comm.enabled ? fmt(comm.listed) + " listadas · " + fmt(comm.suspended) + " suspensas" : "desligado nesta instância",
        body: [comm.enabled && (comm.list || []).length ? table(["comunidade", "categoria", "membros", "canais", "mensagens · 24 h"], comm.list.map(function (c) { return [c.name + (c.suspended ? " (suspensa)" : ""), c.category, fmt(c.members), fmt(c.channels), fmt(c.messages24h)]; }), [2, 3, 4]) : para(comm.enabled ? "Nenhuma comunidade listada ainda." : "COMMUNITIES_ENABLED está desligado.")] },
      { id: "jogos", title: "Contas de jogo conectadas", summary: "Steam, Battle.net e Twitch",
        body: [provRows.length ? table(["provedor", "vinculadas", "públicas"], provRows, [1, 2]) : para("Sem contas de jogo nesta leitura.")] },
      { id: "forma", title: "Forma da instância", summary: fmt(ch.text) + " canais de texto · " + fmt(ch.voice) + " de voz · " + fmt(cd.serversWithChannels) + " servidores com canais",
        body: [stats([["canais de texto", fmt(ch.text), fmt(cd.privateText) + " privados · " + fmt(cd.emptyText) + " vazios"], ["canais de voz", fmt(ch.voice), fmt(ch.thread) + " tópicos"], ["conversas", fmt((cd.conversations || {}).dm), "diretas · " + fmt((cd.conversations || {}).group) + " em grupo"], ["maior servidor", fmt(cd.maxChannelsInServer), "canais"]])] },
      (function () {
        // Conversas: who talks to people in DMs and groups. The ratio is the
        // one the DM redesign is judged on (docs/FEATURE_FLAGS.md,
        // conversations_home). Null means the read failed, not zero.
        var cv = m.conversations;
        if (!cv) return { id: "conversas", title: "Conversas", summary: "não deu pra ler agora", body: [para("A leitura das conversas falhou nesta rodada; tenta de novo no próximo refresh.")] };
        var share = M.pct(cv.senders7d, cv.activeSenders7d);
        var nc = cv.newcomers || {};
        var created = cv.created24h || {};
        return { id: "conversas", title: "Conversas", summary: fmt(cv.senders7d) + " de " + fmt(cv.activeSenders7d) + " pessoas que escreveram em 7 dias mandaram DM (" + M.fmtPct(share) + ")",
          body: [stats([["mandaram DM · 24 h", fmt(cv.senders1d), "direta ou em grupo"], ["mandaram DM · 7 dias", fmt(cv.senders7d), M.fmtPct(share) + " de quem escreveu"], ["conversas novas · 24 h", fmt((created.dm || 0) + (created.group || 0)), fmt(created.dm) + " diretas · " + fmt(created.group) + " em grupo"], ["novatos que mandaram DM", M.fmtPct(M.pct(nc.dmWithin7d, nc.eligible)), fmt(nc.dmWithin7d) + " de " + fmt(nc.eligible) + " contas de 8 a 14 dias, na 1ª semana"]])] };
      })(),
      (function () {
        // Jam: activation, first take, publish and return (README, "Jam numbers").
        // Null means the read failed, not zero.
        var jv = M.jamView(m.jam);
        if (!jv) return { id: "jam", title: "Jam", summary: "não deu pra ler agora", body: [para("A leitura do Jam falhou nesta rodada; tenta de novo no próximo refresh.")] };
        return { id: "jam", title: "Jam", summary: jv.summary, body: [stats(jv.made), stats(jv.judged)] };
      })(),
      { id: "apps", title: "Apps e produto", summary: "amizades · anexos · convites · push",
        body: [stats([["amizades", fmt(p.friendships), fmt(p.pendingFriendRequests) + " pedidos em aberto"], ["anexos · 24 h", fmt((p.attachments || {}).last24h), fmt((p.attachments || {}).total) + " no total"], ["convites · 24 h", fmt((p.invites || {}).created24h), fmt((p.invites || {}).uses) + " usos no total"], ["push", fmt((p.push || {}).web), "web · " + fmt((p.push || {}).apns) + " iphone · " + fmt((p.push || {}).fcm) + " android"]])] },
      { id: "chamadas", title: "Chamadas e toques", summary: fmt(calls.joinConnected) + " de " + fmt(calls.joinAttempts) + " entradas conectaram · " + fmt(calls.ringsAnswered) + " de " + fmt(calls.rings) + " toques atendidos",
        body: [stats([["entradas", fmt(calls.joinAttempts), "desde o boot"], ["conectaram", fmt(calls.joinConnected), M.fmtPct(M.pct(calls.joinConnected, calls.joinAttempts))], ["toques", fmt(calls.rings), fmt(calls.ringsDeclined) + " recusados"], ["atendidos", fmt(calls.ringsAnswered), M.fmtPct(M.pct(calls.ringsAnswered, calls.rings))]])] },
      { id: "discord", title: "Importação do Discord", summary: fmt(imp.last7d) + " em 7 dias · " + fmt(imp.total) + " no total",
        body: [stats([["importações", fmt(imp.total), fmt(imp.last24h) + " em 24 h"], ["em 7 dias", fmt(imp.last7d), ""], ["membros que entraram", fmt(imp.membersJoined7d), "em 7 dias"], ["pelo convite da importação", fmt(imp.joinedViaImportInvite7d), "em 7 dias"]])] }
    ]);
  }

  // ---------------------------------------------------------------- FILA
  var KIND = { bug: "bug", idea: "ideia", other: "outro" };
  function loadFeedback(append) {
    var fb = S.fb;
    var seq = ++fb.seq;
    var q = "status=" + fb.status + "&limit=25" + (fb.kind ? "&kind=" + fb.kind : "") + (append && fb.next ? "&before=" + fb.next : "");
    fb.loading = true;
    var startedAt = Date.now();
    return fetchJson("/operator/feedback?" + q).then(function (r) {
      if (seq !== fb.seq) return;
      fb.loading = false; fb.loaded = true; fb.error = null;
      // A write the server had finished before this read started is in
      // these rows; one still in flight, or finished after, is not yet. Only
      // a fresh read replaces rows: "carregar mais" appends a page and leaves
      // the earlier rows as they were, so it must not clear anything.
      if (!append) Object.keys(S.written).forEach(function (id) { var w = S.written[id]; if (w.doneAt && w.doneAt <= startedAt) delete S.written[id]; });
      fb.items = append ? fb.items.concat(r.items) : r.items;
      fb.next = r.next; fb.counts = r.counts;
      if (!fb.items.some(function (x) { return x.id === fb.sel; })) fb.sel = fb.items.length ? fb.items[0].id : null;
      renderFila(true);
    }).catch(function (e) {
      if (seq !== fb.seq) return;
      fb.loading = false; fb.error = e && e.message ? e.message : "erro";
      // A failed "more" keeps what is already on screen, which still matches
      // the filter. A failed fresh read drops it: those items belong to the
      // previous filter or to a state that has changed since.
      if (!append) { fb.items = []; fb.counts = null; fb.next = null; fb.sel = null; fb.loaded = false; }
      renderFila(true);
    });
  }
  function renderFila(paneChanged) { withFocus(function () { renderFilaNow(paneChanged); }); }
  function renderFilaNow(paneChanged) {
    var fb = S.fb, m = S.metrics;
    var c = fb.counts;
    $("fLede").textContent = c
      ? fmt(c.open) + (c.open === 1 ? " aberto" : " abertos") + " esperando você · além deles, " + fmt(c.confirmed) + " já confirmados e " + fmt(c.closed) + " fechados · " + fmt(c.last24h) + " novos em 24 h"
      : (fb.error ? "a leitura falhou · " + fb.error : "lendo a fila…");
    var chips = clear($("fChips"));
    // What to look at: open items or all of them. A two-option switch says
    // what each click does; a single toggle chip only said the current state.
    var seg = h("div", { class: "seg small", role: "group", "aria-label": "quais itens" });
    [["open", "abertos"], ["all", "todos"]].forEach(function (o) {
      seg.appendChild(h("button", { type: "button", "aria-pressed": fb.status === o[0] ? "true" : "false", text: o[1], onclick: function () { if (fb.status !== o[0]) { fb.status = o[0]; fb.sel = null; loadFeedback(false); } } }));
    });
    var sortSeg = h("div", { class: "seg small", role: "group", "aria-label": "ordem" });
    [["recent", "mais recentes"], ["most", "mais relatados"]].forEach(function (o) {
      sortSeg.appendChild(h("button", { type: "button", "aria-pressed": (fb.sort || "recent") === o[0] ? "true" : "false", text: o[1], onclick: function () { fb.sort = o[0]; renderFila(false); } }));
    });
    chips.appendChild(h("div", { style: "display:flex;gap:8px;flex-wrap:wrap;width:100%" }, [seg, sortSeg]));
    // Kind filters. Their counts are open items, so they only show numbers
    // while open items are what is listed.
    var byKind = c ? c.openByKind : { bug: 0, idea: 0, other: 0 };
    [["", "tudo", c ? c.open : 0], ["bug", "bugs", byKind.bug], ["idea", "ideias", byKind.idea], ["other", "outros", byKind.other]].forEach(function (k) {
      chips.appendChild(h("button", { type: "button", class: "chip", "aria-pressed": fb.kind === k[0] ? "true" : "false", text: k[1] + (fb.status === "open" ? " · " + fmt(k[2]) : ""), onclick: function () { if (fb.kind !== k[0]) { fb.kind = k[0]; fb.sel = null; loadFeedback(false); } } }));
    });
    var list = clear($("fItems"));
    var anim = firstTime("fila-items");
    // Pending items are hidden; written ones take their new status (and so
    // leave the "abertos" view) until a fresh read carries it.
    var visible = fb.items.filter(function (it) {
      if (isPending(it.id)) return false;
      var w = S.written[it.id];
      if (w) { it.status = w.status; if (fb.status === "open" && w.status !== "open") return false; }
      return true;
    });
    visible.sort(function (a, b) { return Date.parse(b.createdAt) - Date.parse(a.createdAt); });
    var groups = M.groupFeedback(visible);
    if ((fb.sort || "recent") === "most") groups.sort(function (a, b) { return b.others.length - a.others.length; });
    fb.groups = groups;
    if (!groups.length && fb.error) {
      list.appendChild(h("div", { class: "empty", style: "display:flex;flex-direction:column;align-items:flex-start;gap:10px" }, [
        h("span", { text: "Não deu para ler a fila (" + fb.error + ")." }),
        h("button", { type: "button", class: "btn", text: "tentar de novo", onclick: function () { fb.error = null; loadFeedback(false); renderFila(true); } })
      ]));
    }
    if (!groups.some(function (g) { return g.item.id === fb.sel; })) fb.sel = groups.length ? groups[0].item.id : null;
    groups.forEach(function (g, i) {
      var it = g.item, n = g.others.length + 1;
      list.appendChild(h("button", { type: "button", class: "item" + (anim ? " rise" : ""), "aria-current": it.id === fb.sel ? "true" : "false", "data-id": it.id, style: "animation-delay:" + (150 + i * 40) + "ms",
        onclick: function () { fb.sel = it.id; renderFila(true); showPaneOnPhone(); } }, [
        h("span", { class: "im" }, [
          h("span", { class: "badge kind " + it.kind, text: KIND[it.kind] || it.kind }),
          n > 1 ? h("span", { class: "badge warn", text: n + " relatos" }) : null,
          it.status !== "open" ? h("span", { class: "badge " + (it.status === "confirmed" ? "accent" : ""), text: it.status === "confirmed" ? "confirmado" : "fechado" }) : null,
          "#" + it.id + " · " + ago(it.createdAt)
        ]),
        h("span", { class: "it", text: it.body })
      ]));
    });
    if (!groups.length && fb.loaded) list.appendChild(h("p", { class: "empty", text: "Nada aqui com esse filtro. Fila limpa." }));
    $("fMore").hidden = !fb.next;
    var rep = (m && m.moderation) || {};
    var rr = rep.reports || {};
    var reports = clear($("fReports"));
    reports.appendChild(h("div", { class: "nh" }, [h("b", { style: "font-size:13px", text: "Denúncias" }), h("span", { class: "badge " + (rr.open ? "warn" : "ok"), text: fmt(rr.open) + (rr.open === 1 ? " aberta" : " abertas") })]));
    reports.appendChild(h("p", { text: fmt(rr.last24h) + " novas em 24 h · " + fmt(rep.bans) + " bans · " + fmt(rep.activeTimeouts) + " castigos em vigor" }));
    reports.appendChild(h("a", { href: "https://pqp.gg/app?modAllReports=1", target: "_blank", rel: "noopener", style: "font-size:12.5px;font-weight:600;text-decoration:none", text: "abrir a fila completa, todos os servidores →" }));
    if (paneChanged) renderPane();
  }
  function isNarrow() { return window.matchMedia && window.matchMedia("(max-width: 760px)").matches; }
  /** On a phone the detail sits under the list: bring it into view. */
  function showPaneOnPhone() {
    if (!isNarrow()) return;
    $("fPane").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  }
  function renderPane() {
    var fb = S.fb, pane = clear($("fPane"));
    var g = (fb.groups || []).filter(function (x) { return x.item.id === fb.sel; })[0];
    var it = g && g.item;
    if (!it) {
      pane.appendChild(h("div", { class: reduceMotion ? null : "panein", style: "padding-top:60px" }, [h("div", { style: "font-family:var(--display);font-size:26px;font-weight:600", text: fb.loaded ? "Fila limpa." : "Lendo…" }), h("p", { class: "lede", text: fb.loaded ? "Nada esperando por você neste filtro." : "" })]));
      return;
    }
    var wrap = h("div", { class: reduceMotion ? null : "panein", style: "display:flex;flex-direction:column;gap:20px" });
    wrap.appendChild(h("button", { type: "button", class: "ghost back-to-list", text: "← voltar à lista", onclick: function () { $("fItems").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" }); } }));
    wrap.appendChild(h("div", { style: "display:flex;align-items:center;gap:10px;flex-wrap:wrap" }, [
      h("span", { class: "badge kind " + it.kind, text: KIND[it.kind] || it.kind }),
      h("span", { class: "badge " + (it.status === "open" ? "warn" : it.status === "confirmed" ? "accent" : ""), text: { open: "aberto", confirmed: "confirmado", closed: "fechado" }[it.status] }),
      h("span", { style: "font-size:12.5px;color:var(--faint)", text: "#" + it.id + " · " + stamp(it.createdAt) })
    ]));
    wrap.appendChild(h("p", { class: "body", text: it.body }));
    var a = it.author;
    wrap.appendChild(h("div", { class: "who" }, [
      h("span", { class: "avatar", text: a ? (a.displayName || a.tag).charAt(0).toUpperCase() : "?" }),
      h("span", { style: "display:flex;flex-direction:column;gap:3px;min-width:0" }, a ? [
        h("span", { style: "font-size:14.5px;font-weight:600" }, [a.displayName ? a.displayName + " · " : "", h("span", { style: "color:var(--muted);font-weight:500", text: a.tag }), a.handle ? " · " : "", a.handle ? h("a", { href: "https://pqp.gg/@" + encodeURIComponent(a.handle), target: "_blank", rel: "noopener", text: "@" + a.handle }) : null]),
        h("span", { style: "font-size:12.5px;color:var(--muted)", text: [ageText(a.accountCreatedAt), fmt(a.sent) + (a.sent === 1 ? " enviado" : " enviados") + (a.confirmed ? ", " + fmt(a.confirmed) + (a.confirmed === 1 ? " confirmado" : " confirmados") : "")].join(" · ") })
      ] : [h("span", { style: "font-size:14px;color:var(--muted)", text: "conta apagada" })])
    ]));
    if (g.others.length) {
      wrap.appendChild(h("div", { class: "note" }, [
        h("b", { style: "font-size:13px", text: "Também relatado " + (g.others.length === 1 ? "por mais 1 pessoa" : "por mais " + g.others.length + " pessoas") }),
        h("p", { text: g.others.map(function (o) { return "#" + o.id + " · " + (o.author ? o.author.tag : "conta apagada") + " · " + ago(o.createdAt); }).join("  ·  ") }),
        h("span", { class: "foot", text: "confirmar ou fechar vale para o grupo inteiro" })
      ]));
    }
    var ctx = ctxChips(it.context);
    wrap.appendChild(h("div", { style: "display:flex;flex-direction:column;gap:10px" }, [h("div", { class: "foot", style: "font-weight:600;color:var(--muted);font-size:13px", text: "onde a pessoa estava" }), ctx]));
    var ids = [it.id].concat(g.others.map(function (o) { return o.id; }));
    var actions = h("div", { class: "actions" });
    if (it.status !== "confirmed") actions.appendChild(h("button", { type: "button", class: "btn primary", text: it.kind === "bug" ? "confirmar bug" + (ids.length > 1 ? "s" : "") + " · dá o selo" : "confirmar", onclick: function (ev) { resolve(it, ids, "confirmed", ev.detail === 0); } }));
    if (it.status !== "closed") actions.appendChild(h("button", { type: "button", class: "btn", text: "fechar", onclick: function (ev) { resolve(it, ids, "closed", ev.detail === 0); } }));
    actions.appendChild(h("button", { type: "button", class: "btn", style: "color:var(--muted)", text: "próximo ↓", onclick: function () {
      var gs = fb.groups || []; var i = gs.findIndex(function (x) { return x.item.id === fb.sel; });
      if (gs.length > 1) { fb.sel = gs[(i + 1) % gs.length].item.id; renderFila(true); }
    } }));
    wrap.appendChild(actions);
    wrap.appendChild(h("span", { class: "foot", text: "você tem 8 segundos para desfazer depois de confirmar ou fechar" }));
    pane.appendChild(wrap);
  }
  function ageText(iso) {
    var d = Math.floor((Date.now() - Date.parse(iso)) / 86400000);
    if (!isFinite(d) || d < 0) return "";
    if (d === 0) return "conta criada hoje";
    if (d < 60) return "conta de " + fmt(d) + (d === 1 ? " dia" : " dias");
    return "conta de " + fmt(Math.round(d / 30)) + " meses";
  }
  function agentSummary(ua) {
    if (!ua) return "";
    var b = "", o = "", m;
    if ((m = ua.match(/Electron\/(\d+)/))) b = "app desktop"; else if ((m = ua.match(/Edg\/(\d+)/))) b = "Edge " + m[1]; else if ((m = ua.match(/OPR\/(\d+)/))) b = "Opera " + m[1]; else if ((m = ua.match(/Firefox\/(\d+)/))) b = "Firefox " + m[1]; else if ((m = ua.match(/Chrome\/(\d+)/))) b = "Chrome " + m[1]; else if ((m = ua.match(/Version\/(\d+)[\d.]* .*Safari\//))) b = "Safari " + m[1];
    if (/iPhone|iPad/.test(ua)) o = "iOS"; else if (/Android/.test(ua)) o = "Android"; else if (/Windows NT/.test(ua)) o = "Windows"; else if (/Mac OS X/.test(ua)) o = "macOS"; else if (/Linux/.test(ua)) o = "Linux";
    return (b || "navegador") + (o ? " no " + o : "");
  }
  function ctxChips(c) {
    var box = h("div", { class: "ctx" });
    if (!c) { box.appendChild(h("span", { style: "color:var(--faint)", text: "sem contexto: enviado antes desta versão" })); return box; }
    var list = [];
    if (c.platform) list.push(["plataforma", { web: "web", desktop: "app desktop", ios: "iphone", android: "android" }[c.platform] || c.platform]);
    if (c.userAgent) list.push(["navegador", agentSummary(c.userAgent)]);
    if (c.appVersion) list.push(["versão", c.appVersion]);
    if (c.path) list.push(["tela", c.path]);
    if (c.viewport) list.push(["janela", c.viewport.replace("x", "×")]);
    if (c.locale) list.push(["idioma", c.locale]);
    if (c.voice) list.push(["chamada", c.voice.inCall ? ((c.voice.transport === "livekit" ? "servidor de mídia" : c.voice.transport === "mesh" ? "ponto a ponto" : "em chamada") + (c.voice.watchParty ? " · watch party ao vivo" : "")) : "fora de chamada"]);
    if (c.faroSessionId) list.push(["sessão faro", c.faroSessionId]);
    var anim = !reduceMotion;
    list.forEach(function (x, i) { box.appendChild(h("span", { class: anim ? "pop" : null, style: "animation-delay:" + (100 + i * 40) + "ms" }, [h("i", { text: x[0] }), x[1]])); });
    return box;
  }
  /**
   * Confirm or close, with 8 seconds to undo. The API cannot reopen an item
   * (and confirming a bug grants a badge), so nothing is sent until the undo
   * window has passed: the item leaves the list at once, the toast offers
   * "desfazer", and only then do the writes go out. Leaving the page sends
   * any pending write immediately rather than losing it.
   */
  var UNDO_MS = 8000;
  /**
   * Confirming or closing waits UNDO_MS before it is written, and each
   * action keeps its own full window: resolving the next item does not cut
   * the previous one short. "desfazer" takes back everything still waiting.
   * A group of duplicates is one write (`ids`), which the API applies in one
   * transaction, so a group is never left half resolved.
   */
  S.pending = [];
  S.written = {};
  function isPending(id) { return S.pending.some(function (p) { return p.ids.indexOf(id) >= 0; }); }
  // What `PUT /api/admin/feedback/resolve` takes in one transaction. A
  // larger group (it would take 20 pages of "carregar mais") is resolved 500
  // at a time by the operator, each write atomic, and the rest stays listed.
  var MAX_GROUP_WRITE = 500;
  function resolve(it, ids, status, viaKeyboard) {
    var fb = S.fb;
    ids = ids.slice(0, MAX_GROUP_WRITE);
    var label = "#" + it.id + (ids.length > 1 ? " e mais " + (ids.length - 1) : "");
    var entry = { ids: ids, status: status, label: label, itemId: it.id, deadline: Date.now() + UNDO_MS };
    entry.timer = setTimeout(function () { writePending(entry, false); }, UNDO_MS);
    S.pending.push(entry);
    fb.sel = null;
    renderFila(true);
    toast(label + (status === "confirmed" ? (it.kind === "bug" ? " confirmado · o autor ganha o selo caça-bugs" : " confirmado") : " fechado"), false, undoPending);
    // From the keyboard, "desfazer" must be reachable inside its 8 seconds:
    // put focus on it (a mouse click reports detail > 0 and is left alone).
    if (viaKeyboard) $("toastUndo").focus({ preventScroll: true });
  }
  function undoPending() {
    var taken = S.pending; if (!taken.length) return;
    S.pending = [];
    taken.forEach(function (p) { clearTimeout(p.timer); });
    S.fb.sel = taken[taken.length - 1].itemId;
    renderFila(true);
    // Earlier actions may already be written; show the list as it is now.
    if (Object.keys(S.written).length) loadFeedback(false);
    toast(taken.length === 1 ? taken[0].label + " voltou para a fila, nada foi gravado" : taken.length + " ações desfeitas, nada foi gravado");
  }
  function writePending(entry, keepalive) {
    var i = S.pending.indexOf(entry); if (i < 0) return;
    S.pending.splice(i, 1);
    clearTimeout(entry.timer);
    entry.ids.forEach(function (id) { S.written[id] = { status: entry.status, doneAt: 0 }; });
    var done = function (ok) {
      entry.ids.forEach(function (id) { if (!ok) delete S.written[id]; else if (S.written[id]) S.written[id].doneAt = Date.now(); });
    };
    // One request, which the API applies in one transaction: a group is
    // resolved whole or not at all. `resolve` never hands this more ids than
    // the API accepts (MAX_GROUP_WRITE).
    var body = entry.ids.length === 1 ? { id: String(entry.ids[0]), status: entry.status } : { ids: entry.ids.map(String), status: entry.status };
    fetch("/operator/feedback-resolve", { method: "PUT", cache: "no-store", credentials: "same-origin", keepalive: !!keepalive, headers: { "Content-Type": "application/json", "X-PQP-Admin": "1" }, body: JSON.stringify(body) })
      .then(function (r) { if (!r.ok) throw new Error("http " + r.status); })
      .then(function () { done(true); if (!keepalive && !S.pending.length) loadFeedback(false); })
      .catch(function (e) {
        done(false);
        toast("não deu pra gravar " + entry.label + ": " + (e && e.message ? e.message : "erro"), true);
        loadFeedback(false);
      });
  }
  // Back from the back/forward cache after pagehide sent the pending writes:
  // the list in memory predates them.
  window.addEventListener("pageshow", function (ev) { if (ev.persisted) { refresh(); if (S.fb.loaded) loadFeedback(false); } });
  window.addEventListener("pagehide", function () { S.pending.slice().forEach(function (p) { writePending(p, true); }); });
  function toast(text, bad, undo) {
    var t = $("toast");
    // A message about an earlier write must not take away the undo of the
    // one still waiting: keep offering it for the time it has left.
    var left = UNDO_MS;
    if (!undo && S.pending && S.pending.length) { undo = undoPending; left = Math.max(1500, S.pending[S.pending.length - 1].deadline - Date.now()); }
    $("toastText").textContent = text;
    t.classList.toggle("bad", !!bad);
    var u = $("toastUndo");
    u.hidden = !undo;
    u.onclick = undo ? function () { u.hidden = true; t.classList.remove("on"); undo(); } : null;
    t.classList.add("on");
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(function () { t.classList.remove("on"); u.hidden = true; }, undo ? left : 4200);
  }

  // ---------------------------------------------------------------- APPS
  //
  // The apps catalog (mock 05): the list, one app opened with its servers and
  // its review, and the two decisions that need a dialog first ("Desligar em
  // todos" and letting public communities have an app). Switches change at
  // once and go back, with the reason in an alert, when the API refuses.
  // Nothing re-reads while a dialog is open, a write is in flight or an app is
  // open, so a poll never rebuilds a form somebody is typing in.
  var A = {
    list: null, err: null, seq: 0, open: null, busy: false, pending: 0, chain: Promise.resolve(), dirty: false, needServers: false, dialog: false, retry: null, savedTimer: null,
    drafts: {},
    srv: { q: "", on: false, rows: [], matched: 0, enabledCount: 0, offset: 0, limit: 25, loading: false, err: null, communityUnlocked: false, seq: 0, timer: null }
  };
  var APPS_PAGE = 25;
  var BLANK = "";

  function appById(id) { return A.list && A.list.apps ? A.list.apps.filter(function (a) { return a.id === id; })[0] || null : null; }
  function serverCount() { return A.list ? A.list.serverCount : 0; }

  function loadApps(silent) {
    var seq = ++A.seq;
    // A read that a newer one replaced is not an answer: it takes the outcome of
    // the newest read (`A.listRead`), so a reconciliation is never reported done
    // on the strength of a response nobody used.
    var read = fetchJson("/operator/apps").then(function (r) {
      if (seq !== A.seq) return A.listRead;
      A.list = r; A.err = null;
      renderApps();
      return true;
    }).catch(function (e) {
      if (seq !== A.seq) return A.listRead;
      if (!A.list || !silent) A.err = e && e.status === 404 ? "a API ainda não tem as rotas de apps" : (e && e.message ? e.message : "erro");
      renderApps();
      return false;
    });
    A.listRead = read;
    return read;
  }

  /** What a server read answers when the app it was for was closed meanwhile. */
  var SUPERSEDED = "superseded";
  function loadAppServers(reset) {
    var a = A.open; if (!a) return Promise.resolve(SUPERSEDED);
    var st = A.srv;
    if (reset) { st.offset = 0; st.rows = []; }
    var seq = ++st.seq;
    st.loading = true; st.err = null;
    renderServerRows();
    var qs = "?appId=" + encodeURIComponent(a) + (st.q ? "&q=" + encodeURIComponent(st.q) : "") + (st.on ? "&on=1" : "") + "&limit=" + APPS_PAGE + "&offset=" + st.offset;
    var read = fetchJson("/operator/app-servers" + qs).then(function (r) {
      // A read that another one replaced is not an answer: it takes the outcome
      // of the one that did, so a refresh is never reported done on the strength
      // of a response nobody used. A read for an app that is no longer open is
      // neither a success nor a failure: it answers SUPERSEDED, and the app now
      // open shows the outcome of its own read.
      if (A.open !== a) return SUPERSEDED;
      if (seq !== st.seq) return st.current;
      st.rows = st.offset === 0 ? r.servers : st.rows.concat(r.servers);
      st.matched = r.matched; st.enabledCount = r.enabledCount; st.communityUnlocked = r.communityUnlocked;
      st.loading = false;
      renderServerRows();
      return true;
    }).catch(function (e) {
      if (A.open !== a) return SUPERSEDED;
      if (seq !== st.seq) return st.current;
      st.loading = false; st.err = e && e.message ? e.message : "erro";
      renderServerRows();
      return false;
    });
    st.current = read;
    return read;
  }

  function renderApps() { withFocus(renderAppsNow); }
  function renderAppsNow() {
    var body = clear($("aBody"));
    $("aSessions").textContent = A.list ? M.sessionsLine(A.list.liveSessions) : BLANK;
    if (!A.list) {
      body.appendChild(h("p", { class: "empty", text: A.err ? "A leitura falhou: " + A.err : "Lendo os apps…" }));
      return;
    }
    var app = A.open ? appById(A.open) : null;
    if (A.open && !app) A.open = null;
    if (app) renderAppDetail(body, app); else renderAppList(body);
  }

  function appTile(app, size) {
    return h("span", { class: "tile" + (size === "lg" ? " lg" : ""), "aria-hidden": "true", text: M.initials(app.name) });
  }
  function statusBadge(app) {
    var st = M.appStatus(app.status);
    return h("span", { class: "badge nowrap " + (st.tone === "neutral" ? "" : st.tone), text: st.label });
  }

  function globalControl(app) {
    var sw = M.globalSwitch(app);
    var reasonId = "gr-" + app.id;
    var msg = sw.reason || sw.note;
    var btn = h("button", {
      type: "button", class: "switch", role: "switch", "aria-checked": sw.checked ? "true" : "false",
      "aria-label": app.name + ", global", "aria-disabled": sw.disabled ? "true" : null, "aria-describedby": msg ? reasonId : null,
      "data-id": "gsw:" + app.id,
      onclick: function () { if (sw.disabled) return; setGlobal(app.id, !sw.checked); }
    });
    return h("div", { class: "sw-cell" }, [btn, msg ? h("p", { class: "sw-reason" + (sw.reason ? " blocked" : ""), id: reasonId, text: msg }) : null]);
  }

  /**
   * "Padrão em todos": the app released on every server that has not decided,
   * new ones included. Turning it ON asks first (it reaches every server);
   * turning it off does not (it is the safe direction, and the per server
   * decisions stay).
   */
  function defaultControl(app) {
    var on = !!app.defaultOperatorEnabled;
    var noteId = "dr-" + app.id;
    var btn = h("button", {
      type: "button", class: "switch", role: "switch", "aria-checked": on ? "true" : "false",
      "aria-label": app.name + ", padrão em todos os servidores", "aria-describedby": noteId,
      "data-id": "dsw:" + app.id,
      onclick: function () { if (on) setDefault(app.id, false); else askDefault(app); }
    });
    return h("div", { class: "sw-cell" }, [btn, h("p", { class: "sw-reason", id: noteId, text: M.defaultNote(app) })]);
  }

  function renderAppList(body) {
    var apps = A.list.apps;
    if (!apps.length) {
      body.appendChild(h("section", { class: "card", "aria-label": "Nenhum app cadastrado" }, [
        h("h2", { text: "Nenhum app cadastrado" }),
        h("p", { class: "foot", style: "font-size:13.5px;color:var(--muted);max-width:640px", text: "Apps entram aqui quando o manifesto é registrado e revisado. Enquanto isso, ninguém vê o botão de apps em lugar nenhum." })
      ]));
      return;
    }
    var head = ["App", "Estado", "Global", "Servidores", "Revisão", "Abrir"];
    var table = h("table", { class: "apps-table" }, [
      h("caption", { class: "sr", text: "Apps do pqp" }),
      h("thead", null, [h("tr", null, head.map(function (t, i) { return h("th", { scope: "col" }, [i === 5 ? h("span", { class: "sr", text: t }) : t]); }))]),
      h("tbody", null, apps.map(function (app) {
        var review = M.reviewSummary(app);
        return h("tr", { "data-app": app.id }, [
          h("th", { scope: "row" }, [h("div", { class: "app-id" }, [
            appTile(app),
            h("div", { class: "app-name" }, [h("b", { title: app.name, text: app.name }), h("span", { text: M.appSubtitle(app) })])
          ])]),
          h("td", { "data-label": "Estado" }, [statusBadge(app)]),
          h("td", { "data-label": "Global" }, [globalControl(app)]),
          h("td", { "data-label": "Servidores", class: "num", text: M.serversText(app, serverCount()) }),
          h("td", { "data-label": "Revisão" }, [h("div", { class: "review-col" }, [
            h("span", { class: "rv-text " + review.tone, text: review.text }),
            review.chips.length ? h("span", { class: "chips" }, review.chips.map(function (c) { return h("span", { class: "badge ok", text: c.label }); })) : null
          ])]),
          h("td", { "data-label": "" }, [h("button", { type: "button", class: "btn small", "aria-label": "Abrir " + app.name, "data-id": "open:" + app.id, text: "Abrir", onclick: function () { openApp(app.id); } })])
        ]);
      }))
    ]);
    body.appendChild(h("section", { class: "card tablecard", "aria-label": "apps" }, [h("div", { class: "scroll" }, [table])]));
  }

  function openApp(id) {
    A.open = id;
    A.srv = { q: "", on: false, rows: [], matched: 0, enabledCount: 0, offset: 0, limit: APPS_PAGE, loading: false, err: null, communityUnlocked: false, seq: A.srv.seq, timer: null };
    renderApps();
    loadAppServers(true);
    var hd = $("aHeadline"); if (hd) hd.focus({ preventScroll: false });
  }
  function closeApp() {
    var id = A.open;
    A.open = null;
    renderApps();
    var back = document.querySelector('[data-id="open:' + id + '"]');
    if (back) back.focus(); else { var hd = $("aHeadline"); if (hd) hd.focus(); }
  }

  function renderAppDetail(body, app) {
    var on = app.globalEnabled;
    body.appendChild(h("div", { class: "head-row" }, [
      h("button", { type: "button", class: "ghost back", onclick: closeApp, text: "Voltar para os apps" })
    ]));

    // The app itself: state, the global switch and the one big red button.
    var statusSelect = h("select", { class: "select", "aria-label": "Estado de " + app.name, "data-id": "status:" + app.id,
      onchange: function (ev) { var v = ev.target.value; if (v !== app.status) setStatus(app.id, v); } },
      ["draft", "review", "live", "retired"].map(function (value) {
        var opt = h("option", { value: value, text: M.appStatus(value).label, selected: value === app.status ? true : null, disabled: value === "live" && app.goLiveBlocker && app.status !== "live" ? true : null });
        return opt;
      }));
    var canDisable = on || app.defaultOperatorEnabled || app.serversOn > 0 || app.liveSessions > 0;
    body.appendChild(h("section", { class: "card", "aria-label": app.name }, [
      h("div", { class: "app-head" }, [
        h("div", { class: "app-id" }, [appTile(app, "lg"), h("div", { class: "app-name" }, [h("b", { text: app.name }), h("span", { text: M.appSubtitle(app) })])]),
        statusBadge(app),
        h("div", { class: "grow-space" }),
        h("label", { class: "field" }, [h("span", { text: "Estado" }), statusSelect]),
        h("div", { class: "field" }, [h("span", { text: "Global" }), globalControl(app)]),
        h("div", { class: "field" }, [h("span", { text: "Padrão em todos" }), defaultControl(app)]),
        h("button", { type: "button", class: "btn warn", "data-id": "disable:" + app.id, "aria-disabled": canDisable ? null : "true",
          onclick: function () { if (canDisable) askDisableEverywhere(app); }, text: "Desligar em todos" })
      ]),
      h("p", { class: "foot", style: "font-size:13px", text: M.appSummary(app, serverCount()) }),
      strandedNote(app)
    ]));

    // Servers.
    var st = A.srv;
    var search = h("input", { type: "search", class: "input", id: "aSrvQ", "aria-label": "Buscar servidor por nome ou id", placeholder: "Buscar servidor por nome ou id", value: st.q, autocomplete: "off",
      oninput: function (ev) { st.q = ev.target.value.trim(); clearTimeout(st.timer); st.timer = setTimeout(function () { loadAppServers(true); }, 250); } });
    var onlyOn = h("button", { type: "button", class: "chip" + (st.on ? " on" : ""), "aria-pressed": st.on ? "true" : "false", id: "aSrvOn", text: "Só os ligados",
      onclick: function () { st.on = !st.on; loadAppServers(true); renderApps(); var again = $("aSrvOn"); if (again) again.focus(); } });
    body.appendChild(h("section", { class: "card", "aria-label": "servidores de " + app.name }, [
      h("h2", null, ["servidores", h("span", { class: "aside", id: "aSrvCount", "aria-live": "polite" })]),
      h("div", { class: "toolbar" }, [search, onlyOn]),
      h("div", { id: "aSrvRows" }),
      h("p", { class: "foot lock-note", id: "aLockNote", text: M.LOCK_NOTE }),
      h("button", { type: "button", class: "ghost", id: "aSrvMore", hidden: true, text: "Carregar mais", onclick: function () { st.offset = st.rows.length; loadAppServers(false); } })
    ]));
    renderServerRows();

    body.appendChild(reviewCard(app));
    body.appendChild(communityCard(app));
    body.appendChild(historyCard(app));
  }

  // A live app pinned to a version the apps site no longer serves opens a white page for everybody:
  // say it on the app itself, with the fix one click away.
  function strandedNote(app) {
    var note = M.strandedVersion(app);
    if (!note) return null;
    return h("div", { class: "row-between", role: "alert", "data-id": "stranded:" + app.id }, [
      h("p", { class: "sw-reason blocked", style: "font-size:13px;max-width:640px", text: note.text }),
      note.offer ? h("button", { type: "button", class: "btn primary", text: "Tornar atual a v" + note.offer, onclick: function () { setCurrentVersion(app.id, note.offer); } }) : null
    ]);
  }

  function renderServerRows() {
    var host = $("aSrvRows"); if (!host) return;
    var app = appById(A.open); if (!app) return;
    var st = A.srv;
    clear(host);
    var count = $("aSrvCount");
    if (count) count.textContent = st.loading && !st.rows.length ? "buscando…" : fmt(st.matched) + (st.matched === 1 ? " servidor" : " servidores");
    var more = $("aSrvMore"); if (more) more.hidden = st.rows.length >= st.matched || st.loading;
    if (st.err) { host.appendChild(h("p", { class: "empty", text: "A busca falhou: " + st.err })); return; }
    if (!st.rows.length) { host.appendChild(h("p", { class: "empty", text: st.loading ? "Buscando servidores…" : (st.q || st.on ? "Nenhum servidor com esse filtro." : "Nenhum servidor.") })); return; }
    var list = h("ul", { class: "srv-list" });
    st.rows.forEach(function (row) {
      var m = M.serverRow(row);
      var on = M.serverReleased(row);
      var btn = h("button", { type: "button", class: "switch", role: "switch", "aria-checked": on ? "true" : "false", "aria-label": row.name + ", " + app.name,
        "aria-disabled": m.locked ? "true" : null, "aria-describedby": m.locked ? "aLockNote" : null, "data-id": "srvsw:" + row.id,
        onclick: function () { if (m.locked) return; setServerSwitch(app.id, row.id, !on); } });
      list.appendChild(h("li", { class: "srv-row", role: "group", "aria-label": row.name }, [
        h("span", { class: "tile sm", "aria-hidden": "true", text: m.initials }),
        h("div", { class: "srv-name" }, [
          h("div", { class: "srv-title" }, [h("b", { text: row.name }), m.badge ? h("span", { class: "badge " + m.badge.tone, text: m.badge.text }) : null]),
          h("span", { text: m.subtitle }),
          m.chips.length ? h("span", { class: "chips" }, m.chips.map(function (c) { return h("span", { class: "badge " + c.tone, text: c.text }); })) : null
        ]),
        btn
      ]));
    });
    host.appendChild(list);
  }

  // The review: the checklist is what an approval needs, line by line.
  function draftOf(app, v) {
    var key = app.id + "@" + v.version;
    if (!A.drafts[key]) {
      var cl = {};
      M.checklistItems(v.manifest && v.manifest.category).forEach(function (i) { cl[i.key] = !!(v.reviewChecklist && v.reviewChecklist[i.key] === true); });
      A.drafts[key] = { status: v.reviewStatus, checklist: cl, note: v.reviewNote || "" };
    }
    return A.drafts[key];
  }
  var REVIEW_LABEL = { pending: "Pendente", approved: "Aprovada", rejected: "Reprovada", withdrawn: "Retirada" };

  function reviewCard(app) {
    var box = h("section", { class: "card", "aria-label": "revisão de " + app.name }, [h("h2", { text: "revisão" })]);
    if (!app.versions.length) { box.appendChild(h("p", { class: "empty", text: "Esse app ainda não tem versão registrada." })); return box; }
    app.versions.forEach(function (v) {
      var d = draftOf(app, v);
      var category = v.manifest && v.manifest.category;
      var msgId = "rvmsg-" + app.id + "-" + v.version;
      var save = h("button", { type: "button", class: "btn primary", text: "Salvar revisão", "data-id": "rvsave:" + v.version, onclick: function () { saveReview(app, v, d); } });
      var warn = h("p", { class: "sw-reason blocked", id: msgId, role: "status" });
      function sync() {
        var incomplete = d.status === "approved" && !M.checklistComplete(d.checklist, category);
        warn.textContent = incomplete ? M.appsWriteError("checklist-incomplete") : "";
        if (incomplete) save.setAttribute("aria-disabled", "true"); else save.removeAttribute("aria-disabled");
      }
      var items = M.checklistItems(category).map(function (item) {
        return h("label", { class: "check" }, [
          h("input", { type: "checkbox", checked: d.checklist[item.key] ? true : null, onchange: function (ev) { d.checklist[item.key] = ev.target.checked; sync(); } }),
          h("span", { text: item.label })
        ]);
      });
      var select = h("select", { class: "select", "aria-label": "Resultado da revisão da v" + v.version, onchange: function (ev) { d.status = ev.target.value; sync(); } },
        ["pending", "approved", "rejected", "withdrawn"].map(function (value) { return h("option", { value: value, text: REVIEW_LABEL[value], selected: value === d.status ? true : null }); }));
      var note = h("textarea", { class: "input note-area", rows: "2", maxlength: "2000", "aria-label": "Nota da revisão da v" + v.version, placeholder: "Nota da revisão (opcional)", oninput: function (ev) { d.note = ev.target.value; } });
      note.value = d.note;
      box.appendChild(h("div", { class: "version" }, [
        h("div", { class: "version-head" }, [
          h("b", { text: "v" + v.version }),
          v.isCurrent ? h("span", { class: "badge accent", text: "atual" }) : h("button", { type: "button", class: "ghost small", text: "Tornar atual", onclick: function () { setCurrentVersion(app.id, v.version); } }),
          v.served === "not-served" ? h("span", { class: "badge bad", title: "O site dos apps deste deploy não serve essa versão: um app nela abre uma tela branca.", text: "fora do site" }) : null,
          h("span", { class: "foot", text: v.reviewedAt ? "revisada " + ago(v.reviewedAt) + (v.reviewedBy ? " por " + v.reviewedBy.replace(/^moderator:.*/, "moderador") : "") : "ainda sem revisão" })
        ]),
        h("div", { class: "checks" }, items),
        h("div", { class: "version-foot" }, [select, note]),
        warn,
        h("div", { class: "actions" }, [save])
      ]));
      sync();
    });
    return box;
  }

  function communityCard(app) {
    var open = !!app.communityUnlocked;
    var btn = h("button", { type: "button", class: "switch", role: "switch", "aria-checked": open ? "true" : "false", "aria-label": "Comunidades públicas, " + app.name, "data-id": "community:" + app.id,
      onclick: function () { askCommunity(app, !open); } });
    return h("section", { class: "card", "aria-label": "comunidades" }, [
      h("h2", { text: "comunidades" }),
      h("div", { class: "row-between" }, [
        h("p", { class: "foot", style: "font-size:13px;color:var(--muted);max-width:640px", text: open ? "Liberado: uma comunidade pública pode ligar este app, servidor por servidor." : "Travado: nenhuma comunidade pública liga este app, e liberar muda o tipo de risco da instância." }),
        btn
      ])
    ]);
  }

  function historyCard(app) {
    var rows = (A.list.audit || []).filter(function (r) { return r.appId === app.id; });
    var box = h("section", { class: "card", "aria-label": "histórico" }, [h("h2", { text: "histórico", }, [])]);
    if (!rows.length) { box.appendChild(h("p", { class: "empty", text: "Sem mudanças ainda." })); return box; }
    var list = h("ul", { class: "history" });
    rows.forEach(function (r) {
      list.appendChild(h("li", null, [
        h("span", { text: M.auditText(r) }),
        h("span", { class: "foot", text: (r.actorKind === "dashboard" ? "painel" : r.actorKind === "moderator" ? "moderador" : r.actorKind) + " · " + ago(r.at) })
      ]));
    });
    box.appendChild(list);
    return box;
  }

  // ------------------------------------------------------------- the writes
  function writeJson(method, path, body) {
    return fetch(path, { method: method, cache: "no-store", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-PQP-Admin": "1" }, body: JSON.stringify(body) })
      .then(function (r) {
        return r.text().then(function (t) {
          var j = null; try { j = t ? JSON.parse(t) : null; } catch { /* not json */ }
          if (!r.ok) { var e = new Error((j && j.error) || "http " + r.status); e.status = r.status; e.code = (j && j.error) || null; throw e; }
          return j;
        });
      });
  }
  function showAlert(text, retry) {
    $("aAlertText").textContent = text;
    $("aAlert").hidden = false;
    A.retry = retry || null;
    $("aAlertRetry").hidden = !retry;
  }
  function hideAlert() { $("aAlert").hidden = true; A.retry = null; }
  function savedNote() {
    $("aSaved").textContent = "Salvo. Vale em até 10 s.";
    clearTimeout(A.savedTimer);
    A.savedTimer = setTimeout(function () { $("aSaved").textContent = BLANK; }, 3000);
  }
  /**
   * Writes run ONE AT A TIME, in the order they were asked for. A second
   * click while the first is in the air waits its turn, so two optimistic
   * changes to one thing can never settle in a different order than the
   * operator chose, and one finishing never marks the page idle while another
   * is still in flight (`A.busy` is a count of the ones waiting or running).
   */
  function serial(fn) {
    A.pending += 1; A.busy = true;
    var run = A.chain.then(fn);
    A.chain = run.catch(function () {});
    return run.catch(function () {}).then(function () {
      A.pending -= 1; A.busy = A.pending > 0;
      // Re-read ONCE, when the last queued write is done, not after each: a run
      // of switches is N writes and one refresh, not three requests apiece.
      if (A.pending === 0 && A.dirty) return reconcile();
    });
  }
  /**
   * After writes: read the list (and the servers of the opened app) again, and
   * say so when the read fails, so a screen that may be stale is never left
   * under a "Salvo".
   */
  function reconcile() {
    A.dirty = false;
    return loadApps(true).then(function (ok) {
      if (!ok) { showAlert("Salvo, mas não deu pra reler a lista agora. Confere antes de seguir.", function () { hideAlert(); A.dirty = true; reconcile(); }); return; }
      if (A.open && A.needServers) {
        // Kept until the servers were read: a failed read leaves the flag set and says so.
        return loadAppServers(true).then(function (okServers) {
          // A read for an app since closed owes nothing: that view is gone, and the
          // app now open read its servers from scratch, with its own outcome.
          if (okServers === true || okServers === SUPERSEDED) { A.needServers = false; return; }
          showAlert("Salvo, mas não deu pra reler os servidores agora. Confere antes de seguir.", function () { hideAlert(); A.dirty = true; reconcile(); });
        });
      }
    });
  }
  /** The app that came back from a write replaces the one on screen. */
  function mergeApp(res) {
    if (!res || !res.app || !A.list) return;
    A.list.apps = A.list.apps.map(function (a) { return a.id === res.app.id ? res.app : a; });
  }
  /**
   * One write. `apply` changes what the page shows before the answer and
   * returns the function that puts it back when the API says no (read at the
   * moment it runs, so a rollback restores what THIS write replaced). A
   * refusal that the same request would only repeat (409) does not offer to
   * try again. If the write worked and re-reading the list did not, it says so
   * rather than leaving a stale screen under a "Salvo".
   */
  function appWrite(o) {
    return serial(function () {
      var revert = o.apply ? o.apply() : null;
      hideAlert();
      if (o.apply) renderApps();
      return writeJson(o.method, o.path, o.body).then(function (res) {
        if (o.done) o.done(res);
        mergeApp(res);
        savedNote();
        A.dirty = true;
        if (o.reloadServers) A.needServers = true;
      }, function (e) {
        if (revert) revert();
        renderApps();
        showAlert(M.appsWriteError(e.code), e.status === 409 || e.status === 404 ? null : function () { hideAlert(); appWrite(o); });
      });
    });
  }

  function setGlobal(appId, on) {
    appWrite({
      method: "PUT", path: "/operator/apps",
      body: on ? { appId: appId, status: "live", globalEnabled: true } : { appId: appId, globalEnabled: false },
      apply: function () {
        var app = appById(appId); if (!app) return null;
        var before = { globalEnabled: app.globalEnabled, status: app.status };
        app.globalEnabled = on; if (on) app.status = "live";
        return function () { var a = appById(appId); if (a) { a.globalEnabled = before.globalEnabled; a.status = before.status; } };
      }
    });
  }
  function setDefault(appId, on) {
    appWrite({
      method: "PUT", path: "/operator/apps", body: { appId: appId, defaultOperatorEnabled: on },
      reloadServers: true,
      apply: function () {
        var app = appById(appId); if (!app) return null;
        var before = app.defaultOperatorEnabled;
        app.defaultOperatorEnabled = on;
        return function () { var a = appById(appId); if (a) a.defaultOperatorEnabled = before; };
      }
    });
  }
  function askDefault(app) {
    var spec = M.defaultConfirm(app, serverCount());
    spec.onConfirm = function () { setDefault(app.id, true); };
    openDialog(spec, "dsw:" + app.id);
  }
  function setStatus(appId, status) {
    appWrite({
      method: "PUT", path: "/operator/apps", body: { appId: appId, status: status },
      apply: function () {
        var app = appById(appId); if (!app) return null;
        var before = app.status;
        app.status = status;
        return function () { var a = appById(appId); if (a) a.status = before; };
      }
    });
  }
  function setCurrentVersion(appId, version) {
    appWrite({ method: "PUT", path: "/operator/apps", body: { appId: appId, currentVersion: version } });
  }
  function setServerSwitch(appId, serverId, value) {
    appWrite({
      method: "PUT", path: "/operator/server-apps", body: { serverId: serverId, appId: appId, operatorEnabled: value },
      reloadServers: A.srv.on,
      apply: function () {
        var app = appById(appId);
        var row = A.srv.rows.filter(function (r) { return r.id === serverId; })[0];
        if (!app || !row) return null;
        var before = row.operatorEnabled, wasReleased = M.serverReleased(row);
        // What the answer will say: an explicit ON releases it, an explicit OFF does not.
        var step = value === wasReleased ? 0 : (value ? 1 : -1);
        row.operatorEnabled = value;
        row.released = value;
        app.serversOn = Math.max(0, app.serversOn + step);
        A.srv.enabledCount = Math.max(0, A.srv.enabledCount + step);
        return function () {
          var a = appById(appId);
          row.operatorEnabled = before;
          row.released = wasReleased;
          if (a) a.serversOn = Math.max(0, a.serversOn - step);
          A.srv.enabledCount = Math.max(0, A.srv.enabledCount - step);
        };
      }
    });
  }
  function saveReview(app, v, d) {
    var category = v.manifest && v.manifest.category;
    // The line under the checklist already says what is missing.
    if (d.status === "approved" && !M.checklistComplete(d.checklist, category)) return;
    var checklist = {};
    M.checklistItems(category).forEach(function (i) { checklist[i.key] = !!d.checklist[i.key]; });
    // The API wants every base line; a line the app never shows is false.
    ["sandbox", "noNetwork", "license", "i18n", "presence"].forEach(function (k) { if (checklist[k] === undefined) checklist[k] = false; });
    appWrite({
      method: "PUT", path: "/operator/app-review",
      body: { appId: app.id, version: v.version, reviewStatus: d.status, checklist: checklist, note: d.note ? d.note : null },
      done: function () { delete A.drafts[app.id + "@" + v.version]; }
    });
  }

  function askDisableEverywhere(app) {
    var spec = M.disableConfirm(app, app.liveSessions, app.serversOn);
    spec.onConfirm = function () {
      hideAlert();
      serial(function () {
        return writeJson("POST", "/operator/app-disable-everywhere", { appId: app.id }).then(function (res) {
          var n = res && typeof res.sessionsEnded === "number" ? res.sessionsEnded : 0;
          toast(app.name + " desligado em todos os servidores" + (n ? ", " + n + (n === 1 ? " sessão encerrada" : " sessões encerradas") : ""));
          savedNote();
          A.dirty = true; A.needServers = true;
        }, function (e) {
          // "Nada mudou" only for an answer that comes before the API touches
          // anything (`M.disableFailure`). Anything else may have come after the
          // switch went off and sessions ended, so it says that, re-reads, and
          // offers no retry: whoever clicks again sees the true count first.
          var failure = M.disableFailure(e && e.status);
          if (!failure.known) {
            // Say what is known only after the list was read again.
            loadApps(true).then(function (ok) {
              if (ok && A.open) loadAppServers(true);
              showAlert(ok
                ? "Não deu pra confirmar se desligou. Reli a lista: confere as sessões antes de tentar de novo."
                : "Não deu pra confirmar se desligou, e a lista também não carregou. Confere antes de tentar de novo.", null);
            });
            return;
          }
          showAlert(failure.text, null);
        });
      });
    };
    openDialog(spec, "disable:" + app.id);
  }
  function askCommunity(app, unlock) {
    var spec = M.communityConfirm(app, unlock);
    spec.onConfirm = function () {
      appWrite({ method: "PUT", path: "/operator/apps", body: { appId: app.id, communityUnlocked: unlock }, reloadServers: true });
    };
    openDialog(spec, "community:" + app.id);
  }

  /**
   * The confirmation: an alertdialog, Cancelar has the first focus, Esc
   * cancels, Enter does not confirm what is destructive (only a focused button
   * does), Tab stays inside and focus returns to where it was.
   */
  function openDialog(spec, returnKey) {
    var scrim = h("div", { class: "scrim" + (reduceMotion ? "" : " in") });
    var cancel = h("button", { type: "button", class: "btn", text: spec.cancel, onclick: function () { close(); } });
    var ok = h("button", { type: "button", class: "btn warn", text: spec.confirm, onclick: function () { close(); spec.onConfirm(); } });
    var box = h("div", { class: "dialog", role: "alertdialog", "aria-modal": "true", "aria-labelledby": "dlgTitle", "aria-describedby": "dlgBody" }, [
      h("h2", { id: "dlgTitle", text: spec.title }),
      h("div", { id: "dlgBody" }, spec.lines.map(function (line) { return h("p", { text: line }); })),
      h("div", { class: "actions" }, [cancel, ok])
    ]);
    function onKey(ev) {
      if (ev.key === "Escape") { ev.preventDefault(); close(); return; }
      if (ev.key === "Tab") {
        var first = cancel, last = ok;
        if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
        else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
      }
    }
    function close() {
      document.removeEventListener("keydown", onKey, true);
      if (scrim.parentNode) scrim.parentNode.removeChild(scrim);
      A.dialog = false;
      var back = returnKey ? document.querySelector('[data-id="' + returnKey + '"]') : null;
      if (back) back.focus();
    }
    A.dialog = true;
    scrim.appendChild(box);
    document.body.appendChild(scrim);
    document.addEventListener("keydown", onKey, true);
    cancel.focus();
  }
  $("aAlertClose").addEventListener("click", hideAlert);
  $("aAlertRetry").addEventListener("click", function () { var r = A.retry; if (r) r(); });

  // ---------------------------------------------------------------- SISTEMA
  function loadFlags() {
    fetchJson("/operator/flags").then(function (r) { S.flags = r; renderSistema(); }).catch(function (e) { S.flags = { _err: e && e.message ? e.message : "erro" }; renderSistema(); });
  }
  function renderSistema() { withFocus(renderSistemaNow); }
  function renderSistemaNow() {
    var m = S.metrics; if (!m) return;
    var comps = (S.health && S.health.components) || [];
    var hist = {};
    ((m.statusHistory || {}).components || []).forEach(function (c) { hist[c.key] = c; });
    var cl = m.cluster || {};
    $("sLede").textContent = "commit " + (m.version ? String(m.version).slice(0, 7) : "—") + " · " + fmt(m.instanceCount || cl.instances || 1) + (m.instanceCount === 1 ? " instância" : " instâncias") + " da api · " + ({ closed: "banco ok (disjuntor fechado)", open: "banco recusando consultas (disjuntor aberto)", "half-open": "banco voltando (disjuntor testando)" }[m.runtime && m.runtime.db && m.runtime.db.breaker.state] || "banco: sem leitura");
    var sv = clear($("sServices"));
    sv.appendChild(h("div", { class: "svc-head", style: "grid-template-columns:minmax(150px,1fr) 150px 70px 70px 80px 70px" }, ["serviço", "últimas 24 h", "agora", "normal", "no ar 24 h", "no ar 7 d"].map(function (t) { return h("span", { text: t }); })));
    if (S.health && S.health._err) sv.appendChild(h("p", { class: "empty", text: "Não deu para ler a saúde dos serviços agora (" + S.health._err + "). Tenta de novo a cada 30 s." }));
    comps.forEach(function (c) {
      var hc = hist[c.key];
      var lat = hc ? hc.points.map(function (p) { return p.ms; }) : null;
      var st = { operational: "ok", degraded: "warn", down: "bad", disabled: "" }[c.state];
      sv.appendChild(h("div", { class: "rowlink svc", style: "display:grid;grid-template-columns:minmax(150px,1fr) 150px 70px 70px 80px 70px;gap:14px;cursor:default" }, [
        h("span", { style: "display:flex;align-items:center;gap:10px" }, [h("span", { class: "sev " + (st || "info"), style: st ? null : "background:var(--faint);box-shadow:none" }), h("b", { style: "font-size:14px", text: NAMES[c.key] || c.label })]),
        lat && lat.some(function (v) { return v != null; }) ? sparkline(lat, "svc-" + c.key, st === "warn" ? "warn" : st === "bad" ? "bad" : "series", "latência de " + (NAMES[c.key] || c.label) + " nas últimas 24 h") : h("span", { class: "foot", text: c.state === "disabled" ? "desligado" : "sem medida de latência" }),
        h("span", { class: "num", style: "text-align:right", text: ms(c.latencyMs) }),
        h("span", { class: "num", style: "text-align:right;color:var(--muted)", text: ms(hc && hc.p50) }),
        h("span", { class: "num", style: "text-align:right;color:" + (c.uptime24h == null ? "var(--faint)" : c.uptime24h < 0.999 ? "var(--warn)" : "var(--ok)"), text: c.uptime24h != null ? M.dec(c.uptime24h * 100, 2) + "%" : "—" }),
        h("span", { class: "num", style: "text-align:right;color:var(--muted)", text: c.uptime7d != null ? M.dec(c.uptime7d * 100, 2) + "%" : "—" })
      ]));
    });
    if (!comps.length) sv.appendChild(h("p", { class: "empty", text: "sem leitura do /status.json" }));
    var cap = clear($("sCapacity"));
    var pool = (m.runtime && m.runtime.pool) || {};
    var blocks = function (on, total, cls) { var b = h("div", { class: "blocks " + (cls || "") }); for (var i = 0; i < total; i++) b.appendChild(h("i", { class: i < on ? "on" : null })); return b; };
    var busy = pool.busy != null ? pool.busy : (pool.total || 0) - (pool.idle || 0);
    var poolCls = pool.pressure === "saturated" ? "bad" : pool.pressure === "tight" ? "warn" : "";
    cap.appendChild(h("div", null, [h("div", { style: "display:flex;justify-content:space-between;font-size:13px;margin-bottom:8px" }, [h("span", { text: "conexões do banco (pool)" }), h("span", { class: "num", text: fmt(busy) + " de " + fmt(pool.max) + " em uso · pico " + fmt(m.runtime.peakPoolBusy) + " · fila " + fmt(pool.waiting) })]), blocks(busy, pool.max || 0, poolCls), h("div", { class: "foot", style: "margin-top:6px", text: "desde " + stamp(m.runtime.peakTrackedSince) + " · " + (cl.instances > 1 ? "nesta instância; " + fmt(cl.poolBusy) + " de " + fmt(cl.poolMax) + " no total" : "uma instância") })]));
    // The bar compares this instance with its own peak; the cluster total,
    // when there is more than one instance, is in the text beside it.
    var here = m.runtime.sockets, peak = Math.max(m.runtime.peakSockets || 0, here, 1);
    var total = cl.instances > 1 ? cl.sockets : here;
    cap.appendChild(h("div", null, [h("div", { style: "display:flex;justify-content:space-between;font-size:13px;margin-bottom:8px" }, [h("span", { text: "conexões websocket" }), h("span", { class: "num", text: fmt(total) + " abertas" + (cl.instances > 1 ? " no cluster · " + fmt(here) + " aqui" : "") + " · pico " + fmt(m.runtime.peakSockets) })]), blocks(Math.round(here / peak * 30), 30, "series"), h("div", { class: "foot", style: "margin-top:6px", text: M.fmtPct(M.pct(m.runtime.compressedSockets, here)) + " com compressão · a barra é agora contra o pico desta instância" })]));
    var sfu = m.sfu || {};
    if (sfu.configured) cap.appendChild(h("div", null, [h("div", { style: "display:flex;justify-content:space-between;font-size:13px;margin-bottom:8px" }, [h("span", { text: "servidor de mídia" }), h("span", { class: "num", text: fmt(sfu.rooms) + " salas · " + fmt(sfu.participants) + " pessoas · maior " + fmt(sfu.largestRoom) })]), blocks(Math.min(20, sfu.participants || 0), 20, ""), h("div", { class: "foot", style: "margin-top:6px", text: (sfu.reachable ? "responde em " + fmt(sfu.ms) + " ms" : "sem resposta") + " · " + (sfu.host || "") })]));
    // switches
    var fl = S.flags;
    var swHost = $("sSwitches");
    var swKey = JSON.stringify([fl && (fl._err || fl.flags), S.flagPending, S.flagBusy]);
    if (swHost._key !== swKey) { swHost._key = swKey; renderSwitches(swHost, fl); }
    renderParty(m);
    sistemaDetails(m);
  }
  /**
   * What turning a flag off or on means for people, in one line, for the
   * switches where a wrong click is felt. The rest say it applies in
   * seconds; keys come from `server/src/lib/flags.ts`.
   */
  var FLAG_RISK = {
    channel_access_previous_sql: "Ligado, a checagem de acesso a canais volta à consulta antiga. Mesmas respostas, lista de canais lenta pra quem está em muitos servidores. Só ligue se a nova der problema.",
    unread_previous_sql: "Ligado, as não lidas do servidor voltam a ser contadas como antes. Mesmos números, mais lento. Só ligue se a nova der problema.",
    read_cache: "Desligado, toda leitura repetida vai direto ao banco. Com muita gente on (watch party, deploy), o banco pode chegar ao limite de conexões.",
    ws_auth_admission: "Desligado, uma rajada de reconexão (todo deploy) entra de uma vez e espera no pool do banco em vez de na porta do WebSocket. Volta ao comportamento de antes.",
    ws_shared_deflate: "Ligado, um roster ou mensagem grande para muitos sockets é comprimido uma vez só e os mesmos bytes vão para todos (bem menos processador e memória na API num envio em massa). Desligado, o ws comprime de novo para cada socket, como antes. Os dois dão os mesmos bytes no fio. Contadores em runtime.wsSharedDeflate nas métricas.",
    call_ring_state: "Ligado, quem liga no privado vê \"está em outra call\" quando a pessoa está numa call que ele já enxerga na pqp, e o toque continua. Call que ele não enxerga, invisível, não perturbe e bloqueio ficam iguais a um toque comum. Desligado, ninguém é avisado de nada. Só ligue com todas as máquinas da API nesta versão.",
    member_status_previous_read: "Ligado, o status da lista de membros volta a ler a lista inteira a cada consulta. Mesma resposta, bem mais lento em servidor grande. Só ligue se a nova der problema.",
    presence_lean_fanout: "Ligado, a lista de quem está no canal viaja só com o que mudou (bem menos processador e tráfego num canal cheio). Desligado, a lista inteira vai para todo mundo de tempos em tempos e cruza as máquinas a cada entrada, como antes.",
    turn_prefer_static: "Muda qual relay (TURN) as chamadas usam. Se o relay estático estiver ruim, chamadas entre redes diferentes podem falhar.",
    voice_mesh_resume_requires_cap: "Ligado, quem não declarou mesh-resume (os apps de celular) perde o lugar na chamada ponto a ponto ao reconectar, em vez de guardá-lo por 90 s.",
    sfu_region_scoped_calls: "Desligado, kick, ban e mute no SFU perguntam a todas as regiões e esperam a mais lenta (até 5 s): uma região com problema atrasa a moderação de salas de outras regiões. Ligado, só a região da sala é consultada nas repetições.",
    sfu_video_budget_per_box: "Desligado, o orçamento de vídeo soma as salas de todos os servidores de mídia (são paulo, miami, londres) contra um teto só, e uma noite cheia numa região recusa câmera em todas. Ligado, cada servidor tem o seu teto.",
    sfu_video_price_calibrated: "Desligado, cada câmera numa sala comum é cobrada a 1,5 Mbit/s para todo mundo, o que superestima umas três vezes e recusa câmeras com o servidor folgado. Ligado, só a primeira câmera custa isso e as outras 0,4. Salas de mais de 20 e watch party não mudam.",
    livekit_region_require_cap: "Ligado, apps que não declararam sfu-region só abrem salas em São Paulo.",
    watch_party_waitlist: "Mostra ou esconde o convite da lista de espera nos servidores sem watch party.",
    live_hls_camera: "Vale a partir da próxima transmissão: a câmera do apresentador sobre o filme.",
    live_hls_camera_480: "Vale a partir da próxima transmissão: câmera em 480p (ligado) ou 360p.",
    live_hls_voice_track: "Vale a partir da próxima transmissão.",
    live_hls_mic_archive: "Vale a partir da próxima transmissão.",
    live_hls_reap_orphans: "Desligado, gravações órfãs no servidor de mídia não são paradas sozinhas.",
    hls_sharer_resume_hold: "Muda o que acontece quando o apresentador cai: segurar a transmissão ou encerrar em 5 s.",
    community_home: "Mostra ou esconde o Baú para todo mundo.",
    community_home_vip: "Mostra ou esconde os posts VIP do Baú (só vale com o Baú ligado).",
    community_home_translation: "Liga ou desliga a tradução automática dos posts do Baú (só vale com o Baú ligado e a chave OPENROUTER_API_KEY na API). Desligado, todo mundo lê o original; as traduções já feitas ficam guardadas.",
    bau_mobile_rendition: "Desligado por padrão. Ligado num servidor, quem posta vídeo no Baú pode anexar uma versão vertical, e quem abre no celular (app ou navegador estreito) vê essa. Desligado, todo mundo vê o vídeo principal; as versões já anexadas ficam guardadas. Ligue primeiro num servidor.",
    bau_custom_cover: "Ligado por padrão. Quem posta vídeo no Baú escolhe a capa: um frame do vídeo ou uma imagem. Desligado, todo mundo vê o primeiro frame do vídeo e o composer não oferece a capa; as capas já escolhidas ficam guardadas e voltam quando liga de novo.",
    community_home_video_captions: "Desligado por padrão, e manda o áudio dos vídeos do Baú pra fora (Cloudflare Workers AI, fora do Brasil). Ligado num servidor, os vídeos enviados ganham legenda automática, e os que já estavam lá entram na fila em poucos minutos. A legenda traduzida só sai com a tradução do Baú ligada no mesmo servidor. Desligar aqui para a fila sem chamar o provedor e esconde na hora as legendas já feitas. Precisa de VOICE_STT_PROVIDER e ffmpeg no worker; conta no mesmo orçamento diário das mensagens de voz.",
    bau_latest_preview: "Ligado por padrão. Na lista de canais, o Baú mostra o último post com capa enquanto tem novidade e vira uma linha com miniatura depois que a pessoa abre. Desligado, volta a linha de antes, só com o número; abas abertas mudam na próxima leitura (abrir o servidor ou post novo).",
    bau_follow: "Desligado por padrão. É lido pelo servidor DE ORIGEM (o Baú seguido): ligado nele, o botão Seguir aparece no Baú e quem gerencia um canal de outro servidor pode receber ali os posts livres novos como cartão de encaminhado, assinado pelo servidor de origem, nunca por uma pessoa. Post só pra VIP nunca sai; editar atualiza os cartões, apagar ou despublicar tira. Além da chave, o dono do servidor liga \"Permitir seguir\" nas configurações do Baú (desligado por padrão); numa comunidade pública qualquer membro pode seguir, num servidor comum só quem gerencia o servidor. Ligue primeiro só no QG (o override do servidor); outra comunidade entra depois sem deploy. Desligado, ninguém novo segue e nada é entregue (o que está esperando entrega se a chave voltar em até 6 h), e deixar de seguir sempre funciona.",
    bau_public_posts: "Desligado por padrão, e é o que publica: ligado, todo post grátis e publicado do Baú de uma comunidade com endereço público ganha uma página que qualquer pessoa com o link abre (pqp.gg/c/<comunidade>/p/<post>), um cartão bonito quando colam no X, Reddit, WhatsApp, Telegram ou Discord, e o botão Compartilhar no app. Post só pra VIP, rascunho, comunidade sem endereço ou suspensa continuam dando 404 igual. Ligue primeiro numa comunidade só (o override do servidor). Precisa das comunidades e do Baú ligados.",
    bau_post_push: "Desligado por padrão, e é o que pode incomodar gente: ligado, um post novo no Baú (publicado agora ou agendado que chegou na hora) vira push no celular e no navegador pra quem não mutou o servidor. Nunca pro autor; post só pra VIP só pra quem pode ver; respeita não perturbe e o nível do servidor. Ligue primeiro num servidor só (o override do servidor). Os contadores pushSkipped.bau em /api/admin/metrics mostram quem ficou de fora e por quê.",
    desktop_share_audio_native: "Vale no próximo compartilhamento, só no app desktop do Windows que já tem o suporte: o som vem por processo, sem a chamada, Windows 10 incluso.",
    share_high_motion_guard: "Vale no próximo compartilhamento: se o encoder não dá conta (jogo em taxa alta), baixa um degrau de resolução e depois a taxa de quadros; no app desktop do Windows sobe a prioridade dos processos enquanto compartilha. Nunca mexe em watch party.",
    share_fast_start_quality: "Desligado por padrão. Ligue primeiro num servidor de teste (o override do servidor). Ligado, quem entra numa call com tela compartilhada já recebe a camada do palco (sem os primeiros segundos borrados em 360p) e o compartilhamento não é republicado quando a sala passa de 20 pessoas: a imagem não some pra todo mundo e só o teto da camada de cima muda. Não aumenta o consumo de banda por pessoa. Vale na próxima entrada na call e no próximo compartilhamento; abas abertas mudam no próximo refresh da config.",
    share_game_capture_hint: "Vale no próximo compartilhamento, só no app desktop do Windows que já pergunta ao Windows se um jogo está em tela cheia exclusiva: quem compartilha vê um aviso com o conserto quando a imagem chega preta, trava ou cai sozinha. Não muda a captura.",
    audience_mode: "Desligado por padrão. Ligado num servidor, quem modera ganha o botão Modo plateia na call: silencia todo mundo menos a staff e quem for liberado (no servidor de voz, não só no app). Risco: alguém que devia falar pode ficar mudo; o modo some sozinho quando a call esvazia ou a staff sai. Ligue primeiro num servidor de teste. Desligar aqui também desliga as plateias que estão rodando, em até 15 s.",
    mac_desktop_system_audio: "Vale no próximo compartilhamento, só no app desktop do Mac (macOS 14.2 ou mais novo): quem compartilha é perguntado se quer o som do computador, sem a chamada, e o macOS pede a permissão Gravação de Áudio do Sistema na primeira vez. Vale pra todos os servidores de uma vez. Ligado por padrão; desligar é o interruptor de emergência: o compartilhamento no Mac volta a ficar sem som.",
    linux_desktop_system_audio: "Vale no próximo compartilhamento, só no app desktop do Linux (PulseAudio ou PipeWire): quem compartilha é perguntado se quer o som do computador, sem a chamada. Vale pra todos os servidores de uma vez; desligado, o compartilhamento no Linux fica sem som, como antes.",
    share_sound_promotion: "Ligado por padrão. Quando alguém no iPhone começa a compartilhar a tela numa chamada ponto a ponto (DM, grupo ou servidor pequeno), a chamada passa pro servidor de voz e a tela vai com som; ali o servidor de mídia paga a banda dessa chamada. Desligado, o iPhone apresenta só a imagem, como antes. Vale no próximo compartilhamento.",
    watch_camera_sync: "Desligado por padrão. Ligado, a câmera de quem apresenta acompanha o filme no player de quem assiste; desligado, ela toca solta como antes (numa watch party de baixa latência, uns 13 s atrás do filme). Ligue primeiro num servidor de teste. Abas abertas mudam no próximo refresh da config.",
    watch_now_banner: "Desligado por padrão. Ligado, quem está num canal de texto vê uma faixa \"Assistir\" quando alguém do servidor compartilha a tela ou uma watch party está no ar, e entra com um toque, sem microfone. É só tela: não manda nada novo pela rede, e desligar some a faixa na hora (abas abertas no próximo refresh da config). Ligue primeiro num servidor só.",
    desktop_notify_default_on: "Desligado por padrão. Ligado, o app desktop já começa com os banners do sistema ligados (quem desligou na mão continua desligado), DMs e servidores têm nível padrão separado (servidor começa em só menções, então mensagem comum de servidor não vira banner) e, no navegador, depois da primeira DM ou menção com a aba escondida, aparece um cartão único pra ativar as notificações. Global; abas abertas pegam no próximo refresh da config.",
    soundboard: "Desligado por padrão. Ligado num servidor, quem pode falar na call ganha o soundboard (clipes de até 5,2 s que a sala inteira ouve) e a staff ganha a aba de sons nas configurações. Quem está com o microfone travado (plateia, watch party fechada) não toca. Desligar aqui corta na hora os cliques numa call que já está rolando; o botão some no próximo refresh da config. Ligue primeiro num servidor de teste.",
    raised_hand_sticky: "Ligado por padrão. A mão levantada fica até a pessoa abaixar, quem modera abaixar (a mão ou \"Baixar todas\") ou a pessoa sair da call; liberar o microfone na plateia não abaixa mais, e clicar no número da própria mão abaixa. Desligado volta ao de antes: liberar o microfone na plateia abaixa a mão, a mão é só um desenho e \"Baixar todas\" some e a rota recusa. Vale em segundos, sem reentrar na call; abas abertas mudam no próximo refresh da config.",
    clean_voice_default: "Ligado por padrão (desde 2026-10-20). Quem nunca escolheu a redução de ruído naquele aparelho começa na Voz limpa, se o navegador aguenta e o aparelho tem 4 núcleos ou mais; quem já escolheu um modo não muda. Desligar aqui volta todo mundo que não escolheu pro filtro do navegador no próximo refresh da config, até no meio da call (o microfone troca sem cair). Use se aparecer reclamação de áudio picotado ou celular esquentando.",
    message_list_windowing: "Ligado por padrão. A lista de mensagens monta só as linhas perto da tela e só monta a barra de reação e os tooltips de uma mensagem quando o mouse ou o foco chega nela: 2.000 mensagens carregadas deixam de passar de 1 GB no app desktop. Desligado volta a montar todas as linhas, como antes. Use se aparecer a lista pulando ao rolar, ao carregar histórico ou ao abrir link de mensagem, ou foco do teclado perdido. Global; abas abertas mudam no próximo refresh da config (ao focar a janela, ou até 10 min).",
    instant_switch: "Desligado por padrão. Hoje voltar pra um canal ou servidor aberto há pouco mostra uma tela de espera até a API responder. Ligado, o que estava lá aparece na hora e a cópia nova entra por cima assim que chega. Guarda só na memória da aba, por até 10 minutos, e joga fora se a API negar o acesso. Vale pra todo mundo; a aba aberta pega na próxima atualização da configuração.",
    voice_fast_join: "Desligado por padrão. Hoje quem entra numa call espera o som de entrada acabar (uns 0,6 s) antes de o microfone abrir e a conexão começar. Ligado, no computador tudo começa no clique e o som toca por cima. Antes de ligar, escute com um fone Bluetooth: abrir o microfone pode trocar o modo do fone e cortar o som de entrada. No celular nada muda. Global; vale na próxima entrada depois do refresh da config (ao focar a janela, ou até 10 min).",
    voice_join_early: "Desligado por padrão. Hoje quem entra numa call senta e conecta só depois do som de entrada e de o microfone abrir, uma coisa depois da outra. Ligado, no computador a pessoa senta e conecta no clique e ouve a call mais cedo; o microfone entra quando abrir, no mesmo momento de hoje, então o som de entrada não é cortado. Só pra quem já liberou o microfone no navegador. No celular nada muda. Global; vale na próxima entrada depois do refresh da config (ao focar a janela, ou até 10 min).",
    voice_gate: "Ligado por padrão. Na Voz limpa, depois do RNNoise, um expansor adaptativo abaixa uns 20 dB o que sobra entre as falas (teclado que passou, respiração, ventilador), com antecipação de 8 ms de áudio que não soma atraso, então o começo das palavras não é comido. Não corta seco: o fundo só fica mais baixo. Desligar aqui faz toda Voz limpa voltar a ser só RNNoise no próximo refresh da config, até no meio da call (sem reentrar, sem trocar o microfone). Use se alguém reclamar que a voz some no meio da frase ou que o início das palavras sai picotado.",
    voice_notes: "Desligado por padrão. Ligado num servidor, quem está no chat pode mandar mensagem de voz (até 5 min). Desligar aqui impede mensagens de voz novas na hora; as que já foram mandadas continuam tocando. Ligue primeiro num servidor de teste. Abas abertas mostram o microfone no próximo refresh da config.",
    voice_note_transcription: "Desligado por padrão, e manda áudio pra fora (Cloudflare Workers AI, fora do Brasil). Ligado num servidor, quem pede vê o texto embaixo da mensagem de voz; em conversa a transcrição sai na hora, se quem mandou e quem recebe não desligaram. Desligar aqui para os trabalhos na fila sem chamar o provedor e esconde na hora as transcrições já feitas. Precisa de VOICE_STT_PROVIDER no worker; sem ele, o texto fica \"indisponível\".",
    notify_open_channel: "Desligado por padrão. Ligado, com a janela minimizada, escondida ou sem foco, uma mensagem no canal ou na conversa que está aberta vira banner do sistema (antes era o único lugar que nunca avisava). Respeita nível, mudo e não perturbe, e só vale pra quem já ligou os banners. Global; abas abertas pegam no próximo refresh da config.",
    conversations_home: "Desligado por padrão. Ligado, a porta das DMs na barra ganha o nome Conversas e mostra embaixo quem te escreveu, a lista fica estilo WhatsApp (presença dos amigos, prévia, digitando, fixadas, filtros), Nova conversa já lista os amigos e Ctrl/Cmd+K vira \"ir pra\" (a busca de mensagens passa pro Ctrl/Cmd+F). Global; abas abertas pegam no próximo refresh da config. A seção Conversas em produto mostra quem manda DM.",
    conversations_home_phone_tabs: "Desligado por padrão, e só vale com Conversas ligado. Ligado, no navegador do celular a barra de servidores sai e entra uma barra embaixo: Conversas, Servidores e Tu. Abre na última aba usada; quem nunca escolheu começa em Servidores. Se as mensagens em servidor ou as entradas em call caírem depois de ligar, desliga este primeiro.",
    age_gate_readback: "Ligado por padrão (kill switch). Antes de enviar a data de nascimento, o portão de idade mostra a data escrita por extenso (\"Tu nasceu em 3 de dezembro de 2008\") com Está certo e Corrigir, igual pra todo mundo. Desligado, volta o envio direto de antes. Não mexe no piso do servidor (data de menos de 10 anos atrás é recusada sem gastar a tentativa). Vale no próximo carregamento do app; uma tela já aberta mantém o modo com que abriu.",
    stories: "Desligado por padrão. Ligado num servidor, quem é membro vê o anel de stories no topo da lista de canais e pode postar foto, vídeo de até 30 s ou texto que some em 24 h (precisa da permissão Postar stories, que vem ligada pra @everyone). Desligar esconde a faixa e recusa os posts na hora; nada é apagado antes da hora, e a limpeza dos arquivos continua rodando. Ligue primeiro no QG.",
    stories_friends: "Desligado por padrão. Ligado, o story também pode ir pros amigos, com a faixa no topo das Conversas. Vale pra todo mundo de uma vez. Espere o redesenho das Conversas e o teste no QG antes de ligar.",
    mixed_channel_list: "Desligado por padrão, e mexe nos dados: ligado num servidor, em até 1 min os canais soltos (texto, depois voz) vão pra uma categoria nova Canais no topo, na mesma ordem, e a lista passa a ter só categorias, com tipos misturados. Antes fica guardada uma foto da ordem antiga. Desligar aqui volta o desenho antigo na hora, sem mexer nos dados; pra desfazer os dados, POST /api/admin/channel-layout com action revert. Ligado no global, servidor novo já nasce com a categoria Canais. Ligue primeiro no QG.",
    newcomer_invite_moment: "Desligado por padrão. Ligado, quem criou a conta nos últimos 7 dias, não tem amigo nenhum e só está em comunidade pública (o QG onde caiu) vê uma faixa \"Chama teus amigos pra cá\" no lugar da faixa de chegada: o botão abre Criar sala com o nome preenchido e termina no link de convite (?ref=chama). A lista de primeiros passos também para de contar o QG como sala. Global; abas abertas pegam no próximo refresh da config.",
    hint_diet: "Desligado por padrão. Ligado, o app para de mostrar as dicas que repetem o que a tela já diz: cartão de Novidades, de cargos, de atalhos, de Voz limpa e de visual de temporada, as dicas de fixar canal, de formatação, de \"os controles mudaram\" e de watch party e música na call, e o Copiar convite do canal vazio do dono (o do banner fica). Não grava nada no aparelho: desligar aqui traz tudo de volta como estava. Fica de fora de propósito: o ponto da Música, o NOVO da Voz limpa, o convite do QG e as dicas de quem acabou de chegar. Global; abas abertas pegam no próximo refresh da config. Só esconde, então o risco é perder um aviso que alguém ia ler.",
    hint_budget: "Desligado por padrão, e é o que pode mexer no funil de quem chega: ligado, nenhuma dica não pedida aparece enquanto a pessoa está numa call, num app ou jogo, compartilhando ou assistindo uma tela ou watch party, com o campo de mensagem em foco ou com rascunho, ou com uma janela aberta. A dica espera e volta quando o momento acaba; nada é gravado. Falha de microfone ou áudio, atualização, notificações, o banner de chegada e o aviso de transcrição de voz nunca esperam. Ligue e compare as impressões do QG (arrival_*) e as entradas no QG com o período anterior; desligar volta tudo na hora. Global; abas abertas pegam no próximo refresh da config.",
    forum_channels: "Desligado por padrão. Ligado num servidor, a staff pode criar canal fórum (posts com título, tags e respostas) e a galera pode postar. Desligado aqui, ninguém cria fórum nem post novo, mas os que já existem continuam abertos pra ler e responder; nada é apagado. Ligue primeiro num servidor só (o override do servidor).",
    forum_announcement: "Desligado por padrão. Ligue só num servidor (o override do servidor), e só onde o forum_channels também está ligado; sem ele não aparece nada. Ligado, quem é membro e enxerga o canal fórum vê UMA vez um cartão no canto: \"O fórum abriu\", com Abrir o fórum e Agora não. Nunca bloqueia nada, não aparece numa call, compartilhando, numa watch party, digitando, nem pra quem já está no fórum. A lembrança é por aparelho. Desligar some o cartão no próximo refresh da config; dá pra desligar quando o aviso já fez o serviço.",
    jam_public: "Desligado por padrão. Global, e muda a categoria jurídica (conteúdo público, igual ao COMMUNITIES_ENABLED): só liga com o ok do Rafael, depois de ler docs/JAM_PUBLIC.md. Ligado, jam.pqp.gg passa a listar jams públicas que qualquer pessoa ouve sem conta; qualquer conta começa uma, e quem começou uma música de canal pode deixar ela pública (cada pessoa com parte gravada responde se a parte dela vai, só o áudio, ou não vai). Capa e vídeo passam pelo scanner antes de aparecer; áudio não é escaneado. Conta nova (menos de 72 h) cai na fila de revisão. Desligado, as rotas públicas nem existem, ninguém publica e nada aparece; os canais jam não mudam. A fila e o despublicar ficam em /api/admin/jam-public/*.",
    jam_public_default_in_communities: "Desligado por padrão. Global, e só vale com o jam_public ligado. Ligado, o interruptor \"Aparecer no jam.pqp.gg\" da folha de começar uma música de canal já vem LIGADO numa comunidade pública (e num canal que o @everyone vê), e a música (original ou cover) sobe pro jam.pqp.gg logo depois da primeira parte, com todas as regras de sempre (consentimento, scanner, revisão de conta nova, limite diário). Desligado, o interruptor aparece igual mas começa desligado em todo servidor. Quem começa a música pode desligar, e a escolha fica lembrada por servidor.",
    jam_site_inbox: "Desligado por padrão. Global, e só vale com o jam_public ligado. Ligado, quem está logado vê no próprio jam.pqp.gg um selo com o número de partes esperando resposta (e de partes suas aceitas ou recusadas), uma linha no topo da home (\"Fulana mandou uma parte de voz pra 'Fim de tarde'. Ouvir\") e a página Tuas músicas, no visual do site. Quem criou a conta pelo site nunca vê o app de chat: um link da Jam abre só a Jam (com o cartão de aceitar) e volta pro site. O app entrega ao site um token só de leitura, de 7 dias, que abre uma única leitura (títulos, primeiros nomes e estados). Desligado, tudo volta ao que era: o chip do site abre Tuas músicas no app. Sem e-mail e sem push.",
    year_recap: "Desligado por padrão. A Retrospectiva: a fita do ano de cada pessoa, de 1º de dezembro a 31 de janeiro. Ligado num servidor, só quem está nele consegue abrir a sua; desligado num servidor não muda nada. Em janeiro, os números de cada pessoa são contados na primeira vez que ela abre e ficam guardados. Desligar esconde de todo mundo e não apaga nada.",
    jam_teaser: "Desligado por padrão. Global. Ligado, abre a lista do beta da Jam: um cartão \"Em breve\" no canto do app (uma vez por conta), a pergunta \"O que tu toca?\", uma linha no Ctrl/Cmd+K e, em jam.pqp.gg enquanto o jam_public estiver desligado, a página \"Falta a tua parte\" no lugar de \"A jam ainda não abriu\". Entrar na lista não liga a Jam pra ninguém: quem manda é o jam_channels, servidor por servidor. A lista (quem toca o quê, e os servidores pedidos) fica em GET /api/admin/jam-beta. O cartão para sozinho quando a conta já está na lista, num servidor com a Jam ligada ou com o jam_announcement ligado. Desligado, o site volta a dizer \"A jam ainda não abriu\" e nada novo aparece no app.",
    jam_funnel_events: "Desligado por padrão. Global. Ligado, a Jam passa a registrar os passos da beta (aviso ao dono, canal criado, primeira parte, parte de uma segunda pessoa, e os passos do app: cartão, estúdio, microfone, convite) em jam_funnel_events: só o nome do passo, o dia, uma conta e um servidor, sem texto nem conteúdo. Apaga o que tem mais de 90 dias. A leitura é o GET /api/admin/jam-funnel?days=14, com a chamada da conta da máquina. Desligado, nada é escrito e o app não envia nada.",
    jam_phone_video: "Desligado por padrão. Global. Ligado, o estúdio da Jam no app do celular oferece \"Só áudio\" ou \"Áudio e vídeo\" antes de gravar (câmera da frente, janelinha com a imagem, vídeo na revisão e no envio). A câmera só é pedida quando a pessoa escolhe vídeo. O servidor já aceita o vídeo (é o mesmo envio do site), então desligar só tira a escolha do app. Ligue depois do teste do aplauso num celular de verdade. Quem tem um app antigo não vê nada.",
    jam_channels: "Desligado por padrão. Ligado num servidor, a staff pode criar canal jam (cada música é um monte de faixas gravadas, violão, baixo, voz, que tocam juntas) e a galera pode criar música e gravar faixa. Desligado aqui, ninguém cria canal, música nem faixa nova, mas o que já existe continua aberto pra ouvir, e dá pra apagar música e faixa; nada é apagado por desligar. Ligue primeiro num servidor só (o override do servidor). Antes de ligar, confira que o CORS do bucket deixa GET e PUT vir da origem do app (docs/ATTACHMENTS.md, seção 4).",
    jam_beta_notice: "Desligado por padrão. Ligue só nos servidores escolhidos da beta fechada (o override do servidor), junto do jam_channels no mesmo servidor; sem ele não aparece nada. Ligado, quem é membro vê UMA vez um cartão no canto: \"A Jam tá no servidor\", dizendo que o servidor está entre os primeiros a testar. Quem já tem um canal jam à vista vê Abrir a Jam; quem pode criar canais e ainda não tem vê Criar a Jam (a mesma confirmação do menu +); quem não pode criar só vê o cartão depois que existir um canal. Nunca aparece numa call, compartilhando, numa watch party, digitando, nem pra quem já está na Jam. Com o jam_announcement ligado (o lançamento público) o cartão público é o dono do momento e este não aparece. A lembrança é por aparelho. Desligar some o cartão no próximo refresh da config.",
    report_attachment_preview: "Desligado por padrão. Global. Ligado, no cartão de uma denúncia de mensagem aparece o botão Mostrar: um clique abre, borrado, a imagem ou o gif da mensagem denunciada (link que vale 60 s, cada abertura fica no log de auditoria). Nunca abre o que o scanner marcou (flagged, rejected, erro), o que tem rótulo illegal ou csam_suspected, o que está em quarentena, nem denúncia de menor em conteúdo sexual; vídeo e arquivo nunca abrem. Desligado, a rota responde 404 e o botão some, mas a lista de anexos (tipo e veredito do scanner) continua no cartão. Leia a seção do runbook em docs/CONTENT_SAFETY.md antes de ligar.",
    emulator_room: "Desligado por padrão, e NÃO ligue antes da revisão do advogado (docs/EMULATOR_ROOM.md). Ligado num servidor, o menu do servidor ganha \"Sala de emulador\": cada pessoa abre, do próprio computador, um jogo que ela tem, num emulador que roda no navegador dela. O pqp não fornece jogo, o arquivo nunca sai do navegador e não existe sala compartilhada. Ligue primeiro num servidor só (o override do servidor).",
    retro_look: "Ligado por padrão: é o interruptor de emergência do Modo 2005 (o visual escondido que a pessoa acha com /2005). Desligado, quem estava nele volta pro visual padrão no próximo refresh da config e o /2005 some. Só desligue se o visual quebrar.",
    pqp_look: "Desligado por padrão. Ligado, aparece em Configurações > Aparência a opção \"pqp (novo)\", o visual novo com a moldura verde. Ninguém muda de visual sozinho: só quem escolher. Desligar esconde a opção, mas quem já escolheu continua com ele.",
    nudge: "Desligado por padrão. Ligado, em DM entre amigos aparece o botão Chamar a atenção: a janela do outro dá uma chacoalhada curta com som e fica uma linha na conversa. Regras no servidor: só amigos, só DM de duas pessoas, 1 a cada 10 s por conversa, no máximo 3 seguidas sem resposta, nunca pra quem está em não perturbe, bloqueou ou desligou a opção. Desligar aqui recusa na hora; abas abertas escondem o botão no próximo refresh da config. Os contadores nudge em /api/admin/metrics mostram enviados e recusados por motivo.",
    stream_start_notifications: "Desligado por padrão, e é o que pode incomodar gente: ligado, quem pediu é avisado quando alguém começa a transmitir (só depois de 20 s de transmissão estável, no máximo 1 aviso por canal a cada 30 min, nunca pra quem compartilha, está na sala, em não perturbe ou com o servidor mutado). Servidor com mais de 200 membros e comunidade não avisam ninguém que não ligou o aviso por conta própria. Ligue primeiro num servidor pequeno; o contador streamAlerts em /api/admin/metrics mostra o que foi enviado.",
    apps: "Desligado por padrão. Ligado num servidor, o canal ganha a plataforma de apps (o botão de apps, o cartão ao vivo na conversa e o Entrar). Desligado, nada aparece e toda rota de apps responde 404. Cada app ainda precisa ser liberado por servidor, e o Locadora ainda precisa da chave emulator_room. Ligue primeiro só num servidor de teste (o override do servidor).",
    apps_landing: "Desligado por padrão. Global. Ligado, pqp.gg/apps (a porta do pqp Apps), pqp.gg/apps/locadora e o atalho pqp.gg/locadora passam a existir: têm título e cartão de compartilhamento próprios no edge e o site mostra o link. Desligado, as três redirecionam pra página inicial e nenhum link aponta pra elas. É só a vitrine: não liga o Locadora nem a plataforma de apps (isso é o apps, por servidor), e a página não promete jogo grátis nem salvar na conta. O edge guarda a resposta por um minuto.",
    locadora_guest: "Desligado por padrão. Global, e é uma porta pública nova: ligado (com o apps_landing ligado e a Locadora lançada), qualquer pessoa com o link pqp.gg/locadora/jogar abre a Locadora sem conta e joga um arquivo do próprio aparelho, sem pergunta nenhuma (nem idade: decisão do Rafael, tá na lista do advogado). Sem conta, sem websocket, sem nada no servidor além do config público: as fitas e os saves ficam só naquele navegador. Na página da Locadora, o \"Botar a fita\" já entra jogando, e o convite pra criar conta aparece no máximo uma vez por dia, só na pausa, quando a fita sai ou parada. É a mesma pergunta jurídica do emulator_room, pra internet aberta: só liga com o ok do Rafael. Desligado, os dois endereços redirecionam pra página inicial. O edge guarda a resposta por um minuto.",
    locadora_saves_announced: "Desligado por padrão. Global. Só muda uma frase: ligado, a página da Locadora e o convite do jogo sem conta dizem \"saves na nuvem pra continuar em outro aparelho\"; desligado, essa linha aparece como \"em breve\". Não liga Saves na conta (isso é o locadora_save_sync, por servidor). Liga só quando o locadora_save_sync estiver ligado pra todo mundo, senão a página promete o que uma conta nova não ganha.",
    locadora_share: "Desligado por padrão, e fica assim até o advogado responder (Portão Legal L1b). Ligado num servidor, o Locadora pode compartilhar a tela do jogo e a galera pode assistir. Desligado, o servidor recusa o compartilhamento e a entrada como plateia nos apps de emulador; jogar sozinho continua como está. Só liga com a resposta por escrito.",
    locadora_save_sync: "Desligado por padrão. Ligado num servidor, o Locadora guarda na conta da pessoa os saves do jogo e os saves de estado (com uma fotinho de cada), até 8 MB por conta, pra continuar em outro aparelho. Nunca a fita nem o nome dela. Precisa de apps, emulator_room e do S3 configurado. Desligado: nada novo sobe, e quem já usou ainda pega os saves de volta e apaga por 30 dias. Antes de ligar: o ok do Rafael na regra 7 (docs/EMULATOR_ROOM.md) e o CORS do bucket aceitando GET e PUT da página.",
    live_preview: "Desligado por padrão. Só vale em comunidade (endereço público ligado, não suspensa) e só em canal de watch party que o @everyone vê. Ligado, quem abre o link da comunidade ou um convite dela sem conta, enquanto a watch party está no ar, confirma a idade e assiste o filme no navegador por alguns minutos (LIVE_PREVIEW_SECONDS, padrão 5 min), sem chat, sem microfone e sem aparecer na contagem. Quando acaba, é chamado a criar conta e cai direto no canal. Ligue primeiro numa comunidade só; o contador livePreview em /api/admin/metrics mostra quantos começaram e por que alguém foi recusado."
  };
  function flagName(f) { return String(f.description || f.key).replace(/\s*\([^)]*\)\s*$/, "").replace(/\.$/, ""); }
  function onOff(v) { return v ? "ligado" : "desligado"; }
  function flagSource(f) {
    if (f.stored) return "decidido no painel" + (f.stored.updatedBy ? " por " + f.stored.updatedBy : "") + " · " + ago(f.stored.updatedAt);
    if (f.envSet) return "vem da variável " + f.env;
    return "padrão do código" + (f.codeDefaultLabel ? " (" + f.codeDefaultLabel + ")" : "");
  }
  function renderSwitches(swHost, fl) {
    var sw = clear(swHost);
    if (!fl) sw.appendChild(h("p", { class: "empty", text: "lendo os interruptores…" }));
    else if (fl._err) sw.appendChild(h("p", { class: "empty", text: "a leitura falhou · " + fl._err }));
    else {
      $("sFlagsAside").textContent = fmt(fl.flags.length) + " interruptores";
      // A switch here flips a live production flag for every server, so a
      // click asks first, in the row, says what it does and how to undo it,
      // and a flag the dashboard decided can go back to its default.
      fl.flags.forEach(function (f) {
        var pending = S.flagPending === f.key;
        var toggle = function () { if (S.flagBusy) return; S.flagPending = pending ? null : f.key; S.flagFocus = pending ? "sw:" + f.key : "confirm"; renderSistema(); };
        var btn = h("button", { type: "button", class: "switch", role: "switch", "aria-checked": f.effective ? "true" : "false", "aria-label": flagName(f), "aria-expanded": pending ? "true" : "false", "data-id": "sw:" + f.key, disabled: S.flagBusy ? true : null,
          onclick: function (ev) { ev.stopPropagation(); toggle(); } });
        var row = h("div", { class: "rowlink flagrow", onclick: toggle }, [
          h("span", { class: "t" }, [
            h("b", { style: "font-size:13.5px", text: flagName(f) }),
            h("span", { text: onOff(f.effective) + " · " + flagSource(f) + (f.overrides && f.overrides.length ? " · " + f.overrides.length + (f.overrides.length === 1 ? " servidor com exceção" : " servidores com exceção") : "") }),
            h("span", { class: "key", text: f.key })
          ]),
          btn
        ]);
        sw.appendChild(row);
        if (pending) {
          var target = !f.effective, def = f.envDefault;
          var backToDefault = !!f.stored && target === def;
          var defOwner = f.envSet ? "a variável " + f.env : "o padrão do código";
          var undo = f.stored
            ? "Para desfazer depois: “voltar ao padrão” devolve o controle para " + defOwner + " (" + onOff(def) + ")."
            : "Para desfazer depois: volte aqui e use “voltar ao padrão”, que devolve o controle para " + defOwner + " (" + onOff(def) + ").";
          var buttons = [];
          if (backToDefault) {
            buttons.push(h("button", { type: "button", class: "btn primary", disabled: S.flagBusy ? true : null, text: "voltar ao padrão (" + onOff(def) + ")", onclick: function () { writeFlag(f, null); } }));
            buttons.push(h("button", { type: "button", class: "btn", disabled: S.flagBusy ? true : null, text: "fixar " + onOff(target) + " no painel", onclick: function () { writeFlag(f, target); } }));
          } else {
            buttons.push(h("button", { type: "button", class: "btn " + (target ? "primary" : "warn"), disabled: S.flagBusy ? true : null, text: target ? "ligar" : "desligar", onclick: function () { writeFlag(f, target); } }));
            if (f.stored) buttons.push(h("button", { type: "button", class: "btn", disabled: S.flagBusy ? true : null, text: "voltar ao padrão (" + onOff(def) + ")", onclick: function () { writeFlag(f, null); } }));
          }
          buttons.push(h("button", { type: "button", class: "btn", style: "color:var(--muted)", text: "cancelar", onclick: function () { S.flagPending = null; S.flagFocus = "sw:" + f.key; renderSistema(); } }));
          var others = f.overrides && f.overrides.length ? f.overrides.length : 0;
          var confirmBox = h("div", { class: "confirm" + (reduceMotion ? "" : " slidein"), role: "group", "aria-label": "confirmar " + flagName(f) }, [
            h("b", { text: (backToDefault ? "Voltar «" + flagName(f) + "» ao padrão?" : (target ? "Ligar" : "Desligar") + " «" + flagName(f) + "» para todos os servidores" + (others ? ", menos " + (others === 1 ? "o servidor que tem" : "os " + others + " que têm") + " exceção própria?" : "?")) }),
            h("p", { text: (FLAG_RISK[f.key] ? FLAG_RISK[f.key] + " " : "") + "Vale em segundos, sem deploy." }),
            h("p", { class: "foot", text: backToDefault ? "O padrão hoje é " + onOff(def) + ", então o valor não muda; só deixa de estar fixado no painel." : undo }),
            h("div", { class: "actions" }, buttons)
          ]);
          sw.appendChild(confirmBox);
          if (S.flagFocus === "confirm") { S.flagFocus = null; buttons[0].focus({ preventScroll: true }); }
        } else if (S.flagFocus === "sw:" + f.key) {
          S.flagFocus = null; btn.focus({ preventScroll: true });
        }
      });
    }
  }
  function renderParty(m) {
    var lh = m.liveHls || {}, wl = m.watchPartyWaitlist;
    clear($("sParty")).appendChild(h("div", { style: "display:flex;flex-direction:column" }, [
      ["ao vivo agora", lh.sessions ? fmt(lh.sessions) + (lh.sessions === 1 ? " transmissão" : " transmissões") : "nenhuma"],
      ["transmissão habilitada", lh.enabled ? (lh.configured ? "sim" : "sem configuração") : "desligada"],
      ["espectadores agora", lh.viewers && lh.viewers.here ? fmt(lh.viewers.here.viewersHere) : "—"],
      ["lista de espera", wl ? fmt(wl.serversWaiting) + " servidores esperando · " + fmt(wl.approvedTotal) + " aprovados" : "—"],
      ["reinícios esgotados", fmt(lh.restartsExhausted)]
    ].map(function (r) { return h("div", { style: "display:flex;justify-content:space-between;gap:16px;padding:12px 0;border-top:1px solid var(--line);font-size:14px" }, [h("span", { text: r[0] }), h("b", { class: "num", text: r[1] })]); })));
    $("sParty").appendChild(h("div", { style: "margin-top:12px" }, [classicLink("controles", "ligar por servidor, lista de espera e canais na visão clássica")]));
  }
  function writeFlag(f, enabled) {
    if (S.flagBusy) return;
    S.flagBusy = true;
    $("sSwitchMsg").textContent = "gravando…";
    fetch("/operator/flags", { method: "PUT", cache: "no-store", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-PQP-Admin": "1" }, body: JSON.stringify({ key: f.key, enabled: enabled }) })
      .then(function (r) { if (!r.ok) throw new Error("http " + r.status); return r.json(); })
      .then(function (row) {
        S.flagBusy = false; S.flagPending = null;
        $("sSwitchMsg").textContent = "«" + flagName(f) + "»: " + (enabled === null ? "voltou ao padrão, e agora está " : "") + onOff(row.effective) + " · vale em segundos nas instâncias";
        loadFlags();
      })
      .catch(function (e) { S.flagBusy = false; $("sSwitchMsg").textContent = "não deu pra gravar: " + (e && e.message ? e.message : "erro"); renderSistema(); });
  }
  function sistemaDetails(m) {
    var cl = m.cluster || {}, fl = S.flags, lh = m.liveHls || {}, rc = m.readCache || {};
    var audit = fl && fl.audit ? fl.audit : [];
    details($("sDetails"), "sd", "tudo que estava em “controles” e “infra”", [
      { id: "infra", title: "Infra e deploy", summary: "commit, instâncias e o que cada uma segura", openByDefault: true,
        body: [stats([["commit", m.version ? String(m.version).slice(0, 7) : "—", "gerado " + stamp(m.generatedAt)], ["instâncias", fmt(cl.instances || m.instanceCount), fmt(cl.reporting) + " reportando"], ["sockets no cluster", fmt(cl.sockets), fmt(cl.voiceParticipants) + " em voz"], ["cache de leitura", fmt(rc.hits), fmt(rc.misses) + " faltas · " + fmt(rc.coalesced) + " coalescidas"]])] },
      { id: "auditoria", title: "Quem mexeu nos interruptores", summary: audit.length ? "última mudança " + ago(audit[0].at) : "nenhuma mudança registrada",
        body: [audit.length ? table(["quando", "interruptor", "servidor", "de", "para", "quem"], audit.slice(0, 15).map(function (a) { var on = function (v) { return v == null ? "padrão" : v ? "ligado" : "desligado"; }; return [stamp(a.at), a.key, a.serverName || "global", on(a.previous), on(a.next), a.actorName || a.actorKind]; })) : para("Sem histórico de mudanças.")] },
      { id: "transmissao", title: "Transmissão da watch party", summary: fmt(lh.sessions) + " sessões · " + fmt(lh.startsTotal) + " inícios e " + fmt(lh.stopsTotal) + " fins desde o boot",
        body: [stats([["sessões", fmt(lh.sessions), "máximo " + fmt(lh.maxSessions)], ["sem avançar", fmt(lh.silentSessions), "precisa ser zero"], ["órfãs paradas", fmt(lh.orphansStopped), "precisa ser zero"], ["baixa latência", fmt(lh.llSessions), fmt(lh.llStartFailures) + " falhas ao iniciar"]])] },
      { id: "controles", title: "Watch party por servidor, lista de espera e canais", summary: "as escritas por servidor e canal continuam na visão clássica por enquanto",
        body: [para("Ligar a watch party por servidor, a baixa latência, aprovar ou recusar a lista de espera e fixar o caminho de mídia ou a região de um canal."), classicLink("controles", "abrir os controles na visão clássica")] }
    ]);
  }

  // ---------------------------------------------------------------- boot
  $("refresh").addEventListener("click", function () { S.occupancyAt = 0; refresh(); if (S.screen === "fila") loadFeedback(false); if (S.screen === "sistema") loadFlags(); if (S.screen === "hoje" || S.screen === "crescimento") loadActivity(true); });
  $("toClassic").addEventListener("click", function () { try { localStorage.setItem("pqp-admin-view", "classico"); } catch { /* storage blocked */ } });
  $("fMore").addEventListener("click", function () { if (!S.fb.loading) loadFeedback(true); });
  document.querySelectorAll("[data-point]").forEach(function (el) { el.textContent = POINT; });
  // The status pill answers "why": it opens Hoje at "precisa de você".
  $("status").addEventListener("click", function () {
    if (location.hash !== "#hoje") location.hash = "#hoje";
    setTimeout(function () {
      var card = $("hAttn").closest(".card");
      card.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    }, 60);
  });
  var gloss = $("gloss"), glossBtn = $("glossBtn");
  var setGloss = function (open) { gloss.hidden = !open; glossBtn.setAttribute("aria-expanded", open ? "true" : "false"); };
  glossBtn.addEventListener("click", function (ev) { ev.stopPropagation(); setGloss(gloss.hidden); });
  document.addEventListener("click", function (ev) { if (!gloss.hidden && !gloss.contains(ev.target)) setGloss(false); });
  gloss.addEventListener("keydown", function (ev) { if (ev.key === "Escape") { setGloss(false); glossBtn.focus(); } });
  glossBtn.addEventListener("keydown", function (ev) { if (ev.key === "Escape") setGloss(false); });
  $("cRange").addEventListener("click", function (ev) {
    var b = ev.target.closest("button[data-days]"); if (!b) return;
    var d = Number(b.getAttribute("data-days")); if (d === S.activityDays) return;
    S.activityDays = d; S.firstDraw["line:cChart:" + d] = false; loadActivity(true); renderCrescimento();
  });
  var resizeTimer;
  window.addEventListener("resize", function () { fitHeader(); clearTimeout(resizeTimer); resizeTimer = setTimeout(function () { renderScreen(S.screen); }, 150); });
  fitHeader();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitHeader);
  show(location.hash.slice(1) || "hoje");
  refresh();
  setInterval(function () { if (!document.hidden) refresh(); }, REFRESH_MS);
})();
