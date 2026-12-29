/**
 * Sorters and date formatters that are built once and kept.
 *
 * `a.localeCompare(b, undefined, { ... })` and `date.toLocaleTimeString(tag,
 * { ... })` build a new `Intl` object on every call, and building it costs far
 * more than using it: sorting a member list spent about 24 of every 25 ms on
 * that. The answers are the same; only the building is shared.
 */

const nameCollator = new Intl.Collator(undefined, { sensitivity: "base" });

/** People and names in the reader's alphabet, ignoring case and accents. */
export function compareNames(a: string, b: string): number {
  return nameCollator.compare(a, b);
}

const formats = new Map<string, Intl.DateTimeFormat>();

/**
 * `kind` names the options, so the same `kind` must always come with the same
 * ones. The computer's current offset is part of the key: a kept formatter
 * holds on to the time zone it was built in, and a laptop can travel.
 */
export function formatDate(
  date: Date,
  tag: string,
  kind: string,
  options: Intl.DateTimeFormatOptions,
): string {
  if (Number.isNaN(date.getTime())) {
    // What `toLocaleString` answers; `format` would throw.
    return "Invalid Date";
  }
  const key = `${kind}|${tag}|${new Date().getTimezoneOffset()}`;
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(tag, options);
    formats.set(key, format);
  }
  return format.format(date);
}
