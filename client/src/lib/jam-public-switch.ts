import type { JamPublicChannelOffer } from "@pqp/shared";

/**
 * The start sheet's "Aparecer no jam.pqp.gg" switch for a CHANNEL song (`docs/JAM_PUBLIC.md`, "The
 * start sheet's switch").
 *
 * WHERE it is offered and whether it starts on is the SERVER's answer (`GET
 * /api/jam-public/channel-offer`, `jamPublicChannelOffer`): a public community's channel everybody
 * can view starts on while the runtime flag `jam_public_default_in_communities` is on, every other
 * channel everybody can view starts off, and a channel @everyone cannot view is never offered. This
 * file owns only the two things the client decides: the person's last choice for a server, and
 * what a song with an artist does (a cover is never offered, whatever else is true).
 */

const KEY = "pqp:jam-public-switch:";

/** The person's last explicit choice in this server, or null when they never made one. */
export function readJamSwitchChoice(serverId: string): boolean | null {
  try {
    const raw = window.localStorage.getItem(KEY + serverId);
    return raw === "1" ? true : raw === "0" ? false : null;
  } catch {
    return null;
  }
}

/** Remember the choice for this server (only ever called when the person flipped the switch). */
export function writeJamSwitchChoice(serverId: string, on: boolean): void {
  try {
    window.localStorage.setItem(KEY + serverId, on ? "1" : "0");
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

/** A song with an artist is a cover: the public site takes music that is the person's own or in the public domain. */
export function jamIsCover(artist: string | null | undefined): boolean {
  return typeof artist === "string" && artist.replace(/\s+/g, " ").trim() !== "";
}

/**
 * Does the song go to the public site once its first part is sent? The switch has to be offered
 * AND on AND the song an original. The one function the sheet and its tests both ask.
 */
export function jamPublishOnStart(input: {
  offer: JamPublicChannelOffer | null;
  on: boolean;
  artist: string | null | undefined;
}): boolean {
  return input.offer?.offered === true && input.on && !jamIsCover(input.artist);
}
