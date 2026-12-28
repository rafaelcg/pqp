/**
 * Turning a stored message into the 140-char preview line a conversation's
 * list row and arrival toast are allowed to carry.
 *
 * ONE FUNCTION, THREE CALLERS. `dms.ts`'s `listConversations` (the DM list's
 * `lastMessage`) and `ws/chat.ts`'s `notifyChannelActivity` (the
 * `channel-activity` frame behind the arrival toast) both redact through
 * here, so "what counts as an attachment-only message" and "how markdown is
 * stripped" cannot drift between the two surfaces that show the same fact.
 *
 * The third is the client's `previewFromMessage`: a message that reaches the
 * reader as a full `message-broadcast` (their own send, or one in the
 * conversation they have open) gets no `channel-activity` frame, so the list
 * row redacts it locally. That is why this lives in shared rather than on the
 * server: a row updated live has to read exactly like the row after a reload.
 *
 * Mentions need no resolution here: `docs/plans/DM_NOTIFICATIONS_POLISH.md`
 * assumed the Discord `<@id>` shape, but this codebase stores a mention as the
 * literal `@username` the author typed (see `extractMentionUsernames`'s
 * pattern in `packages/shared/src/api.ts`) — already the readable form a
 * preview wants, nothing to substitute.
 *
 * Own-message ("você: ") and group-author prefixes are NOT added here. They
 * are the reader's own relationship to the message, not a fact about it, and
 * both wire consumers already carry `authorId`/`authorName` for their client
 * to prefix with.
 */

/** Server-redacted and client-rendered, never sent past this. */
export const PREVIEW_MAX_CHARS = 140;

export interface MessagePreview {
  /** Empty when the message is attachment/GIF-only — see `isAttachment`. */
  preview: string;
  /** True when the message carries no text of its own, only attachment(s). */
  isAttachment: boolean;
  /** True when the (sole) attachment is a GIF, refining `isAttachment`. */
  isGif: boolean;
  /**
   * True when the message is a voice note, refining `isAttachment`. The
   * client draws "Mensagem de voz · 0:12" from it and `voiceDurationMs`.
   */
  isVoice: boolean;
  /** The note's length, set exactly when `isVoice`; null otherwise. */
  voiceDurationMs: number | null;
}

// Code is literal: its content is set aside before any other pass so a `*`
// inside `a*b*c` is not read as emphasis, then put back at the end. The
// markers are private-use characters, which a body never carries (stripped on
// the way in).
const CODE_OPEN = "\uE000";
const CODE_CLOSE = "\uE001";
const CODE_TOKEN = /\uE000(\d+)\uE001/g;
const PRIVATE_USE = /[\uE000\uE001]/g;

// Block syntax, per line, before whitespace is collapsed (they all anchor on a
// line start). Order matters: a rule `***` before a `* ` bullet.
const BLOCK_PASSES: ReadonlyArray<readonly [RegExp, string]> = [
  // Horizontal rule.
  [/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm, ""],
  // ATX heading `## Title ##`, up to three spaces of indent.
  [/^[ \t]{0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/gm, "$1"],
  // Blockquote markers, nested (`> > x`).
  [/^[ \t]*(?:>[ \t]?)+/gm, ""],
  // Bullet and numbered list items, with an optional task box.
  [/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, ""],
];

// Applied in order. Link syntax first, so a bolded link's inner `[]` survives
// the bold pass rather than being eaten as literal asterisks.
const INLINE_PASSES: ReadonlyArray<readonly [RegExp, string]> = [
  // A custom emoji token `<:pog:uuid>` reads as the `:pog:` that was typed.
  [/<:([a-z0-9_]{2,32}):[0-9a-f-]{36}>/g, ":$1:"],
  // `![alt](url)` -> `alt`, then `[label](url)` -> `label`. The URL may hold
  // one level of parentheses (`javascript:alert(1)`, a Wikipedia address) and
  // a quoted title, so it is matched as balanced groups, not up to the first `)`.
  [/!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1"],
];

// Emphasis, longest markers first so `**x**` is not left half-stripped by the
// single-character pass running first. Run until nothing changes (bounded), so
// nesting such as `**a *b* c**` unwraps from the inside out.
const EMPHASIS_PASSES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\*\*\*([^*]+)\*\*\*/g, "$1"],
  [/\*\*([^*]+)\*\*/g, "$1"],
  [/\*([^*]+)\*/g, "$1"],
  // Underscores only as markers at word edges: `snake_case` and a link's
  // `?utm_source=x&utm_medium=y` are words, not italics, and stay intact.
  [/(?<![\p{L}\p{N}_])___([^_]+)___(?![\p{L}\p{N}_])/gu, "$1"],
  [/(?<![\p{L}\p{N}_])__([^_]+)__(?![\p{L}\p{N}_])/gu, "$1"],
  [/(?<![\p{L}\p{N}_])_([^_]+)_(?![\p{L}\p{N}_])/gu, "$1"],
  // Strikethrough.
  [/~~([^~]+)~~/g, "$1"],
];

