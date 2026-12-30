/**
 * A message that is only emoji is drawn large under the redesign (the text
 * channels canvas, "Dado, moeda e emoji grande"). Up to six, so a short
 * burst reads as a reaction and a long row of them stays text.
 *
 * One to six emoji and nothing else, as a pattern rather than with
 * `Intl.Segmenter`: Firefox has that only from 125, and calling it below took
 * the whole channel down.
 */
const ONLY_EMOJI =
  /^(?:\p{Regional_Indicator}{2}|[#*0-9]️?⃣|\p{Extended_Pictographic}[️\p{Emoji_Modifier}]*(?:‍\p{Extended_Pictographic}[️\p{Emoji_Modifier}]*)*){1,6}$/u;

/** True when `body` is one to six emoji, with nothing else but spaces. */
export function isJumboEmoji(body: string | null | undefined): boolean {
  if (!body) {
    return false;
  }
  const trimmed = body.replace(/\s+/g, "");
  return trimmed.length > 0 && trimmed.length <= 80 && ONLY_EMOJI.test(trimmed);
}
