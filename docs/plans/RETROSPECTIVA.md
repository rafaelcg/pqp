# Retrospectiva (year in review)

A personal recap of the year, told as a rental tape, with a card to share.

## Status

1. **Tracking: live** since October 2026.
2. **Server: built, off.** Everything in "How a year is told" below, behind the
   runtime flag `year_recap`.
3. **Story: built.** The eight slides, the ten genre covers and the short
   version. See "The story" below.
4. **Share card: built.** See "The card" below.
5. **Entry and privacy: built.** The card in Conversas, the switch in
   Privacidade and the policy text. See "The way in" and "Privacy" below.

Plan for the 2026 edition (São Paulo time):

| Date | What |
|---|---|
| January 1, 1:00 | The year is final. Numbers are saved from here on. |
| January 4 | On for the QG only (an override for that server). |
| January 7 | On for everybody. |
| January 31 | Last day to open it. |

## Why tracking comes first

The database did not keep most of what a voice app's recap needs:

- A voice seat (`voice_peers`) is deleted when its person leaves.
- The music queue lives on the room and is replaced on every write.
- Watch party viewer rows (`hls_session_viewers`) are pruned a day after the
  last sighting.

Nothing can rebuild those days later. Every day without tracking is a day
missing from the recap.

## What is already in the database

| Stat | Source | Limit |
|---|---|---|
| Messages, top channel, top server | `messages` | Servers with `message_retention_days` lose old rows. |
| People you talked to most | DMs in `messages` | Only for the person viewing. |
| Reactions, favourite emoji | `message_reactions` | Gone with the message. |
| Peak hour | `messages.created_at` | Posters only. |
| Friends added, servers joined | `friendships`, `server_members` | A server you left is gone. |
| Days active | `user_activity_days` | Since 27 September 2026. |
| Watch parties hosted | `channel_sessions.host_user_id` | |
| Baú posts and likes | `community_home_*` | |
| Badges | `user_badges` | |

## What the tracking records

`server/src/services/user-stats.ts`. All of it is counts per person per São
Paulo day, or which parties a person watched. Nothing records who was in a
call with whom.

| Table | Column | How |
|---|---|---|
| `user_daily_stats` | `voice_seconds` | One-minute sampler over live seats in rooms of two or more real people. |
| `user_daily_stats` | `share_seconds` | Same sampler, seats with `sharing_screen`. |
| `user_daily_stats` | `open_mic_seconds` | Same sampler, minutes the person had a live microphone (not muted, not deafened) in any seat. Not for the recap: it exists to tell a call somebody talked in from a call they sat in muted. |
| `user_daily_stats` | `share_muted_seconds` | Same sampler, minutes sharing a screen with no live microphone in any seat. |
| `user_daily_stats` | `music_queued` | Noted where a music write is accepted, flushed once a minute. |
| `user_watch_parties` | one row per party | Copied from `hls_session_viewers` every 15 minutes. |

The rules:

1. The sampler reads the same sources as the voice occupancy sampler. A worker
   that cannot see seats writes nothing and counts `blindTicks`.
2. Each minute is added once. The row stores the time of the last sample
   that added a minute. A sample less than 45 seconds after it, or older than
   it, adds nothing. A failed write is retried on the next tick.
3. A seat held for resume, a room of one, a bot and a second tab add nothing.
   A parked seat counts: two people muted and deafened, or away from the
   keyboard, add call time for as long as they stay. The idle hangup only
   ends a seat that is alone.
4. A queue adopted from another machine adds no tracks. A write the
   registry row refused counts only the tracks the winning row still holds.
   Each added track counts once, however many writes report it.
5. Runtime flag `user_stats` (default on) stops every write.
6. Everything is deleted with the account.

Known gap: a seat in a live party that never loaded the stream (host,
co-host, speaker) has no viewer row. Hosting is counted from
`channel_sessions`.

The party copy looks back over the viewer table's whole 24-hour retention, so
a worker that was down for hours still copies every row not yet pruned.

## How a year is told

Contract and genre rules: `packages/shared/src/year-recap.ts`. Server:
`server/src/services/year-recap.ts`.

| Route | What |
|---|---|
| `GET /api/me/year-recap/config` | Whether to offer it, the year, the last day, the opt-out. |
| `GET /api/me/year-recap` | The recap. 404 when there is nothing to open. 503 with `Retry-After` when too many people are being counted at once. |
| `PUT /api/me/year-recap/settings` | `{ optedOut }`. Works all year, with the flag off too. |

1. The season is December 1 to January 31. December tells the running year,
   January the finished one.
2. A finished year is counted the first time its owner opens it, and saved.
   It does not change after that, even when a server's message retention
   deletes the messages it was counted from.
3. The saved row holds numbers and ids only. Names, titles and the first
   message are read again on every open. What was deleted, renamed, blocked,
   left or made private since is not shown.
4. People come from one-to-one conversations the viewer still has open, with
   no block in either direction. The viewer must have written at least 3 of
   the messages.
5. A section with too little in it is null, and the client skips the slide.
   The limits are `YEAR_RECAP_FLOORS`. A year under all of them is `short`.
6. A count that started during the year carries `since`. The client shows the
   date beside the number.
7. Hours and days are São Paulo time for everybody. The client says so when
   the person's own clock is somewhere else.
8. An account created after the year ended is not offered that year.
9. A watch party is a session, not a broadcast. A presenter who stops and
   shares again does not make a second party.

### Genres

The strongest match wins, not the first. Tune `YEAR_RECAP_GENRE_RULES` on the
QG's numbers before everybody sees them. A saved year holds the numbers the
genre comes from and not the genre, so a new rule shows on the next open and
nothing is counted again. Do not raise `YEAR_RECAP_VERSION` for it: that counts
every saved year again, and numbers somebody shared can change. Leave the rules
alone once everybody has it.

