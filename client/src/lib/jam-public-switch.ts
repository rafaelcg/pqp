import type { JamPublicChannelOffer } from "@pqp/shared";

/**
 * The start sheet's "Aparecer no jam.pqp.gg" switch for a CHANNEL song (`docs/JAM_PUBLIC.md`, "The
 * start sheet's switch").
 *
 * WHERE it is offered and whether it starts on is the SERVER's answer (`GET
 * /api/jam-public/channel-offer`, `jamPublicChannelOffer`): a public community's channel everybody
 * can view starts on while the runtime flag `jam_public_default_in_communities` is on, every other
 * channel everybody can view starts off, and a channel @everyone cannot view is never offered. This
 * file owns only what the client decides: the person's last choice for a server, kept per account. A song with an artist
 * (a cover) is treated exactly like an original: covers are allowed on the public site, and the one
 * rule shown beside the switch is the Terms' own ("Só posta o que tu fez ou tem direito de usar").
 */

const KEY = "pqp:jam-public-switch:";

/** One answer per account AND server: two accounts on one browser never share it. */
const keyOf = (accountId: string, serverId: string) => `${KEY}${accountId}:${serverId}`;

/** The person's last explicit choice in this server, or null when they never made one. */
export function readJamSwitchChoice(accountId: string, serverId: string): boolean | null {
  try {
    const raw = window.localStorage.getItem(keyOf(accountId, serverId));
    return raw === "1" ? true : raw === "0" ? false : null;
  } catch {
    return null;
  }
}

/** Remember the choice for this server (only ever called when the person flipped the switch). */
export function writeJamSwitchChoice(accountId: string, serverId: string, on: boolean): void {
  try {
    window.localStorage.setItem(keyOf(accountId, serverId), on ? "1" : "0");
  } catch {
    // Private mode, full storage: the choice is not remembered, and nothing else changes.
  }
}

/**
 * Where the switch starts: what the person chose last time in this server, otherwise the server's
 * default for the channel. An offer that says "not offered" starts nothing, whatever was remembered.
 */
export function jamSwitchInitial(offer: JamPublicChannelOffer | null, remembered: boolean | null): boolean {
  if (!offer || !offer.offered) {
    return false;
  }
  return remembered ?? offer.defaultOn;
}

/**
 * Does the song go to the public site once its first part is sent? The switch has to be offered AND on.
 * The one function the sheet and its tests both ask.
 */
export function jamPublishOnStart(input: { offer: JamPublicChannelOffer | null; on: boolean }): boolean {
  return input.offer?.offered === true && input.on;
}
