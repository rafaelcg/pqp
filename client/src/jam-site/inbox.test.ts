import type { JamSiteAnswer, JamSiteInboxResponse, JamSiteWaiting } from "@pqp/shared";
import { describe, expect, it } from "vitest";
import {
  answerKey,
  badgeCount,
  EMPTY_INBOX,
  pickLine,
  readKeys,
  totalWaiting,
  unseenAnswers,
  waitingKey,
  writeKeys,
} from "./inbox";

const SONG_A = "11111111-1111-4111-8111-111111111111";
const SONG_B = "22222222-2222-4222-8222-222222222222";

const waiting = (patch: Partial<JamSiteWaiting> = {}): JamSiteWaiting => ({
  songId: SONG_A,
  title: "Fim de tarde",
  count: 1,
  instruments: ["vocals"],
  from: "Bruna",
  at: "2026-11-29T10:00:00.000Z",
  ...patch,
});

const answer = (patch: Partial<JamSiteAnswer> = {}): JamSiteAnswer => ({
  id: "33333333-3333-4333-8333-333333333333",
  kind: "accepted",
  songId: SONG_A,
  title: "Fim de tarde",
  instruments: ["bass"],
  by: "Rafael",
  at: "2026-11-29T11:00:00.000Z",
  live: true,
  ...patch,
});

const inbox = (patch: Partial<JamSiteInboxResponse> = {}): JamSiteInboxResponse => ({ ...EMPTY_INBOX, ...patch });
const none = new Set<string>();

describe("the badge", () => {
  it("is nothing for an empty inbox", () => {
    expect(badgeCount(EMPTY_INBOX, none)).toBe(0);
  });

  it("counts the parts waiting, across songs, and the answers not seen", () => {
    const data = inbox({
      waiting: [waiting({ count: 2 }), waiting({ songId: SONG_B, count: 1 })],
      answers: [answer(), answer({ id: "44444444-4444-4444-8444-444444444444" })],
    });
    expect(totalWaiting(data)).toBe(3);
    expect(badgeCount(data, none)).toBe(5);
    // Seen answers stop counting; parts waiting never do, they are state.
    expect(badgeCount(data, new Set([answerKey(data.answers[0]!)]))).toBe(4);
    expect(badgeCount(data, new Set(data.answers.map(answerKey)))).toBe(3);
  });

  it("never counts the line about a song that went off the air", () => {
    const gone = inbox({ answers: [answer({ live: false })] });
    expect(badgeCount(gone, none)).toBe(0);
    expect(pickLine(gone, none, none)).toMatchObject({ kind: "answer", answer: { live: false } });
    // Beside a live answer and a waiting part, only those two count.
    const mixed = inbox({
      waiting: [waiting()],
      answers: [answer({ live: false }), answer({ id: "44444444-4444-4444-8444-444444444444" })],
    });
    expect(badgeCount(mixed, none)).toBe(2);
  });

  it("counts an answer again when it changes (a part answered a second time is news again)", () => {
    const first = answer();
    const seen = new Set([answerKey(first)]);
    expect(unseenAnswers(inbox({ answers: [first] }), seen)).toEqual([]);
    expect(unseenAnswers(inbox({ answers: [answer({ at: "2026-11-30T09:00:00.000Z" })] }), seen)).toHaveLength(1);
  });
});

describe("the line at the top of the home", () => {
  it("is nothing when there is nothing", () => {
    expect(pickLine(EMPTY_INBOX, none, none)).toBeNull();
  });

  it("names one part waiting on one song", () => {
    const line = pickLine(inbox({ waiting: [waiting()] }), none, none);
    expect(line).toMatchObject({ kind: "waiting", total: 1, songs: 1, group: { from: "Bruna", title: "Fim de tarde" } });
  });

  it("puts parts waiting ahead of an answer: the person is blocked on one, the other is good news", () => {
    const line = pickLine(inbox({ waiting: [waiting()], answers: [answer()] }), none, none);
    expect(line?.kind).toBe("waiting");
  });

  it("falls to the newest unseen answer once nothing waits", () => {
    const older = answer({ id: "55555555-5555-4555-8555-555555555555", at: "2026-11-28T10:00:00.000Z", kind: "refused" });
    const line = pickLine(inbox({ answers: [older, answer()] }), none, none);
    expect(line).toMatchObject({ kind: "answer", answer: { kind: "accepted" } });
    const seen = new Set([answerKey(answer())]);
    expect(pickLine(inbox({ answers: [older, answer()] }), seen, none)).toMatchObject({ kind: "answer", answer: { kind: "refused" } });
    expect(pickLine(inbox({ answers: [answer()] }), seen, none)).toBeNull();
  });

  it("a closed line stays closed until something newer arrives", () => {
    const one = inbox({ waiting: [waiting()] });
    const line = pickLine(one, none, none)!;
    const closed = new Set([line.key]);
    expect(pickLine(one, none, closed)).toBeNull();
    // Another part on the same song, or a part on another song: a new line.
    expect(pickLine(inbox({ waiting: [waiting({ count: 2, at: "2026-11-29T12:00:00.000Z" })] }), none, closed)).not.toBeNull();
    expect(pickLine(inbox({ waiting: [waiting(), waiting({ songId: SONG_B, at: "2026-11-29T12:30:00.000Z" })] }), none, closed)).toMatchObject({
      kind: "waiting",
      songs: 2,
      total: 2,
    });
  });

  it("with parts on several songs says how many and keeps one key for all of them", () => {
    const data = inbox({
      waiting: [waiting({ count: 2 }), waiting({ songId: SONG_B, at: "2026-11-29T12:00:00.000Z" })],
    });
    const line = pickLine(data, none, none)!;
    expect(line).toMatchObject({ kind: "waiting", total: 3, songs: 2, group: { songId: SONG_B } });
    expect(line.key).toBe("w:all:3:2026-11-29T12:00:00.000Z");
    expect(line.key).not.toBe(waitingKey(waiting()));
  });
});

describe("the memory of what was seen", () => {
  it("round-trips, ignores what is not ours, and tolerates storage that throws", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) };
    writeKeys("k", new Set(["a", "b"]), storage);
    expect([...readKeys("k", storage)]).toEqual(["a", "b"]);
    store.set("k", "{not json");
    expect(readKeys("k", storage).size).toBe(0);
    store.set("k", JSON.stringify(["a", 3, { x: 1 }, "c"]));
    expect([...readKeys("k", storage)]).toEqual(["a", "c"]);
    expect(readKeys("k", null).size).toBe(0);
    expect(() => writeKeys("k", new Set(["a"]), { setItem: () => { throw new Error("denied"); } })).not.toThrow();
    expect(() => readKeys("k", { getItem: () => { throw new Error("denied"); } })).not.toThrow();
  });

  it("keeps the newest hundred", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) };
    writeKeys("k", new Set(Array.from({ length: 150 }, (_, i) => `k${i}`)), storage);
    const kept = [...readKeys("k", storage)];
    expect(kept).toHaveLength(100);
    expect(kept[99]).toBe("k149");
  });
});
