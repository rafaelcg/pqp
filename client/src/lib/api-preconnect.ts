import type { HtmlTagDescriptor } from "vite";

/**
 * Tells the browser to open its connection to the API while it is still loading
 * the app, so that the first request does not wait for DNS, TCP and TLS (two or
 * three round trips) on top of its own.
 *
 * `crossorigin`: the app's requests carry a token and never cookies, and a
 * browser keeps those on a separate connection from the ones that do. Without
 * the attribute it would open the wrong one.
 *
 * Nothing without an absolute API address: a self-host that serves the app from
 * the API's own origin is already connected to it.
 */
export function apiPreconnect(apiUrl: string | undefined): HtmlTagDescriptor[] {
  let origin: string;
  try {
    origin = new URL(apiUrl?.trim() ?? "").origin;
  } catch {
    return [];
  }
  return [
    {
      tag: "link",
      attrs: { rel: "preconnect", href: origin, crossorigin: true },
      injectTo: "head-prepend",
    },
  ];
}
