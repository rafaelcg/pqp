import { Fragment } from "react";
import { useTranslation } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const CC_BY = "https://creativecommons.org/licenses/by/4.0/";

const PICTURES = {
  market: {
    title: "The market",
    href: "https://www.peppercarrot.com/en/artworks/artworks.html",
    by: "David Revoy",
  },
  film: {
    title: "Sprite Fright",
    href: "https://studio.blender.org/projects/sprite-fright/",
    by: "Blender Studio",
  },
} as const;

const LINK =
  "underline decoration-current/40 underline-offset-2 transition-colors duration-[var(--duration-fast)] hover:decoration-current";

/**
 * Who made the art inside the screenshots. CC BY 4.0 asks for the author, a
 * link to the licence and a note of changes; the photo is CC0 and is named out
 * of courtesy. The full list, with sources, is `docs/SITE_PICTURES.md`.
 */
export function PictureCredits({
  of,
  photo = false,
  className,
}: {
  of: readonly (keyof typeof PICTURES)[];
  photo?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <p className={cn("text-pretty text-xs leading-relaxed", className)} data-picture-credits="">
      {t("home.credits.lead")}{" "}
      {of.map((id, index) => (
        <Fragment key={id}>
          {index > 0 && "; "}
          <a href={PICTURES[id].href} className={LINK} target="_blank" rel="noreferrer">
            {PICTURES[id].title}
          </a>
          , {PICTURES[id].by} (
          <a href={CC_BY} className={LINK} target="_blank" rel="noreferrer license">
            CC BY 4.0
          </a>
          , {t("home.credits.cropped")})
        </Fragment>
      ))}
      {photo && (
        <>
          ;{" "}
          <a href="https://unsplash.com/photos/vpxeE7s-my4" className={LINK} target="_blank" rel="noreferrer">
            {t("home.credits.photo")}
          </a>{" "}
          (CC0)
        </>
      )}
      .
    </p>
  );
}
