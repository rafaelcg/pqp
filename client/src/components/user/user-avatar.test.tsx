import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/utils")>()),
  getApiBaseUrl: () => "https://api.example.test",
}));

const { UserAvatar, cardInitials } = await import("./user-avatar");

/**
 * The component every person's picture now goes through. What matters is what
 * it does with a URL it was handed, since that URL is a string one account
 * holder chose and everybody else's browser is about to fetch.
 */
describe("UserAvatar", () => {
  it("draws the monogram when there is no picture", () => {
    const html = renderToStaticMarkup(<UserAvatar name="Rafael" />);
    expect(html).toContain(">R<");
    expect(html).not.toContain("<img");
  });

  it("falls back to a question mark rather than an empty box", () => {
    expect(renderToStaticMarkup(<UserAvatar name="   " />)).toContain(">?<");
  });

  it("renders an https avatar as an image", () => {
    const html = renderToStaticMarkup(
      <UserAvatar name="Rafael" avatarUrl="https://cdn.example.com/a.png" />,
    );
    expect(html).toContain('src="https://cdn.example.com/a.png"');
    expect(html).not.toContain(">R<");
  });

  it("asks for a small copy when the caller says how big it is drawn", () => {
    const url = "https://img.clerk.com/abc";
    const variable = "h-[var(--message-avatar)] w-[var(--message-avatar)]";
    const of = (drawnPx?: number) =>
      renderToStaticMarkup(
        <UserAvatar name="Rafael" avatarUrl={url} className={variable} drawnPx={drawnPx} />,
      );
    expect(of()).toContain(`src="${url}"`);
    expect(of(40)).toContain(`src="${url}?width=128&amp;height=128&amp;fit=crop"`);
  });

  it("points this server's own avatar path at the API origin", () => {
    const html = renderToStaticMarkup(
      <UserAvatar name="Rafael" avatarUrl="/api/avatars/abc?v=1234abcd" />,
    );
    expect(html).toContain("https://api.example.test/api/avatars/abc?v=1234abcd");
  });

  it("draws the monogram for a scheme it will not load", () => {
    for (const url of ["javascript:alert(1)", "http://cdn.example.com/a.png"]) {
      const html = renderToStaticMarkup(
        <UserAvatar name="Rafael" avatarUrl={url} />,
      );
      expect(html).not.toContain("<img");
      expect(html).toContain(">R<");
    }
  });

  it("sends no referrer with the request", () => {
    // A typed avatar URL is a credible tracking pixel aimed at everybody who
    // can see this person; it should at least not learn which page they are on.
    const html = renderToStaticMarkup(
      <UserAvatar name="Rafael" avatarUrl="https://cdn.example.com/a.png" />,
    );
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain('loading="lazy"');
  });

  it("keeps the caller's shape and fallback colour", () => {
    const html = renderToStaticMarkup(
      <UserAvatar
        name="Rafael"
        className="h-6 w-6"
        fallbackClassName="bg-ink-4 text-[10px] text-paper"
        rounded="full"
      />,
    );
    expect(html).toContain("rounded-full");
    expect(html).toContain("h-6 w-6");
    expect(html).toContain("bg-ink-4");
  });

  it("keeps the caller's shape and monogram colour with the toggle off, a neutral circle under the redesign", () => {
    const html = renderToStaticMarkup(
      <UserAvatar name="Lia" className="h-8 w-8" fallbackClassName="bg-signal text-xs text-ink" />,
    );
    const classes = (html.match(/class="([^"]*)"/)?.[1] ?? "").split(" ");
    const off = classes.filter((c) => !c.startsWith("redesign:"));
    expect(off).toEqual(expect.arrayContaining(["rounded-md", "bg-signal", "text-ink", "font-bold"]));
    expect(classes).toEqual(
      expect.arrayContaining([
        "redesign:rounded-full",
        "redesign:bg-surface-3",
        "redesign:text-text",
        "redesign:font-semibold",
      ]),
    );
  });

  it("draws a picture as a circle under the redesign too", () => {
    const html = renderToStaticMarkup(
      <UserAvatar name="Lia" avatarUrl="https://example.test/lia.png" rounded="lg" />,
    );
    expect(html).toContain("<img");
    expect(html).toContain("rounded-lg");
    expect(html).toContain("redesign:rounded-full");
  });

  it("keeps the caller's palette for an avatar drawn inside a story", () => {
    const html = renderToStaticMarkup(
      <UserAvatar name="Bia" ownPalette fallbackClassName="bg-accent text-on-accent" />,
    );
    expect(html).toContain("bg-accent text-on-accent");
    expect(html).not.toContain("redesign:bg-surface-3");
    // Still a circle under the redesign.
    expect(html).toContain("redesign:rounded-full");
  });
});

describe("a tinted monogram (the room's cards)", () => {
  it("takes the first and the last word, or two letters of one word", () => {
    expect(cardInitials("Dev User bob")).toBe("DB");
    expect(cardInitials("Dev User")).toBe("DU");
    expect(cardInitials("rafa")).toBe("RA");
    expect(cardInitials("  ")).toBe("?");
  });

  it("gives two people two hues, and the same person the same one", () => {
    const hue = (seed: string) =>
      /--avatar-hue:(\d+)/.exec(
        renderToStaticMarkup(<UserAvatar name="Dev User" tint={seed} />),
      )?.[1];
    expect(hue("user-a")).toBe(hue("user-a"));
    expect(hue("user-a")).not.toBe(hue("user-b"));
  });
});
