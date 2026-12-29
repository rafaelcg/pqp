import type { DmSummary } from "@pqp/shared";
import { createConversation } from "@/lib/api";

/**
 * "Message" on a person, for every door that has one.
 *
 * The server keeps one 1:1 per pair, and the app usually already lists it.
 * Asking for it first made every click wait a whole round trip before the
 * conversation even started to open, so a listed one opens at once.
 *
 * The request still goes out behind it. The list can be behind the server (the
 * conversation was closed on another device, and closing is not announced), and
 * that request is what brings a closed one back.
 */
export interface HeldConversations {
  /** This account's conversations, or an empty list while they are not known. */
  list: () => readonly DmSummary[];
  /** The server's answer for a conversation that was opened from the list. */
  confirmed: (conversation: DmSummary) => void;
}

let held: HeldConversations | null = null;

/** The app lends its list for as long as it is mounted. */
export function lendHeldConversations(source: HeldConversations): () => void {
  held = source;
  return () => {
    if (held === source) {
      held = null;
    }
  };
}

export function findPersonConversation(
  list: readonly DmSummary[],
  userId: string,
): DmSummary | null {
  return (
    list.find(
      (one) =>
        one.kind === "dm" &&
        one.participants.length === 1 &&
        one.participants[0]!.id === userId,
    ) ?? null
  );
}

/** Same answer as `createConversation`, without the wait when it is listed. */
export async function openPersonConversation(
  userId: string,
): Promise<{ conversation: DmSummary }> {
  const source = held;
  const known = source && findPersonConversation(source.list(), userId);
  if (!source || !known) {
    return createConversation([userId]);
  }
  void createConversation([userId]).then(
    ({ conversation }) => {
      // Not if the app that asked is gone.
      if (held === source) {
        source.confirmed(conversation);
      }
    },
    // A refusal (privacy, a block) is about writing. The conversation is in
    // their list either way, and the composer says so when they send.
    () => undefined,
  );
  return { conversation: known };
}
