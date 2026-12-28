import type { JamHandover } from "@/lib/jam-handover";
import type { PublicJamRoute } from "@/lib/jam-public-links";

/**
 * JAM MODE: an account that came to jam is never shown the chat app (`jam_site_inbox`,
 * `docs/JAM_SITE.md` "Your Jam on the site").
 *
 * The app and the site are two origins and the account lives on the app's, so a Jam link
 * (the accept card on a song somebody sent a part to, "Gravar", "Começar uma jam") has to pass
 * through the app. Until now it landed on top of the whole chat product: the server rail,
 * Amigos, "Três coisas e aqui já funciona", "Baixa o app", Trazer do Discord, a corner of
 * cards. An outsider who came to jam was dropped into a Discord-like app.
 *
 * Jam mode is the app with none of that: the Jam view alone (the same song panel, studio and
 * accept card the app has always had), a quiet surface behind it, and every way out leads back to
 * the site. It is chosen from three facts and nothing else:
 *
 *  - the flag (`siteInbox`, `GET /api/jam-public/config`, which only says yes beside `jam_public`);
 *  - the account was created from the Jam site (`siteOrigin`, durable: `users.jam_site_origin_at`,
 *    set once from the first-touch acquisition's `site: "jam"`), or this browser has just made it so
 *    and the config has not caught up (`lib/jam-mode.ts`'s local marker, one account id);
 *  - a Jam link brought them here: the visit's handover from the site is alive, or the address is
 *    already a Jam view (`/app/jam/...`).
 *
 * With the flag off nothing here ever draws: no jam mode, no holding screen, no marker on a link.
 *
 * Anybody else (a member of a server who opens a public jam, an operator, an account made through
 * pqp.gg) is on the app exactly as before, and so is a jam-born account that opens `/app` on its
 * own with no Jam link: this is what a Jam link does, not what an account is.
 */

export type JamModeState = "off" | "wait" | "on";

export interface JamModeInput {
  /** The account's Jam config has been read. */
  configLoaded: boolean;
  siteInbox: boolean;
  siteOrigin: boolean;
  /** This browser made this account from the Jam site a moment ago (`rememberJamBorn`). */
  bornHere: boolean;
  handover: JamHandover | null;
  route: PublicJamRoute | null;
  /** The wait for the config is over (it did not come): the app is shown as it was. */
  gaveUp: boolean;
}

export function jamModeState(input: JamModeInput): JamModeState {
  const cameForJam = input.handover !== null || input.route !== null;
  if (!cameForJam) {
    return "off";
  }
  if (!input.configLoaded) {
    // The answer decides whether the chat app may be drawn at all, so somebody this browser KNOWS is jam-born
    // is held, briefly, rather than shown a flash of it. Anybody else is not held: with the flag off (which the
    // app only learns from this very answer) a Jam link is exactly what it is on main, no holding screen for anyone.
    return input.bornHere && !input.gaveUp ? "wait" : "off";
  }
  if (!input.siteInbox) {
    return "off";
  }
  return input.siteOrigin || input.bornHere ? "on" : "off";
}

// --------------------------------------------------- the local marker

const KEY = "pqp:jam-born";

function store(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * This browser sent the first-touch acquisition of `accountId` with `site: "jam"`: the account was just
 * made from the site. The server keeps the durable fact (`siteOrigin`); this covers the seconds before
 * the config read can say so, and is scoped to ONE account id, so another account that signs in on the
 * same browser is not taken for a jam visitor.
 */
export function rememberJamBorn(accountId: string): void {
  try {
    store()?.setItem(KEY, accountId);
  } catch {
    // Storage denied: the config's answer is all there is.
  }
}

export function jamBornHere(accountId: string | null): boolean {
  if (!accountId) {
    return false;
  }
  try {
    return store()?.getItem(KEY) === accountId;
  } catch {
    return false;
  }
}
