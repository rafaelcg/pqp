/**
 * The new pqp mark, "balloon cut": a p whose stem is the tail of a speech
 * balloon. Only the signed-in new look draws it so far. The favicon, the PWA,
 * the public pages and the native apps still carry the old one.
 *
 * One colour, `currentColor`. The masters are not in the repo.
 */
export const PQP_MARK_PATH =
  "M0 0H54A50 50 0 0 1 54 100C44 100 34 104 0 158ZM28 50A25 24 0 1 0 78 50A25 24 0 1 0 28 50Z";
export const PQP_MARK_SIZE = { width: 104, height: 158 };

export const PQP_WORDMARK_PATH =
  "M0 0H54A50 50 0 0 1 54 100C44 100 34 104 0 158ZM28 50A25 24 0 1 0 78 50A25 24 0 1 0 28 50ZM216 0H162A50 50 0 0 0 162 100C172 100 182 104 216 158ZM188 50A25 24 0 1 1 138 50A25 24 0 1 1 188 50ZM232 0H286A50 50 0 0 1 286 100C276 100 266 104 232 158ZM260 50A25 24 0 1 0 310 50A25 24 0 1 0 260 50Z";
export const PQP_WORDMARK_SIZE = { width: 336, height: 158 };

/** The three letters. Size it by height; the tails hang under the baseline. */
export function PqpWordmark({ className }: { className?: string }) {
  return (
    <svg
      viewBox={`0 0 ${PQP_WORDMARK_SIZE.width} ${PQP_WORDMARK_SIZE.height}`}
      role="img"
      aria-label="pqp"
      data-pqp-wordmark=""
      className={className}
    >
      <path fill="currentColor" fillRule="evenodd" d={PQP_WORDMARK_PATH} />
    </svg>
  );
}
