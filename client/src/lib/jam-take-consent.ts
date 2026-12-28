import type { JamPublicConsent } from "@pqp/shared";

/**
 * What a part sent to a PUBLIC song says about itself (`publicConsent` on the add-track request).
 *
 * A channel member who adds a part to a song that is already public is asked, in the review step before
 * sending, "Mostrar minha parte no jam.pqp.gg", with the three answers of `docs/JAM_PUBLIC.md`:
 * everything (`yes`, the default), only the sound (`audio_only`), or no, only on the server (`no`: the part
 * stays in the song for the people of the server and never reaches the open web). Anybody else who sends a part
 * to a public song (a visitor, a first part that is published with the song) keeps the video switch: their part
 * exists to be public, so "no" is not an answer they have.
 */
export type PublicTakeChoice = JamPublicConsent;

export function takePublicConsent(input: {
  choice: PublicTakeChoice;
  hasVideo: boolean;
  /** The video switch of the visitor's and the first part's review ("Mostrar meu vídeo"). */
  shareVideo: boolean;
}): JamPublicConsent {
  if (input.choice === "no") {
    return "no";
  }
  if (input.choice === "audio_only") {
    return "audio_only";
  }
  return input.hasVideo && !input.shareVideo ? "audio_only" : "yes";
}

/**
 * Does the review step of this take ask the three-way question? For a channel member's part on a song
 * that is public (never a visitor's part, never the part a new song is published with).
 */
export function asksPublicChoice(input: { songIsPublic: boolean; publicAccess: boolean }): boolean {
  return input.songIsPublic && !input.publicAccess;
}