/**
 * Fenced blocks (``` or ~~~, with an info string after the opening fence) are
 * lifted out line by line: their content goes through `stash`, the fence lines
 * vanish. An unterminated fence runs to the end, as a renderer reads it.
 */
function stashFences(text: string, stash: (content: string) => string): string {
  const out: string[] = [];
  let open: { fence: string; lines: string[] } | null = null;
  for (const line of text.split("\n")) {
    if (open === null) {
      const opening = /^[ \t]*(`{3,}|~{3,})/.exec(line);
      if (opening) {
        open = { fence: opening[1]!, lines: [] };
      } else {
        out.push(line);
      }
      continue;
    }
    const closing = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
    if (closing && closing[1]![0] === open.fence[0] && closing[1]!.length >= open.fence.length) {
      out.push(stash(open.lines.join("\n")));
      open = null;
    } else {
      open.lines.push(line);
    }
  }
  if (open) {
    out.push(stash(open.lines.join("\n")));
  }
  return out.join("\n");
}

/**
 * Markdown syntax to plain text, for one line of preview. Never renders
 * anything: the result is text for the caller to draw as text. Never touches
 * `@username` — already plain.
 */
export function stripMarkdownForPreview(body: string): string {
  const code: string[] = [];
  const stash = (content: string): string => {
    code.push(content);
    return `${CODE_OPEN}${code.length - 1}${CODE_CLOSE}`;
  };
  let text = body.replace(PRIVATE_USE, "");
  text = stashFences(text, stash);
  // Inline code: a run of backticks closes on a run of the same length.
  text = text.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_match, _ticks, content: string) =>
    stash(content.trim()),
  );
  for (const [pattern, replacement] of BLOCK_PASSES) {
    text = text.replace(pattern, replacement);
  }
  for (const [pattern, replacement] of INLINE_PASSES) {
    text = text.replace(pattern, replacement);
  }
  for (let round = 0; round < 4; round += 1) {
    const before = text;
    for (const [pattern, replacement] of EMPHASIS_PASSES) {
      text = text.replace(pattern, replacement);
    }
    if (text === before) {
      break;
    }
  }
  text = text.replace(CODE_TOKEN, (_match, index: string) => code[Number(index)] ?? "");
  // Collapse newlines and runs of whitespace: a preview is one line.
  return text.replace(/\s+/g, " ").trim();
}

/** 140 chars with a trailing ellipsis, never a hard cut mid-surrogate-pair. */
export function truncatePreview(text: string): string {
  if (text.length <= PREVIEW_MAX_CHARS) {
    return text;
  }
  return `${text.slice(0, PREVIEW_MAX_CHARS - 1).trimEnd()}…`;
}

export interface MessagePreviewInput {
  body: string;
  hasAttachments: boolean;
  /** Whether the (sole, relevant) attachment is a GIF (`content_type` `image/gif`). */
  isGifAttachment?: boolean;
  /**
   * The (sole) attachment's `voice.durationMs` when it is a voice note.
   * A voice note carries no body, so it only counts on an attachment-only
   * message.
   */
  voiceDurationMs?: number | null;
}

/**
 * The redaction pass. An attachment-only message (stripped body is empty)
 * carries no preview text at all — `isAttachment`/`isGif` are the key-free
 * signal the client translates (`dm.preview.attachment` / `dm.preview.gif`),
 * rather than a label minted server-side with no i18next to draw it from.
 */
export function buildMessagePreview(
  input: MessagePreviewInput,
): MessagePreview {
  const stripped = stripMarkdownForPreview(input.body);
  if (stripped.length === 0 && input.hasAttachments) {
    const voiceDurationMs =
      typeof input.voiceDurationMs === "number" ? input.voiceDurationMs : null;
    return {
      preview: "",
      isAttachment: true,
      isGif: input.isGifAttachment === true && voiceDurationMs === null,
      isVoice: voiceDurationMs !== null,
      voiceDurationMs,
    };
  }
  return {
    preview: truncatePreview(stripped),
    isAttachment: false,
    isGif: false,
    isVoice: false,
    voiceDurationMs: null,
  };
}
