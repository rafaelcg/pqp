import { useEffect } from "react";

/**
 * LARGE TEXT ON A NARROW SCREEN. A phone with its text at 150% or 200% has
 * the width of about ten letters beside a header's buttons, so a channel's
 * name was cut to one letter with no way to read it. `data-narrow-text` on
 * `<html>` says so, and `index.css` ("LARGE TEXT ON A PHONE") gives the name
 * a line of its own there. At the default text size it is never set.
 *
 * Measured, not a media query: a `rem` in a media query follows the browser's
 * setting and ignores a font size set on the page.
 */
export const NARROW_TEXT_MAX_REM = 16.5;
const DEFAULT_ROOT_PX = 16;

export function isNarrowText(widthPx: number, rootPx: number): boolean {
  return rootPx > DEFAULT_ROOT_PX && widthPx / rootPx < NARROW_TEXT_MAX_REM;
}

export function useNarrowText(): void {
  useEffect(() => {
    const root = document.documentElement;
    const read = () =>
      root.toggleAttribute(
        "data-narrow-text",
        isNarrowText(window.innerWidth, parseFloat(getComputedStyle(root).fontSize)),
      );
    read();
    window.addEventListener("resize", read);
    // One rem tall, so it changes size when the text setting does.
    const probe = document.createElement("div");
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;width:1px;height:1rem";
    document.body.append(probe);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    observer?.observe(probe);
    return () => {
      window.removeEventListener("resize", read);
      observer?.disconnect();
      probe.remove();
      root.removeAttribute("data-narrow-text");
    };
  }, []);
}
