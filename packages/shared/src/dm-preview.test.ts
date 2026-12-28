import { describe, expect, it } from "vitest";
import {
  buildMessagePreview,
  stripMarkdownForPreview,
  truncatePreview,
} from "./dm-preview.js";

describe("stripMarkdownForPreview", () => {
  it("shows a custom emoji token as the :name: that was typed", () => {
    expect(
      stripMarkdownForPreview("gg <:pog:3f2a1c9e-0b1d-4c5e-8f6a-7b8c9d0e1f2a> wp"),
    ).toBe("gg :pog: wp");
  });

  it("strips bold, italic, strikethrough and inline code", () => {
    expect(stripMarkdownForPreview("**bora** hoje à *noite*?")).toBe(
      "bora hoje à noite?",
    );
    expect(stripMarkdownForPreview("~~cancelado~~ confirmado")).toBe(
      "cancelado confirmado",
    );
    expect(stripMarkdownForPreview("roda `npm install` primeiro")).toBe(
      "roda npm install primeiro",
    );
  });

  it("strips underscore markers but keeps underscores inside words and URLs", () => {
    expect(stripMarkdownForPreview("isso é _importante_ e __muito__")).toBe(
      "isso é importante e muito",
    );
    expect(
      stripMarkdownForPreview(
        "https://jogo.example.com/p?utm_source=rss&utm_medium=feed e meu_arquivo_novo.txt",
      ),
    ).toBe("https://jogo.example.com/p?utm_source=rss&utm_medium=feed e meu_arquivo_novo.txt");
  });

  it("keeps a link's label and drops the URL", () => {
    expect(
      stripMarkdownForPreview("olha [esse mapa](https://example.com/x)"),
    ).toBe("olha esse mapa");
  });

  it("strips a blockquote marker", () => {
    expect(stripMarkdownForPreview("> cita isso\nresposta")).toBe(
      "cita isso resposta",
    );
  });

  it("collapses newlines and runs of whitespace to one space", () => {
    expect(stripMarkdownForPreview("linha 1\n\nlinha   2\t\tfim")).toBe(
      "linha 1 linha 2 fim",
    );
  });

  it("never touches an @mention — already plain text in this codebase", () => {
    expect(stripMarkdownForPreview("oi @rafa tudo bem?")).toBe(
      "oi @rafa tudo bem?",
    );
  });

  it("trims leading and trailing whitespace", () => {
    expect(stripMarkdownForPreview("   oi   ")).toBe("oi");
  });

  it("drops heading, list, task box and rule markers at a line start", () => {
    expect(stripMarkdownForPreview("# Titulo\n## Sub ##\ntexto")).toBe("Titulo Sub texto");
    expect(stripMarkdownForPreview("- um\n* dois\n+ tres\n1. quatro\n2) cinco")).toBe(
      "um dois tres quatro cinco",
    );
    expect(stripMarkdownForPreview("- [ ] fazer\n- [x] feito")).toBe("fazer feito");
    expect(stripMarkdownForPreview("antes\n---\ndepois\n***")).toBe("antes depois");
    // Not markers: no space after the symbol, or not at a line start.
    expect(stripMarkdownForPreview("#hashtag e a - b e 3.5 ok")).toBe("#hashtag e a - b e 3.5 ok");
  });

  it("strips nested and quoted blockquote markers", () => {
    expect(stripMarkdownForPreview("> > fundo\n> raso\nfora")).toBe("fundo raso fora");
  });

  it("keeps the content of a fenced block and drops the fences", () => {
    expect(stripMarkdownForPreview("```ts\nconst a = 1;\nconst b = *2*;\n```\ndepois")).toBe(
      "const a = 1; const b = *2*; depois",
    );
    expect(stripMarkdownForPreview("~~~\nx\n~~~")).toBe("x");
    expect(stripMarkdownForPreview("```\n```\ndepois")).toBe("depois");
    // An unterminated fence runs to the end.
    expect(stripMarkdownForPreview("```\nsem fim")).toBe("sem fim");
  });

  it("treats code as literal, so markers inside it survive", () => {
    expect(stripMarkdownForPreview("usa `a*b*c` e ``x ` y`` ok")).toBe("usa a*b*c e x ` y ok");
    expect(stripMarkdownForPreview("`**nao negrito**`")).toBe("**nao negrito**");
  });

  it("drops a link's whole URL, whatever it holds", () => {
    expect(stripMarkdownForPreview("[x](javascript:alert(1)) fim")).toBe("x fim");
    expect(stripMarkdownForPreview("[w](https://pt.wikipedia.org/wiki/Foo_(bar)) ok")).toBe("w ok");
    expect(stripMarkdownForPreview('[a](https://e.com "titulo") e [b]( https://e.com )')).toBe("a e b");
    expect(stripMarkdownForPreview("![foto](https://e.com/a.png) oi")).toBe("foto oi");
    expect(stripMarkdownForPreview("[**forte**](https://e.com)")).toBe("forte");
  });

  it("unwraps nested emphasis and leaves HTML as plain text", () => {
    expect(stripMarkdownForPreview("**a *b* c** e ***d*** e ~~**e**~~")).toBe("a b c e d e e");
    expect(stripMarkdownForPreview("<b>oi</b> <script>x</script>")).toBe(
      "<b>oi</b> <script>x</script>",
    );
  });

  it("a card-shaped body reads as words", () => {
    expect(
      stripMarkdownForPreview(
        "# Titulo\n- item um\n- item dois\n```js\nlet x = 1;\n```\nveja `inline` e\n> citacao",
      ),
    ).toBe("Titulo item um item dois let x = 1; veja inline e citacao");
  });
});

