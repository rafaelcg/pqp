import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PQP_MARK_PATH, PQP_WORDMARK_PATH } from "@/components/ui/pqp-mark";
import { HeroMosaic } from "./hero-mosaic";

describe("HeroMosaic", () => {
  it("tiles the pqp.gg wordmark and does not name a colour", () => {
    const html = renderToStaticMarkup(<HeroMosaic hue={125} />);
    expect(html).toContain("data-hero-mosaic");
    expect(html).toContain("pqp.gg");
    expect(html).toContain("aria-hidden");
    expect(html).toContain("var(--hero-tint-near)");
    expect(html).not.toMatch(/oklch|rgba?\(|hsla?\(|#[0-9a-f]{3,8}/i);
    expect(html).not.toContain(PQP_MARK_PATH);
  });

  it("draws the balloon mark instead of the words only when asked", () => {
    const html = renderToStaticMarkup(<HeroMosaic hue={125} mark="balloon" />);
    expect(html).toContain(PQP_MARK_PATH);
    expect(html).toContain(PQP_WORDMARK_PATH);
    expect(html).not.toContain("<text");
    expect(html).not.toMatch(/oklch|rgba?\(|hsla?\(|#[0-9a-f]{3,8}/i);
  });
});
