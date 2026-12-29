import type { HtmlTagDescriptor } from "vite";

/**
 * Tells the browser to open its connections to Clerk while it is still loading
 * the app, as `api-preconnect.ts` does for the API.
 *
 * Nothing in the app can load before Clerk has said who is signed in, and
 * `ClerkProvider` asks for Clerk's script only once the app has been downloaded
 * and has run. The connection can be ready by then.
 *
 * Two of them: the script is asked for without cookies and "who is this?" with
 * them, and a browser keeps those on separate connections.
 *
 * Only a hint. Loading the script itself early was measured too: hardly faster
 * than this, and slower on a slow line, where it competes with the app.
 */
export function clerkPreconnect(
  publishableKey: string | undefined,
): HtmlTagDescriptor[] {
  const host = clerkHost(publishableKey?.trim() ?? "");
  if (!host) {
    return [];
  }
  const link = { rel: "preconnect", href: `https://${host}` };
  return [
    { tag: "link", attrs: { ...link, crossorigin: true }, injectTo: "head-prepend" },
    { tag: "link", attrs: link, injectTo: "head-prepend" },
  ];
}

/** The host a publishable key names (`pk_live_` + base64 of `<host>$`), or null. */
function clerkHost(key: string): string | null {
  const encoded = /^pk_(?:live|test)_([A-Za-z0-9+/=]+)$/.exec(key)?.[1];
  if (!encoded) {
    return null;
  }
  try {
    return /^([a-z0-9-]+(?:\.[a-z0-9-]+)+)\$$/i.exec(atob(encoded))?.[1] ?? null;
  } catch {
    return null;
  }
}
