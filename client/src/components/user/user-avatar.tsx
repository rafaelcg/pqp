import { useState, type CSSProperties } from "react";
import { parseBotFaceAvatar, type BotFace as BotFaceName } from "@pqp/shared";
import { BotFace } from "@/components/bots/bot-face";
import { avatarAtDrawnSize, drawnAvatarPx, resolveAvatarUrl } from "@/lib/avatar";
import { heroHue } from "@/lib/hero-tint";
import { cn } from "@/lib/utils";

interface UserAvatarProps {
  /** Drawn as an initial when there is no usable picture. */
  name: string;
  /** Whatever the API sent. A null, a junk value or a dead link all fall back. */
  avatarUrl?: string | null;
  /** Sizing and shape. Callers pass the classes their layout already used. */
  className?: string;
  /**
   * Colour and text size of the monogram.
   *
   * A prop rather than one house style because the fallback has to sit on
   * whatever surface the caller drew — the sidebar's `bg-ink-3`, the search
   * menu's `bg-surface-2`, the panel's `bg-signal`. Unifying the *behaviour*
   * was the point of this component; unifying the palette would have been a
   * redesign smuggled in behind a refactor.
   */
  fallbackClassName?: string;
  /** Circle for voice and profile surfaces, rounded square for lists. */
  rounded?: "md" | "lg" | "full";
  /** Muted people are drawn dimmer in the voice roster. */
  dimmed?: boolean;
  /**
   * A server bot's face for this moment (focused while it works, asleep while
   * it is off), drawn over the face its avatar URL names. Ignored for people.
   */
  botFace?: BotFaceName;
  /**
   * Keep the caller's monogram colours under the redesign too. For an avatar
   * drawn inside a story, which paints in the story's own palette, not the
   * app's.
   */
  ownPalette?: boolean;
  /**
   * A seed (the user id) for a monogram in that person's own hue, with two
   * initials instead of one. For the room's cards, where a row of identical
   * grey discs is a row nobody can tell apart.
   */
  tint?: string;
  /**
   * How big it is drawn, in CSS pixels, for a caller whose `className` cannot
   * say (a CSS variable). It only picks which copy of the picture to fetch.
   */
  drawnPx?: number;
}

/**
 * One person's picture, with the monogram as its fallback.
 *
 * There used to be seven of these — the member list, the mention autocomplete,
 * the DM stack, the message row, user search, the user panel, the voice
 * roster — each an inline `<img>` with its own idea of what to do when the URL
 * is missing, and none of them with any idea what to do when it is *bad*. That
 * is the whole reason this exists: an avatar is a URL an account holder chose,
 * rendered on everybody else's screen, so "what happens when it fails" is a
 * question every call site was answering differently or not at all.
 *
 * The rules, all in one place:
 *
 *  - the URL is resolved and scheme-checked by `resolveAvatarUrl` — https, or
 *    this API's own path, and nothing else;
 *  - a load failure falls back to the monogram permanently for that URL, rather
 *    than leaving a broken-image icon in a 16rem sidebar. Same treatment
 *    `ChannelIcon` gives a channel image, and for the same reason;
 *  - `referrerPolicy="no-referrer"`, because a typed avatar URL is a credible
 *    tracking pixel aimed at everybody who can see this person, and it should
 *    at least not also learn which page they were on;
 *  - `loading="lazy"`, since a member list is a hundred of these;
 *  - a server bot's avatar is its Breu PNG (`/api/bot-faces/...`), which is
 *    drawn here inline instead, alive, in its own shape rather than cropped.
 */
export function UserAvatar({
  name,
  avatarUrl,
  className = "h-8 w-8",
  fallbackClassName = "bg-signal text-xs text-ink",
  rounded = "md",
  dimmed = false,
  botFace,
  ownPalette = false,
  tint,
  drawnPx,
}: UserAvatarProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const bot = parseBotFaceAvatar(avatarUrl);
  if (bot) {
    return (
      <BotFace
        color={bot.color}
        face={botFace ?? bot.face}
        className={cn(className, dimmed && "opacity-50")}
      />
    );
  }
  const resolved = resolveAvatarUrl(avatarUrl);
  const shape =
    rounded === "full"
      ? "rounded-full"
      : rounded === "lg"
        ? "rounded-lg"
        : "rounded-md";
  const dim = dimmed ? "opacity-50" : "";
  // Under the redesign a person is always a circle, whatever the list asked
  // for, and the monogram sits on the same neutral disc everywhere: the
  // caller still sets its size, not its colour. A look that draws its own
  // monogram (Modo 2005's) keeps it, since that rule is plain CSS.
  const circle = "redesign:rounded-full";

  if (resolved && resolved !== failedUrl) {
    // The small copy first; if that address fails, the original gets its turn
    // before the monogram does.
    const sized = avatarAtDrawnSize(resolved, drawnPx ?? drawnAvatarPx(className));
    const src = sized === failedUrl ? resolved : sized;
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailedUrl(src)}
        className={cn("shrink-0 object-cover", shape, className, dim, circle)}
      />
    );
  }

  if (tint !== undefined) {
    return (
      <span
        aria-hidden="true"
        style={{ "--avatar-hue": String(heroHue(tint)) } as CSSProperties}
        className={cn(
          "avatar-tint flex shrink-0 items-center justify-center font-display font-semibold tracking-[-0.02em]",
          shape,
          className,
          dim,
          circle,
        )}
      >
        {cardInitials(name)}
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center font-display font-bold",
        shape,
        className,
        fallbackClassName,
        dim,
        circle,
        !ownPalette &&
          "redesign:bg-surface-3 redesign:font-semibold redesign:tracking-[-0.02em] redesign:text-text redesign:shadow-[inset_0_0_0_1px_var(--avatar-edge)]",
        // A dimmed (offline, muted) person keeps the disc and dims the letter,
        // so the disc still reads on a white pane.
        !ownPalette && dimmed && "redesign:opacity-100 redesign:text-text-tertiary",
      )}
    >
      {(name.trim().slice(0, 1) || "?").toUpperCase()}
    </span>
  );
}

/**
 * Two letters for a tinted monogram: the first and the last word, the way a
 * contact list does it ("Dev User bob" is DB, not DU like every other dev
 * account), or the first two letters of a single word ("rafa" is RA).
 * `Array.from` so an emoji counts as one character.
 */
export function cardInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return "?";
  }
  const first = Array.from(words[0] ?? "");
  if (words.length === 1) {
    return first.slice(0, 2).join("").toUpperCase();
  }
  const last = Array.from(words[words.length - 1] ?? "");
  return `${first[0] ?? ""}${last[0] ?? ""}`.toUpperCase();
}