describe("truncatePreview", () => {
  it("passes short text through unchanged", () => {
    expect(truncatePreview("bora hoje?")).toBe("bora hoje?");
  });

  it("caps at 140 chars with a trailing ellipsis", () => {
    const long = "a".repeat(200);
    const truncated = truncatePreview(long);
    expect(truncated.length).toBe(140);
    expect(truncated.endsWith("…")).toBe(true);
    expect(truncated.slice(0, 139)).toBe("a".repeat(139));
  });

  it("does not add an ellipsis to text exactly at the cap", () => {
    const exact = "a".repeat(140);
    expect(truncatePreview(exact)).toBe(exact);
  });
});

describe("buildMessagePreview", () => {
  it("returns the stripped, truncated body for ordinary text", () => {
    const result = buildMessagePreview({
      body: "**bora** hoje?",
      hasAttachments: false,
    });
    expect(result).toEqual({
      preview: "bora hoje?",
      isAttachment: false,
      isGif: false,
      isVoice: false,
      voiceDurationMs: null,
    });
  });

  it("an attachment-only message (empty body) yields empty preview + isAttachment", () => {
    const result = buildMessagePreview({
      body: "",
      hasAttachments: true,
    });
    expect(result).toEqual({
      preview: "",
      isAttachment: true,
      isGif: false,
      isVoice: false,
      voiceDurationMs: null,
    });
  });

  it("a body that is only markdown noise (e.g. an empty bold pair) still counts as attachment-only", () => {
    const result = buildMessagePreview({
      body: "   ",
      hasAttachments: true,
    });
    expect(result.isAttachment).toBe(true);
    expect(result.preview).toBe("");
  });

  it("flags a GIF attachment separately from a generic file", () => {
    const gif = buildMessagePreview({
      body: "",
      hasAttachments: true,
      isGifAttachment: true,
    });
    expect(gif).toEqual({ preview: "", isAttachment: true, isGif: true, isVoice: false, voiceDurationMs: null });

    const file = buildMessagePreview({
      body: "",
      hasAttachments: true,
      isGifAttachment: false,
    });
    expect(file).toEqual({ preview: "", isAttachment: true, isGif: false, isVoice: false, voiceDurationMs: null });
  });

  it("a caption alongside an attachment is real text, not the attachment label", () => {
    const result = buildMessagePreview({
      body: "olha essa foto",
      hasAttachments: true,
    });
    expect(result).toEqual({
      preview: "olha essa foto",
      isAttachment: false,
      isGif: false,
      isVoice: false,
      voiceDurationMs: null,
    });
  });

  it("marks a voice note and carries its duration", () => {
    expect(
      buildMessagePreview({ body: "", hasAttachments: true, voiceDurationMs: 12_400 }),
    ).toEqual({
      preview: "",
      isAttachment: true,
      isGif: false,
      isVoice: true,
      voiceDurationMs: 12_400,
    });
  });

  it("a duration on a message with text is not a voice note", () => {
    const result = buildMessagePreview({
      body: "oi",
      hasAttachments: true,
      voiceDurationMs: 12_400,
    });
    expect(result.isVoice).toBe(false);
    expect(result.voiceDurationMs).toBeNull();
  });

  it("truncates to 140 chars end to end", () => {
    const result = buildMessagePreview({
      body: "a".repeat(200),
      hasAttachments: false,
    });
    expect(result.preview.length).toBe(140);
  });
});
