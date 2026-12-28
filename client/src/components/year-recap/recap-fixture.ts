import type { PublicUser, YearRecap } from "@pqp/shared";

/** A full year and an empty one, for the tests. */

const person = (id: number, displayName: string): PublicUser => ({
  id: `00000000-0000-4000-8000-00000000000${id}`,
  username: displayName.toLowerCase(),
  tag: null,
  displayName,
  avatarUrl: null,
  customStatus: null,
});

export const FULL_RECAP: YearRecap = {
  year: 2026,
  final: true,
  length: "full",
  opening: {
    joinedOn: "2026-08-14",
    messages: 6912,
    firstMessage: {
      text: "cheguei, alguém na call?",
      sentAt: "2026-08-15T00:40:00.000Z",
      channelName: "geral",
      serverName: "Mesa",
    },
  },
  calls: {
    seconds: 186 * 3600,
    since: "2026-10-13",
    months: [
      { month: "2026-10", seconds: 41 * 3600 },
      { month: "2026-11", seconds: 78 * 3600 },
      { month: "2026-12", seconds: 67 * 3600 },
    ],
  },
  people: [
    { user: person(1, "Bia"), messages: 1204 },
    { user: person(2, "Zeca"), messages: 873 },
  ],
  watchParties: {
    total: 3,
    since: "2026-10-13",
    tapes: [
      { title: "Noite de terror", watchedOn: "2026-12-20" },
      { title: null, watchedOn: "2026-11-02" },
      { title: "Curtas", watchedOn: "2026-10-20" },
    ],
    fullest: { title: "Noite de terror", viewers: 86 },
  },
  music: { tracks: 63, since: "2026-10-13" },
  share: { seconds: 22 * 3600, since: "2026-10-13" },
  habits: {
    server: {
      id: "00000000-0000-4000-8000-000000000009",
      name: "Mesa",
      messages: 3418,
      channelName: "geral",
    },
    hour: 23,
    days: { count: 71, since: "2026-09-27" },
    reaction: { emoji: "😂", count: 412 },
  },
  genre: { genre: "night-owl", because: { reason: "night-messages-percent", value: 46 } },
};

export const EMPTY_RECAP: YearRecap = {
  year: 2026,
  final: true,
  length: "short",
  opening: { joinedOn: null, messages: null, firstMessage: null },
  calls: null,
  people: [],
  watchParties: null,
  music: null,
  share: null,
  habits: { server: null, hour: null, days: null, reaction: null },
  genre: { genre: "short-film", because: null },
};
