import type { JamSiteInboxResponse } from "@pqp/shared";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { readJamSiteToken } from "@/lib/jam-signed-in";
import { fetchJamInbox, JamApiError } from "./api";
import {
  answerKey,
  badgeCount,
  EMPTY_INBOX,
  pickLine,
  readDismissed,
  readSeen,
  writeDismissed,
  writeSeen,
  type InboxLine,
} from "./inbox";
import { useSignedIn } from "./session";

/**
 * The site's inbox as a context (`jam_site_inbox`): one read, shared by the header's badge, the line on
 * the home, "Tuas músicas" and a song the person started, so they never disagree and the API is asked
 * once. It asks on arrival, when the tab comes back into view, and every minute and a half while it is
 * visible (a part sent while the page sits open shows without a reload), never more than once every 15
 * seconds, and only for a visitor the app says is signed in AND that left a token.
 *
 * `status`:
 *  - `off`: nothing to show and nothing asked (the flag is off, nobody is signed in, no token, or the
 *    token ended: a 401 is "nothing", not an error, and the page is the site it always was);
 *  - `loading`: the first answer is on its way;
 *  - `ready`: `data` is the answer (a failed refresh keeps the last one);
 *  - `error`: the first read failed.
 */

export type InboxStatus = "off" | "loading" | "ready" | "error";

export interface InboxValue {
  /** `jam_site_inbox` is on for this site (the config said so), whether or not anybody is signed in. */
  enabled: boolean;
  status: InboxStatus;
  data: JamSiteInboxResponse;
  /** The badge number: waiting parts plus answers not seen. */
  badge: number;
  /** The line for the top of the home, or null. */
  line: InboxLine | null;
  /** Mark every answer as seen (opening "Tuas músicas"). */
  markAnswersSeen: () => void;
  /** Close the line. An answer is seen as well; parts waiting stay counted. */
  dismissLine: (line: InboxLine) => void;
  retry: () => void;
}

const OFF: InboxValue = {
  enabled: false,
  status: "off",
  data: EMPTY_INBOX,
  badge: 0,
  line: null,
  markAnswersSeen: () => undefined,
  dismissLine: () => undefined,
  retry: () => undefined,
};

const Context = createContext<InboxValue>(OFF);

export const useInbox = (): InboxValue => useContext(Context);

const REFRESH_MS = 90_000;
const MIN_GAP_MS = 15_000;

export function InboxProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const signedIn = useSignedIn();
  const [data, setData] = useState<JamSiteInboxResponse | null>(null);
  const [status, setStatus] = useState<InboxStatus>("off");
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => readSeen());
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => readDismissed());
  const [attempt, setAttempt] = useState(0);
  const lastRead = useRef(0);
  const active = enabled && signedIn !== null;

  useEffect(() => {
    if (!active) {
      setStatus("off");
      setData(null);
      return;
    }
    let controller: AbortController | null = null;
    let gone = false;
    const read = (force: boolean) => {
      const token = readJamSiteToken();
      if (!token) {
        setStatus("off");
        setData(null);
        return;
      }
      const now = Date.now();
      if (!force && now - lastRead.current < MIN_GAP_MS) {
        return;
      }
      lastRead.current = now;
      controller?.abort();
      const mine = new AbortController();
      controller = mine;
      setStatus((before) => (before === "ready" ? before : "loading"));
      fetchJamInbox(token, mine.signal).then(
        (answer) => {
          if (gone || mine.signal.aborted) return;
          setData(answer);
          setStatus("ready");
        },
        (error: unknown) => {
          if (gone || mine.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
          if (error instanceof JamApiError && (error.status === 401 || error.status === 403 || error.status === 404)) {
            // The token ended, the account went, or the flag went off: the site is as it was.
            setStatus("off");
            setData(null);
            return;
          }
          setStatus((before) => (before === "ready" ? before : "error"));
        },
      );
    };
    read(true);
    const visible = () => {
      if (document.visibilityState !== "hidden") read(false);
    };
    const timer = window.setInterval(visible, REFRESH_MS);
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      gone = true;
      controller?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [active, attempt]);

  const current = data ?? EMPTY_INBOX;
  const markAnswersSeen = useCallback(() => {
    setSeen((before) => {
      const next = new Set(before);
      for (const answer of current.answers) next.add(answerKey(answer));
      if (next.size === before.size) return before;
      writeSeen(next);
      return next;
    });
  }, [current]);
  const dismissLine = useCallback((line: InboxLine) => {
    setDismissed((before) => {
      const next = new Set(before);
      next.add(line.key);
      writeDismissed(next);
      return next;
    });
    if (line.kind === "answer") {
      setSeen((before) => {
        const next = new Set(before);
        next.add(answerKey(line.answer));
        writeSeen(next);
        return next;
      });
    }
  }, []);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const value = useMemo<InboxValue>(() => {
    if (status === "off") return enabled ? { ...OFF, enabled } : OFF;
    return {
      enabled,
      status,
      data: current,
      badge: status === "ready" ? badgeCount(current, seen) : 0,
      line: status === "ready" ? pickLine(current, seen, dismissed) : null,
      markAnswersSeen,
      dismissLine,
      retry,
    };
  }, [enabled, status, current, seen, dismissed, markAnswersSeen, dismissLine, retry]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}
