import type { JamSiteAnswer, JamSiteInboxResponse, JamSiteWaiting } from "@pqp/shared";

/**
 * What the site tells a signed-in person about their Jam, from the one read it makes
 * (`GET /api/jam-site/inbox`, `jam_site_inbox`, `docs/JAM_SITE.md` "Your Jam on the site").
 *
 * Pure: the answer in, a badge count and one line out, so every rule is a test and the
 * components only draw. What waits for the person's answer (parts on the songs they
 * started) counts for as long as it waits: that is state, and answering it in the app empties
 * it. The starter's answers to the parts they sent (`accepted`, `refused`) are news: they count
 * until the person has seen them, and "seen" is this browser's own memory (opening "Tuas
 * músicas", or closing the line), because the site's token reads and never writes.
 */

export const EMPTY_INBOX: JamSiteInboxResponse = { waiting: [], songs: [], sent: [], answers: [] };

/** One answer's identity: the notice's id and when it last changed, so a part answered again is news again. */
export function answerKey(answer: Pick<JamSiteAnswer, "id" | "at">): string {
  return `a:${answer.id}:${answer.at}`;
}

export function waitingKey(group: Pick<JamSiteWaiting, "songId" | "count" | "at">): string {
  return `w:${group.songId}:${group.count}:${group.at}`;
}

export function totalWaiting(data: JamSiteInboxResponse): number {
  return data.waiting.reduce((sum, group) => sum + group.count, 0);
}

export function unseenAnswers(data: JamSiteInboxResponse, seen: ReadonlySet<string>): JamSiteAnswer[] {
  return data.answers.filter((answer) => !seen.has(answerKey(answer)));
}

/**
 * The number on the header badge: parts waiting, plus answers not seen yet. Zero draws nothing. An answer about a song
 * that went off the air is a line, not news: it says so once and counts for nothing, so the badge never promises
 * something there is nowhere to open.
 */
export function badgeCount(data: JamSiteInboxResponse, seen: ReadonlySet<string>): number {
  return totalWaiting(data) + unseenAnswers(data, seen).filter((answer) => answer.live).length;
}

export type InboxLine =
  | { kind: "waiting"; key: string; group: JamSiteWaiting; total: number; songs: number }
  | { kind: "answer"; key: string; answer: JamSiteAnswer };

/**
 * The one line at the top of the home. Parts waiting first, because a person is blocked on
 * them and an answer is only good news; then the newest unseen answer. A line the person
 * closed stays closed until something newer arrives (the key carries the count and the time).
 */
export function pickLine(
  data: JamSiteInboxResponse,
  seen: ReadonlySet<string>,
  dismissed: ReadonlySet<string>,
): InboxLine | null {
  const total = totalWaiting(data);
  if (total > 0) {
    const newest = [...data.waiting].sort((a, b) => b.at.localeCompare(a.at))[0]!;
    // With parts on several songs the line says how many and opens the list; the key covers them all.
    const key = data.waiting.length > 1 ? `w:all:${total}:${newest.at}` : waitingKey(newest);
    if (!dismissed.has(key)) {
      return { kind: "waiting", key, group: newest, total, songs: data.waiting.length };
    }
  }
  const fresh = unseenAnswers(data, seen)
    .filter((answer) => !dismissed.has(answerKey(answer)))
    .sort((a, b) => b.at.localeCompare(a.at))[0];
  return fresh ? { kind: "answer", key: answerKey(fresh), answer: fresh } : null;
}

// ------------------------------------------------------------- memory

const SEEN_KEY = "pqp:jam-site-seen";
const DISMISSED_KEY = "pqp:jam-site-dismissed";
const KEEP = 100;

function store(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readKeys(key: string, storage: Pick<Storage, "getItem"> | null = store()): Set<string> {
  if (!storage) {
    return new Set();
  }
  try {
    const parsed: unknown = JSON.parse(storage.getItem(key) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((one): one is string => typeof one === "string") : []);
  } catch {
    // User-writable storage: anything unreadable is "nothing seen".
    return new Set();
  }
}

export function writeKeys(
  key: string,
  keys: ReadonlySet<string>,
  storage: Pick<Storage, "setItem"> | null = store(),
): void {
  if (!storage) {
    return;
  }
  try {
    // The newest are last: an old answer ages out of the memory, which is also when it ages out of the server.
    storage.setItem(key, JSON.stringify([...keys].slice(-KEEP)));
  } catch {
    // Storage denied: the line comes back on the next visit, which is the cost.
  }
}

export const readSeen = (): Set<string> => readKeys(SEEN_KEY);
export const writeSeen = (keys: ReadonlySet<string>): void => writeKeys(SEEN_KEY, keys);
export const readDismissed = (): Set<string> => readKeys(DISMISSED_KEY);
export const writeDismissed = (keys: ReadonlySet<string>): void => writeKeys(DISMISSED_KEY, keys);