| Slug | Name | Rule |
|---|---|---|
| `night-owl` | Corujão | 40% or more of messages from 22h to 5h |
| `matinee` | Matinê | 40% or more of messages from 12h to 18h |
| `prime-time` | Horário nobre | 40% or more of messages from 18h to 22h |
| `marathon` | Maratona | Top 10% of call time, at least 20 hours |
| `musical` | Musical | Top 10% of tracks queued, at least 20 |
| `making-of` | Making of | A quarter or more of call time sharing a screen |
| `director` | Direção | Hosted three or more parties of 10 minutes or longer |
| `subtitled` | Legendado | Nothing above, 500 or more messages, under 5 hours in calls |
| `feature-film` | Longa | Nothing above, and 500 or more messages or 10 or more hours in calls |
| `short-film` | Curta | Everybody else: a year that really was short |

"Top 10%" is measured once per finished year (`year_recap_baselines`), so two
people who open theirs a week apart are judged by the same numbers.

## The story

Client: `client/src/components/year-recap/`. Address: `pqp.gg/retrospectiva`,
which opens `/app/retrospectiva`.

1. It is a layer over the app, not a page. Opening it in a call does not hang
   up the call.
2. It never moves on by itself. A tap on the left 30% goes back, a tap
   anywhere else goes on. Swipes, arrow keys, Space, Home, End and Escape work
   too. A tap during a change bends it from where the slides are (`stack.ts`).
3. A slide with nothing on it is skipped. `recapSlides` in `model.ts` decides.
   A `short` year gets one screen instead of the story: the day they joined,
   their first message of the year in a server, and an invite.
4. The people slide says that only the viewer sees it. The genre cover carries
   the viewer's own name and no other.
5. On a 503 it waits and asks again, up to four times. On a 404 it says that
   the Retrospectiva is not open for that account.
6. A slide taller than the screen scrolls. This happens on very small phones
   and on a phone held sideways.
7. With reduced motion on, nothing moves.
8. Somebody who joined before this year has no debut. Their second slide leads
   with how much they wrote.
9. Closing goes back in history when there is an entry of ours to go back to.
   A way in from inside the app marks its history entry
   (`YearRecapLocationState`). Without the mark, closing goes to the app, so a
   link from the landing page does not close back onto the landing page.
10. It wears the new pqp look (Parkinsans, Onest, the rail green, the lime) for
    everybody, whatever look they use in the app. The colours are the `--yr-*`
    tokens in `client/src/index.css`.

## The card

`share-card.ts` draws it, `share-view.tsx` shows it. Compartilhar on the last
slide opens it.

1. It is one 1080 by 1920 PNG, drawn in the person's browser. Nothing is
   uploaded.
2. It has the genre, the person's own name and handle, and up to three
   numbers. It never has a friend's name, a server's name or a message.
   `cardStats` in `model.ts` picks the numbers. A small one stays off
   (`CARD_FLOORS`). With none left the card has the genre's tagline and the
   day the person joined.
3. Numbers counted from mid-year keep their date: one line under the row when
   it is true for all of them, else one under each.
4. A phone opens its own share sheet with the picture only. A text or a link
   beside it makes some apps drop the picture. Android also gets Salvar
   imagem. An iPhone saves from its share sheet.
5. A computer gets Copiar imagem and Salvar imagem.
6. Instagram puts its own bars over a story. The top 250 pixels are empty and
   the bottom 160 are stripes, so neither bar covers a word on most phones.
   This is from published guidance, not from a phone.
7. Umami counts `year_recap_share` with how it was shared, and nothing about
   the person or the genre.
8. The card is a step in the browser's history. A phone's Back goes to the last
   slide, not out of the story.
9. A font that takes more than 2.5 seconds is drawn with its fallback.

## The way in

`year-recap-entry.tsx` decides, `year-recap-card.tsx` draws.

1. A card on top of the Conversas list, while `GET /api/me/year-recap/config`
   says there is a year to open. It scrolls with the list. The new list does
   not draw it while it is searched or filtered.
2. Outside December and January the card asks the server nothing. In season an
   open tab asks again when somebody comes back to it, or every few minutes
   while it is on screen, once the last answer is 15 minutes old. So people
   with pqp open get the card without a reload on the day it is switched on.
3. The X hides it in that browser until the next one. December's card (the
   year is still recording) and January's (the year is final) are two cards.
4. Hidden or not, Privacidade has "Ver minha Retrospectiva" while it is open.
5. Umami counts `year_recap_open` when the card is pressed.
6. The phone apps have no card. People there open `pqp.gg/retrospectiva`.

## Privacy

1. Opting out hides the recap, deletes any saved year and stops the daily
   counts and the watch party copy for that person. Counts already kept stay,
   so opting back in loses only the days between. What happened in between is
   not added later either: the row keeps both dates, because watch parties and
   songs are written some time after they happen. `user_activity_days` keeps
   recording: the operator's retention numbers are built from it.
2. `GET /api/me/export` has all of it under `yearRecap`.
3. The privacy policy names all of it in both languages: what is counted
   (microphone minutes too), what the recap reads, what a saved year holds,
   the switch and the export.
4. A saved year keeps the account ids of the people written with most. After
   one of them deletes their account the id points at nothing and is not shown.
   The favourite reaction is saved as it was typed, so a custom emoji's own
   name is in it.
5. The switch is in Privacidade all year, because the counting runs all year.
   Its text says that the counts already kept stay.

## Open decisions

1. Store the track id of queued songs, so the recap can show a top song?
   Today only the count is kept.
2. Should a parked seat count? Today it does (rule 3). Not counting it would
   mean, for example, leaving out seats that are deafened, or rooms where
   nobody has changed state for hours.
