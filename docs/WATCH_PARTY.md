# Watch party

A watch party used to be a button on any voice channel. It is now three
things, and this document is in that order:

1. **The event** (below): a party with a name, a host, co-hosts, options and a
   state machine. This is what a person creates, sets up, and takes live.
2. **The channel type** (`channels.type = 'watch_party'`): the room the event
   runs in, with a stage only some people may take.
3. **The stream**: LiveKit egress turning the presenter's screen into an HLS
   playlist that an audience watches without a seat.

They are deliberately separable. A party is live because somebody pressed Ir
ao vivo; a picture exists because somebody is sharing. Conflating those two
was the bug that made a viewer stare at a blank pane and conclude nothing
worked.

**What is tested, and by whom.** The client journey is pinned end to end in
`client/e2e/watch-party.spec.ts`: creating one from the sidebar, the setup
surface, Ir ao vivo, who does and does not get the create control, the block
appearing for a second real account, the audience surface without a seat, the
player disappearing when that viewer takes a seat, the three states a real
event produces, and the whole takeover: the host promoting a co-host, that
promotion reaching a second real account's running client on the socket, the
host's browser genuinely closing, and the co-host pressing Assumir. It runs with the flag genuinely on (`?watchParty=1`) and
substitutes exactly one thing CI cannot make: the `stream` field, because there
is no LiveKit and no egress on a runner. Everything a person still has to click
by hand, in order, is `docs/WATCH_PARTY_QA.md`.

## The event

### One row, not two

There is no `watch_parties` table. **A party IS a `channel_sessions` row**,
extended with `host_user_id`, `options`, `went_live_at`, `ended_at`,
`host_disconnected_at` and a `channel_session_cohosts` side table.

That was a decision, not an accident. `channel_sessions` (PR #352) already
carried the title, the channel, the creator and the reminder subscriptions,
and its partial unique index already said "one active per channel", which is
exactly the cardinality a party wants. A scheduled session that goes live does
not become a different object: it changes state. So "the thing I set a
reminder for" and "the thing that is on air" have one id and one history, and
the reminder machinery, the no-show sweep and the sidebar hint all keep
working untouched.

The cost is a table whose name no longer says what it holds. That is the
lesser evil against two tables that have to agree about which one is real.

### The state machine

`packages/shared/src/watch-party-session.ts` is the only place the legal moves
are written down, and both sides import it. The client renders a button
because this module says the action is allowed; the server allows the request
for the same reason.

```
                +-------------+
   create ----> |    draft    |  private to the host and co-hosts
                +------+------+
                  |    |    \
        add a time |    |     \  Ir ao vivo
                  v    |      v
             +---------+--+  +--------+
             | scheduled  |->|  live  |
             +-----+---+--+  +---+----+
                   |    \        |
       cancel      |     \ no-show, or the host never came back
                   v      v      v
              +-----------+   +-------+
              | cancelled |   | ended |
              +-----------+   +-------+
```

Every move and only these: `draft -> scheduled | live | cancelled`,
`scheduled -> draft | live | ended | cancelled`, `live -> ended`. `ended` and
`cancelled` are terminal and nothing leaves them, including a move to
themselves.

Two of those are worth stating out loud:

- **`live -> cancelled` is not a move.** A show that happened is `ended`. You
  cannot un-happen it.
- **`draft -> ended` is not a move either.** A draft nobody ever saw is
  `cancelled`. `ended` is what the reminders and the sidebar treat as "it
  took place", and a draft never took place.

`draft` is the state that makes this a journey. A host who presses Criar
watch party gets an object that exists, has a name, has options and is
invisible to everybody else. Nothing is broadcast until one deliberate act.

### The roles, and who may do what

Four roles, in descending authority. Only the first two are stored.

| Role | Who | Stored |
|---|---|---|
| `host` | whoever created the party, until they hand it over or a co-host claims it | `channel_sessions.host_user_id` |
| `cohost` | a list the host keeps | `channel_session_cohosts` |
| `manager` | anyone with MANAGE_CHANNELS on the channel | derived |
| `viewer` | everybody else | derived |

| Action | host | co-host | manager | viewer |
|---|---|---|---|---|
| see a `draft` | yes | yes | **no** | no |
| see any other state | yes | yes | yes | yes |
| rename, retime, change options | yes | yes | yes | no |
| publish a draft (give it a time) | yes | yes | no | no |
| **Ir ao vivo** | yes | yes | **no** | no |
| **Encerrar** a live party | yes | yes | **no** | no |
| cancel a party that never went live | yes | yes | **no** | no |
| promote / demote a co-host | yes | **no** | no | no |
| hand the host role over | yes | **no** | no | no |
| claim the host role | no | **yes**, and only in the grace window | no | no |

The three cells worth arguing about, argued:

**A co-host runs the party but not the roster.** They rename it, take it live
and end it, because a co-host exists so the show does not depend on one
person's laptop. They cannot promote, demote or transfer, because the moment
they can, a co-host can demote the host and there is no chain of authority
left. Succession runs through `claimHost`, which is gated on the host actually
being gone.

**A manager edits a party. It does not start, end or cancel one.** MANAGE_CHANNELS
edits a live party (rename it, close its floor), which is moderation and is
the point of having it. It does not press Ir ao vivo on somebody else's draft,
and it does not see that draft at all: a draft is a person thinking, not
channel configuration. Until 2026-09-12 a manager could also end and cancel —
that let a server admin who was only watching a live party end the host's
show with one click meant for the host and co-hosts. Ending and cancelling
are now host/cohost-only, same as going live: stopping someone else's show is
not moderation of the channel, it is taking over the party. The same date
closed a second door onto the same row: the generic scheduling route
(`POST /api/sessions/:id/cancel`, used by the reminder card, gated on
MANAGE_CHANNELS or the host and with no idea it might be pointed at a watch
party) used to accept a `live` session too. `cancelChannelSession` now only
touches `scheduled`, matching what its own client card already promised
("cancelling a stream in progress is not a thing this feature does").

**A Moderador is not a manager here.** The seeded Moderador cargo holds
START_WATCH_PARTY and *not* MANAGE_CHANNELS, so a mod may run their own party
and has no authority over anyone else's. If that ever changes, the test that
says so is in `packages/shared/src/watch-party-session.test.ts`.

**A draft answers 404, never 403.** A 403 tells the asker something is there,
which is exactly what an invisible object must not do.

### The host disconnect, and the takeover

`WATCH_PARTY_HOST_GRACE_MS` is **five minutes**.

- The host's **last** socket closes: `host_disconnected_at` is stamped, but
  only on a party that is `live`. The "last socket" check is why this lives in
  `server/src/ws/watch-party-events.ts` and not in the service: a person with
  a laptop and a phone closes one of them constantly, and only the transition
  to zero sockets is a host leaving. **Last anywhere**, not last here: the
  process's own socket map is asked first and the cluster-merged status
  registry second, because on two API machines the laptop and the phone land
  wherever the proxy puts them, and a machine that only ever saw one of them
  would start the clock on a host who is sitting right there. The
  `watchParty.hostSocketElsewhere` log line is that second answer firing.
  It fires for ANY account that closes a socket while holding another on the
  sibling machine, not only for hosts (the check runs before anything asks
  whether the person hosts a party), and it only means "no clock started":
  nothing is demoted, claimed or reset. `phase` is `close` or `recheck`. If the
  stamp itself lands after the host reconnected on the other machine,
  `settleHostClock` retracts it after the bus window (`watchParty.hostStampRetracted`), re-stamps if a close raced the retraction, and retries a failed write.
- While the clock runs, the party **stays live**. The audience is watching
  either way, and cutting them off to make a point about ownership helps
  nobody. What the clock changes is that a co-host now sees **Assumir**.
- The host comes back: the stamp is cleared, the button goes away.
- The clock expires with nobody having claimed it: the minute tick
  (`sweepWatchPartyHosts`, beside the reminder job) ends the party.

Five minutes is a product number. Under a minute would end parties over a
browser reload, which reconnects in seconds. Much longer leaves a room "live"
with nobody running it, which is worse than ending it, because the sidebar
keeps promising a show.

**This clock is not the stream, and the difference is the most important
sentence in this document.** See the next section, which answers it in full.

**The end this sweep produces puts the channel back.** For a while it did not:
every other end path goes through the state route, which calls
`applyWatchPartyOptions`, while `sweepWatchPartyHosts` only flipped the row. So
a party ended by a host's wifi dying left the channel with the slow mode the
party had set and left @everyone denied SPEAK, for good, and nothing said so.
It is the same restore, it is idempotent, it is best effort (a failure logs
`voice.watchPartyRestoreFailed` and the sweep carries on to the next party),
and it is pinned by "puts the channel back when the host's grace window ends
the party" in `watch-party-options.test.ts`.

### Does the stream survive the host dropping? No, and a button cannot fix it

Read this before promising anybody that a co-host is a safety net.

**The egress follows whoever is SHARING, not whoever is host.** `pickHlsSharer`
is `peers.find((peer) => peer.sharingScreen && peer.canStream)` and there is
not one reference to a host anywhere in `hls-egress.ts`. So:

| who drops | who was presenting | what the audience sees |
|---|---|---|
| the host | the host | **the picture stops**, in the same tick |
| the host | a co-host | nothing changes. The show carries on |
| the presenting co-host | that co-host | the picture stops |

The first row is the one that matters, because it is the ordinary shape of a
watch party: one person runs it and that same person shares their screen.

**And it is immediate, not five minutes.** The client sends `leave-voice-room`
plus a `POST /api/voice/leave` beacon on `pagehide`, so a closed tab removes
the peer at once, `pushLiveHls` finds no sharer, and `reconcileLiveHls(..., null)`
calls `stopEgress`. The 90 second orphan window only applies when `pagehide`
never fired at all (a crash, an OS kill, a lid closing on a dead network); in
that case the egress does keep running and the audience does keep watching,
until the orphan timer removes the peer. Neither number is the five minute
grace clock, which never touches the egress and is only ever about who is in
charge.

**So what a co-host actually buys.** Not the picture. What survives a host
dropping is the party OBJECT: it stays live, the audience is not cut off, the
room keeps its chat, and somebody other than the person whose laptop died can
end it, change the options, or take it over. Putting a picture back is a
second, deliberate act by the co-host: they share their own screen, which
starts a new egress with a new playlist URL, and every viewer reloads onto it.

**The thing to know before an event**: a co-host who does not hold
START_WATCH_PARTY on the channel can take the party over and **cannot** put a
picture back, because `canStartWatchPartyStream` gates the share on that bit
and the client hides the share control when `welcome.canStream` is false.
Promoting a co-host grants them SPEAK and deliberately does NOT grant them
START_WATCH_PARTY: handing out a broadcast bit as a side effect of a roster
change is a decision that wants making on purpose, not inside this one. The
practical answer is to appoint somebody who already holds it (an admin, or the
seeded Moderador cargo, which carries it). The co-host panel says so in the
copy. **If the real requirement is "any co-host can rescue the picture", that
is a separate change**: either grant the bit alongside SPEAK on the same
channel for the length of the show and revoke it in `restoreChannelAfterParty`,
or hand it out with a per-channel member overwrite before the event.

**The genuinely safe configuration**, and the one to use for an event that
matters: the host and the presenter are **two different people**. Then the host
dropping costs nothing at all, because the row that says "nothing changes" is
the one you are in.

### Appointing a co-host

`POST /api/watch-parties/:id/cohosts` takes `{ userId, cohost }`, host only,
legal in `draft`, `scheduled` and `live`, and refuses the party's own host with
a 409. `true` promotes and `false` demotes; both re-check that the person is a
member of the server and can see the channel, and both broadcast the party.

**It shipped with nothing calling it.** The route, the `channel_session_cohosts`
table and `setWatchPartyCohost` in `client/src/lib/watch-parties-api.ts` all
existed and no client code ever invoked the last one, so the co-host role was
unreachable and the takeover with it: `Assumir` renders for `role === "cohost"`
and there was no way to become one short of a curl. That is the pitfall-9 shape
again, complete on both ends of the wire and absent in the middle, and nothing
catches it: not a type, not the server suite, not a screenshot of a party
running perfectly well.

`components/watch-party/watch-party-cohosts.tsx` is the missing screen. It is
in the Opções drawer while the party runs AND in the setup surface before it
starts, because the moment a host most needs a backup is before their own
connection becomes the single point of failure, and a draft is invisible so its
room is empty by construction.

**The candidates are the server's members, not the room's occupants.** That
reads like the wrong source for a control inside a live party and it is the
deliberate one, for the reason directly above: a picker built from the voice
roster is blank on the setup surface, which is the screen that matters most.
The list already exists in `App.tsx` for the composer's `@` completion, so this
costs no extra request; the server re-checks membership and channel access on
every promotion, so the list is an affordance and never the authority.

**Promoting mid-show grants the microphone, when there is one to grant.** A
closed floor (voice on, and a stage mode other than `everyone`) denies SPEAK to
@everyone and grants it back per member, and `applyGoLiveOptions` does that for
the host and co-hosts at the moment the party goes live. Somebody promoted
after that moment was not in the list when it ran, so before this they arrived
with Encerrar, Assumir, the options panel and no voice: a co-host who could
take a room over and not say a word in it. The grant is now in
`addWatchPartyCohost`, beside the identical one `inviteToWatchPartyStage` has
always done, and a demotion revokes it unless the person is still on the stage
some other way.

**The grant is gated on `floorIsClosed`, not merely on the party being live.**
Live is necessary and it is not sufficient. The grant exists to give back what
closing the floor took away, so on a party that never closed it there is
nothing to give back and the overwrite would be a permission rule written for
no reason: exactly the row shape §"Leftover SPEAK overwrites" is about. A
watch party has no voice by default, which means the ordinary promotion writes
nothing to `channel_overwrites` at all. A co-host still gets into the room,
because that is decided on the party's own row rather than on a bit.

**A draft's co-host gets no overwrite.** A draft's options are a plan, not a
rule, and writing SPEAK bits onto a channel over a show nobody has been told
about leaves permissions behind for a party that may never happen. Going live
picks them up the ordinary way through `stageMemberIds`, so nothing is lost.

**The recording, if there is one, stays with the host who ran the show.** A
takeover does not transfer it. There is no foreign key from `hls_sessions` to
the party on purpose (that file is being changed by other work); the binding
is channel plus the `went_live_at`..`ended_at` window, which is exact because
only one party per channel can be live.

### Nobody watching is ever asked for a microphone

This is the rule, and it is a product decision before it is a technical one.

**And by default there is no microphone anywhere in the room.** `voiceEnabled`
is off unless a host turns it on, so the ordinary watch party is a broadcast:
nobody is asked for a device, nobody is offered a seat, and `join-voice-room`
refuses one to anybody who is not running the party or invited up to speak.
Voice is the exception a host opts into, and the argument for that shape is in
§"A watch party has no voice by default".

**Watching is the default and needs no device permission at all.** An audience
seat opens no `getUserMedia`: no prompt, no device, no notice, and no
permission failure to report because none was possible. That is
`VoiceAudioOptions.audienceOnly`, and it is NOT the same thing as the
listen-only fallback beside it, which asks, fails, and explains itself. For
somebody who only wants to watch, every word of that explanation is noise
about a permission they should never have been asked for, and it frames
watching as a broken call. Rafael was shown exactly that banner and it is why
this exists.

**Speaking is a deliberate second act**, `voice.takeTheMicrophone()`, and the
only place in a watch party where a permission prompt is honest: somebody has
decided to speak, so a refusal is worth a sentence. It leaves and rejoins the
room rather than adding a track to a seat that has none, because the join path
already negotiates correctly on mesh and on the SFU and a third negotiation
path is how those two drift apart.

**Whether an audience member may speak is the host's decision, not the
browser's**, which is what the Voz control below is for: one select whose
first entry is "no voice at all" and whose other three are the stage modes.

The QA that proves it counts `getUserMedia` calls in the viewer's page rather
than reading a screenshot: a viewer watching, and then taking the audience
seat, makes **zero**.

### The streaming notice, and when it appears

"Você é responsável pelo que transmite" is shown once per host per server. It
used to be raised by the share start, which in a watch party meant it landed
**after** Ir ao vivo: the party was already live and the room already told,
and only then did the host read a notice about being responsible for what they
broadcast. That is the one moment the notice exists for and it arrived too late
to inform the decision.

It is now raised when a host opens a `draft` setup surface, before anything can
be sent. Confirming there starts nothing, so the button says "Entendi" rather
than "Entendi, começar a transmitir". Dismissing it without confirming does not
bypass it: the share gate asks again at Ir ao vivo, so the disclosure still
stands between the host and the broadcast. By the time a host who confirmed
presses Ir ao vivo the server already has their ack, so nobody sees it twice.

The plain screen-share path outside a watch party is untouched: there a share
IS the broadcast, so raising it at the share start is already before anything
goes out.

It appears only where a broadcast is possible at all, which means a server the
operator has HLS configured for. On a local stack without `LIVE_HLS_*` the
config answers `enabled: false` and the notice is correctly absent, because
nothing can leave the machine.

**One trap worth knowing**, because it cost an hour. The effect that raises it
depends on the party map, which changes the instant the draft is created (the
optimistic write, then the server's broadcast). The first version had the usual
`let cancelled = false` cleanup, so the effect tore down mid-request, threw away
the answer, and the re-run hit its own once-per-server guard and never asked
again. The notice simply never appeared, silently. A re-render is not a reason
to discard an answer; the only thing worth guarding is having navigated to a
different server, which a ref answers without fighting the render cycle.

### The options

Six controls at most, one of which is a sentence. In the setup surface before
going live, and again in an "Opções" **dialog** while the party runs; the same
component, because a host who learned it at minute zero should not learn a
second one at minute forty.

**It is a dialog and it used to be a drawer, and that was a real bug rather
than a preference.** The drawer was a `shrink-0` block above the split, so
opening it pushed the split down by its own height. Measured at 1440x900 with a
party live: a 586px drawer took the pane holding the picture from 735px to
149px, a fifth of what it was. Rafael, mid-show: "need to improve this ui.
settings is messy. maybe a popup or pulldown menu?" `Dialog` rather than either
of those because `docs/DESIGN.md` lists Menu and Popover as PLANNED primitives
and says a screen does not hand-roll one; Dialog is the modal this app has, it
is portalled, and the pane behind it does not move a pixel. The trade is that
the picture is dimmed while the dialog is open, which Escape undoes.

**The co-host offer is five rows and a count.** `cohostCandidates` is the
SERVER'S member list, which on the QG is 2078 people, and every one of them was
rendered with an avatar, a name and a Promote button: 104 rows in the DOM on a
106-member sandbox. `max-h-48` bounded what was VISIBLE and not what was BUILT,
which is the wrong half. The filter above it is how a host reaches anybody
else, and the count says how many that is so nothing is silently hidden.

**Frequency is not prominence.** "Voz", which carries who may speak inside it,
and "Chat lento" are levers a host pulls mid-event. "Quem pode ver" and the co-host explainer are read once,
ever, and both used to sit at the same visual weight as the controls. They are
`<details>` disclosures now: one quiet line each, the answer one press away. Every change is applied by the server on the spot
(`reconcileLiveWatchPartyOptions`), so it lands for the people already
watching.

| Option | Default | What the server does |
|---|---|---|
| **Voz** (`voiceEnabled`) | **off** | nothing to the channel at all, and `join-voice-room` refuses a seat to anybody who is not running the party or invited up |
| **Quem pode falar** (`stageMode`) | `hosts_only`, and it applies only once voice is on | closes the floor: denies SPEAK to @everyone, and grants it back to the host and co-hosts |
| **Pedir pra falar** (`raiseHand`) | on, and the toggle itself is shown only for `invited` | nothing by itself; it is what lets the audience's "Pedir para falar" (2026-09-13) reach the host's queue, on any stage mode, not only `invited` |
| **Chat lento** (`slowModeSeconds`) | 0 | writes `channels.slowmode_seconds`, the channel's own slow mode, and puts the old value back at the end |
| **Reações** (`reactionsEnabled`) | on | carried on the party, read by the client |
| **Quem pode ver** | not a control | the channel's own permissions. A sentence, not a switch |
| **Qualidade** | not here yet | the HLS ladder branch owns it and adds one key when it lands |

The first two rows are one control on screen, and the next section says why.
`hosts_only` is the default stage mode because of the failure mode rather than
a preference: a party of two hundred people with open microphones is not a
watch party, and the 2026-09-05 spike showed how fast a room here gets to two
hundred. `invited` is the same closed floor plus a door, one person at a time.
`everyone` is the old behaviour, kept because six friends watching a film
genuinely want it, and warned about in the copy once the room is busy. None of
the three is a rule until a host turns voice on: on a voice-off party a stored
`stageMode` is a preference nobody has activated, and it never reaches
`channel_overwrites`.

**Closing the floor must never silence the people running the party.** A host
who is not the server owner has no short circuit through `computePermissions`,
so without the member grant the very act of protecting the room takes the
host's own microphone away. `watch-party-options.test.ts` breaks that grant on
purpose and catches it.

**Two things about who may change them, both arguable.** `edit` allows a
manager, so **MANAGE_CHANNELS can open a floor somebody else closed**. That is
deliberate (the stage mode is the lever moderation needs) and it is the kind
of thing to overrule if it reads wrong. A co-host may also change them, for
the same reason a co-host may end the party.

**Announcing a change.** The audience is not told in the channel's chat: this
repo has no system-message kind, and posting from the host's account would be
a message they did not write. The party bar and the options panel show the
current values instead, and they update on the same frame that changed them.
If a written notice is wanted, it needs a system-message type first.

### A watch party has no voice by default

`voiceEnabled` is a new option and it is **false** unless a host says
otherwise. That is a product decision, and it is also the fix for a class of
bug rather than an instance of one.

**The failure mode that decided it.** "Who can talk" was implemented by
writing an @everyone SPEAK deny onto the channel. A party that ends through a
path which does not clean up leaves that rule sitting on the room, and the
room outlives the party by definition. One such leftover was found on
production on 2026-09-09: it would have silenced Saturday's entire audience
even with the floor set to open, and it had to be deleted by hand. The section
below on leftover overwrites is the archaeology of the same class. **A rule
that is never written cannot leak**, so the default path now writes nothing:
this is prevention, not tidier cleanup, and the difference is the whole point.

**One question guards every write.** `watchPartyFloorIsClosed(options)` is
`voiceEnabled && stageModeClosesTheFloor(stageMode)`, it lives in
`packages/shared/src/watch-party-session.ts` so both sides ask the same
function, and in `services/watch-parties.ts` it is the condition on all three
places that write a SPEAK bit: the go-live deny and its member grants, the
co-host promotion grant, and the stage invitation grant. The room's VIEW_CHANNEL
allow is a different write for a different reason and is untouched. With
voice off, going live takes the other branch and runs `openTheFloor`, whose
two helpers read before they write and return early on a channel that has no
overwrite row: two reads per stage member and zero `upsertChannelOverwrite`
calls. A party that never wrote a bit has none to leave behind.

**Voice absence is enforced at the door, on the party's own row.**
`mayTakeWatchPartySeat` is the model and `join-voice-room` in
`server/src/ws/voice.ts` is the chokepoint, marked THE SEAT GATE. The client
stopped offering a viewer any way in (§"A viewer cannot join a watch party"),
but a removed button is a convention and not a model, and the join frame is
the only way into a room. Who is always let in, and why each:

- **anyone holding START_WATCH_PARTY on the channel.** They run parties here
  and have to be able to get into the room to present. This covers the host on
  every path, and it costs nothing: `canStream` in a watch party IS that bit
  (`canStartWatchPartyStream`), already resolved at the join, so the gate skips
  the snapshot entirely for them;
- **the host and the co-hosts by name**, because a co-host is any member the
  host promoted and need not hold the bit;
- **anyone invited up to the stage**, for whom the invitation is precisely the
  permission to talk and is useless without a way in.

Everybody else is refused while a party with voice off is active.

**A channel with no active party is not a closed room.** It joins like the
ordinary voice room it is, which is exactly what `VITE_WATCH_PARTY_CHANNELS`
off already promises a build that draws no party chrome at all. Refusing there
would break a deployment that has the channel type and not the feature.

**Not a CONNECT deny on @everyone**, which is the obvious implementation and
the wrong one: it is the same mechanism as the SPEAK deny whose leftovers
caused this change, a rule written onto a channel that can outlive the party
that wrote it. A decision taken at the door, on the party's row, disappears
when the party does, by construction.

**The gate fails open.** A database hiccup must not lock a host out of their
own show minutes before it starts. The worst an allowed join costs is one
seat; the worst a wrongly refused one costs is the party. A refusal is
`voice.watchPartySeatRefused` in the log.

**The audience does not pay per join.** Presenters (`START_WATCH_PARTY`)
still skip the snapshot entirely. Everybody else reads a per-channel
snapshot (whether voice is on, the host, the co-hosts, the stage invites)
that `loadWatchPartySeat` caches in front of the database, so a 500-person
film night is one query rather than 500. Per-user fields are derived from
those id lists. `broadcastWatchParty` drops the snapshot on every mutation
(Voz on or off, a co-host, a stage invite) so a stale "voice off" cannot
lock a host's friends out after they turned it on, and a stale "voice on"
cannot seat the audience after they turned it off.

**What it does to Android, which is the client this touches hardest.**
`Models.kt` has `isVoice = type == "voice" || type == "watch_party"`, so
Android treats a party room as an ordinary voice channel and offers a join;
it has no watch surface, so what it could ever get there was audio from
whoever was on a microphone. From now on that join is refused in a voiceless
party. The server answers with `voice-join-refused` for a cold join as well
as a resume, so the app leaves "connecting" instead of sitting there. Other
refusals on the same path (a timeout, a block, a CONNECT deny) are still
silent for a cold join; Android's `JoinWatchdog` is the backstop for those.
iOS copy for this frame still talks about rejoining, which is why the
blanket send stays off those other gates.

**Legacy rows read as ON.** A party stored before this option existed has no
`voiceEnabled` key, and it was set up when every watch party was a voice room.
`withLegacyWatchPartyVoice` restores that reading **before** the zod schema
applies its `false` default, so `parseOptions` cannot silently take voice away
from a party that is already running across the deploy. Presence of the key is
the entire test: `createWatchParty` writes the full option set, so every row
written since carries it, including an explicit `false`.

**One control, not two.** The options panel offers a single "Voz" select with
four entries: off, and the three stage modes. It writes `voiceEnabled` and
`stageMode` in one patch. Two products share this feature and the select is
shaped for both: six friends watching a film reach "Todo mundo" in one click,
the same cost as today, and five hundred people watching a presentation pay
zero clicks for the thing they want. Two separate controls would have made the
film night cost two, and would have left a stored `stageMode` sitting on a
voice-off party looking like a rule when it is a preference. Turning voice off
leaves `stageMode` alone, so turning it back on gives the host the floor they
had chosen. `raiseHand` and the stage queue are hidden while voice is off,
because they mean nothing there.

**The affordance asks about voice first, and the order is load bearing.**
`watchPartySpeakAffordance` returns `none` for a viewer whenever voice is off,
ahead of the `canSpeak` test. With no overwrite written, `canSpeak` is usually
the everyday default `true`, so asking it first would put a Falar button on
every viewer's screen in exactly the parties that are meant to have none.

**Two known edges, stated rather than hidden.**

A host who turns voice OFF mid-show does not evict the people already seated.
New joins are refused; existing seats stay until their owners leave. Those
seats are already paid for on the media box, and yanking somebody out of a
room they are speaking in is a louder act than a settings change implies.

**And a voiceless party does not grant its host SPEAK, so a channel that
already denies it silences them.** Before this, the default party closed the
floor and granted the host back, which had the side effect of routing around
any pre-existing @everyone SPEAK deny on the channel: a stale one, or a
deliberate one. A voiceless party writes nothing, so it routes around nothing,
and on such a channel the host has a seat and no microphone while
`watchPartySpeakAffordance` still offers them Falar (it offers the people
running the show the button on purpose, because the server is the authority
and a grant can be a version behind). This is not a new way to get a stale
deny, it is the last thing that was papering over one, and the answer is the
cleanup query in §"Leftover SPEAK overwrites" rather than a grant on the
default path. **Run that query against any channel a big party is about to
use.** A stale deny is invisible until a room is full, which is the whole
reason this section exists.

### What going live does to the channel, and what ending puts back

The setup surface asks the host to decide the things that matter before an
audience arrives. Two of them are real channel state, and both are
**restored** when the party ends, never reset:

| Option | What Ir ao vivo does | What Encerrar does |
|---|---|---|
| `slowModeSeconds` | writes `channels.slowmode_seconds`, recording the old value in `restore_slowmode_seconds` (only the FIRST change records it, so a host who moves 30s to 60s mid-show still gets the channel's original value back) | writes the old value back |
| voice off (`voiceEnabled` false, **the default**) | **nothing to the channel's permissions**. `applyGoLiveOptions` takes the `openTheFloor` branch, which reads before it writes and returns early on a channel with no overwrite row: zero `upsertChannelOverwrite` calls | nothing to undo, because nothing was borrowed |
| a closed `stageMode`, voice on | denies SPEAK to @everyone with an ordinary channel overwrite, records `stage_speak_applied`, and grants a member SPEAK allow to the host, the co-hosts and anyone invited up | removes those bits, and deletes an overwrite row only when the party is the sole reason it existed |
| `reactionsEnabled` | carried on the party, read by the client | nothing to undo |

A channel that already had slow mode on keeps it. A channel where @everyone
was already denied SPEAK is left alone, and ending the party does not hand the
room a microphone it never had.

The first row is the one almost every party takes, and it is what makes the
restore path matter less than it used to: the only rows that need putting back
are the ones a host deliberately asked for by turning voice on.

One reconciler does all of it, rather than an apply and an undo, because the
options are editable while the party runs: a host switching from `everyone` to
`hosts_only` mid-show has to take effect for the people already in the room,
and two half-functions would have needed a third for that case, which is where
they drift. It is idempotent, so a call that changes nothing writes nothing,
which matters because every overwrite write bumps `permissions_version` and
re-resolves every seat.

`restoreChannelAfterParty` reads and clears in one statement, through a CTE,
because `UPDATE ... RETURNING` hands back the *new* values. The obvious
version of that function returned the nulls it had just written and restored
nothing, silently. It was caught by driving the real routes on a local stack,
which is the only thing that catches this class of bug here.

### The routes

| Method | Path | Who |
|---|---|---|
| POST | `/api/channels/:id/watch-parties` | START_WATCH_PARTY on the channel |
| GET | `/api/channels/:id/watch-party` | VIEW; a draft comes back as `null` |
| GET | `/api/servers/:id/watch-parties` | member; VIEW re-checked per channel |
| PATCH | `/api/watch-parties/:id` | `edit` |
| POST | `/api/watch-parties/:id/state` | derived from the target state |
| POST | `/api/watch-parties/:id/cohosts` | `promoteCohost` / `demoteCohost` |
| POST | `/api/watch-parties/:id/host` | `transferHost`, or `claimHost` with `{ claim: true }` |

One `state` route rather than four verbs: the transition table already says
which moves exist and the role table already says who may make them, so four
routes would be four places to forget one of the two checks.

`POST /api/channels/:id/sessions` (the schedule card from PR #352) now asks
for **START_WATCH_PARTY** instead of MANAGE_CHANNELS, which is the
`REPLACE-WHEN-READY` that PR left behind. Its PATCH and cancel also accept the
session's own host, so a mod who scheduled something can fix it.

### The frame

`watch-party-update { channelId, party | null }`, resolved **per recipient**
and sent to every socket that may see the party in its current state. It is
not in `CHAT_SERVER_MESSAGE_TYPES`, for the same reason
`channel-session-reminder` is not: whether a person may see a draft depends on
their role in it, so one encoded copy through the channel relay would hand a
draft to the room. A socket that may not see this state is sent nothing at
all, not a redacted version.

`party: null` means "there is nothing here for you any more": an end, a
cancel, or the party leaving the states you may see. It is how the sidebar
block disappears.

A socket that authenticates mid-show gets every party it may see
(`catchUpWatchParties`), the same catch-up rosters and `channel-live` already
do.

### A watch party is not a channel in the list

The first version gave watch parties a section of their own under Voice, and
the result was one event with two representations: the block at the top AND a
row further down with its own occupant list, which is exactly the voice-channel
treatment the block existed to escape. The section is gone.

**The channel still exists, and is never listed.** It is the party's voice
room, the home of the chat during the show, and the key `channel_sessions`, the
HLS egress, the overwrites and the permissions all hang on. Removing it would
be a rewrite of every one of those. `channel-list.tsx` filters the type out of
`channels` **once**, at the top of the component, so it disappears from the
top-level groups, the categories, the pinned row and the icons-only rail
together rather than through four filters that could disagree.

**Starting one is an action, not a channel type.** One control in the sidebar,
in the same slot the live block occupies, visible only to holders of
START_WATCH_PARTY. It is there rather than in the server header menu because
that is where the party will appear: create and result share a place, so the
button teaches what it does. `POST /api/servers/:id/watch-parties` finds or
makes the room and opens the draft in one request, so there is never a window
where a half-made channel exists and no party does.

**One room per server, reused.** A fresh channel per party would leak a channel
row, its overwrites and a chat history every time somebody pressed the button.
Reusing one also gives the cardinality Rafael described ("the top container",
singular): one room per server, and the partial unique index already allows one
active party per room, so one live party per server, which is what the block
assumes.

**An existing `watch_party` channel is adopted, not replaced.** The type is
merged and on main, so a server may already have one, or several. The oldest by
position then id wins, deterministically, so two people pressing the button at
the same moment land in the same room instead of racing to make two. Any others
keep existing, unlisted and unused, with their history intact. Nothing is
deleted, and nothing needs a migration.

**The client has to be told about a room it has never seen.** It is created on
demand and never listed, so a viewer who loaded the app before the party existed
has no such channel and selecting it would land on "Escolha um canal". The
create call hands the channel back whole for the host, and a viewer clicking the
block refetches the server's channels once when the id is unknown. That covers
everybody arriving mid-party, which is most of an audience.

**Where the chat lives, and what is left afterwards.** During the party, the
room's own chat: clicking the block selects the room, and the transcript is
beside the picture like any channel. When the party ends the block disappears
and the room goes back to being unlisted, so the conversation is no longer
reachable from the sidebar. The messages are not deleted and remain searchable.

Nothing is posted anywhere on end. That is a decision rather than an oversight,
and it is the weakest part of this: a recap card ("Cinemoon, 47 minutes, 32
people") in a text channel is the obvious follow-up, and it needs a
system-message kind first, which this repo does not have (see the note about
announcing an options change, which ran into the same wall). Posting from the
host's account would be a message they did not write. **This is the thing to
revisit first** if the ended conversation turns out to matter, and it should be
designed with the replay work rather than bolted on before it.

**A member with no permission and no party running sees nothing at all.** No
heading, no empty section, no placeholder. Watch parties are simply not part of
their sidebar until one exists.

### Three decisions, settled

Rafael was asked about these and said "i'll leave to you". They are written
down so the next person inherits the reasoning instead of relitigating them.

**1. The room stays unlisted and reused.** It is never in the sidebar, and one
server has one of them, found or created on demand and adopted if it already
exists. The alternative considered was a fresh channel per party, which reads
more naturally ("this party, this room") and was rejected because it leaks: a
channel row, its overwrites and a chat history per press, so a server that runs
a film night every Friday accumulates a year of dead rooms. Reuse also gives
the cardinality the sidebar block assumes, since the partial unique index
allows one active party per room and therefore one live party per server.

**2. The header keeps the internal room name, with the party's name beneath
it.** The channel header and the composer say `watch-party`; the party bar
directly under them says "Cinemoon: sessão coruja". That looks like a mismatch
and is deliberate. Every channel in this app is a slug (`#general`,
`#off-topic`), so `watch-party` reads as what it is: the room where watch
parties happen, which is also true between shows when no party exists to name
it. The alternative was renaming the channel to the party on every create,
which means slugifying arbitrary names ("Cinemoon: sessão coruja" becomes
`cinemoon-sessao-coruja`), mutating the channel on every show, and leaving the
last party's name on a room that is now empty. If this is ever revisited, the
better fix is a display override for this channel type rather than a rename.

**3. Ending a party leaves nothing behind, for now.** No recap card, no message
in a text channel. The conversation stays in the room, is not deleted and
remains searchable; it is simply no longer reachable from the sidebar once the
block goes.

This is the weakest part of the feature and it is a scope decision rather than
a design one. A recap ("Cinemoon, 47 minutes, 32 people") wants to be a system
message, and this repo has no system-message kind: the only way to post one
today is from a user's account, which would be a message they did not write.
The same wall was hit deciding how to announce an options change mid-party.
Inventing that kind inside this PR would be scope creep on a change that is
already large, and the recap should be designed with the replay work
(`keep_replay` on `hls_sessions`) rather than bolted on before it. **This is
the first thing to revisit** if the ended conversation turns out to matter.

### The journey, screen by screen

1. **Criar watch party**, the one control at the top of the sidebar, for
   people holding START_WATCH_PARTY. Asks for one thing: the name. Optionally a time, which is the fork between
   a private draft and an announced session.
2. **The setup surface** (`draft`). The host's own preview on the left, the
   options on the right: name, who can talk, slow mode, reactions. Nothing is
   broadcast, and the streaming notice is raised here, where it can still
   change the decision. `getDisplayMedia` runs **here**, and the same `MediaStream` is
   handed to the call at go-live (`ScreenCaptureIntent.stream`), so what they
   approved and what goes out are the same capture rather than two different
   ones.
3. **Ir ao vivo**, one button in a bar that says, in the warning tone, that
   nothing is going out yet ("Ainda não tá no ar"), and three things in this
   order: the party's
   state changes, the host takes a seat in the room, the capture goes on the
   stage. State first on purpose: if the share fails, the party is live with
   nothing on screen and the panel says so in words. The other order would
   broadcast a picture from a party nobody has been told about.
4. **The sidebar block**, above the categories: the party's name (not the
   channel's), the host's face and a live pill (`components/watch-party/live-pill.tsx`: the
   pulse is on the dot, never the text, and only under `motion-safe`, so
   reduced motion leaves a badge that still reads as live). The block IS the
   button, so
   there is no chip inside it; it had one, in red, and both halves of that were
   wrong. A button inside a button is a second target for the same action, and
   red in this app means destructive (Encerrar, Banir). The bordered card that
   lights up on hover is the affordance.
5. **The viewer**: one click anywhere on that block selects the channel, the
   watch stage mounts, the HLS plays. No microphone, no seat, no second click.
   Joining the call is a separate button on the stage.
6. **Encerrar**, or the host's grace window expiring.

Watching is not a call for viewers. Select the channel and the HLS plays; the
host's LiveKit publish is an invisible pipe while the show is live. Encerrar
leaves that pipe so leave-voice chrome does not linger. Friends who want to
talk use a normal voice channel.

### The strip that sends people here (2026-10-05)

The sidebar block is the only way the app told a member a party was live, and the
night a brand-new server ran its first film in a plain voice channel
(2026-10-04, Filminho) forty people sat in the call while the rest of 86 members
asked in `#general` where the movie was. Behind the runtime flag
`watch_now_banner` (per server, off by default) a live party, and a share in any
voice channel, is now a strip above the conversation: who, where, how many, one
`Assistir`. For a party the tap is `handleWatchLiveParty`, which is the sidebar
block's own path: selecting the channel IS watching, no seat and no microphone.
The strip reads `watchParties.byChannel` (live only) and the `channel-live`
`watching` count, so it shows the same number as the stage and, with
`watch_party_server_audience` on, the server's. A party the person cannot view is
never in that map. `docs/plans/WATCH_NOW.md`, `client/src/lib/watch-now.ts`.

### One surface owns the pane

A watch party channel mounts three stages into the same slot: `WatchPartyPanel`'s
own surface, the seatless `WatchChannelStage`, and `VoiceChannelStage`. Two of
them used to ask disjoint questions about that slot. The panel asked
`watchPartySurface` ("what is this party, to this person"). The stage asked only
"is there a playlist on this channel and am I out of the call", which knows
nothing about the party and nothing about who is looking. On a channel that
still had a stream going out, both answered yes.

Reported from production on 2026-09-18, and it reads exactly like a permissions
bug rather than a layout one: *"sometimes when starting a party it shows the
host the viewer UI"*. The server keeps one hidden room per server, so the second
party of a night lands in the same channel as the first. Press Criar watch
party while the previous egress is still finishing, or while a co-host is
presenting, or on a share that outlived the party it belonged to, and the draft
opened underneath the audience picture: the host's private setup surface was in
the document and not on the screen, and "Escolher o que compartilhar" could not
be clicked at all.

`watchPartyPanelOwnsPane` (`client/src/lib/watch-party-pane.ts`) is the one
answer both stages now read. It is derived from `watchPartySurface` rather than
restating its rules, and it adds the one thing the panel knew privately: which
of those surfaces actually *fills* the pane, as opposed to drawing a bar. A
draft, a scheduled card, the empty stage and a live party with nothing on screen
yet all fill it, so the audience stage stands down for them. A live party with a
picture does not, so the pane is the audience stage's exactly as before. The
mini player is exempt: it is in some other channel's pane by definition.

One rule beside it, same shape: the holding screen's host-side copy asked for
`viewerRole` **and** START_WATCH_PARTY on the channel. A co-host is any member
the host promoted and need not hold the bit, so the person running the party was
told, about themselves, to hang in there while the host set it up. It asks the
role alone now.

### The layout

The watch stage uses the SAME split machinery as a call: `lib/call-split.ts`
and `components/layout/call-split.tsx`, not a second implementation. So a watch
party gets the stacked and side-by-side arrangements, each with its own
remembered fraction, the same draggable divider with the same pixel minimums,
and the same toggle in the channel header. The shared `side` default (0.62)
stands: no watch-party-specific number was introduced, on Rafael's call.

The one change that made it work was `strongestStageShape`. `stageShape` drives
the divider and the toggle, and it was last-write-wins from a single callback.
A watch party channel mounts three stages at once (the party panel, the watch
stage, the call stage) and each reports as it appears and disappears, so
whichever went away could flatten the pane with a "none" that was only ever
about itself. The pane takes the strongest claim now: a stage that has gone
cannot outvote a picture that is still there.

**`strongestStageShape` was necessary and it was not sufficient.** It settles
which SHAPE the pane is in when three stages claim it; it says nothing about
who owns the stage's HEIGHT. `CallSplit` reports that up as
`CallSplitState.active`, and `App.tsx` passed it to `WatchChannelStage` and to
`VoiceChannelStage` and not to `WatchPartyPanel`. Both of those draw
`fill ? "h-full min-h-0" : "h-[68svh] min-h-[280px]"`; the party's four
pane-filling surfaces (the empty stage, the setup preview, the scheduled card,
the live waiting placeholder) were `h-[68svh] shrink-0` with no way to be told
otherwise.

With both panes drawn nobody notices: 68% of the window is close enough to the
pane that it reads as deliberate. **Put the chat away and the two numbers
separate.** Measured at 1440x900 on 12 Sep 2026: the pane handed the stage slot
803px of an 819px pane, the setup surface kept insisting on 612, and the host
got their preview, the Ir ao vivo bar stranded in mid-screen, and a 191px band
of empty pane under it with the restore strip at the bottom. Rafael, hosting on
production: "hid the chat and got this bugged UI". The collapse persists, so it
is also the state the app LOADS INTO on the next reload.

Two things fix it and the second is the durable one. The surfaces take `fill`
like their two siblings, so the disagreement is gone. And the stage pane now
clips whenever the pane owns the size (`fills && "overflow-hidden"`, where it
used to be `sized &&`): `sized` requires `collapsed === "none"`, so the ONE
state in which the stage is handed the whole pane was also the one state with
no guard on it, and a child that got its height wrong ran out of the bottom and
painted over the restore strip. The pane is the thing that measured itself, so
the pane holds the line.

Pinned in `client/e2e/watch-party.spec.ts` ("the setup surface fills the pane
when the chat is put away, and after a reload"), which asserts BOTH directions
against the pane and repeats every assertion after an F5. The direction matters:
the existing collapse test in `call-split-layout.spec.ts` asserted
`paneHeight - stageHeight <= 24`, which a surface OVERFLOWING its pane passes
with a negative number.

**The collapse control is furniture now.** "btw the hide chat button is so
small", from the same session. It was `opacity-0` until the pointer reached the
boundary and 32x8 CSS pixels once it got there, which is a control you have to
already know about to find, and on a touch screen there is no hover at all. It
is painted at rest, 48px along the boundary, filled rather than transparent,
with a hit area 8px into each neighbour. The 8px cross axis does not move:
that is `CALL_SPLIT_DIVIDER_PX`, and every clamp in `lib/call-split.ts` is
computed against it.

Side by side also exposed a layout bug worth recording, because it is the
narrow-column version of the one the sidebar block had. The live bar put the
party's identity, the viewer count and three buttons on one row; at 62% of a
laptop pane that clipped **Encerrar** against the divider, which is the one
control a host must always reach. The bar wraps now, the count moved into the
identity line where it is information rather than an action, and the identity
carries a real minimum width so the actions wrap to their own row instead of
the party's name truncating away to nothing.

**The AUDIENCE's column is not the same number any more, and that reverses a
decision recorded above.** The shared `side` fraction (0.62) is what a call
and the seated watch-party surface both use, and it is a *proportion*: on an
ultrawide monitor a 38% chat column is well past 700px, which is nobody's
idea of Twitch. A seatless viewer — `WatchChannelStage`'s picture, and the
"has not started" / "it ended" cards `WatchPartyPanel` draws in the same
slot — now gets its own default, `watchAudienceSide` on
`CallSplitPreference`: the chat is pinned to `MIN_WATCH_CHAT_WIDTH_PX`
(340px), computed fresh against the live pane width
(`watchAudienceDefaultSide` in `lib/call-split.ts`) rather than frozen into a
stored fraction, so widening the window grows the FILM and not the column
beside it. `kind: "watch-audience"` is the new third `CallSplitKind`,
alongside `"watch"` (the seated surface, unchanged) and `"call"`; the two
watch kinds still share one stored orientation (`watchOrientation`, and the
header's side-by-side/stacked toggle), so a person who flips it while
watching does not have it flip back the moment they take a seat, or the
other way round. Once a viewer actually drags the divider,
`watchAudienceSide` behaves exactly like `side` from then on: a stored
proportion, because dragging is expressing a ratio rather than asking for the
fixed column back. On phones the pane still falls back to stacked exactly as
before — `MIN_WATCH_CHAT_WIDTH_PX` is the floor `splitAvailable` tests
against either way — and native fullscreen still empties the chat's column
entirely (§"Fullscreen, cinema not a chat column"), unaffected by any of this.

### Knowing you are not live yet

On 12 Sep 2026 a host on production told a room he was live while the server
reported `sharingScreen: 0` and no transcode running. He had created the party,
picked a window and was looking at his own capture. Everything on that screen
was working exactly as designed, and he was wrong about the one fact that
matters. On the Saturday this exists for, that is the difference between an
audience watching and an audience staring at nothing while the host believes it
is working.

The only thing that had said otherwise was `watchParty.setup.heading`, rendered
as 10px uppercase grey in the corner of the preview. That is the visual
language of a watermark, and a watermark is read as decoration.

Three changes, and the third is the one that generalises:

1. **The badge on the preview is a status light.** A pill with a dot, in the
   warning tone, at a size that is read rather than skimmed. Deliberately the
   same shape as `LivePill`, which it is the opposite of.
2. **The bar under the setup surface is a state, not a footer.** It leads with
   "Ainda não tá no ar" in the warning tone and the button that changes that is
   at the end of the same sentence, so reading the state puts the remedy under
   the pointer. It disappears the moment it stops being true, which is what
   makes it a state rather than a decoration.
3. **That bar cannot be pushed out of view.** It is `shrink-0` under a row that
   is `min-h-0 flex-1`, inside a surface that now takes its height from the
   pane. The settings column and the co-host list scroll inside the row above;
   the bar never moves. Before this, the host's own screenshot showed Ir ao
   vivo only after scrolling, under a co-host list long enough to push it away,
   and the co-host list was the whole membership (see §The options).

The rule behind all three: **a control that decides whether an event happens
does not live at the bottom of a scrolling column, and the state it changes is
worth a sentence rather than a badge.**

### The room has to be visible, or the whole audience is locked out

The worst defect this feature has had, found on production web on 12 Sep 2026
and reproduced in a browser the same day.

`findOrCreateWatchPartyRoom` creates the room with `createChannel` and no
overwrites, so its visibility falls through to whatever @everyone carries at
the SERVER level. A community that does not put VIEW_CHANNEL on @everyone and
hands it back per channel instead is an ordinary Discord-shaped setup, and a
likely one for a server with two thousand members. On such a server the room
is created invisible to everybody except the staff.

What that looks like, measured against a server configured exactly that way:

| | before | after |
|---|---|---|
| the room in a member's `GET /channels` | absent | present |
| `GET /api/servers/:id/watch-parties` for them | `[]` | the party |
| the sidebar block | never appears | appears |
| a deep link to the room | **redirects to #general** | opens the party |

So the entire audience is locked out, silently, while the host sees a
perfectly normal live party from the inside. It is the shape this repo keeps
hitting (pitfalls 9, 12, 13): working and silently not working look identical,
and the difference only shows up on the day of the show, from the outside.

**The intent was always that the room is ordinary.** The options panel says so
to the host in as many words: who can watch is "everyone who can already see
the channel. To make it private, make the channel private." A room nobody can
see is not that sentence being honoured; it is that sentence being false, on a
channel that is never listed and therefore has no settings entry point to fix
it from.

So the room is created with an explicit @everyone **allow** of VIEW_CHANNEL.
Two things about that are deliberate:

- **Only on create.** `findOrCreateWatchPartyRoom` ADOPTS an existing
  `watch_party` channel, and a server that deliberately made theirs private
  meant it. A party starting in it is not a reason for this function to
  overrule a policy decision that is not its own.
- **An allow, not a base permission.** `channel_viewable` applies the
  @everyone overwrite first and per-role and per-member overwrites after it, so
  a role that denies VIEW on this channel still wins. What this removes is the
  accidental case only: a room nobody was ever denied and nobody can see.

It goes through `upsertChannelOverwrite`, which also bumps
`permissions_version` and invalidates the server's audience cache. Without
that bump every already-connected seat keeps its resolved permissions and the
room stays invisible to everybody currently online, which on the night of a
show is indistinguishable from the fix not existing.

Pinned by "makes the room visible to a plain member on a server whose
@everyone cannot see channels by default" and "does not re-open a watch party
room somebody deliberately made private" in
`server/src/services/watch-parties.test.ts`.

**Two things this does NOT cover, stated rather than hidden.**

The QG is not affected: its @everyone does carry VIEW_CHANNEL, checked
read-only against production. So this is a real defect for other servers and
it is NOT the cause of the production report that led to finding it. What
that report was is still open.

And on such a server a non-owner holding START_WATCH_PARTY is refused 403 when
creating a party, because the bit still resolves through a channel they can no
longer see. That is arguable rather than obviously wrong (you cannot act in a
room you cannot enter) and it is a separate question from the audience one.

### Arriving by link is its own code path, and it had no test

Every client assertion in this feature used to reach the party by clicking the
sidebar block. That is ONE path, `handleWatchLiveParty`, which refetches the
channel list when it does not recognise the id, and it papers over the other
one: `applyChannelRoute` looks the id up in `GET /channels`, and when it is not
there it sets "That channel no longer exists or is private" and lands the
person on the first text channel. On a link-driven Saturday that is the whole
event, and it is exactly what the report above described.

`client/e2e/watch-party.spec.ts` now covers both arrivals a real audience
uses, neither of which clicks anything: straight at the room's URL, and a
reload while on it. Both assert the URL did not change, that the party is on
screen rather than the "Pick a channel" empty state, and that the sidebar
block survived. Broken on purpose by making `applyChannelRoute` skip a
`watch_party` channel; both failed.

### A viewer cannot join a watch party

Rafael, shown a version of this that had cut three join controls down to one
quiet one and labelled its consequence: *"NO. A VIEWER CANT JOIN A WATCH PARTY
BRO"*. He is right, and the earlier fix was still the wrong shape.

**Not disabled, not quiet, not explained. Absent.** Demoting a control and
writing an honest label for it ("Entrar só ouvindo") is a way of keeping
something that should not be on the screen: it still says joining is a thing
an audience does, and it still costs every reader the moment it takes to
decide against it. A watch party has an audience and it has the people running
it. The audience watches. That is the whole interaction and it needs no
control.

The seatless path exists exactly so it needs none. Watching is a socket. A
seat is a LiveKit participant and forwarded streams, against a measured
envelope of about 600 interactive users versus an effectively unbounded HLS
audience. Before this, a viewer with a picture playing was offered that seat
**three times on one screen** (the channel header, the party bar and the watch
stage, two of them in the primary fill) by three components that did not know
about each other, each correct on its own.

**Who still gets it, and why each one:**

| | offered a seat | why |
|---|---|---|
| host, co-host | yes | they run the show and have to be able to get back into their own room after a reload or a dropped call |
| START_WATCH_PARTY on the channel | yes | they run parties here, so the room is theirs to get into whether or not this one is theirs |
| invited up to speak | yes | being invited up is precisely the permission to talk, and it is useless without a way in |
| manager | **no** | MANAGE_CHANNELS ends and edits somebody else's party. It does not perform in it |
| everybody else, voice off | **no** | they watch |
| everybody else, **voice on**, not yet invited | **no** | they get "Pedir para falar" instead, never a seat — see the note below |

**2026-09-13 (Rafael's "the audience never joins a call" decision) narrowed
the last row.** It used to be a straight "yes": the host asked for a room
that talks, and a setting that opened voice and offered nobody a way in was a
setting that did nothing. That is still true of the DOOR — `mayTakeWatchPartySeat`
below is unchanged, and `join-voice-room` still lets a plain viewer in the
instant Voz is on, because the server must not be narrower than the switch
promises. It stopped being true of the BUTTON: the bar no longer draws
"Entrar na call" for a plain viewer just because voice is on. What it draws
instead is "Pedir para falar", the same raise/lower hand `invited` mode
already had, now for every stage mode. Only once the host brings somebody up
(`stage.invited`) does that person see an actual way in, worded "Entrar no
palco". Six friends watching a film still get there in one click each — Voz
on, then Pedir para falar, then the host taps their name — it is one more
step than before, and it is the step that keeps a transmission from reading
as a call.

`stage.invited` is public on the wire and always has been (`presentStage`: who
is UP is public, who is ASKING is not), so this is the party's own answer
rather than the client guessing. `WatchPartyPanel` takes a `currentUserId` so
an invited guest can recognise themselves in it.

**And the same function draws the control and refuses the join**, because a
removed button is a convention and not a model, and two copies of one rule is
how a button that does nothing gets shipped. `join-voice-room` asks
`mayTakeWatchPartySeat` and refuses everybody this table refuses,
plus nobody it does not: START_WATCH_PARTY, the host, the co-hosts and the
invited get in, the manager and the audience do not. It is decided on the
party's own row rather than with a permission bit, for the reason in §"A watch
party has no voice by default". A party whose host turned voice ON is an
ordinary voice room again and the gate steps out of the way.

**The listen-only warning went with the control**, and so did
`watchPartyJoinIsListenOnly` in `packages/shared` and its tests. Everybody who
can still see the button can speak once they are in, so a warning about a seat
that cannot would now be false. Work deleted rather than kept.

**And the copy that described the absence.** The stage bar was headed
"Assistindo sem entrar na call". Rafael: *"'Watching without joining the call'
how's that even a thing in watch party lol."* It described the implementation,
which is a voice room with an HLS audience attached, and framed the thing
everybody came for as an abstention from a thing that is no longer even on
offer. Nothing replaced it: a playing film is unusually good evidence that
somebody is watching a film. The row keeps the two facts that are not
derivable from looking, how many people are here and how far behind live they
are, and a quiet "Parar de assistir" that is honest that stopping means
leaving the room.

**What a plain viewer's party bar holds now**, measured: the party's name, the
live pill, the host, the audience count, and zero buttons. That is a title
bar, not an empty container, and it is the only place on screen that names the
party (the channel header says `watch-party`). The count stays because when
the picture has not started there is no stage bar under it, so it is not
always a duplicate.

**The assertion that keeps it that way is a zero.** "One" was satisfiable by
any of the three surfaces surviving; zero cannot be satisfied by accident. "a
plain viewer is offered no way into the call, anywhere" counts every visible
control on the whole document, names each of the three surfaces individually
so a regression says which one came back, and checks the party surfaces that
SHOULD be there so a zero is never "nothing rendered".

### Fullscreen, cinema not a chat column

A watch party is a film, and people watch films fullscreen for two hours. The
player used to keep the split: native `requestFullscreen()` on the pane, but
chat still owned a column of the screen. That is fake fullscreen. Rafael
again: the film should look like Twitch — the picture fills the monitor, and
chat is a hover/hotkey overlay if you want it, not a layout.

`components/voice/watch-fullscreen.ts` still takes the **split pane**
(`[data-call-split]`). Element fullscreen only paints that element's subtree,
so the transcript has to stay in the tree for the overlay to work. Taking the
`<video>` would be a film with no way back to chat without leaving.

Cinema restyles the pane (`data-watch-cinema` in `index.css`): the stage is
`position: absolute; inset: 0` on a black letterbox (`object-fit: contain` on
the film), the divider is gone, and `[data-call-split-chat]` is `display:
none` until the overlay toggle (or `c`, while not typing). Overlaying chat
does not shrink the video.

The refusal path is unchanged: an Electron shell can answer neither way, so a
`false` still owes a filled viewport. The fallback is in-page `expand`
(`data-watch-expanded`) plus the same cinema layout, with Escape wired by
hand because in that mode the browser is not holding it. iPhone still uses
the native HLS player.

Seated viewers on the cinema stage (`CinemaStage`) take the same path. The
control bar autohides after the pointer rests, the way the call stage's
share chrome already does (`useIdleChrome`).

**One honest gap.** The party's chrome (the bar with Encerrar, the options)
is drawn ABOVE the split, so it is not inside the fullscreen element and is
not visible while fullscreen. Escape or the same control brings it back.
That is the correct trade for a viewer and worth revisiting for a host who
wants to end a party without leaving fullscreen.

### A preview on the sidebar block: asked for, costed, not built

Rafael's idea, and worth writing down with numbers rather than a yes or a no:
*"maybe we can add a low quality preview on hover or something"*, on the block
at the top of the sidebar, so somebody can glance at what is playing before
committing to opening it.

It is a genuinely nice idea and the obvious implementation is expensive in
exactly the wrong direction.

**What a live preview would cost.** A hover would have to start an hls.js
session: a playlist plus at least one segment. The playlist is not a static
file here, it is `hls-playlist-proxy.ts`, which re-signs every segment line
into a presigned URL **on every request**, so a hover is API processor time
and a signing round trip, not only bucket egress. A 720p segment is roughly
0.9 MB. The block is rendered for every member of the server who has the app
open while a party is live, which for the QG is thousands of people, and the
cost lands on the one resource the seatless path exists to protect. The
arithmetic is the wrong shape: **cost proportional to curiosity, paid by
people who are not watching**, at the moment an event is starting and the
audience is at its most restless.

**The cheaper approximation, if this is ever wanted.** A poster still, written
by the egress on a slow timer (LiveKit can emit an image output beside the
segments), a few KB, cacheable, and refreshed every fifteen or thirty seconds.
That is cost proportional to the number of LIVE PARTIES rather than to the
number of hovers, which is the only shape that survives a full room. It needs
an image output on the egress, somewhere in `hls_sessions` to hang the key,
and a cache header, so it is real work and it is not blocked on anything.

**Not before an event.** It touches the egress and the bucket, which is the
path the show itself runs on, and the block already carries the party's name,
the host's face and a live pill. The gap it closes is small and the thing it
risks is the broadcast.

### The control bar that reportedly never fades: not reproduced

Rafael, from a live party: *"also this is always there... doesnt disappear"*,
about the call's control cluster over the picture.

`hooks/use-idle-chrome.ts` already implements exactly this: three seconds of
stillness fades the bar, any pointer move, key or focus brings it back, a tap
toggles it on touch, reduced motion switches the fade for an instant toggle,
and a hidden bar swallows the first press rather than taking
`pointer-events: none`, so it can never be pressed by accident and can always
be woken.

**It could not be reproduced locally**, in either role: in a mesh watch party
on 12 Sep 2026 the chrome went to `opacity: 0` after about five seconds of
stillness both for the presenting host and for a viewer who had taken a seat,
and `dm-call-screen-share.spec.ts` covers the same behaviour in CI. Two
explanations survive, and neither is guessable from here:

- **The pointer was resting on the bar.** `barHovered` is in the `pinned` set
  by design, and a pointer parked at the bottom of the screen is an ordinary
  film-watching posture.
- **`hasVideo` was false.** The fade is enabled by `anyVideo && !collapsed`,
  and `hasVideo` counts local camera, remote cameras and
  `screenSharePeerIds`. A room state where that is empty while a picture is on
  screen would pin the bar open over it.

Worth reading the second one against a real LiveKit room before changing
anything, because a fade that is loosened on a guess is a hang-up button that
disappears while somebody needs it.

### Three controls the host and the viewer asked for

**Fit or fill, on the player.** The app already had both behaviours and a
documented reason for the difference: a camera is a face and is better cropped
(`object-cover`), a shared screen is content and is better whole
(`object-contain`). The watch stage is the case where neither default is
obviously right, because the pane's shape almost never matches the source's: a
16:9 film on whatever is left after the chat, the roster and the split is
letterboxed more often than not. So the player carries a toggle, beside the
quality menu and the volume in the one control cluster it already has.

It is a THIRD kind in `lib/video-fit.ts` (`watch`), not a reuse of `screen`.
The question is the same but the context is not: a `screen` tile sits in a grid
where a crop eats a toolbar, and the watch stage owns a pane where somebody may
quite reasonably want the bars gone. Sharing one value would make a choice in
one place silently change the other, which is the mistake the two existing
kinds were split to avoid. It defaults to `contain`, so nothing about a first
render moved, and ordinary call tiles are untouched.

**Hiding a pane** is not this branch's work. It landed separately as PR 403
(`collapsed: "none" | "stage" | "chat"` on `CallSplitPreference`, chevrons on
the divider, a full-edge strip to restore), from the same QG request, and this
branch was building the same thing at the same time. Main's version won on
merge: same type, same values, same `resolveCollapsed`, same
hidden-not-unmounted rule. Nothing was lost and nothing is duplicated.

What this branch does add to the split is **`strongestStageShape`**. `stageShape`
drives the divider and the side-by-side toggle and was last-write-wins from a
single callback, which is fine while one stage can be mounted. A watch party
channel mounts three at once (the party panel, the watch stage, the call
stage), and each reports as it appears and disappears, so whichever went away
could flatten the pane with a "none" that was only ever about itself. The pane
takes the strongest claim instead: a stage that has gone cannot outvote a
picture that is still there. A plain call never hits this, which is why PR 403
did not need it.

**What the host is transmitting.** `components/watch-party/watch-party-transmission.tsx`,
host and co-hosts only, never viewers. Assembled from what already existed
rather than recomputed: `OutboundVideoReadout` for what leaves the machine
(it already knows how to tell a ceiling the ROOM imposed from one the LINK
imposed), `LiveHlsStream.topHeight` for the tallest rung the ladder actually
started (PR 376) and `delaySeconds` for the lag, `useShareUplinkStrain` from
PRs 340 and 370 for whether the uplink is losing, and the party's own audience
count and `wentLiveAt`.

Collapsed by default. The one line is what the ROOM is getting and how many
people that is, because the question a host glances at this to answer is "is
what I am sending arriving". The detail is one press away for when the answer
is no.

One honest gap, stated rather than stubbed: `useShareUplinkStrain` is mesh-only
by design, because on the SFU the stats it reads mean something else and it
would blame a healthy uplink, which is the bug PR 370 fixed. A watch party big
enough to matter is on LiveKit, so the strain line will not appear there.

### Why the viewer entry changed

Rafael reported that a second browser could not get in as a viewer. Reading
the code found three things stacked, all of which had the same symptom:

1. **Nothing live was rendered as nothing at all.** `WatchChannelStage`
   returns `null` when there is no stream, and its "the stream ended" copy
   only fires for someone who had previously seen one. A viewer who arrived
   before the host started sharing, or into an environment where the egress
   could not start, got a blank pane with no words on it. The panel now says
   "A watch party começou" and what to expect, and says something different to
   the host ("compartilha uma janela").
2. **The only prominent button on the row joined the call.** Watching looked
   like it required a call, and the double-click-to-join rule (#360, #363)
   made it look like it required two clicks. The row's button is now
   **Assistir** while a party is live, and it *selects* the channel, which is
   what mounts the watch stage. Joining the call is separate and deliberate.
   The button reverts to Entrar when nothing is live, because then the reason
   to be in the room is to talk.
3. **The dev bypass signs every browser in as the same account** unless
   `pqp:dev-user-suffix` is set. Two windows are one person, and a two-person
   feature looks broken rather than untested. This one is a testing trap, not
   a product bug, and it is already in CLAUDE.md.

The likeliest single cause of what he saw is (1) compounded by his local
environment: with `LIVEKIT_URL` empty and no `LIVE_HLS_*`, no egress can start
at all, so there is never a stream and the old code drew nothing. The change
here does not conjure a picture out of a mesh room, but it does stop the
silence.

### The mini-player, and why it is a DOM move

A seatless viewer who wanted to read another channel had to choose. The watch
stage is mounted by the SELECTED channel (`WatchChannelStage` in
`client/src/components/voice/watch-stage.tsx`), so clicking anything else
unmounted it, destroyed hls.js with it, and coming back cost a fresh attach, a
fresh ladder negotiation and the buffering that goes with both. That is the
same cost `shouldAdoptHlsSource` exists to avoid on a restamped URL, paid on
every click in the sidebar.

So the surface is now mounted **once**, at the root of `App`, and portalled
into a host element that is physically moved between two homes
(`client/src/components/voice/watch-dock.tsx`):

- the **stage outlet** inside the channel pane, while the watch channel is the
  open one. `WatchStageOutlet` is a `display: contents` slot, so the pane
  measures exactly the box it measured before any of this existed.
- the **dock anchor** at the root of the app, while the viewer is anywhere
  else: another text channel, a DM, Baú, another server.

`appendChild` re-parents a node without destroying it, and because the move
happens inside one synchronous task the `<video>` is back in the document
before the HTML spec's "removed from a Document" step runs its pause. Same
element, same hls.js instance, same buffer. The outlet's rescue is a
`useLayoutEffect` CLEANUP on purpose: React runs those before it detaches the
node being unmounted, which is the only window in which the host can be moved
out of a dying subtree.

`resolveWatchPlacement` is the whole decision, and it is a pure function with
its own tests:

| Placement | When |
|---|---|
| `stage` | the watch channel is the open one, dismissal or not |
| `dock` | another channel is open, the stream is playing, they were watching it, they have not pressed X, and they hold no seat in that room |
| `gone` | anything else |

Two rules in there are the ones that keep it from being a pop-up. **`watched`**:
only a stream that was playing while the viewer had the channel open follows
them out of it, so a party that starts in a room they merely passed through
does not throw a player over their chat. And a stream that **ends** while
docked does not come back if the egress restarts ten minutes later; watching
was a choice they made by opening the channel, and that choice is over.

The mini player is bottom-right, above the composer, `z-40` (under dialogs at
`z-[60]`, beside the call-rating prompt's own corner), ~320px on a desktop and
~240px on a phone, never wider than the viewport. It carries the picture, mute,
**Voltar pra transmissão** and an X; clicking the picture returns too. X is
"not now", not "never": opening the channel again clears it. Everything else a
stage offers, the live badge, the delay badge, fit, the quality menu,
fullscreen, Entrar na call, stays on the stage, one click away. That is what
`layout="mini"` means in `hls-watch-player.tsx`.

### Taking a seat costs the film, so it is asked about

Joining a voice room is joining THAT room, and the docked stream belongs to
another one. A viewer halfway through a party should not lose it to a click on
a channel row they meant as navigation, so while a player is actually docked,
any join of a DIFFERENT room raises a confirm first: "Você vai entrar na voz e
sair da transmissão. Continuar?" Continue joins and takes the mini player down;
Cancel joins nothing and leaves it playing.

`shouldConfirmVoiceJoin` is the rule and it is deliberately narrow. Nothing
docked, no dialog: a viewer who is not watching gets exactly today's
behaviour. Joining the very room being watched, no dialog either, because the
stage takes the picture back rather than losing it. The guard sits on the three
ways a person asks for a seat (the sidebar row, the channel header's Entrar,
and the watch party panel's join-as-audience) rather than inside
`voice.join`, so a host's own Ir ao vivo is untouched.

### Deliberately not done

- **`stageMode` is enforced through the ordinary SPEAK overwrite**, not
  through a new mechanism. A separate piece of work owns per-channel SPEAK
  policy; this rides on it rather than growing a second one. It only ever runs
  for a party whose host turned voice on, which is what keeps that mechanism
  off the ordinary broadcast.
- **Voice absence is NOT enforced with a permission bit.** The parallel move
  would be a CONNECT deny on @everyone, and it is the same mechanism as the
  SPEAK deny whose leftovers caused the change. The seat is decided at the
  door on the party's own row instead, so it goes when the party goes.
- **Turning voice off mid-show does not evict the seated.** New joins are
  refused and existing seats stay. Deliberate, argued above.
- **No quality control yet.** The HLS ladder branch owns what a host may pick;
  when it lands it adds one key to `watchPartyOptionsSchema` and one control to
  `WatchPartyOptionsPanel`. A dropdown that changes nothing would be worse.
- **A change to the options is not written into the chat.** See above.
- **Slow mode is the general chat feature** (`channels.slowmode_seconds`).
  The party only carries the value the host picked so one press applies it.
- **No link from `hls_sessions` to the party row.** Other work is actively
  changing `hls-egress.ts`; the schema comment at the `hls_sessions` block
  still names `channel_session_id` as the eventual join.
- **Native apps are unchanged.** iOS and Android decode `type` as a string and
  see a voice room; they get no create surface, no sidebar block and no setup
  screen. Listed in the per-app to-do at the end of this file.

## The type

## The type

`channels.type = 'watch_party'`. Everything else about the row is a voice
channel: same columns, same overwrites, same voice room on `/ws`, and the
same transport decision, with ONE exception. `resolveVoiceTransport` decides
on `kind` for every rule but live HLS, where it reads `type`: a Track
Composite egress needs the SFU and only a `watch_party` channel can host one,
so only that type is promoted for it (`liveHlsForcesSfu` in
`server/src/voice/transport-policy.ts`). `createChannelSchema` accepts the
type, and gained an optional `topic` (max 200) so the create dialog can take
a short description.

Shared helpers in `packages/shared/src/watch-party-channel.ts`:

| Name | What it answers |
|---|---|
| `isVoiceRoomChannelType(type)` | "does this channel open a voice room" (`voice` or `watch_party`). Use it instead of `type === "voice"`. |
| `isWatchPartyChannelType(type)` | just the new type |
| `canStartWatchPartyStream({ channelType, permissions })` | the ONE gate for the stage (below) |
| `liveStateFromRoster(participants)` | sidebar live state derived from the voice roster |
| `channelLiveStateSchema` / `ChannelLiveState` | the seam the HLS branch fills |

## The bit

`Permission.START_WATCH_PARTY` (bit 23, `8388608`). `PERMISSION_ALL` is now
`16777215`.

Defaults: Admin (ALL), Manager (ALL minus Administrator) and the seeded
Moderator hold it. `@everyone` does not, which is the whole point. Per-channel
overwrites apply like any other bit, so a server can hand the stage of one
channel to a guest with a member overwrite, or bench a mod on one channel with
a deny.

Backfill: `schema.sql` block `start_watch_party_bit_2026_09` (a one-shot on
`data_migrations`) ORs the bit onto every non-everyone role that already holds
MANAGE_CHANNELS, plus every `system_key = 'moderator'` role, and bumps
`permissions_version`. `pqp_ensure_staff_ladder` seeds the new masks for new
servers (Moderator `12927234`, Manager `16777207`).

## The gate

In a `watch_party` channel the stage asks for START_WATCH_PARTY. In a plain
voice channel it still asks for STREAM. Both go through
`canStartWatchPartyStream`, which is called from exactly two server places:

- `server/src/voice/speak.ts` `resolveVoicePublish`, which feeds the SFU
  token grant and the live re-check after a permissions change;
- the join in `server/src/ws/voice.ts`, which sets `peer.canStream`.

`set-sharing-screen` refuses on `peer.canStream` with `screen-share-denied`.
`set-camera` reads the same flag, so an audience member cannot turn a camera
on either (it is an audience). The client hides the share and Watch party
buttons when `welcome.canStream` is false, and shows the row's join button
(`Entrar`) to everyone.

Tests, each proven to fail with the check removed:
`packages/shared/src/watch-party-channel.test.ts` (admin yes, member no,
overwrite flips it), `server/src/ws/voice-watch-party.test.ts` (the same three
through the WS join and `set-sharing-screen`), and a case in
`server/src/voice/speak.test.ts`.

## The seam for the HLS branch

Live state lives in `server/src/voice/hls-egress.ts` as
`LiveHlsStream { hlsUrl, startedAt, presenterPeerId, delaySeconds }`.
`ChannelLiveState` uses the same field names on purpose:

```ts
{ live, presenterPeerId, viewerCount, startedAt, hlsUrl }
```

What landed on the server side (`server/src/ws/voice.ts`,
`server/src/ws/hls-audience.ts`, contract in
`packages/shared/src/live-hls.ts`):

**Two gates on the egress start.** `pushLiveHls` picks the sharer through
`pickHlsSharer`, which asks for `watchParty && sharingScreen && canStream`.

- **The stage gate**, `canStream`. In a watch party that is
  START_WATCH_PARTY (`canStartWatchPartyStream`), so the transcode reads the
  same bit `set-sharing-screen` refuses on.
- **The room gate**, `watchParty`: the seat is in a channel of type
  `watch_party`, resolved from the row at join beside `canStream`. A screen
  share in an ordinary voice channel that happens to be on the SFU (a
  ten-member server, a listed community, an override) starts no transcode.
  Before this gate, any share in any LiveKit room did, which is half of why
  `LIVE_HLS_ENABLED` used to be dangerous to set instance-wide.

It also hands `reconcileLiveHls` the channel's server id (from the audience
cache, no extra query) for the `LIVE_HLS_SERVER_ALLOWLIST` refusal.

**Two frames, one per audience.**

- `voice-stream { channelId, stream | null }`: the room only, as before.
- `channel-live { channelId, stream | null, watching }`: everyone who may
  view the channel, seat or no seat (the roster's `getChannelAudience`),
  when the egress starts, stops or changes URL, and at socket auth for every
  live channel the user can see. This is what the sidebar pill and a viewer
  outside the room build `ChannelLiveState` from; prefer it over the roster
  derivation (`liveStateFromRoster` stays the fallback when no frame has
  arrived). `watching` is viewers without a seat; seats are on the roster.

**Watch mode without a seat.** A client that opened a live channel and did
not press Entrar sends `watch-live { channelId, watching: true }`, and
`false` when it leaves. The server checks `canAccessChannel` (no VIEW: the
frame is ignored, no error), counts the socket and answers that socket alone
with a `channel-live`. The audience hears the new count on the
`ROSTER_AUDIENCE_KEYFRAME_MS` clock (30 s) while the channel is live or
watched, never per subscribe: a wave of arrivals costs the server one frame
per viewer per keyframe, not one frame to the whole server per arrival. The
socket leaves the count on `watch-live false`, on close, and the moment it
takes a seat.

**The token.** Every `hlsUrl` that leaves the server is
`stampViewerStream(stream, userId)`: the playlist proxy path with `?t=`, a
signed token bound to the recipient, the channel and the session
(`server/src/voice/hls-viewer-token.ts`). So both frames are encoded per
socket, never once per room, and a URL copied from one viewer plays for
nobody else. Safari's native player and the iOS app need this; hls.js may
still send the Bearer header instead.

**Belt and braces.** `GET /api/channels/:channelId/live` answers
`{ stream, watching, participants }` after the same VIEW check, for a client
that opens a channel before its socket is up. `stream` is stamped for the
caller.

Tests: `server/src/ws/voice-hls-audience.test.ts` (the gate, the audience,
the count cadence, the token on every path).

**The token outliving a quiet socket (2026-09-12).** The audience keyframe
and a genuine stream change both re-mint a watcher's token, but both are
triggered by something happening — a viewer who never triggers either (an
open tab that is simply part of the channel's "may view" audience, or whose
socket went quiet for a while) could still be holding the very first token
this session ever handed out when `HLS_VIEWER_TOKEN_TTL_MS` (an hour) ran
out. Production logged it as rolling waves of `hlsPlaylistRejected
reason=expired`. Three independent fixes, one per place a token can go stale
without anyone acting on it:

- **Server:** every live session now runs its own clock, independent of the
  keyframe and of any change to the stream — `HLS_VIEWER_TOKEN_REMINT_MS`
  (50 minutes, ten inside the TTL) in `server/src/ws/voice.ts`, wired through
  `createHlsAudience`'s `remintMs`/`remint` (`server/src/ws/hls-audience.ts`).
  It walks only the in-memory `watching` set — no DB-backed audience query —
  so a 500-viewer party is one loop, not a storm; `liveHls.tokenRemintLoops`
  / `tokenRemints` on `GET /api/admin/metrics` are what say it actually ran
  rather than merely deployed (the pitfall-9 shape).
- **Web:** already fixed by the recovery ladder (B1, PR 570):
  `shouldAdoptHlsSource` refuses to re-attach on a restamped `?t=`, and
  `nextFreshPlaylistUrl` captures that restamp into `freshPlaylistUrlRef`
  instead of dropping it. `withFreshHlsToken` (`client/src/lib/hls-playback.ts`)
  swaps that ref's token into every outgoing playlist request inside
  `xhrSetup`, right before it goes out, by re-`xhr.open`-ing with the
  freshest known URL — no re-attach, no dropped buffer, no rebuffer, and it
  already carries the rung-suffix handling a screen-share ladder needs. This
  session's periodic remint reaches the loader the same way the audience
  keyframe restamp always did: as an ordinary `channel-live` frame, which is
  already this same `src`-prop door.
- **iOS / Android:** both already scheduled the same 50-minute proactive
  renewal client-side (`WatchStreamSwap.renewAfter`,
  `WATCH_TOKEN_RENEWAL_MS`), but a hard playback failure (a rejected, expired
  token) could reattach to the exact same stale value it just failed on, if
  the socket had not delivered anything fresher — the "hammering with
  the same expired token" shape production actually showed. Android's
  `WatchPane.kt` was discarding a same-session `GET /api/channels/:id/live`
  refetch outright (`reconnectAttachment` in `WatchSource.kt` fixes that,
  plus a `trustFreshRefetch` flag so the reattach effect does not overwrite
  it with a stale socket-cached value); iOS's `WatchStageView.swift` never
  refetched on a hard failure at all, only re-tried whatever `WatchModel`
  already held (`WatchModel.refreshLive()` plus the bounded
  `WatchFailureRecovery` — 3 attempts / 5 minutes, mirroring Android's
  `HlsWatchdog` — now ask the server first and only fall through to the
  manual "Try again" card once that budget is spent).

Scheduling (built in parallel) attaches to the channel; the sidebar row has a
`TODO(schedule)` where the next session time goes in the idle state.

### Low latency, as a host switch

LL-HLS (`docs/plans/LL_HLS.md`) is a second delivery mode a party can ask for
instead of the conventional ~20s-behind ladder, live in production behind
`LIVE_HLS_LL` (default off) and, once that is on, this server's own
`LIVE_HLS_LL_ALLOWLIST`. The host's control for it is "Baixa latência (beta)"
in the options panel (`watch-party-options.tsx`), beside reactions and slow
mode: host-only, and present only when `GET /api/live-hls/config` says this
server may ask at all (`lowLatency.available`), so a self-host with the flag
off never sees a switch it cannot honour. The preference saves like any other
option, but it only ever reaches the server at the next "Ir ao vivo" — the one
moment `setRequestedHlsMode` writes it (`server/src/voice/hls-remux.ts`)
— so flipping it on a party that is already live shows its own note ("vale a
partir da próxima transmissão") instead of silently doing nothing. The server
still has the final word: off deployment-wide, this server not on the
allowlist, or **no `LIVE_HLS_PLAYLIST_BASE_URL`** — the edge Worker is the
only thing that renders an LL playlist, so an API with no edge front never
picks the mode at all — downgrades the request to conventional without
complaint.

**The delivery mode is stated on the wire, not inferred.** An `ll` session's
`hlsUrl` carries `?mode=ll` (`LIVE_HLS_MODE_PARAM`,
`packages/shared/src/live-hls.ts`) and the stream frame carries `mode: "ll"`
beside it, plus `partTargetMs` so the player sizes its hold-back to the
cadence the remux actually writes at. The Worker serves the LL master because
the request says so; when the remux has not written its first state yet it
answers `503 Retry-After: 1` and the player comes back, rather than being
handed the conventional ladder's master for a ladder nothing is writing.
That last sentence is the whole of 2026-09-15: low latency was enabled four
times, the Worker probed for state, a session 300 ms old had none, and every
viewer got a conventional master and then "A transmissão caiu". A demotion
(§"A low-latency session the remux box gives up on") reaches viewers as a
fresh frame with the conventional URL and mode, because `liveHlsFrameChanged`
(`server/src/ws/voice.ts`) counts `mode` as a change.

### How the web player plays an LL session: whole segments by default (2026-09-23)

The web player no longer loads LL parts by default. It loads **whole
segments from the same LL playlist** (`lowLatencyMode: false`, "LL-lite")
and sits about 8 s behind the edge, governed by `LlLatencyGovernor`
(`client/src/lib/hls-ll-latency.ts`): each stall after startup raises the
target by a second (up to 14 s), a minute without one gives half a second
back, and on segments the player itself plays at 0.95x or 1.05x to move
toward that target, because hls.js runs no rate control of its own with
`lowLatencyMode` off. Parts stay available behind
`localStorage["pqp:ll-parts"] = "1"`, and a parts viewer with three stalls in
a minute or two part-load errors in ten seconds switches to segments in
place (no rebuild; this replaced §4's old "pin", which rebuilt the player at
the conventional ~25 s cushion).

**On segments, the manifest's segment length is a floor (2026-09-25).** A
segments viewer can only load up to the end of the newest complete segment,
and `pqp-remux` closes a segment only on a keyframe, so segments run 5 to
12 s and `EXT-X-TARGETDURATION` (the longest so far) reads 7 to 12. The
target is therefore never under `EXT-X-TARGETDURATION` + 3 s
(`LL_SEGMENTS_FETCH_MARGIN_SECONDS`, capped at 20 s), and the force-seek
ceiling sits a whole target duration above it, because latency is measured
to the edge of the open segment. The rehearsal that found it (one UK
viewer, `TARGETDURATION` 8 then 12, target 8) stalled every one to two
minutes; the lab rig with the real player went from 0.46 to 0.13 s of
stall per viewer-minute at ~5 s segments, and from 1.94 to 0.96 at ~8 to
12 s segments, for about 1.5 to 4 s more latency. A viewer who presses
"Assistir" in the first 12 s of a session (`llStartDelayMs`, read off the
`startedAt` in the playlist path) waits behind the "starting" screen until
the session is 12 s old instead of freezing four times while its cushion
builds (rehearsal: 5.0, 9.1, 9.1 and 4.8 s in the first 30 s; lab go-live
join, four viewers, first minute: 14 stalls and 37.8 s frozen down to none,
for a first frame about 5 s later).

Why, measured on the lab rig (`tools/ll-loss-harness`, the real remux, the
real Worker playlist, the real player in headless Chrome behind jittery
links): part loading froze a mobile viewer 11 to 33 times a minute, while
segments held every profile at under one short stall a minute and 8.5 to
10 s of latency. Two causes, one of them not on the player: **the remux
stamps each rendition's `#EXT-X-PROGRAM-DATE-TIME` from the wall clock the
first part arrived at** (`tools/pqp-remux/internal/ring/ring.go`,
`openedAt`), so the audio playlist's PDT sits ~1.5 s from the video
playlist's for the same media time. hls.js aligns the audio timeline by
PDT, as the spec says it may, and every time its audio part chain breaks it
resumes a part or two too far ahead; the gap controller then seeks over the
hole. Rewriting the PDTs from the media's own `tfdt` on one shared anchor
removed the holes in the lab (mobile, parts: 33 stalls a minute to 0.3).
Until the remux derives PDT from media time, parts on the web stay opt-in.

The fragment timeouts grew with it: 5 s to the first byte and 8 s to
finish, one timeout retry (they were 2 s and 2.5 s, which made a 2.5 s
latency spike fatal). The watchdog's part-stuck nudge now needs eight parts
of silence AND a waiting element, and never applies on segments; the stall
rule holds off while media is still being appended (up to twice its
threshold). The element's `stalled` event no longer counts as a stall unless
the element really cannot play on.

**Reading `medianLatencyMs` on an LL batch (2026-10-18).** The number is
encode-to-paint (`encodeToPaintLatencyMs`): the painted frame's
`#EXT-X-PROGRAM-DATE-TIME`, which the remux derives from media time on one
session anchor, against the viewer's clock. It starts at the remux, not at
the presenter's glass, so it understates glass-to-glass by the capture,
encode and SFU leg (a second or less), and it is not inflated by playlist age.
On segments it should sit at the governor's target: 8 s at the lowest, the
manifest's `EXT-X-TARGETDURATION` + 3 s (up to 20 s) once the remux has
closed a long segment, and that floor never comes back down while
`LIVE_HLS_LL_SEGMENT_CADENCE_DECAY` is off. A 2.5 hour party at 8 to 21 s is
therefore the documented LL-lite behaviour, not a fault. The log line carries
`medianTargetLatencyMs` and `medianLatencyOverTargetMs` since this date: near
zero means the viewer holds where it was told to sit, a large positive value
means it has drifted behind its own target.

## What the stream carries, and what it does not

**The two audiences are not watching the same event, and the host cannot tell.**
This is the most surprising thing in the feature and the easiest to be wrong
about, so it is written out rather than left to be inferred from
`hls-egress.ts`.

| | seated in the room | watching the HLS |
|---|---|---|
| the presenter's screen | yes | yes |
| the screen's own audio | yes | **only if the capture had it** |
| the host's microphone | yes | **yes, since "Meu mic vai no stream"** (on by default; see below) |
| every other microphone | yes | **no** |
| every camera | yes | **the host's, since 2026-09-13, as a second playlist**; everybody else's, no |
| delay | sub-second | about ten seconds |

**The host's voice, since 2026-09-10.** The transcode is still bound to the
share's two tracks; what changed is what the share's audio track *is*. On the
SFU, a watch party share (the tab picker, `preferBrowserTab`) mixes the host's
processed microphone into the display audio in the browser before publishing
(`client/src/lib/screen-mix.ts`), so the egress carries it without knowing. The
separately published microphone is muted while the mix is live, or seated
listeners would hear the host twice. The host's mute button gates the mix too
(it taps the pipeline's output, after the mute gate). The switch is per
computer ("Meu mic vai no stream", Opções), on by default, and the live bar
says which of the four states the mic is in: not in the call, muted, room only,
or everyone. Option 1 of `docs/plans/WATCH_PARTY_STREAM_AUDIO.md`, built.

**Levels and ducking (2026-09-12).** The two branches were summed at unity
into that mix, and a film in a tab sits near full scale next to a processed
mic that does not: the first live test came back "mic works. might need audio
settings cause mic was low compared to video being streamed." Each branch now
has its own `GainNode` before a shared `DynamicsCompressorNode` (threshold -6
dB, ratio 12:1) so the mic can be boosted without clipping the bus: display at
0.7 (-3 dB), mic at 2.0 (+6 dB) by default, both host preferences stored per
browser (`client/src/lib/stream-mix-levels.ts`, mic 0.5-4, display 0.25-1). On
top of that, an `AnalyserNode` on the mic branch ducks the display branch a
further -6 dB while the host is actually talking (RMS above -40 dBFS, 50ms
poll) and lets it back up 600ms after they stop, so a talking host is heard
over the film rather than fighting it. The host gets one control for this,
"Mic no stream" next to the stream-quality picker in the transmission panel
(Mais baixo / Normal / Mais alto, 1.4 / 2.0 / 2.8), and unlike the quality
picker it applies to the RUNNING mix at once — the gain node is already in the
graph, so there is nothing to rebind and no republish. See
`client/src/lib/screen-mix.ts`.

The transcode is a **Track Composite** egress, and
`TrackCompositeEgressRequest` carries one video track sid and one audio track
sid, singular. So `pickScreenTracks` is not filtering a mix, it is making the
entire editorial decision: the screen share, and that same participant's
`SCREEN_SHARE_AUDIO`. Nothing else exists as far as the seatless audience is
concerned.

**A share picked without its own audio is a silent film for everybody outside
the room.** Chrome on macOS cannot capture system audio for a whole screen or a
window at all; only a tab share can, and only with the audio box ticked. The
host hears the film out of their own speakers either way, and the room they are
talking to hears them perfectly over WebRTC, so nothing they can see contains
the fact. On 2026-09-09 Rafael went live with his webcam on and reasonably
assumed it was going out.

**Which is why the server states it.** `LiveHlsStream.hasAudio` is set when the
egress starts, `voice.hlsStarted` carries `audio: "screen" | "none"`, and
`liveHls.silentSessions` on `GET /api/admin/metrics` is the number during a
party rather than a `grep` after one. The host's transmission panel shows it
collapsed as well as expanded, says what to do (share a tab and tick its audio
box), and states what the stream carries and what it does not whether or not
anything is wrong. Adding the audio needs a **new share**: the audio half is
published from the same `getDisplayMedia` capture, so it cannot be added to one
already running, and re-picking changes the screen track sid, which is a
restart the reconcile already handles.

**A silent stream is the host's capture, not a race.** The obvious alternative
explanation is that the egress looks for tracks before the audio half is
published, since `findScreenTracks` returns as soon as it sees the video. It
does not happen: `use-voice.ts` awaits `sfu.publishScreen(stream)`, which
publishes the video and then the audio, and only then sends
`set-sharing-screen`, which is the frame that starts the transcode. The comment
above that call says as much, for a different reason. So `hasAudio: false` means
the capture had no audio, every time.

`hasAudio` is absent, not false, on a session this process **adopted** across a
deploy: the `hls_sessions` row carries the video track sid and not the audio
one. The panel says "not stated" there and warns about nothing, because a false
"your film is silent" during a film that is playing fine teaches a host to
ignore the warning that matters.

**The ten seconds are a broadcast delay and they interact badly with a host who
is also in a live call.** Someone in the room asks a question and the host
answers immediately; the stream audience hears the answer ten seconds after the
host gave it and never heard the question. A host reading chat is reading a
room that is ten seconds ahead of the people they are addressing. That is
ordinary for broadcast and it is worth saying out loud, because a watch party
host is doing both at once. The panel says it in one line.

**The host's voice can also be recorded on its own**, beside the stream and
never in it, behind `LIVE_HLS_MIC_ARCHIVE`. That is a separate file and a
separate switch; see "The host's voice as its own file" below.

**Getting the host's microphone into the stream is a feature, not a fix**, and
it is costed in [`docs/plans/WATCH_PARTY_STREAM_AUDIO.md`](./plans/WATCH_PARTY_STREAM_AUDIO.md):
the recommendation is a client-side mix into the screen-share audio track, which
costs the media box nothing, and explicitly NOT a Room Composite egress, which
LiveKit's own docs price at 2 to 6 CPUs against the 0.51 to 0.88 core this one
measures.

### The host's voice as its own file

**`LIVE_HLS_MIC_ARCHIVE`, off by default.** Nothing above changes when it is
on: the HLS audience still hears the mix, the transcode is still a Track
Composite bound to the share's two tracks, and a viewer cannot tell. What is
added is a **second file**, beside the segments, containing the host's voice
and nothing else, so a clip can be cut later with the film on one track and the
voice on another instead of the two welded together.

**How the voice becomes available at all.** It is not, today: the browser mixes
the microphone into the screen-share audio before publishing, and mutes the
separately published microphone while that mix is live, so there is no clean
voice track on the wire to record. With the flag on, the host's browser
publishes the SAME processed mic node a second time, tapped at `micGain`
(post-gain, post-mute-gate, so the recording says what the stream said and the
mute button gates both), under the LiveKit track **name** `mic-archive`.

**It is a `Track.Source.Microphone` publication, and the name is the whole
contract.** Pitfall 14 is why: `liveKitPublishGrant` sends
`canPublishSources: ["microphone"]` to anybody holding SPEAK without STREAM,
and LiveKit treats a non-empty list as an allowlist that `SOURCE_UNKNOWN` is
not in, so a track published under an invented source is refused by the media
server while the host's own app shows it live. Which makes the receive rule
load-bearing rather than a saving: to every other client this looks exactly
like the presenter's microphone, so **every client drops it and unsubscribes**
— web (`livekit-session.ts`, `TrackSubscribed`), Android (`subscribeIfWanted`
and `onTrackSubscribed` in `LiveKitEngine.kt`), iOS (`didSubscribeTrack` in
`LiveKitVoiceClient.swift`). Filing it would overwrite the presenter's real
voice stream with a duplicate of the same person; leaving it subscribed would
cost every viewer in a 200-person party a second audio stream nobody hears.

**Where the file lands.** `live/<channelId>/<startedAt>-mic.ogg`, in the same
`LIVE_HLS_S3_*` bucket as the segments. Opus in OGG, because a **Track Egress**
does not transcode — it remuxes the published track, and the container is
chosen by the extension. It gets its own `hls_sessions` row with
`rung = 'mic'`, which is deliberately not a name in `LADDER_RUNGS`: the master
playlist and the keep-warm loop both filter the rows to rungs the build knows,
so the archive is invisible to viewers for free, while retention, `keep_replay`
and the cleanup sweep work on the `object_prefix` and know nothing about
ladders. **So the recording is kept or deleted with the party it belongs to,
under exactly the rules that were already there**: the archive's row takes the
broadcast's own `keep_replay` (see "Past broadcasts" below).

**The track shows up late, and that is the normal case.** The browser publishes
it only once the mix is running, which is after the share is published, which
is the frame that starts the session. So the first look usually misses it and
the health monitor is what actually starts the recording, retrying on each tick
for **60 seconds** and then giving up (a host on an older bundle must not cost
a `listParticipants` every ten seconds for the length of a film). It is stopped
with the session, with the share, and with the flag; it is recognised as one of
ours by `reapForeignEgresses`, which would otherwise stop it as a leftover on
the first tick. `voice.hlsMicArchiveStarted` / `voice.hlsMicArchiveStopped`
(with a reason) are the log lines, and `liveHls.micArchive` on
`GET /api/admin/metrics` is the number of live sessions recording right now —
zero with the flag on and `liveHls.sessions` above zero means the hosts'
browsers have not picked up the bundle that publishes the track.

**An archive that ends mid-show comes back in place** (since 2026-09-24, after
a rehearsal's archive egress ended seven minutes into a fourteen-minute show and
the voice download stopped there). Every run after the first writes under its
own name, `<startedAt>-mic-r<its start, ms>.ogg`, never over `-mic.ogg`, and
still under the `mic` row's `object_prefix`, so retention and `keep_replay`
cover every run. What brings one back: its egress ended (a first death retries
in 3 s, a second inside five minutes waits two minutes, the camera's cadence),
the host's `mic-archive` track was replaced, or the presenter came back on a
new peer. Each is `voice.hlsMicArchiveRestartedInPlace` with its `reason`
(`egress-ended`, `mic-track-replaced`, `presenter-reconnected`,
`mic-track-returned`); a death is `voice.hlsMicArchiveDied` with `retryInMs`.
The row's `runs` records when each run started (`base`, ms after `startedAt`;
nothing renders a `mic` row as a playlist). An inherited session still never
starts a FIRST archive mid-film, and the flag going off stops it for good.

**A presenter who is away when the retry runs is waited for (2026-10-17).**
The presenter's page went away, its LiveKit participant with it, and the
archive's egress ended (`hlsMicArchiveDied retryInMs=3000`). The 3 s retry
found no track, and used to give up for good: the window that makes the
monitor look had been closed by the stop, and a returning page publishes
`mic-archive` after its share, so no reconcile saw it either. The retry now
leaves the monitor looking for three minutes (`MIC_ARCHIVE_REJOIN_WAIT_MS`),
and the next run starts as `mic-track-returned`. `voice.hlsSharerVanished`
also says `effectiveGraceMs` now: `graceMs` is the base 5 s, but for a known
presenter the return window (60 s) is what applies.

**Nor does the presenter moving machines** (since 2026-09-25, after rehearsal D
lost its whole voice file). A page reload that lands on the other API replica
takes the presenter out of LiveKit, so the archive's egress has ended by the
time the session is handed over and adopted there. The adopting machine used to
skip the open `mic` row as "not listed" without closing it, and read "a row
exists" as "never another archive": nothing after the reload was recorded, and
since the history only offers a row with `ended_at`, the voice before it was
never offered either ("gravação da voz desligada"). Both adoptions (the LL
companion's `adoptLlCompanionRows` and the ladder's `adoptRunningLiveHlsSession`)
now close a row of the session whose egress is gone, and `inheritMicArchive`
marks a session whose `mic` row exists and is closed as one that recorded: the
new page's `mic-archive` track starts the next run (`mic-track-returned`), and
the monitor looks for that track for a minute because it lands a beat after the
share. `voice.hlsLlCompanionRowsEnded` and `voice.hlsMicArchiveInherited` are
the log lines. An open row a live machine still holds is never continued, so
there is never a second archive on one session.

**The download joins the runs into one file.** "Voz do apresentador" over more
than one run is one Ogg Opus stream (`server/src/voice/ogg-stitch.ts`): later
runs' pages rewritten into the first run's stream (serial, page sequence,
granule, CRC; nothing changes length, so `Content-Length` is still exact) and
Opus silence where the archive was down, so the voice after a restart plays at
the moment it was spoken and still lines up with the film. A run is placed by
its start (from its name, or the row for the first run), never earlier than the
previous one ended. A single run is handed back byte for byte, as before.

**Stitching it back together**, once both files are pulled out of the bucket:

```bash
ffmpeg -i stream.mp4 -i mic.ogg -map 0:v -map 0:a -map 1:a -c copy out.mkv
```

Video and the mixed stream audio from the recording, the bare voice as a second
audio track, no re-encode. `out.mkv` opens in any editor with the two audio
tracks separate, which is the point of the whole thing.

### The presenter's camera, floating over the film

**Since 2026-09-13, "every camera: no" has one exception: the presenter's.**
Owner's framing: the transmission IS the product — screen, voice and face —
and nobody joins a call to get any of it. The table above is otherwise
unchanged, and the mechanism is not a change to the ladder: each rung still
carries exactly two tracks. The camera gets a **second, video-only 360p30
Track Composite egress** beside the ladder, under the same session prefix
(`<startedAt>-cam360p30`), served by the same playlist proxy
(`GET /api/voice/hls-playlist/:channelId/:startedAt/cam360p30`) and authorised
by the same viewer token.

**It is additive, and that is the load-bearing property.** The camera starts
and stops inside the running session and never mints a new `startedAt`. A new
one is a new playlist path, a new token and a new master, so every viewer
re-attaches and rebuffers; turning a webcam on must not do that to five hundred
people. The only thing a viewer sees is `cameraHlsUrl` appearing or
disappearing on a `voice-stream` / `channel-live` frame they were already being
sent, which is why `pushLiveHls` compares that field as well, and `set-camera`
now reconciles the stream too so a webcam turning on mid-party starts its
transcode at once rather than at the next unrelated roster event.

**It is deliberately not a ladder rung.** `cam360p30` (`CAMERA_RUNG_NAME` in
`hls-ladder.ts`) is absent from `LADDER_RUNGS`, so `sessionRungs` never lists
it as a master-playlist variant a viewer's ABR could switch onto and find a
webcam instead of the film, and `adoptLiveHlsSession` routes it to the room's
camera slot (`adoptCameraEgress`) rather than letting it become a 720p30 rung
across a deploy. It is in `reapForeignEgresses`'s `ours` set, without which the
reaper would stop it every ten seconds and the reconcile would start it again
forever, with `liveHls.orphansStopped` climbing and the party looking
perfectly healthy — the same failure shape as pitfall 15 above.

**A dead camera cools off for two minutes and never touches the film's own
restart budget.** Dropping it tells the room, which reconciles, which finds
the presenter's camera still published and would otherwise start another at
the monitor's cadence — a loop, on a box that is already struggling, which is
exactly when an egress dies. `cameraCooldownUntil` is a separate map from
`restartHistory` on purpose: a camera failing must never spend the restarts
that exist to bring the film back, and closing the camera clears the cooldown
outright, so "turn it off and on again" works at once. The camera is also the
only rendition that reopens its own `hls_sessions` row (`recordSessionStarted`'s
`reopen` flag, `ON CONFLICT ... DO UPDATE` instead of `DO NOTHING`): everything
else mints a new `startedAt` on restart, but the camera starts and stops
*inside* one, so the second time it comes back it lands on a row it already
stamped `ended_at`, and without the reopen the playlist proxy would refuse it
(by design) for the rest of the party.

**What it costs.** About 0.2 to 0.3 of a core, estimated from the measured
0.51 (`720p30`) and 0.88 (`1080p30`) in `docs/CAPACITY.md` §2 and charged as
30 % of a rendition (`HLS_CAMERA_MBPS = HLS_RUNG_MBPS * 0.3`).
`decideCameraEgress` refuses it when the ladder plus the camera plus the
WebRTC already on the box would pass the promotion budget — and refuses on the
**box** budget only, never the ladder's: a webcam must never be the reason a
viewer loses a rung of the film. `LIVE_HLS_CAMERA=false` turns it off in one
command with no deploy, and `liveHls.cameraSessions` on the operator dashboard
says how many are running.

**What the viewer gets.** A second, muted hls.js instance (`WatchCameraPip`)
beside or over the film, mounted only in the cinema layout: never inside a
grid tile, which would be a picture in a picture in a picture, and never in
the docked mini player, a 240px box with room for the film and almost nothing
else. A camera that never produces a frame draws nothing at all (no spinner,
no placeholder, no error), and until its first frame the film keeps the whole
stage whatever the layout.

**A frozen camera recovers by itself (2026-09-25).** In rehearsal D the webcam
froze at 13:48:22Z and stayed on that frame for the rest of the show, while
its playlist kept advancing on the server: hls.js never went fatal, and the
camera had no watchdog at all. It now has a small one of its own
(`lib/camera-stall.ts`, `CameraStallWatch`), separate from the film's and much
smaller. While the camera is mounted (still announced, and not hidden, or
hidden but carrying the voice) and the page is visible, playback that has not
moved for 8 s gets one nudge. "Moved" is decoded frames when there is a
picture, because in "separada" the voice keeps `currentTime` advancing under a
frozen face, and the clock for the voice-only shape (`cameraProgress`). The
nudge is `startLoad(-1)` and a seek to the live edge. If the picture is not
moving 4 s after it (`CAMERA_NUDGE_CHECK_MS`; the nudge's own seek does not
count as movement) the camera's own hls.js instance is rebuilt, and further
rebuilds follow 15, 30, 60 and then every 120 s, each with 25 % jitter so a
camera egress hiccup does not become five hundred simultaneous rebuilds. Ten
seconds of forward play resets the backoff. It never asks the server anything,
never draws anything, and never touches the film's player or its audio. A
rebuild hides the corner until the fresh instance paints, which is better
than a frozen face.

**A token restamp never touches the camera's player (2026-09-25).** In
rehearsal E, after the presenter reloaded, the viewer's webcam swapped to a
new blob every 30 s on the wall clock and froze for ~10 s every minute or so,
always at exactly 597 frames. The server restamps `cameraHlsUrl`'s `?t=` on the
audience keyframe, and the camera applied each restamp with
`hls.loadSource(url)`, believing it reloaded the manifest in place. In hls.js
1.7 it does not: a different URL (and a restamp always differs, by its token)
is `detachMedia()` + `attachMedia()` on the same instance, a new MediaSource
with an empty buffer and the old live position state, which half the time
played exactly its twenty-second window (597 frames at 30 fps) and stopped.
The camera now does what the film's player has done since B1.3: `xhrSetup`
swaps the newest token into each playlist request (`withFreshHlsToken`) and
the instance is never touched. The native player (no MSE) has no loader, so
it takes a new `src` only when its token is within 15 minutes of expiring,
judged on the server's clock (the fresh token's mint time against the
attached one's expiry, `nativeTokenRefreshDue`). Separately, every camera run writes the one shared
live playlist and numbers from 0 again, so a run restarted soon after the
last can list a sequence number the player holds under a different segment;
hls.js calls that a media sequence mismatch and goes fatal, and the camera now
rebuilds on it within 3 s of jitter (fatal only, at most every 10 s) instead
of freezing until the stall watch noticed.

**The viewer picks the layout (2026-09-25).** Rafael's four, from one small
control in the player's own bar (`watch-camera-layout`, a `Menu`), offered
only while the presenter's camera is on the stream, so a party with no webcam
has exactly the bar it always had:

| Layout | What it draws | What it costs |
|---|---|---|
| Padrão (default) | The film on the stage, the webcam in a corner (bottom right, movable with the corner button, which comes and goes with the chrome) | Both players |
| Lado a lado | Halves of the stage; stacked, film on top, when the PLAYER is narrower than 36rem (`@container/watch`), which is a phone held upright | Both players |
| Ocultar câmera | The film alone | The camera's player is **unmounted**: no download, no decode. Unless it carries the presenter's voice ("separada"), in which case it stays, drawn as the voice-only corner, because hiding a face must not silence the host |
| Ocultar transmissão | The webcam alone, on the stage | The film keeps playing **underneath, covered**: it carries the party's sound, and detaching it would rebuffer the film on the way back |

Every layout change is a class change on the two elements
(`cameraPipBoxes` in `lib/watch-camera-pip.ts`); no hls.js instance is ever
re-attached by it. The choice and the corner are remembered per browser
(`pqp:watch-camera-pip`, every read and write in `try/catch`, default
"Padrão"); a preference stored by the old click-to-swap reads as the default,
never as "hide the film". **Fullscreen now keeps the chosen layout**: it used
to unmount the camera outright, when a corner was the only way to show one;
with the picker the viewer says what fullscreen shows, "Ocultar câmera"
included. The menu portals into the fullscreen element so it opens there.

**Audio stays on the main stream, always**, and the camera playlist has no
audio track at all (`CAMERA_RUNG.audioKbps = 0`, proto3's "unset"). The two
egresses start seconds apart and run their own segment timers. This
paragraph used to end "expect drift between the face and the film, not
chased further". It is chased now, by the camera and never by the film: see
"The camera follows the film" below.

### The camera follows the film (2026-10-03)

**What Rafael saw.** MoonKase party, 2026-10-03: the film mid-chase, the
presenter's face reacting to something else. "The camera is not in sync with
the stream."

**Why, measured.** Nothing lined the two players up. Each hls.js instance sat
at its own live edge, with its own cushion, its own buffer and its own stalls,
and nothing ever paid a stall back. Measured with the real web player on a
synthetic film and camera that share one timeline and one PROGRAM-DATE-TIME
anchor, reading the frame number burnt into each picture
(`client/e2e/camera-sync/`, `pnpm --filter @pqp/client e2e:camera-sync`, real
Google Chrome; negative is a camera BEHIND the film):

| Scenario | Conventional, before | LL, before | Conventional, after | LL, after |
|---|---|---|---|---|
| Arriving | -1.5 s | -13.6 s | +0.04 s, 0.9 s to sync | +0.08 s, 0.9 s to sync |
| Camera element stalls 6 s | -7.5 s | -19.6 s | +0.08 s, synced as it resumed | +0.08 s, same |
| Camera segments hang 30 s | -15.4 s (once +10.2 s: hls.js jumped it past the film) | -27.0 s | +0.08 s, synced as it resumed | -0.04 s |
| Tab frozen 15 s (Page Lifecycle) | unchanged | unchanged | +0.08 s | 0.00 s |
| "Ocultar câmera", then "Padrão" | -2.7 s | -14.3 s | +0.08 s, 0.2 s to sync | +0.08 s, 0.2 s to sync |

"After" is the median of the last 5 s of each phase, read off the pictures; one
frame is 0.04 s. Over the four runs the camera's rate never crossed the film's
the wrong way (no oscillation), the film's rate and element were never touched,
and each disturbance cost one seek.

Three causes, in order of size:

1. **A low latency party is 13 s apart by construction.** The film plays about
   7 s behind its edge (`LlLatencyGovernor`, segments mode), while the camera,
   a conventional rendition on the LL companion, plays 20 s behind its own
   (`HLS_LIVE_SYNC_DURATION_COUNT` x 4 s), plus the egress's longer pipeline.
2. **Every camera stall is kept forever.** A player resumes where it stopped;
   the film's catch-up (`catchUpPlaybackRate`, `LlLatencyGovernor`) never
   applied to the camera, so each stall added its whole length to the drift.
3. **Arriving picks a different spot in each playlist**: one to three seconds
   on a conventional party, depending on where each egress's newest segment
   happened to end.

**The epochs agree; the startup delay does not matter.** Both conventional
renditions are LiveKit Track Composite egresses on the same box, and LiveKit
stamps `#EXT-X-PROGRAM-DATE-TIME` from the pipeline's start plus running time,
which is when the media reached the box. `pqp-remux` stamps LL segments from
its epoch plus media time, video anchored to the first packet's arrival
(`tools/pqp-remux/internal/session/session.go`, `anchorVideoTimeline`). The
API's proxy and the edge pass both through untouched
(`hls-live-window.ts`, which only synthesises one for a segment that has none).
So the two clocks name the same instant to within the box's jitter, and a
camera egress that starts seconds later has a later EDGE, not a different
clock. No server change was needed. Not verified against a live production
pair: that is the check below.

**What the player does now** (`client/src/lib/camera-sync.ts`, wired in
`WatchCameraPip`). Once a second, and at the camera's first frame, it reads the
wall clock of the frame each player is showing (hls.js's `playingDate`: the
fragment's PROGRAM-DATE-TIME plus the offset into it) and moves the CAMERA onto
the FILM, never the other way: the film carries the sound and the whole
audience's sense of where the show is.

- Under 120 ms apart: nothing. Once correcting, it stops under 40 ms
  (hysteresis, so a reading that wobbles around a line never flips the rate).
  Tight on purpose: the presenter's voice is in the film's audio and their
  face is in the camera, so this is lip sync.
- 120 ms to 1 s: a playback rate nudge on the camera of at most 5 %, around
  whatever rate the film is playing at (the film's own catch-up runs at up to
  1.15x).
- Past 1 s: a seek by the drift, at most once every 4 s and 4 times a minute
  (then nudges only), never closer than 1.5 s to the newest media the camera's
  playlist lists, and only ever toward the film. A film nearer real time than
  the camera can be leaves the camera waiting at that margin, never sped up
  within 1 s of its own edge.
- Only while both are playing and the page is visible. The film's element,
  rate, buffer and hls.js are only ever read. The native engine (no MSE) has
  no fragment clock here and is left as it was.

**The flag, OFF by default.** `watch_camera_sync` (env `WATCH_CAMERA_SYNC`, only
`true` turns it on, per server), served as `cameraSync` on
`GET /api/live-hls/config`. Off, the camera plays loose exactly as on the
release before this one: nothing writes its rate or position and nothing reads
the film's clock (`watch-camera-pip-sync.test.tsx`,
`hls-watch-player-camera-hide.test.tsx`). The rollout: turn it on for one test
server from the dashboard (controles, interruptores, that server's override),
do the check below on a quiet-hour party, then turn it on globally. A tab
already open follows within the 10 minute config refresh, or on focus.
`pqpCameraSync()` in the browser console exists only while it is on, and
answers the live drift, the last decision and how many seeks it made.

The hide button, the chip and the quick toggle below are NOT behind the flag.

**What this cannot fix.** It aligns what the two playlists SAY. A camera whose
PROGRAM-DATE-TIME were wrong would be held wrong (`camPdtErrorMs` in the rig's
server shows exactly that). And the floor is about two frames: hls.js places a
segment with audio by its earliest sample, so the film's frame and the
camera's can read 40 to 80 ms apart when their PDTs agree.

**Native apps.** iOS (`WatchCameraPip.swift`, a second `AVPlayer`) and Android
(`WatchPane.kt`, a second ExoPlayer) run the camera as an independent player
with no alignment, so they have the same drift. Not changed here.

**Check it on a party.** With the flag on for that party's server, open the
party in Chrome on a desktop, press F12, and run `pqpCameraSync()` a few times over a minute: `driftMs` should sit inside
±120 and `reason` should read `in-sync` (or `nudge` for a moment). Clap or snap
on camera while something sharp happens on screen and watch the corner: the
face and the film should land together. Then switch tabs for a minute, come
back, and run it again: one `seek` in the console, then `in-sync`.

### Hiding the camera in one tap (2026-10-03)

The layout menu's "Ocultar câmera" was there, and Rafael did not find it
while watching: a choice inside a menu, in a bar that fades, with nothing on
the picture. So:

- **On the camera itself**, top left: an eye-off button, "Ocultar câmera".
  Shown with the chrome, while a mouse is over the camera (the chrome fades
  under a resting pointer and the button must not go with it), and ALWAYS on
  a touch screen (`pointer-coarse:`), where there is no hover.
- **"Mostrar câmera" where the camera was**, for `CAMERA_SHOW_CHIP_MS` (6 s)
  after it is hidden, and when the player finds a camera hidden by a choice
  remembered from before (opening on a party, or a camera coming on). After
  that, the layout menu is the way back, as before.
- **In the quick cluster** (mute and layout, the controls shown while the bar
  is faded): a one-tap toggle beside the layout picker.

All three set the same `stream` layout, remembered per browser like the
others, and remember which layout to bring back (`restore` in
`pqp:watch-camera-pip`). Fullscreen keeps them, because they live inside the
player. Hiding unmounts the camera's player as before; the film is never
re-attached. No onboarding card: the one attached slot is the "Watch party
viewer" hint at exactly that moment, and corner cards yield over a live party
(`docs/ONBOARDING.md`).

**Telling the audience, and the bug that hid it (2026-09-25).** The camera
starts in the reconcile queue's link AFTER the film's reconcile has answered
the push that found it, so that push never carried it; every later push read
the room's stream, which by then carried the camera, compared it with the
reconcile's answer (the same stream) and sent nothing. A viewer got
`cameraHlsUrl` only when an unrelated push happened to straddle the camera
start: often in a busy party, never in a quiet one. And an **LL** party never
got it at all: its camera runs on the LL companion (`llCompanions`), whose
copy of the stream nobody reads, while every audience reader reads the LL
stream (`llStreamFor`). The production LL rehearsal that morning recorded
773 s of `cam360p30` and showed its only viewer the film alone. Now the camera
reconcile mirrors the slot onto the LL stream (`setLlCameraSlot`,
`mirrorLlCameraSlot`), asks for a push whenever the slot moves
(`camera-started` / `camera-stopped` on `voice.hlsChangeHeard`), and
`pushLiveHls` compares against what the audience was last TOLD
(`liveHlsCameraUntold`), not against the room it just mutated. Pinned for both
modes on two instances by `server/src/ws/voice-live-cluster.test.ts`.

**Android is still out of scope.** `cameraHlsUrl` is optional on the shared
schema, so it parses the frame and ignores the field.

**iOS draws it.** `WatchCameraPip.swift` runs a second, independent
`AVPlayer` on `cameraHlsUrl`, muted unless `cameraHasVoiceAudio`, in whichever
of the four layouts the web offers (`pip`, `side`, `stream`, `camera`;
`voice.hls.cameraLayout` on the web is the same choice, remembered
separately per platform). Same restamp rule as the film's own player
(`WatchStreamSwap`): the corner's own swap keys on the playlist's path, not
`LiveHlsStream.startedAt`, since the camera never mints an identity of its
own on the wire. See `ios/pqp/Sources/Voice/WatchCameraPip.swift` and
`ios/pqp/Tests/WatchCameraPipTests.swift`.

**Recording.** The camera's segments live under the same session prefix as
every other rendition, so the retention sweep and the superseded-session sweep
already cover it; a future stitch of face-plus-film side by side reads the
`-cam360p30` prefix beside whichever rung it wants for the film.

## When a session restarts, and the leftovers it used to leave behind

A stalling stream and a healthy one look identical from the API. Read this
before diagnosing one.

**The state map is its own document now.** [`docs/WATCH_PARTY_LIFECYCLE.md`](./WATCH_PARTY_LIFECYCLE.md)
lists the three machines (the party session, the HLS session and its LL
substate, and what the viewer's player shows), who moves each one, and the
invariants between them -- including the five that broke together on
2026-09-17 and produced a zombie session, a restart for a party that was
over, and a viewer stuck on "reconnecting" with the truth in the sidebar
beside it. Read that first when a party is in a state nobody can explain;
this section is the restart machinery underneath it.

### A restart keeps the session (2026-09-24)

**The ladder restarts IN PLACE.** Production, 2026-09-24, one conventional show:
at 07:42:32 the 480p egress died 22 s after go-live (`Timestamping error on
input streams`) and the restart minted a new `startedAt`; at 07:51:41, right
after a rolling deploy's adoption, the presenter's resumed client republished
the screen on a new track sid and the session was stopped and started again.
Every viewer re-attached twice for one party. Now none of these ends the
session: an egress that died or stuck (`egress-ended`), a replaced screen or
screen-audio track (`screen-track-replaced`), and the same person back under a
fresh peer id with a fresh track (`presenter-reconnected`, recognised through
`setLiveHlsPresenterIdentity`). The room stays in `rooms`, announced, with the
same stream, camera and voice archive; the ladder's egresses are stopped and a
new **egress run** starts under the same `startedAt` (`restartRoomInPlace` in
`hls-egress.ts`). Only a genuine end ends it: the share gone past its grace, the
host ending the party, the presenter gone, or the restart budget
(`HLS_MAX_RESTARTS` in five minutes) running out
(`hlsStopped reason=restart-budget-exhausted`). A session that was never
announced (its first playlist never went live) still restarts fresh, since
nobody is attached to it.

**A run writes under its own names** (`hls-runs.ts`), the camera's `-r<ms>` shape:
`<startedAt>-<rung>-r<ms>_NNNNN.ts`, `...-r<ms>.m3u8` (live) and
`...-r<ms>-index.m3u8` (the run's whole record). A fresh egress numbers from
`_00000` again, so a shared name would overwrite the previous run. Every run
still starts with the row's `object_prefix`, so retention deletes all of them
and `keep_replay` keeps all of them through the one row.

**The media sequence is durable, on the row.** `hls_sessions.runs` (JSONB, NULL
for a rung that never restarted) lists `{suffix, base}` per run. `base` is the
media sequence the run's first segment takes in the stitched playlist, decided
once at restart time from the previous run's final live playlist (read after
its egress is stopped: `#EXT-X-MEDIA-SEQUENCE` plus entries), estimated high
when that cannot be read. The proxy (`renderSignedPlaylist`) reads the runs
with its liveness check, merges each finished run's frozen tail capped at the
next run's base, then the current run, and emits one `#EXT-X-DISCONTINUITY` on
each run's first segment plus `#EXT-X-DISCONTINUITY-SEQUENCE` once one has
slid out. Because the base is on the row, a second machine, or an API that
booted after the restart, renders the same sequence line, and a viewer
bouncing between them through Cloudflare never sees a number reused. The live
render also drops `#EXT-X-ENDLIST`: a stopped egress writes one, and the row,
not the transcoder, says when a session is over. While the new run has not
written yet (its playlist 404s) the proxy serves the frozen tail, so the
player holds instead of erroring.

**Viewers** keep their player: the same URL means `sameHlsSession`, and the web
player treats a frozen same-session playlist as a hold rather than a rebuild
(`hls-stall.ts` puts `sequence-stuck` ahead of `stall` on the conventional
path, the hold keeps the loader running, and Safari's native element is given
40 s before its source is reset). The seam is detection plus the new egress's
cold start: in `tools/restart-harness` (real API build, two processes behind a
round-robin edge, ffmpeg as the egress, stock hls.js) a 15 s dead gap left the
playhead moving again 8 s after the new run started, one hls.js instance, one
master load, no fatal error, over two restarts.

**Recordings** include every run in order: the replay stitches each run's
`-index.m3u8` into one VOD with a discontinuity between runs (capped the same
way as the live render), and the film download plans every run the way the
camera's does, moving each later run's MPEG-TS clock to where its
`#EXT-X-PROGRAM-DATE-TIME` says it started.

**Adoption carries the runs.** Both the boot reconcile and the resume adoption
read `runs`, so the monitor probes the playlist the adopted egress is actually
writing (probing the first run's frozen one would read a healthy ladder as
stuck). The boot reconcile also passes the ladder's `audio_track_id` now: left
out, the first reconcile after a deploy saw the screen's music sid disagree
with a remembered null and restarted the ladder for nothing. A handover is
refused while a ladder is between runs (there is no running egress to adopt).

**The camera and the host's voice archive ride through it untouched.** Two
related fixes from the same show, where ~100 s of camera went missing after the
first rolling restart: a camera adopted with the presenter's separated voice
(`audio_track_id` on its row) re-seeds the "separada" declaration, which the
client never re-sends after a deploy, so the first reconcile no longer restarts
the camera silent; and a camera that dies once retries after 3 s instead of the
two-minute cooldown (a second death inside five minutes still waits it out).

`voice.hlsRungRestartingInPlace` (stop), `voice.hlsRungRestartedInPlace`
(`reason`, `runSuffix`, `bases`, `playlistWaitMs`, `seamMs`) and
`voice.hlsRungRestartFailed` narrate it; `liveHls.restartsInPlaceTotal`,
`restartsInPlaceByReason` and `restartingSessions` on `/api/admin/metrics`
count it.

**LL (pqp-remux) keeps its session the same way, on the box.** A dead
pipeline there is the box's own business: its watchdog restarts a stalled
session once, inside the same session, and only a second stall demotes it to
the conventional ladder. A replaced screen or screen-audio track and the same
person back under a fresh peer id are no longer restarts at all: the box
rebinds its subscriber to the new track inside the running session, and the
API tells it who to follow (`POST /sessions/:id/rebind`, `rebindLlSession`).
The same reasons apply (`screen-track-replaced`, `presenter-reconnected`) and
the log line is `voice.hlsLlRebound`. See "A low-latency party keeps its
session when the presenter republishes or reconnects" below.

**Every teardown is narrated now.** `voice.hlsStopped` carries a `reason`:
`no-share`, `screen-track-replaced`, `presenter-changed`, `not-allowlisted`,
`playlist-not-ready`, `presenter-gone` (the presenter left while this session
was still inside its readiness probe, 2026-09-17), `ll-mode-selected`. It did not, and on 2026-09-09 a live party logged two
`voice.hlsStarted` for one channel nine minutes apart, same presenter, with
nothing at all in between. Three of `stopRoom`'s callers logged nothing and the
fourth logged only in a branch a silent one pre-empted, so there was no way to
tell a host re-picking their share from a transcode dying, which want opposite
responses during an event.

The silent one that mattered: `pushLiveHls` resolved the channel's server id
only when it had a sharer and passed `null` otherwise, and `null` means "not a
server channel" to `reconcileLiveHls`. So an ordinary end of share was torn down
by the allowlist branch instead of the no-share branch. It is a map read, so the
saving was imaginary and the ambiguity was not.

**A low-latency session the remux box gives up on falls back to the
conventional ladder, and the party stops asking for LL.** `pqp-remuxd` keeps a
demoted session listed with `demoted: true` and a reason; the API's health
monitor reads that every tick, ends the `hls_sessions` row, counts
`liveHls.llDemoted`, logs `voice.hlsLlDemoted channelId reason`, clears the
party's `low_latency_requested` and reconciles the channel so the rungs start.
See `docs/plans/LL_HLS.md` §5.

**The party waits for its presenter (2026-09-24).** Production rehearsal B,
~17:15Z: the presenter reloaded the page. A reload is a clean leave, so the
seat is gone rather than held for resume, the five-second no-sharer grace ended
the LL session before the page was back, and the return (a new peer id)
started a new session with a new `startedAt`: every viewer re-attached and the
recording split in two. Now a presenter who LEFT or STOPPED SHARING, in a party
that is not over, is waited for `HLS_PRESENTER_RETURN_GRACE_MS` (default 60 s;
`0` is the old behaviour and the rollback) while the audience keeps the frozen
tail (`voice.hlsPresenterReturnHeld`).

- **The same person back inside the window continues the SAME session**
  (`voice.hlsPresenterReturned samePerson=true`): the LL box is rebound to the
  new peer (`voice.hlsLlRebound reason=presenter-reconnected`), the ladder
  restarts in place (#803), the camera and the voice archive stay with the
  session. `ws/voice.ts` remembers who was presenting (`lastPresenterByChannel`),
  because a reload leaves no seat anywhere that still names them, and the
  media path's presenter check counts a presenter being waited for as present,
  so a ladder whose egress died with the share is not ended as "presenter
  gone" under the hold.
- **On the other machine.** A reload that lands on the other replica is found
  by the owner (the same user sharing on a live other instance) and the session
  is handed there (#802); the receiving machine recognises the person from the
  row's new `hls_sessions.presenter_user_id` and rebinds. LL only: a
  conventional ladder between egress runs cannot be handed over (#803), so its
  reload on the other replica still ends at the window's close and restarts
  there. Same machine works for both.
- **Anybody else sharing is a new session at once** (`samePerson=false`), and
  nobody back by the end of the window ends it exactly as before
  (`voice.hlsPresenterReturnExpired`, then `hlsStopped` / `hlsLlStopped reason=no-share`).
- **The camera across a handover.** Rehearsal B, 17:18:29Z: at the rolling
  restart's handover the camera recording died, was restarted onto the
  presenter's OLD camera track (LiveKit lists a republished camera beside the
  one it replaces for a moment, in no promised order), died again 31 s later
  with "track not found", and came back at 17:19:04: 52.8 s missing from the
  camera download. `chooseCameraTrack` keeps the camera the running egress is
  bound to while it is still listed (an adoption no longer restarts it for a
  listing race), and after a death or a replacement never goes back onto that
  track while another camera is listed (`voice.hlsCameraTrackStaleSkipped`).

Pinned by `server/src/ws/voice-hls-rolling-deploy.test.ts` (two replicas, real
Postgres): a reload on the same machine and on the other one, a different
person, the window expiring, the ladder's in-place restart, and the camera
across an LL handover. All but the expiry and different-person cases fail
without the change.

**The returning presenter is not their own audience (2026-09-25).** Rehearsal
C: after a presenter reload the host's activity feed showed "+1 assistindo"
three times inside a minute with one real viewer, and the header read "2
assistindo". Two causes. The frame kept naming the OLD peer until the reconcile
rebound the session, while the presenter sat in the room under a new one, and
`liveStateFromStream` subtracted the presenter by peer id alone, so they
counted as a viewer. Every stream a socket is handed now carries the person
too (`LiveHlsStream.presenterUserId`, stamped in `ws/voice.ts` from what the
process saw share, and on the copy the bus carries to the other machine), and
the count subtracts every seat belonging to that person. And the reloaded
feed took "no `channel-live` yet" as a count of 0, so the viewer already
watching arrived as a fresh "+1"; an unknown count is `null` now and sets no
baseline (`feedAudienceCount` in `client/src/lib/watch-party-activity.ts`).
The recorded peak and unique counts were not affected (the history row read
"pico de 1 pessoa · 1 única"): they come from the viewer presence, not from
this sum.

**A low-latency party keeps its session when the presenter republishes or
reconnects (2026-09-24).** The LL twin of the ladder's in-place restart
(PR #803). Until now `pqp-remux`'s subscriber bound the FIRST screen-share
track it saw and never looked at another: a republish (the web client does one
on every resume after an API deploy, and whenever the presenter picks
something else to share) reached the box only through its one watchdog
restart, a second republish in the same party demoted it to the conventional
ladder, and a presenter back under a new peer id (a reconnect that could not
resume) was a new LL session with a new `startedAt`. Now:

- **The box follows one presenter identity** (`presenterIdentity` on
  `POST /sessions`; LiveKit identities are peer ids) and binds that
  identity's newest screen-share track, and its audio, whenever one appears
  (`tools/pqp-remux/internal/subscriber/binder.go`). A replacement is bound
  INSIDE the same session: the same ring, part and segment numbering, the same
  epoch and so the same PROGRAM-DATE-TIME anchor, the same R2 prefix and
  replay index (`session.Session.BeginVideoSource`). The new source's frames
  are dropped until its first IDR, which opens a new segment; a new source
  whose parameter sets differ publishes a new init map with a discontinuity,
  the path #769 already built. The timeline never rewinds and never gains a
  hole: the old source's last frame (or the keep-alive's repeat of it) covers
  the gap. A co-host sharing at the same moment is never bound.
- **The API rebinds rather than replaces.** The same PERSON under a new peer id
  (`setLlPresenterIdentity`, registered by `ws/voice.ts` from its peers and
  the voice registry) is `POST /sessions/:id/rebind` naming the new identity
  (`rebindLlSession` in `hls-remux.ts`): same URL, same row (whose
  `presenter_peer_id` follows), `voice.hlsLlRebound reason=presenter-reconnected`.
  A republish under the same peer id is seen by the LL companion's track probe
  and nudges the box the same way (`reason=screen-track-replaced`); the box has
  normally rebound on its own by then and answers `unchanged`.
- **What the box cannot do is said, and handled by what it could.** An older
  box without the route (a plain-text 404) falls back to a new session, as LL
  always did; a box that lost the session does too; a demoted session is left
  to the demotion sweep; a control API that cannot be reached holds the
  session and retries on the next reconcile. Each is
  `voice.hlsLlRebindFailed` with `why` and `fallback`, and
  `liveHls.llRebindFailuresByWhy` on the dashboard, which belongs at zero.
  `liveHls.llRebindsTotal` / `llRebindsByReason` count the ones that worked.
- **Across the two replicas.** A reconnect that lands on the OTHER machine
  used to be frozen behind the old seat's 90 s resume hold on the machine that
  owned the session, while the machine with the presenter stood down (the
  session was owned elsewhere), and then ended for a new one. The owner now
  looks up the same user sharing on another live machine and hands the session
  there (`voice.hlsPresenterReconnectedElsewhere`, then #802's ordinary
  handover); the receiving machine's resume adoption recognises the person
  from the old seat's registry row and rebinds.
- **The camera and the host's voice archive ride through it.** Same
  `startedAt`, so the LL companion is kept; the camera follows its new track,
  and "separada" moves with the reattached peer id.
- **Waiting for the new source's keyframe is not a stall.** The box drops the
  new source's frames until its first IDR, so no part is published and the
  last IDR recedes while packets arrive: exactly what the watchdog's
  part-stuck restart and IDR-gap demotion (3x the segment target) read as a
  broken session. While a rebind waits (`RebindWaitingSince` on the pipeline's
  health) neither fires, for up to `FIRST_PART_TIMEOUT_MS` (60 s), after which
  it demotes with its own reason, `rebind-no-keyframe`. When the keyframe
  lands both clocks restart from it. So a publisher slow to answer the
  keyframe request (15 s and more) leaves `liveHls.llDemoted` at 0.
- **The replay and the film are one recording.** The VOD playlist lists every
  segment once, in order, with the init switch; the film planner reads it as
  one clock (an init change, not a restart).

Pinned by `tools/pqp-remux/internal/{subscriber,session,pipeline,control,film}`'s
rebind tests, `server/src/voice/hls-remux.test.ts` §"a presenter track change
keeps the LL session", `hls-ll-companions.test.ts`, the two-machine case in
`server/src/ws/voice-hls-rolling-deploy.test.ts`, and
`tools/ll-loss-harness`'s `SCENARIO=republish` / `SCENARIO=reconnect`.

**An LL session ending has to reach the audience the same way a conventional
one does, and for eighteen minutes on 2026-09-15 it did not.** `pushLiveHls`
took its "what was playing a moment ago" from `liveHlsStreamFor`, which is the
conventional ladder's `rooms` map and nothing else; an LL session lives in
`llRooms` (`hls-remux.ts`). So on the push that ENDED one, `prev` was already
null, `next` was null, `liveHlsFrameChanged(null, null)` was false, and every
step under it was skipped: the per-peer `voice-stream`, the `channel-live`
carrying `ended`, `hlsAudience.setStream(null)` (which is what stops the
thirty-second keyframe and the viewer-token re-mint), and `publishChannelLive`
on the bus, which is the only thing that would have cleared the OTHER machine's
audience cache. Channel `d5559e70`'s session ran 18:14:47 to 18:33:11 UTC; at
19:36 the host's own freshly loaded page was still being handed it every thirty
seconds, the edge Worker answered 503 `no-state` for the dead session
(correctly), the player read "A transmissão travou, reconectando", and the host
could not get past the watch surface to set a new party up. `prev` reads both
drivers now, which also stops the mirror-image waste on the way in: with it
pinned at null, every push for a LIVE LL party re-minted a token for every peer
and every member of the channel's audience on every roster event.

**And a cached stream must not outlive its session even if the stop is lost.**
The bus is best-effort, so a `mode: "ll"` stream a machine holds in
`hlsAudience` and in neither driver's map is re-checked against its
`hls_sessions` row at most every `LL_SESSION_VERIFY_MS` (15 s) — one narrow
read, `isHlsSessionOpen`, that answers "could not ask" as "assume it is fine"
so a query timeout never takes a live party's playlist away. A row that has
ended clears the entry, fences the session against a straggling `voice.live`,
and fans the truth out. That gate is `resolveChannelStream`, which is what the
audience keyframe, the token re-mint, the welcome, `watch-live` and
`GET /api/channels/:id/live` all pass through, so all five converge together.
Every teardown logs one `voice.hlsLlStreamCleared` with a reason
(`no-share`, `party-over`, `replaced`, `row-ended`) and how many sockets were
told. Pinned by `server/src/ws/voice-live-cluster.test.ts` §"a low-latency
session ending".

**A rung the monitor declares dead may still be running.** `rungHealth` says
"ended" for two different reasons and only one of them means the handler is
over. LiveKit saying so is final. The playlist not moving for
`PLAYLIST_STUCK_MS` is a rule that exists *because* a killed egress node is
reported ACTIVE forever, and its mirror case, a handler still transcoding while
its output stalled, was dropped from `rooms` and never stopped. It then burned a
core until the box was rebuilt, and `scheduleRestart` started a fresh ladder
beside it on the way out. `stillRunning` now tells the halves apart: a stalled
rung is stopped, a cleanly finished one costs no pointless RPC.

**And there is a net under all of it.** On every monitor tick, for each channel
this process holds a session for, `reapForeignEgresses` asks LiveKit for the
ACTIVE egresses in that room and stops any that are not one of our rungs. Within
a room we are already presenting, an egress that is not ours cannot be anything
but ours from before. It is deliberately NOT "stop everything I do not
recognise", which would kill the sessions `adoptLiveHlsSession` exists to
inherit across a deploy; the 15 s health grace covers the boot window in which a
ladder's rungs are still being adopted one at a time, and a listing it could not
fetch is never a reason to act.

**With two API machines, "not one of our rungs" also has to mean "not the other
machine's".** Every `hls_sessions` row carries the `instance_id` of the process
that started or adopted it, and the boot reconcile, the reaper, the teardown
path and the ghost filter all refuse to adopt, end or stop a row whose owner is
still answering its `voice_instances` heartbeat -- otherwise machine B booting
on a rolling deploy would inherit and then restart machine A's live transcode,
and end the rows for the rest. An unowned row (a self-host, or one written
before the column existed) is adoptable exactly as before.
`liveHls.skippedOwnedElsewhere` counts what was left alone, and belongs at zero
on a one-machine deployment. See `server/src/voice/hls-ownership.ts`.

**And the session follows the presenter, instead of ending when they move.**
Owning a session is monitoring it; the transcode itself is on the media box.
The presenter's seat can land on the other machine at any moment (a rolling
deploy drains one, a Wi-Fi blip reconnects through the proxy to the sibling),
and until 2026-09-24 the owner read "no sharer among MY peers" as "no sharer"
and ended the party five seconds later, while the machine holding the sharer
correctly refused to adopt a session a live machine owned. The rehearsal on
channel `ad99074f` lost its broadcast twice in one deploy that way, and nothing
brought it back. Now, when the owner finds no local sharer, `pushLiveHls` asks
the registry where the presenter is (`locateVanishedSharer` in
`server/src/ws/voice.ts`):

- **seated and sharing on another live machine**: the session is handed over.
  `releaseLiveHlsSession` re-stamps the open rows with that machine's instance
  id, forgets the room here WITHOUT stopping anything, and says so on the
  `voice.hlsReconcile` topic; the machine with the sharer forgets its cached
  "stand down" and adopts the same egresses (or the same remux session, and
  the LL camera and mic archive with it). Same `startedAt`, same playlist, no
  viewer notices. `voice.hlsHandedOver`.
- **seated, but the seat is orphaned (resuming) or its machine is gone**: the
  broadcast is held for the seat's own resume window (90 s), the same promise
  the seat gets, and the same thing a presenter orphaned on the owning machine
  always got. `voice.hlsSharerHeld` with the reason. A registry that cannot be
  read holds too, bounded the same way.
- **one process, no registry**: a session adopted in the last 30 s is held,
  because right after a restart the presenter simply has not reconnected.
- **present and not sharing, or gone**: the ordinary 5 s grace, unchanged. A
  host who presses stop still ends the broadcast promptly.

Two backstops for the case where a session ends anyway while the host is still
sharing: the machine holding the sharer reconciles as soon as it hears the
stop on the bus, and every 15 s `sweepHlsSharersWithoutSession` reconciles any
channel with a sharer here and no session this machine knows of
(`voice.hlsSharerWithoutSession`). `HLS_SHARER_RESUME_HOLD=off` turns the holds
off (the handover stays). Counters: `cluster.hlsSessionsHandedOver`,
`hlsSharerHolds`, `hlsSharerSweeps` on the voice activity snapshot. Pinned by
`server/src/ws/voice-hls-rolling-deploy.test.ts`, which plays the whole deploy
on four real module graphs over one bus and one Postgres, for both modes.

**`liveHls.orphansStopped` belongs at zero.** It is the only evidence a leak
ever happened, because the leak itself is silent: the box simply gets slower and
the parties on it start stalling. This matters more than it looks:
`LIVE_HLS_MAX_SESSIONS` counts **sessions**, so a cap of 3 means twelve handlers
if each session can transiently run four.

### Ending the party ends the broadcast, and it did not

**The most expensive of these, and the one with no symptom at all.**
`pickHlsSharer` asks `watchParty && sharingScreen && canStream` and never asked
whether a party is live. A `watch_party` channel is an ordinary voice room
between shows, so a host who pressed Encerrar and left their screen share
running kept a two-rung transcode alive: about 1.4 cores of the media box,
segments written to storage for as long as it ran, and a `channel-live` frame
telling every member of the server there was something to watch. Seen in
production on 2026-09-09: every `channel_sessions` row for the channel `ended`,
the last of them at 13:24, and a transcode still running at 13:56. Three
forgotten shares fill the box, and `LIVE_HLS_MAX_SESSIONS` would read 3.

That the party and the picture are two facts is deliberate and is argued in
`services/watch-parties.ts`. The argument only ever covered one direction: a
live party with no picture, because conflating them gave a party that said LIVE
over a black rectangle. **A picture with no party is the direction nobody
argued for**, and it is the one that costs money.

`ws/watch-party-live.ts` closes it, and the design is one sentence: it records
only what it has positively seen **end**.

- `broadcastWatchParty` is the single thing every state change passes through
  (seven routes plus the no-show sweep), so it sets the mark.
- `pushLiveHls` treats a marked channel as having no sharer, which stops a
  running transcode and refuses to start another.
- Only `live` clears the mark. A draft created after a show is somebody
  thinking, and must not hand back the permission the end took away.
- **It reconciles on the spot.** `pushLiveHls` otherwise runs on roster events,
  and a host who presses Encerrar and touches nothing else is the ordinary
  case, so the mark change itself kicks a reconcile through a listener
  `ws/voice.ts` registers, exactly as the egress health monitor does.

**Fail open, on purpose.** A channel this process has heard nothing about
transcodes as it always did: a process that restarted mid-party, and a party
ended by the sweep on `pqp-worker` (a different process with a different
memory), both behave as before. Refusing to transcode a real party costs an
event; missing a leak costs a core.

**The share itself is untouched.** It is a voice room, people watch each other's
screens in it, and ending a show is not the same act as stopping a share. Only
the broadcast to people without a seat stops, which is what "Encerrar" means.

`voice.hlsPartyOver` in the log is a host who did exactly that.

### Leftover SPEAK overwrites, and whether they need cleaning

Both ways a party can end (`POST /api/watch-parties/:id/state` and
`sweepWatchPartyHosts`) go through `applyWatchPartyOptions`, and it is the only
thing that ever calls `restoreChannelAfterParty`. Since #427 there is no path
that leaks a new one. Audited on 2026-09-09 by walking the callers; there are
two, and both restore.

**The class is now closed for new parties, and that is a stronger statement
than the paragraph above.** Walking the callers proves the two known paths
restore; it cannot prove a third will not appear, and one leftover found on
production on 2026-09-09 (which would have silenced a whole audience the
following Saturday, and was deleted by hand) is what a proof of that shape
buys you. A watch party has no voice by default, so the ordinary party writes
no SPEAK overwrite at all: not cleaned up correctly, never created. Only a
host who turned voice on and picked a closed floor borrows the channel's
permissions, and only that party has anything to give back. Everything below
still applies to rows written before this, which do not self-heal.

**Rows left by parties that ended BEFORE #427 do not self-heal.** The restore
reads `stage_speak_applied` on the session row, and a session already `ended`
with that flag still set is never revisited. `QG do pqp`'s watch-party channel
still carries one: `@everyone` denied SPEAK (bit 13, `8192`) plus a member
allowed the same. Rafael's second account got "Listening only" from exactly
that.

What it actually costs, which is worth knowing before deciding to clean:

- The **deny** used to be largely self-repairing: the channel is unlisted
  between shows, and the next party reconciled it, because `hosts_only` was
  the effective default and wanted that deny anyway. That reading is now
  wrong in both halves. The default party has no voice, so it wants no deny
  and writes none, and `openTheFloor` lifts only a deny **its own session**
  recorded in `stage_speak_applied`, never one inherited from a party that
  ended before it. So a leftover deny is no longer re-created and no longer
  cleared: it just sits there, silencing the channel between shows, until
  somebody removes it.
- The **member allow** is the quieter residue. It is somebody who was once
  invited to the stage keeping a microphone in that channel for good, with
  nothing on any screen saying why. It bites whenever the floor is closed
  again, which now only happens on a party whose host turned voice on.

So: worth cleaning, not urgent, and it is an operator action rather than a
migration, because it must not touch an overwrite somebody set on purpose.
Scope it to `watch_party` channels with no live session, read it before writing
it, and never run it during an event:

```sh
# READ FIRST. Nothing is modified by this.
psql "$DATABASE_URL" -c "
SELECT o.channel_id, o.target_type, o.target_id, o.allow, o.deny
  FROM channel_overwrites o
  JOIN channels c ON c.id = o.channel_id
 WHERE c.type = 'watch_party'
   AND (o.allow & 8192 <> 0 OR o.deny & 8192 <> 0)
   AND NOT EXISTS (
     SELECT 1 FROM channel_sessions s
      WHERE s.channel_id = c.id AND s.status = 'live')"
```

Clearing just the SPEAK bit (never the whole row, which may carry bits nobody
here set) and deleting a row that is left holding nothing is the second step,
and it is Rafael's call whether to run it at all.

### A finished session went on answering as if it were live

**This is what viewers were actually hitting**, and it is a different bug from
the leftover transcodes above even though the leftover transcode is what feeds
it. Read from the production bucket on 2026-09-09:

```
14:27:50  live/<ch>/1788963814707-1080p30.m3u8   current session
14:27:47  live/<ch>/1788962552321-1080p30.m3u8   SUPERSEDED, still being written
```

The superseded session's last segment was written at 14:23:35, its live
playlist's newest entry was `14:20:22`, and its LastModified was **one second
old**. A LiveKit egress whose input track has gone keeps rewriting its live
playlist and produces no new segments, so the file is a corpse with a moving
mtime.

**And the proxy served it.** `renderSignedPlaylist` asked only
`cleaned_at IS NULL`, which means "the objects have not been deleted yet";
with retention at 180 minutes that is three hours of a finished session
answering as though it were on air. `sessionRungs` had the same clause, so the
master went on advertising its variants too. The comment on
`buildSignedPlaylist` had always claimed a link from an ended session "404s
cleanly"; nothing implemented it. Both queries ask `ended_at IS NULL` now, and
`hls-playlist-proxy-session.test.ts` proves the predicate against a real
Postgres rather than a mocked `rowCount`, because a mock cannot tell one
predicate from another and would have passed either way.

**Why a 404 is the right answer rather than a redirect.** Every client already
has the recovery: the web player's watchdog treats a fatal error as a reason to
refetch `GET /api/channels/:id/live` and follow whatever session that names,
and iOS's `WatchStreamSwap` swaps on a failure as well as on `startedAt`. So a
404 puts a pinned viewer onto the live session within one watchdog tick, on
both platforms, with no new machinery. It also answers "can a client end up
pinned to an old session": it can, whenever it misses the `channel-live` frame,
and this is what unpins it.

**The backstop not built.** A playlist whose newest entry is older than a few
target durations is not live whatever the rows say, and the proxy could refuse
on the body as well as on the row. It is deliberately left out for now: the
only clock in the file is the egress box's, `#EXT-X-PROGRAM-DATE-TIME` is not
guaranteed present, and the health monitor already tears down a session whose
playlist stops moving for twenty seconds. Worth adding if a session is ever
seen serving stale content with an open row.

### The 401 that stalled every web viewer, and said nothing

**Read this first if a stream is stalling.** It was the largest single cause and
it had no server-side symptom whatsoever.

The playlist proxy takes two credentials: a Bearer header, and a `?t=`
capability this server signs itself, naming the user, the channel and the
session, minted only after a real access check. `handleApi` resolves a Bearer
**before the router**, so any `Authorization` header had to succeed or the
request was 401 before the token in the URL was looked at, and the token-only
door was gated on there being no header at all.

`hls.js` attaches a Clerk JWT through `xhrSetup` **on top of** the `?t=`
already in the URL, caches it in a closure, and refreshes it every 30 s without
`forceRefresh`, while a Clerk JWT lives about 60 s. So roughly once a minute
every playlist request carried an expired token and was rejected. The player
stalled, retried, recovered, and did it again a minute later, for the whole
film, for every web viewer of every watch party since the feature shipped.

Proved on production, one URL, one valid token:

```
?t= alone                          200
?t= + Authorization: expired jwt   401
?t= + Authorization: garbage       401
```

**Why nothing caught it.** Every server test and every `curl` sent only `?t=`,
which is the one request shape that never fails; native iOS and Safari send only
`?t=` too. There was even a test named "serves hls.js (header AND token)" and it
used a **valid** header, so it exercised the shape without the failure inside
it. And the proxy logged nothing on a 401, so every server-side measurement said
the stream was healthy: it took a screenshot of Rafael's network panel.

**Both halves are fixed.** The server tries the capability again after the
Bearer resolution has failed, which is late enough that there is no other caller
to confuse it with. Trying it *first* would be wrong and a test says so: a token
naming one user must not become a different authenticated caller's capability,
which is a rule this route already had. And the client stops attaching a header
when the URL already carries a token, because a second credential is a second
thing that can fail. Either half fixes today; the pair is what stops the next
person adding a header "for safety" and bringing it back.

**A rejection now says why.** `voice.hlsPlaylistRejected` carries `missing`,
`malformed`, `bad-signature`, `expired`, `wrong-channel` or `wrong-session`,
plus whether an `Authorization` header was also present, rate limited to one
line per channel per reason per 30 s with a `suppressed` count. `wrong-session`
is the honest common one, a viewer holding the previous session's token, and it
should cost one clean refetch rather than repeating.

### The stall, and the four things that were causing it

Rafael reported the stream stopping every few seconds to minutes, on web and
iOS. It was not one fault. The `reason` field added to `voice.hlsStopped` is
what made them separable, and production answered within a party:

```
15:24:49  presenter-changed
15:25:23  no-share
15:29:31  screen-track-replaced     nobody touched the share
15:29:58  playlist-not-ready
15:34:17  screen-track-replaced     again
15:40:10  no-share
```

Six teardowns in sixteen minutes on one continuous party. Every one is a new
`startedAt`, a new playlist URL and a rebuffer for the whole audience.

**1. The web player re-attached on a restamped URL.** This one hits every
seatless web viewer of every watch party there has ever been, and it is
independent of everything else here, which is why choosing 720p by hand did not
help. `hlsUrl` carries a per-viewer signed `?t=` token and the server restamps
it on the audience keyframe, every 30 seconds, so the `src` prop changes twice a
minute for a stream that has not moved. `HlsWatchPlayer` re-attached its
`<video>` on any change. iOS was given this exact rule when the audience half
was written (`WatchStreamSwap` swaps on `startedAt`, on a failure and on the
token clock); the web never was, and because the symptom is identical on both it
read as the stream being broken rather than as one platform missing a guard.
`hlsSessionKey` compares the path, which is `.../<channelId>/<startedAt>`, so
only a genuinely new session moves the player.

**2. The publish plan was recalculated from a fluctuating bandwidth estimate.**
`use-voice.ts` resamples the presenter's uplink into `setHlsSource` every two
seconds, and the server restamps the stream frame every thirty, so
`reconcileScreenPlan` runs constantly. Once `hlsSourceTopHeight` began requiring
a **measured** uplink (the right fix for a starved 1080p layer, in the section
below), a link sitting near the 5 Mbit/s threshold made `topHeight` a function
of that estimate, and a change of height republishes the track: new sid, new
egress, new session, everyone rebuffers. `screenPlanPinned` decides the layers
once per broadcast and holds them; a worse uplink still lowers the **ceiling**,
in place, where nobody sees it. The host picking a quality by name forces past
the pin, because that is a person rather than an estimate. A **sustained**
short plan (ten seconds of uplink under the 1080 bar) is also allowed to
drop the height once: sitting on a starved 1080 is what makes the film
drift off its own audio, and a small watch-party room used to publish
1080 regardless because the HLS audience does not count as seats.

There is no hysteresis worth adding instead. The decision is worth making once,
and `replaceTrack` does not help here either: the declared layers are fixed at
publish, so swapping the capture cannot change them.

**3. A sharer that vanished for a moment ended the broadcast.**
`pickHlsSharer` needs `watchParty && sharingScreen && canStream`, and all three
go false without the presenter doing anything: a reconnect that reconstructs
starts the peer with `sharingScreen: false` until the client re-declares, and
`reevaluateVoiceSpeak` clears `sharingScreen` outright for anyone whose
`canStream` resolves false, which runs on **every** permissions bump, including
the ones a watch party's own options reconciler causes by writing channel
overwrites. The first such push used to end the session. It is now held for
`HLS_NO_SHARER_GRACE_MS` (5 s; `0` is the rollback), and because the sharer
going away is the last event the channel produces, the grace wakes itself with a
timer rather than waiting for something else to happen. `voice.hlsSharerVanished`
dumps every peer's three gate bits, so a persistent cause names itself instead of
needing another party to reproduce.

**4. A changed peer id read as a changed presenter.** LiveKit identities are peer
ids, so a reconnect that reconstructs or cold joins looks like somebody else
taking over. If the SFU still holds the very screen track the session was started
on, the media never moved: the new id is adopted onto the running session
(`voice.hlsPresenterReattached`) instead of restarting it. Sids are unique per
publication, so a genuine second presenter still restarts it.

**And `playlist-not-ready` was the box being slow, not the egress being broken.**
The readiness probe waited 20 s, between the 10.8 s and 43.7 s that
`docs/CAPACITY.md` measured for a first playlist on an idle and a saturated box.
On a box carrying leftover transcodes it timed out, tore the session down and
spent one of the three restarts in the window. It waits 45 s now, and
`voice.hlsStarted` reports `playlistWaitMs`, so the next revision of that number
is measured rather than argued.

### The window the egress writes, and the one the viewer needs

Measured on staging, 2026-09-12, with a headless hls.js viewer on a clean
London link, four minutes, the player settings that were on `main`: the
playlist's first entry advanced by two or more between consecutive polls
**17 times**, three of them into forced seeks, four into `waiting`, one
into `bufferStalledError` with 0.04 s buffered. The egress was fine (one
720p30 rung at 0.54 core, 2 s segments on time), the ingest was clean
(zero loss over 30 s), R2 answered segments in under 200 ms. Nothing in
the media path was wrong; the contract between the playlist and the
player was.

LiveKit egress keeps **five** segments in the live playlist
(`defaultLivePlaylistWindow = 5`, `pkg/pipeline/sink/segments.go` in
v1.14.1; `SegmentedFileOutput` has no field for it), which at 2 s is a
10 s window. The web player sat four segments back with a five-segment
cutoff: one segment of slack, so a playlist poll that lands a second late
(the proxy caches for one, hls.js reloads every target duration, the
upload itself takes a moment) finds the segment it wanted next no longer
listed. hls.js then either seeks forward to the sync point (the visible
jump), or the buffer runs dry first (the stall). `maxLiveSyncPlaybackRate
1.5` on top of that sped playback up and pitched the music whenever the
playhead drifted, which was most of the time.

**The proxy now serves a 30 s window.** A session's objects stay in the
bucket until it ends (the retention sweep only deletes finished
sessions), and the proxy already re-renders each rendition once a second,
so `hls-live-window.ts` remembers the segments it has seen and lists the
last fifteen, `EXT-X-MEDIA-SEQUENCE` at the first listed entry. Nothing is
invented: a gap in what this process saw ends the window there, a playlist
that restarted its numbering starts the history over, `ENDLIST` is kept.
After an API restart the window is the egress's five and regrows by one
every 2 s. `LIVE_HLS_WINDOW_SEGMENTS=5` is the rollback.

The client sits three segments back with eight of tolerance
(`hls-live-edge.ts`), buffers up to 12 s, caps the back-buffer at 10 s,
and no longer speeds up to catch the edge. Against an API still serving
the ten-second window it keeps two segments of slack, one more than
before. Re-measured after the change, same rig, same party: no seeks, no
`waiting`, no errors; the real player in Chrome held 3.6 to 8.6 s of
buffer for the whole run with zero dropped frames.

**2026-09-12 update: segments went from 2 s to 4 s.** At 2 s, the egress's
two synchronous playlist uploads per segment fell behind real time on a
cross-region bucket; segments went to 4 s and the bucket moved closer at
the same time. The player was re-tuned for that premise around a
YouTube-style cushion rather than the old close-to-the-edge numbers: it
now sits five segments (~20 s) back with twelve (~48 s) of tolerance on
the proxy's now-60 s window, buffers up to 24 s, and caps the back-buffer
at 12 s. A watch party is not interactive, so resilience against a slow
poll or a throttled tab buys more than shaving a few seconds of latency
does. See `client/src/lib/hls-live-edge.ts`.

The rig is a Playwright page loaded from the staging web origin (CORS)
driving hls.js 1.7.2 against the proxy with a viewer token minted on the
API machine (`mintHlsViewerToken` from `/app/server/dist`). It logs
`seeking`, `waiting`, hls.js errors, every playlist reload's first and last
sequence, and `getVideoPlaybackQuality` once a second. Run it before
touching any of these numbers again.

**And a second thing the same rig found.** 500 viewers ramping over 30 s
against staging (one shared CPU, a pool of 10) failed 491 of 500 master
playlist fetches (15 s timeouts and 500s) while the media polls beside them
answered in about 450 ms: every arrival ran its own `hls_sessions` rung
query, and the pool queued them. The rung read now shares one in-flight
query per session per second, the way the rendered media playlist already
did. Rerun on the same box: 500 of 500 masters and 33,953 polls at 200,
zero window misses, media p50 312 ms and p99 703 ms at 250 requests a
second. A harness from one address measures the per-IP limiter (240 burst,
60 a second, verified per client IP on Fly) before it measures the API:
raise `RATE_LIMIT_ANON_CAPACITY` / `RATE_LIMIT_ANON_REFILL` on staging
first, and never run the segment-fetching mode from the presenter's own
network, which is what collapsed the presenter's upload on 2026-09-12.

### What the presenter publishes, and why 1080p was making it worse

Measured on the live party, 2026-09-09. The presenter published
`SCREEN_SHARE` VP8 at 1671x1080 with three simulcast layers (557x360 at
450 kbit/s, 1114x720 at 1400, 1671x1080 at 4000), and about **2.35 Mbit/s was
actually arriving at the egress** over five and a half minutes. So the top
layer was running at roughly 60 % of its target on full-motion content, which
is what "like 20fps, def not fluid" looks like from the outside. The media box
was idle at load 0.87 throughout: this is the presenter's uplink, not the SFU.

**The egress always takes the top layer, and cannot be told otherwise.** Its
SDK source subscribes with `pub.SetSubscribed(true)` and sets no quality or
dimension preference, and `TrackCompositeEgressRequest` has no layer field
either. So the cleanly delivered 720p layer sitting right beside the starving
one is never used, by any rung: **both rungs of the ladder transcode the same
starved 1080p**. There is no server-side lever here at all. The only thing that
decides what the audience sees is what the client publishes.

**So the publish decision now requires a measurement.** `hlsSourceTopHeight`
raises a watch-party share past the large-room 720p cap only when the uplink
has been measured AND clears 4 Mbit/s plus 25 % headroom. It used to treat an
unmeasured uplink as permission, on the convention `decidePromotion` uses for
an unprobed SFU. Those two cases are not alike: a promotion that guesses wrong
costs the box some headroom, and this one costs every viewer the picture. A
cleanly delivered 720p is better television than a starving 1080p and costs the
presenter less than half the uplink.

Two things that change shipped later, on the same facts.

- **A rung taller than the source is refused.** `set-sharing-screen` now
  carries `sourceHeight`, and `pickScreenTracks` reads LiveKit's own
  dimensions when the client is older. `decideLadder` refuses extra rungs
  more than 16 lines taller than that source, so a 720p window does not
  spend a core inventing 1080p. A 1670×1078 window still gets 1080p.
- **The host is told their uplink is short.** The TRANSMISSION panel
  already had the line. `useShareUplinkStrain` now measures on LiveKit
  too: one upload, `describeLimitation` against the published plan
  ceiling. Fibre sitting on 4 Mbps stays quiet; a starving uplink
  speaks.

**Publish is capped at 720 by default, and the host picks (2026-09-12).** A
live party that day was still corrupting: a host on a fast UK uplink published
1080 to the São Paulo SFU, the 1080 layer arrived with packet loss and
reordering, the egress logged hundreds of libav macroblock-decode errors per
minute, and every viewer saw glass-shard artifacts. The egress always
transcodes the TOP published layer and cannot be told to take a lower one, so
the only lever is what the client publishes, and the measured-uplink gate above
is not enough: the UK link genuinely measured over the bar while still losing
packets on the long path. So a watch-party HLS share now publishes **720p by
default**, set by a host-facing **"Qualidade da transmissão"** selector in the
TRANSMISSÃO readout (`client/src/lib/watch-party-stream-quality.ts`, default
`WATCH_PARTY_MAX_PUBLISH_HEIGHT = 720`). A host who knows their uplink is fat
and close to the box can opt into **1080p**; even then the measured-uplink gate
still applies, so an opt-in on a short uplink lands at a clean 720 rather than a
starved 1080. The choice persists per browser (`localStorage`) and is read at
**share start**: the host's ceiling is handed to the session
(`setScreenHlsPublishHeight`) before `publishScreen`, so the capture is
constrained to the chosen height from the first frame and the server starts only
480p/720p rungs (it already refuses a rung taller than the source). Changing the
selector applies to the **next** share, not the running one — the egress binds
its source when the session begins and cannot be re-pointed at a different layer
in place. Raise the `WATCH_PARTY_MAX_PUBLISH_HEIGHT` default once the egress
moves closer to the presenter (a regional media box) or an OBS/RTMP ingest path
exists.

### A share that shrank and never grew back (2026-09-25)

Production rehearsal F: after the presenter reloaded, the share went out at
280x180 and stayed there for the rest of the show, so the audience and the
recording got 280x180 upscaled. `qualityLimitationReason` said `bandwidth`,
the encoder had 891 kbit/s granted and sent about 390, and nothing on the page
had asked for anything smaller.

**It is not the ingest pin.** PR 475's `maintain-resolution` + divisor-1 pin
was removed on purpose by PR 668 (under a real uplink dip it held the pixels
and let the frame rate collapse to 1-3 fps), so a watch-party share is
`maintain-framerate` with no divisor, and PR 827 only made the rest of the pin
(layer trim, priority) re-apply after a reload.

**What wedges it**, reproduced in a real Chromium against a local LiveKit with
200 ms of RTT and read out of WebRTC's own verbose log: a fresh peer connection
starts its estimate near 300 kbit/s, the quality scaler's initial frame dropper
walks the share down a notch per dropped frame (every renegotiation, the camera
going up included, re-arms it), and Chrome applies the restriction at the
capturer, so the screen track itself reports the small size. When the scaler
then asks for a notch back up, the capture never delivers a larger frame, and
libwebrtc will not adapt again until one arrives: "Not adapting up because
VideoStreamAdapter returned kAwaitingPreviousAdaptation", for as long as the
share lasts. The bandwidth estimate cannot climb out on its own either, because
a 280x180 encoder never sends enough for the estimator to see more room.

**The fix** (`client/src/lib/screen-resolution-recovery.ts`) rides the 2 s
`setHlsSource` tick while the share feeds a party. When the top layer is at
80 % of its planned height or less, Chrome blames bandwidth, the encoder is
sending under 80 % of its own target, and that has held for 6 s without
climbing, the sender's `degradationPreference` goes to `balanced` and straight
back: libwebrtc clears the adapter's restrictions on any switch into or out of
balanced, and the capture returns to full size at once. A share that is
spending its whole budget (a real squeeze) or limited by CPU is never touched,
and repeated kicks back off to one a minute. Console:
`[pqp] screen share unstuck from its adapted size`.

### The presenter's camera at 480p

Rafael, 2026-09-25: "480p tops, then if we can we bump down to 360p whilst
keeping the stream as priority". **`LIVE_HLS_CAMERA_480`, on by default**, and
off is exactly the 360p behaviour below, both halves, with no client rebuild.

- **The browser** asks `GET /api/live-hls/config` for `cameraHeight` (480 while
  the switch is on; absent or anything else reads as 360) and caps a
  presenter's camera at that (`presenterCameraQualityFor`,
  `effectiveCameraQuality`): 854x480, 700 kbit/s ceiling. While presenting the
  camera publishes ONE fallback layer under the capture
  (`presenterCameraSimulcastRungs`: 360p under 480p), because livekit-client
  builds only two layers for a capture under 960 px and takes the smallest
  rung it is handed as the bottom one, so the ordinary `[180, 360]` would have
  put 180p under 480p.
- **"Bump down" is the browser's own congestion control**, not a measurement
  of ours. The share's sender bids at `priority: "high"` while it feeds the
  party (`raiseScreenPriority` in `livekit-session.ts`, on the FIRST encoding
  only: priority is per sender, Chrome reads it off `encodings[0]`, and a
  write that puts it on a later encoding is refused whole, which is why every
  simulcast share kept `low` until 2026-09-25), four times the weight of
  the camera's default `low`. When the uplink cannot carry both, the camera
  gets what the film does not need, its 480p layer pauses, and 360p carries
  on. A browser that refuses `priority` once is never asked again, so the
  layer pin it rides on cannot fail twice over it.
- **The server** encodes the camera slot at 854x480, 800 kbit/s, H.264 Main
  3.1 (`CAMERA_RUNG_480`) only when LiveKit says the presenter's camera
  publishes at least 450 lines on its shorter side (`cameraRungFor`); a 360p
  publication (an older tab, a presenter who picked 360p, the switch off) or
  an unknown size gets the 360p rung, so the egress never upscales. Picked
  once, at egress start: when the 480p layer pauses under pressure, the SFU
  forwards the 360p layer and the egress scales it up for as long as that
  lasts, which is a cheap bilinear scale, rather than restarting the camera
  (a gap and a new run in the recording) every time a presenter's Wi-Fi
  hiccups.
- **The price**: `HLS_CAMERA_480_MBPS` is 1.5 times the 360p camera's estimate
  (1.78 times the pixels, and decode and mux do not grow with the output),
  still under half a rendition; `decideCameraEgress` prices the slot by the
  shape it is about to start, so a box with room for a 360p camera and not a
  480p one refuses it (and retries on the cooldown) rather than overrunning.
  An adopted camera is charged at the 480p price while the switch is on,
  because its row does not say which size it was. The egress container's CPU
  cap is untouched.
- **The name stays `cam360p30`.** It is an identifier: object prefixes in the
  bucket, `hls_sessions.rung`, the playlist path, the retention sweep, the
  history and download plans and the edge Worker's route all key on it, and
  old recordings carry it. Renaming would mean reading two names everywhere
  for as long as an old recording exists, to change a string no viewer sees.
  `voice.hlsCameraStarted` logs `height` and `publishedLines` for each run.

### The presenter's camera is held at 360p while the party is on air

(With `LIVE_HLS_CAMERA_480` on, the default since 2026-09-25, the cap is
480p; see the section above. This is what the switch off restores.)

Measured on staging, 2026-09-12. A presenter turned their webcam on during a
live party: VP8 720p with three simulcast layers up to 1.5 Mbit/s, beside a
3.5 Mbit/s H.264 share. The client raised "your upload is not keeping up" and
the share collapsed to 640x360 at 17 fps. The two leave the same machine on
the same uplink and bid against the same bandwidth estimate.

So while this client's share is what a live egress is transcoding, the camera
is held at the **360p profile** — 640x360, 30 fps, 400 kbit/s, which also
matches `CAMERA_RUNG` in `server/src/voice/hls-ladder.ts` (the camera egress
itself transcodes at 360p30, so publishing anything bigger spends uplink the
HLS audience never sees). `effectiveCameraQuality` in
`client/src/lib/video-quality.ts` is the whole decision, pure, fed from the
same three facts `hlsSourceFor` already reads (a live egress on this channel,
this machine sharing into it, the SFU); `use-voice.ts` reads them from one
place (`applyWatchPartyCameraCap`) so the two halves cannot disagree about who
is presenting. It is a cap, not a setting — the chosen quality is stored
untouched and comes back the moment the session ends — and it never raises
somebody who already picked smaller. Client-only: a tab that has not reloaded
keeps the old behaviour.

**The cap holds through a quick re-share (2026-09-25).** Production rehearsal
C: the presenter stopped the SCREEN only and shared again two seconds later,
and the camera recording lost 3.1 s. The 2 s sampler saw "not sharing" and
lifted the cap, the camera was republished at full size, and the re-share
capped it again: two republishes, two new camera tracks, and each new track is
a camera egress restart on the server (the server itself leaves a running
camera egress alone while its track is still listed). The cap now also holds
while the room's live stream still names THIS peer as presenter
(`watchPartyCameraCapWanted` in `client/src/lib/hls-source-quality.ts`),
which is the server's return hold for a presenter who stopped sharing
(`HLS_PRESENTER_RETURN_GRACE_MS`), and comes off when the session does
(`voice-stream` null). A page reload still costs the camera its gap: the old
page's camera track dies with it, and the new one only exists once the
reloaded page has rejoined, published a camera and the egress has started on
it (17.5 s in the rehearsal, most of it the page coming back and the camera
being turned on again).

### The restart that should not happen at all: swapping the share in place

Rafael's framing, and it is a better fix than surviving the restart: in a watch
party the share control should offer to **change** what is being shared rather
than stop and start. Not shipped; written down here because the mechanism is
already available and the caveats are the whole of the design.

**The client does it.** `publishScreen` calls `LocalTrack.replaceTrack` when
a share is already up and the audio half did not appear or disappear. Same
track sid, same SFU-side track, same RTP stream, no new egress. Gaining or
losing the share's audio still unpublishes and republishes, because a
running Track Composite egress is bound to the sids it started with.

Three caveats, and the third is the one that would bite.

- **Whether the egress rides through a mid-stream resolution change is not
  verified.** The SSRC continues and the encoder reconfigures; whether the
  egress's GStreamer pipeline takes that gracefully cannot be tested on a dev
  stack, which has no LiveKit and no egress. This is the thing to try on a real
  party before promising it.
- **Simulcast layers are declared at publish.** `publishScreen` computes
  `screenSimulcastPlan(topHeight)` and constrains the capture to match, and an
  in-place swap keeps the layers the OLD capture declared. The new capture has
  to be constrained to the same top height, which `constrainScreenCapture`
  already does.
- **It cannot add or remove the share's audio, and that is exactly what a host
  re-shares for.** The audio half is a separate publication with its own sid,
  and a running Track Composite egress is bound to the pair it was started with,
  so an audio track published afterwards never reaches it. The 2026-09-09
  restart was Rafael re-sharing *to add the window's audio*: done as a seamless
  swap, the room would have gained the film's sound and the HLS audience would
  have stayed silent, with the picture never flickering to suggest anything had
  happened. So the seamless path is for **changing which window**, and gaining
  or losing the share's audio has to go through a real restart, which
  `probeScreenTracks` would need to notice by comparing the audio sid as well as
  the video one. Say so in the control's copy rather than letting the host find
  out from five hundred people.

None of this replaces the server-side work above. A share also dies for reasons
nobody chose: the window closes, the tab crashes, the machine sleeps.

### The presenter's socket blinking, which is the other way a session restarts

Watched live on 2026-09-09, the presenter of the party in question reconnected
and resumed the same peer id (`voice.resumeAdopted ... orphaned=true`). That is
the machinery working: the seat is held for 90 s and the person never left.

What it does to the transcode depends on which resume they get, and the
difference is not obvious.

- **`adopt`** (the registry has the row, which production runs) carries
  `sharingScreen` onto the new peer, so `pickHlsSharer` never loses the sharer
  and, if the client kept its LiveKit room across the WS reconnect (web and
  Electron do), the screen track sid is unchanged and **nothing restarts at
  all**.
- **`reconstruct` and a cold join** start the peer clean and wait for the client
  to re-declare. Between the roster push and that frame, `pickHlsSharer` finds
  nobody, and until this PR that was a **silent** teardown followed by a
  **silent** start: two `voice.hlsStarted` and no explanation, a new playlist
  URL, and a rebuffer for the whole audience. It is now `no-share` followed by
  a start, which at least names itself.

**The repair is not obvious and is deliberately not in this PR.** Holding the
session open whenever the presenter's peer is still seated would also hold it
open when they genuinely stop sharing and stay in the room, which leaks a core
and shows a frozen frame until the stuck-playlist rule notices twenty seconds
later. Carrying `sharingScreen` across a reconstruct the way `adopt` does is
narrower and probably right, and it still costs one clean restart because a
reconstructed client republishes with a new sid. Do it with the reason field
above in hand: one party's log now says which resume kind is actually
happening, which is the fact this reasoning is missing.

## Past broadcasts (replay)

"Transmissões anteriores": the owner and moderators of a `watch_party`
channel (whoever holds `START_WATCH_PARTY` or `MANAGE_CHANNELS` on it, same
OR the client's history icon and the server routes both check) can list what
already aired and watch a finished one back, without touching
`watch-party-panel.tsx` at all.

**The entity is a broadcast, not an `hls_sessions` row.** One broadcast is
every ladder rung (plus a `mic` archive and `cam360p30` camera pip row, when
those ran) that share a `(channel_id, started_at)` pair -- `hls-history.ts`
groups by that pair, the same mental model the rest of this file already
uses for "a session". `keep_replay` is written to EVERY row of the group at
once, so retention keeps or drops the whole broadcast together rather than
leaving, say, the audio-only mic file behind after the picture is gone.

**The presenter is a best-effort join, not a stored fact.** `hls_sessions`
carries only an ephemeral `presenter_peer_id`, and the schema comment on the
table says reconciling it with `channel_sessions` (the party/event row,
which does have `host_user_id`) is future work. So the presenter shown is
the `channel_sessions` row whose `went_live_at` is the latest one at or
before the broadcast's `started_at` -- the host, not necessarily whoever
happened to be on stage. No match (old data, or a mismatch) is `presenter:
null`, never a guess.

**No peak-viewer count**, on purpose: the live viewer count is derived from
the roster at request time and never written anywhere, so there is nothing
durable to read back. The field is left off the response rather than
invented.

**Recording is the host's choice.** A new row is kept only when the runtime
flag `watch_party_keep_recording` (env `WATCH_PARTY_KEEP_RECORDING`, **default
off**, per server, dashboard under controles → interruptores) is on for the
channel's server, or the broadcast already is. Every insert goes through
`keepRecordingValue` (`server/src/voice/hls-keep-recording.ts`): a later row of
the same broadcast (the camera, the voice archive, a row written by another
process) takes the value the broadcast already has, so a flag flip mid-party
applies from the next broadcast on. An in-place restart reopens its rows and
never touches the column. Rows written before this change keep their value, so
recordings already kept stay for their window.

With the flag off, `keep_replay` is `FALSE` and the broadcast goes
`LIVE_HLS_RETENTION_MINUTES` after it ends (default 10; a deployment may set
more). Inside that window "Manter gravação" in "Transmissões anteriores" keeps
it for `LIVE_HLS_REPLAY_HOURS` (default 720). **The window is the
broadcast's:** it counts from the latest `ended_at` among its rows, so a camera
or voice file, or a dropped rung, that stopped hours earlier stays until the
rest does (`server/src/voice/hls-broadcast-window.ts`). A row that never ended
holds its siblings for 24 hours from the start and no longer. The switch is **not** offered
while the party is live (nor on a broadcast under a minute), and the `PATCH`
answers 409 then. After the window the row moves to "Gravações antigas" as
"Gravação não está mais disponível" with no switch.

**Low-latency broadcasts replay too.** A `mode = 'll'` row is one pqp-remux
session: its `object_prefix` is a directory of CMAF objects
(`video-init-N.mp4`, `video-seg-N.m4s`, `audio-*`), and until 2026-09-22 nothing
named them in order, so an LL show listed in the history and could not be
played. The box now writes `master.m3u8`, `video.m3u8` and `audio.m3u8` there,
rewritten whole at most every 30 s and once more at the end
(`tools/pqp-remux/internal/r2/vod.go`):
plain HLS over the whole session, `EVENT` while live and `VOD` plus
`#EXT-X-ENDLIST` at the end, one `#EXT-X-MAP` per init segment with an
`#EXT-X-DISCONTINUITY` ahead of every change (a presenter's encoder restarting
produces dozens of those in one show). Replay reads the master and points its
two references at `/api/voice/hls-replay/:channelId/:startedAt/llvideo` and
`.../llaudio`, which sign every segment and every `#EXT-X-MAP` the same way a
rung's segments are signed (`buildLlReplaySignedPlaylist` in `hls-history.ts`).
The row's own `object_prefix` is read, never one rebuilt from `started_at`.
An LL show from before the box wrote playlists answers 404 on Watch.

That prefix used to be wrong. The API wrote `live/<channel>/<Date.now()>-ll`
into the row and the box wrote under its own `time.Now()`, a few milliseconds
later, so the row pointed at an empty prefix: retention "cleaned" nothing and
every LL show leaked in the bucket, while `keep_replay` protected nothing. The
start request now carries `startedAtMs` and the box uses it. Rows from before
that are repaired by hand with `server/scripts/hls-reconcile-ll-prefixes.ts`
(dry run by default; it also turns `keep_replay` on for every row it repoints,
because a repointed row with the old ten-minute window would have the sweep
delete the real recording on its next tick).

**An LL broadcast records the camera and the voice as well.** The picture is
pqp-remux's, but the presenter's `cam360p30` rung and the `-mic.ogg` archive
are LiveKit egresses either way, so an LL session gets a rungless companion
room (`llCompanions` in `hls-egress.ts`) that runs the same camera and archive
code a ladder room does, under the LL row's `started_at`. The three group into
one broadcast, and **Baixar** offers the camera and the voice, and the film
once the box has made it (next section).
An API restart mid-show adopts the companion's egresses like a ladder's; the
archive is never started twice for one session, because a second egress would
write over the same `.ogg`.

**Availability mirrors the retention sweep exactly**, not `cleaned_at IS
NULL` alone. A broadcast is `replayAvailable` when none of its rows are
cleaned AND the broadcast's latest `ended_at` is within
`LIVE_HLS_RETENTION_MINUTES` (`keep_replay` off) or `LIVE_HLS_REPLAY_HOURS`
(on) -- the exact negation of `dueSessions`' WHERE clause in
`hls-cleanup.ts`. Approximating with `cleaned_at IS NULL` alone would
repeat "A finished session went on answering as if it were live" above:
`cleaned_at` lags the real window by up to one sweep tick.

**Three routes**, all behind the same permission check
(`requireWatchPartyHistoryAccess`):

- `GET /api/channels/:channelId/watch-party/history` -- newest first, each
  entry's `sessionId` is the broadcast's `started_at` in epoch ms as a
  string (opaque to the client, just the value `hls-egress.ts` already uses
  to name a live session's URL).
- `PATCH /api/channels/:channelId/watch-party/history/:sessionAt` --
  `{ keepReplay: boolean }`. 409s once the segments are already gone, in
  either direction: there is nothing left to keep, and nothing left to stop
  keeping. (The path param is named `sessionAt`, not `sessionId` --
  `router.ts` requires anything ending in `Id` to be a UUID, and a timestamp
  never is.)
- `GET /api/channels/:channelId/watch-party/history/:sessionAt/replay` --
  mints a master playlist URL for an ended, still-available broadcast, with
  the SAME viewer-token machinery as a live stream (`hls-viewer-token.ts`,
  60-minute TTL). 404 unknown, 409 gone.

**Replay is served on its own path, not a mode on the live one.** LiveKit's
`SegmentedFileOutput` already writes two playlists per rung: the rolling
`livePlaylistName` the live proxy serves, which deliberately refuses
anything with `ended_at` set (see "A finished session went on answering as
if it were live" above -- that guard is a fix for a real incident and this
feature does not loosen it), and a second, ever-growing `playlistName`
(`<prefix>-index.m3u8`) that accumulates every segment for the whole run.
Replay just rewrites that existing object's segment lines into signed URLs,
under `GET /api/voice/hls-replay/:channelId/:startedAt(/:rung)`
(`hls-history.ts`'s `buildReplayMasterPlaylist` / `buildReplaySignedPlaylist`),
guarded by its own headerless capability door
(`tryHlsReplayCapabilityDoor`) mirroring `tryHlsCapabilityDoor` -- the
client's `HlsWatchPlayer` never attaches a header to a URL that already
carries `?t=`, so for a replay URL that door is the only way a request is
ever served, not a fallback.

**Client.** `WatchPartyHistoryDialog`
(`client/src/components/watch-party/watch-party-history-dialog.tsx`) is its
own mount, opened from a history icon next to the channel-settings gear
(shown only for a `watch_party` channel and only with the permission
above -- deliberately independent of `ChannelSettingsDialog`, which is
`MANAGE_CHANNELS` / `MANAGE_ROLES` only and would otherwise hide this from a
mod who holds `START_WATCH_PARTY` alone). Each row shows the date, duration,
presenter, a "Manter gravação" toggle and an "Assistir" button that mounts
`HlsWatchPlayer` with the minted replay URL -- the same read-only player
component the live path uses, with no chat overlay and no join/leave
wiring, so watching a replay never touches presence or the live watch-party
state machine.

**Reachable with no party running.** The history icon above lives in the
chat pane's header, which only mounts for a *selected* channel -- and an
idle `watch_party` channel (no live or pending party) is filtered out of
the sidebar entirely (see the big comment on `listed` in
`channel-list.tsx`), so it can never be selected. The moment a show ends
and nobody still has the channel open, the icon becomes unreachable for
everybody, permission included. Two more entry points fix that without
touching the listing rule: a small "Transmissões anteriores" link beside
`LivePartyBlock`'s create/pending card (and on its own, for a
`MANAGE_CHANNELS` moderator who may not start a party), and an item in the
server header's own context menu. Both are populated by
`watchPartyHistoryCandidates` (`client/src/lib/watch-party-history-access.ts`,
the same START_WATCH_PARTY-or-MANAGE_CHANNELS check as the icon, per
channel) narrowed by `useWatchPartyHistoryAvailability`
(`client/src/lib/use-watch-party-history-availability.ts`, a `limit=1` read
of the same history endpoint) so an entry never opens on an empty dialog.
Client-only; no new server route.

### Baixar: the film, the camera and the voice

A broadcast is not only something to watch back, it is footage. Each
available row in "Transmissões anteriores" has a **Baixar** panel offering up
to three files, and a file that is not there says which fact of the night it
was missing from rather than reading as an error:

| Entry | What it is | Absent when |
|---|---|---|
| Vídeo (stream) | The top available ladder rung's segments, concatenated; for a low-latency broadcast, the `film.mp4` the box made after the show (below) | an LL show from before 2026-09-24, or whose film job failed |
| Câmera do apresentador | Every run of the `cam360p30` pip, in order, as one `.ts` (below) | the presenter kept the camera off |
| Voz do apresentador | The `<startedAt>-mic.ogg` Track Egress wrote | `LIVE_HLS_MIC_ARCHIVE` was off (see above) |

**Nothing is transcoded, and nothing is buffered.** The API hands back the
objects the egress already wrote, signed one at a time and piped through with
backpressure (`streamWatchPartyDownload` in `hls-history.ts`), so a three-hour
broadcast never exists in the API process's memory. Muxing the three into one
deliverable would mean an ffmpeg per download on the box that runs the chat
API, and the three are more useful apart anyway: that is the whole reason the
mic archive is a separate file at all.

**An LL broadcast's film is made once, on the media box, after the show.**
Its picture is pqp-remux's CMAF: fragmented MP4 against a new init segment
every time the presenter's encoder restarts (the 2026-09-21 show had 35,
bouncing between 270p and 720p), with video and audio as two renditions. No
concatenation of that is a file, so when the API stops an LL session the box
queues a job (`tools/pqp-remux/internal/film`, one at a time, `nice -n 19`,
two x264 threads) that downloads the session's segments, splits each track at
every init change and discontinuity, places every group on one timeline from
its own `tfdt` (an init change keeps the clock; a watchdog restart starts it
over, which is detected as time going backwards and moved to follow what came
before, one shift for both tracks so the A/V offset inside it survives),
re-encodes to 1280x720 at 30 fps H.264 + AAC with faststart, and uploads
`<prefix>/film.mp4` beside the segments. Under the LL row's own prefix, so the
retention sweep deletes it with the session and `keep_replay` keeps it, with no
row of its own. It downloads as an `.mp4`. A two-hour show takes on the order
of fifteen to twenty-five minutes; a five-minute one well under a minute.

While it works the box keeps `<prefix>/film.json` current (`queued`,
`processing`, `ready`, `failed`, and an `updatedAt` refreshed every 30 s), and
the download listing answers `preparing: ["film"]` instead of a missing film,
which the dialog shows as "sendo preparado" and asks again every 20 s. A
status that has stopped refreshing for 150 s is a job whose process died (a
deploy of the box, a crash) and reads as no film, not as "being prepared"
forever; so does the first three minutes after `ended_at` before the box has
written anything. A film for a show the box did not make one for (older shows,
a failed or interrupted job) is made by hand on the box, with the same code:

```bash
set -a; . /etc/pqp-remux.env; set +a
/usr/local/bin/pqp-film -prefix live/<channelId>/<startedAt>-ll   # the ROW's object_prefix
```

`LL_FILM=off` in the box's environment turns the job off without a rebuild;
`FILM_WORK_DIR` (default the service's private `/tmp`) needs a few gigabytes
free per hour of show while a job runs.

**The camera can stop and start inside a broadcast, and every run is kept.**
Each time the presenter's camera starts (turned on, off and on again, a dead
egress coming back after its cooldown) it is a new egress, and a new egress
numbers its segments from `_00000` and rebuilds its `-index.m3u8` from empty.
Under one fixed name that overwrote the earlier run (2026-09-23 production
rehearsal), so every run after a session's first writes under
`<startedAt>-cam360p30-r<its start, ms>` (`cameraRunNames` in `hls-egress.ts`).
All of them start with the row's `object_prefix`, so the retention sweep and
`keep_replay` cover every run through the one row; the live playlist name is
the same for all of them, so viewers follow one URL. The edge Worker's segment
token names the run as its rendition (`edgeSegmentUrl`), so no Worker change
was needed. The download reads every run's `-index.m3u8` in start order and
moves each later run's MPEG-TS timestamps (`ts-timestamp-shift.ts`: PTS, DTS
and PCR, byte positions unchanged, so `Content-Length` stays exact) so it lands
where its own `#EXT-X-PROGRAM-DATE-TIME` says it started. The result is one
file whose length is the whole stretch from the first camera start to the last
camera stop, holding the last picture while the camera was off.

**A refused or dead camera is retried on a timer.** The two-minute cooldown
after `voice.hlsCameraRefused` (box budget) or `voice.hlsCameraDied` used to
end only at the next roster event, and a presenter alone on stage produces
none. Now the cooldown's end reconciles the channel itself
(`camera-cooldown-over` on `voice.hlsChangeHeard`); still refused means one more
line and one more retry two minutes later. Separately, `set-camera` is followed
by reconciles at 1.5, 5 and 15 s (`voice.ts`), because every client announces
the camera before it publishes it.

**The conventional video comes out as `.ts`, and that is a real file.** A rung's segments
are MPEG-TS, which is a stream format: 188-byte packets carrying their own
PAT/PMT and timestamps, no header at the front and no index at the back. Byte
concatenation in playlist order is therefore exactly the bytes a player would
have seen playing the playlist, which is why `cat *.ts > out.ts` works and why
the same trick does not work for fragmented MP4. VLC, mpv and ffmpeg play the
result directly. For an editor or a browser:

```bash
ffmpeg -i broadcast.ts -c copy broadcast.mp4    # remux, no re-encode
# and with the voice on its own track:
ffmpeg -i broadcast.ts -i broadcast-voice.ogg -c copy -map 0:v -map 0:a -map 1:a mixdown.mkv
```

**Order comes from the playlist, never from the bucket listing.**
`ListObjectsV2` answers in lexicographic key order, which matches segment
order only while the numbering keeps its width; the accumulated
`-index.m3u8` is the run's own record of what it wrote and when, so that is
what the download reads. A broadcast reassembled in listing order would still
play for its first few seconds, which is the worst way for this to be wrong.

**Two routes, the same permission and the same availability rule as replay:**

- `GET /api/channels/:channelId/watch-party/history/:sessionAt/download` --
  what exists and roughly how big, plus a ready-to-use URL per kind carrying
  the `?t=` capability. Sizes are a bucket listing per rung prefix, memoised
  for thirty seconds (long enough to cover the gap between opening the panel
  and clicking a link, short enough that the retention sweep cannot delete
  objects out from under an already-priced plan), bounded to a handful of
  prefixes because one entry is every key of one rendition. That listing is
  why the history LIST does not carry sizes: twenty
  broadcasts would be sixty round-trips to storage for a dialog that usually
  downloads none of them. The client asks when somebody opens the panel on a
  row, and the download that follows reuses the same listing rather than
  scanning the prefix again. **A listing that fails is a 503, never an empty
  answer**: "storage did not reply" and "that file was never written" are
  different facts, and conflating them tells a moderator the camera was off
  during an outage. Failures are not cached, so reopening the panel retries.
- `GET .../download/:kind` with `kind` in `film | camera | voice` -- the
  bytes, `Content-Disposition: attachment`, and an exact `Content-Length`:
  the plan refuses to exist unless the same listing priced every object its
  playlist names, so a playlist naming an object the bucket no longer has is
  a **409 before the head goes out** (a half-swept recording) rather than a
  file that looks complete and is not. 404 for a kind this broadcast never
  wrote, 409 once the retention sweep has been through, exactly as replay
  answers. The clock while streaming measures PROGRESS, not elapsed time, and
  progress is bytes storage delivered or bytes the socket accepted (its
  `drain`) and nothing else: an hour of film down a slow link is never
  mistaken for a stuck transfer, and a reader that stops reading altogether
  does not get to hold a storage connection and a server pipeline open on the
  strength of being backpressured. One `AbortSignal` drives the storage fetch
  AND the pipeline, because either half can be the one that stopped (aborting
  only the fetch is useless when the body has already arrived and the socket
  is the stuck end), with a six-hour absolute ceiling behind both.

**A download is a navigation, not a `fetch`,** so the byte route has the same
two doors the replay proxy has. Saving a `fetch` response means holding the
whole broadcast in the tab as a Blob first; the client therefore uses a plain
`<a href download>`, a navigation carries no `Authorization` header, and the
`download` attribute is ignored cross-origin anyway (the SPA and the API are
different origins in production) -- `Content-Disposition` is what actually
makes it a download. The headerless door
(`tryWatchPartyDownloadCapabilityDoor`) is therefore the one that answers the
product's own link, with the Bearer route for everything else.

### Apagar gravação: deleting a past broadcast

Every finished row in "Transmissões anteriores" has a quiet trash button. It
opens an in-page confirmation (never `window.confirm`) that names the broadcast
and its date and says plainly that the recording goes for everybody, that it
cannot be undone, and that copies somebody already downloaded are not affected.
Cancel holds the focus, Escape backs out, and the confirm shows busy and then
an error if it fails. It exists because a private audio leak into a party
needed to be gone, and the only way used to be hand-deleting objects on the box.

`DELETE /api/channels/:channelId/watch-party/history/:sessionAt` (same
`requireWatchPartyHistoryAccess` as the rest of the surface, so START_WATCH_PARTY
or MANAGE_CHANNELS; 404 for an unknown or already deleted broadcast, 409 while
any row of it is still on air) answers the fresh list, like the keep toggle.

**The delete is a database write, and storage is cleaned afterwards.**
`hls_sessions.deleted_at` is stamped on EVERY row of the broadcast (each rung,
the camera, the mic, an LL row) in one statement, in the same transaction as an
`audit_log` row (`watch_party.recording_delete`, the server's audit log shows who
deleted what; nothing between BEGIN and COMMIT touches the network). From that
instant every reader refuses it, whatever the bucket is doing:

- `AVAILABLE_PREDICATE` carries `deleted_at IS NULL`, so the list's
  `replayAvailable`, the replay mint, the download sizes and byte routes (the
  Bearer door and the headerless `?t=` door both go through it) and the LL and
  rung lookups all answer "not there". The list drops the group if ANY of its
  rows carries the stamp. `PATCH` (keep) and the replay mint answer 404.
- The replay playlist builders ask `broadcastDeleted` before their 30 s caches.
  Without that, a master or rung cached by a process, or one a viewer minted a
  token for before the delete, was served for up to 30 s; the test warms the
  caches and mints every token first.
- A playlist or download a viewer already holds signed URLs for stops when the
  objects go, which is seconds after the delete. Bytes already on somebody's disk
  are theirs.

The objects are removed by the retention sweep's own guarded path, never a
second one. `cleanDeletedBroadcast` (`hls-cleanup.ts`) runs it for the one
broadcast right after the route commits, in the background; the sweep treats
`deleted_at IS NOT NULL` as due at once, whatever `keep_replay` says, which is
also the backstop when the kick failed, found the media server unreachable, or
ran with no storage. Both go through `deleteSessionObjects`: the `live/<channel>/`
guard, every key vetted before any is deleted, the egress manifest beside the
prefix, and the skip while the egress is still running. A storage failure
therefore changes nothing a person can see: the row is hidden and refused, stays
due, and the next tick tries again (`countDueSessions` counts it, so the
dashboard's due number shows the debt).

**Runs and LL are covered by the prefix.** A rung restarted in place writes its
runs under `<object_prefix>-r<ms>...` and the mic archive's runs under
`...-mic-r<ms>.ogg`, all starting with the row's prefix; an LL row's prefix is a
directory (`...-ll/`) holding the segments, `master.m3u8`, `film.mp4` and
`film.json`. One listing of each row's own prefix reaches all of it.

**A deleted row is swept until it is settled, not once.** The LL film is made on
the media box after the show (about a quarter of an hour for two hours) and
uploaded under the prefix by a job the API cannot cancel, and a closing egress
uploads for a few seconds after the row is stamped ended. A delete right after
a show would sweep, mark `cleaned_at`, and the film would land afterwards for
nobody to look at again. So a deleted row is only stamped cleaned once it is
past `deletedSettleMs` from its `ended_at` (the retention window, and one hour
for an LL row); until then every tick lists and deletes again. For the usual
delete, days after the show, that is the first pass. The tombstone rows stay
(`deleted_at` and `cleaned_at` both set), hidden from the list, so counters and
the user stats copied from `hls_session_viewers` are untouched.

**What this does not reach.** An egress manifest (`live/<channel>/<egressId>.json`)
is deleted for the row's current `egress_id` only, as the retention sweep always
has; a rung that restarted in place leaves its earlier runs' manifests, which
hold metadata and no media. And any copy of the recording made outside the API
is out of reach: the egress box's `/srv/party-archive/live/<channelId>/`
(`docs/EVENT_RUNBOOK.md`, the 2026-09-12 postmortem) is a hand-made mirror that
nothing in this repository writes or prunes, so removing a leaked recording
also means removing that directory on the box by hand.

## Watching without an account

A streamer's link used to send a signed-out visitor straight to sign-up, and
many stopped there: Clerk's sign-up stalls inside Instagram and TikTok in-app
browsers, and in one party 78 of 86 newcomers never found the stream. The live
preview ("prévia ao vivo") lets that visitor watch first. Behind the per-server
runtime flag `live_preview` (`LIVE_PREVIEW`), default off, and then only for a
party whose host turned "Prévia pública" on.

### What the visitor sees

1. On `pqp.gg/c/<slug>`, or on the signed-out invite gate for a community
   invite, while a party whose host turned "Prévia pública" on is live, a big
   live card: the community's banner (never the stream), the
   live badge, the account count, a play button, "Acontecendo agora em
   #canal", the party's title, "Assistir agora" and "Prévia de N minutos, sem
   criar conta". On the community page it takes the banner's place at the top.
   It shows only while the flag is on for that community and a watch party is
   live.
2. "Assistir agora" opens the live page over the site and asks for a date of
   birth in a sheet, with the account gate's own fields and threshold
   (`MINIMUM_AGE_YEARS`). The check runs on the device with the shared
   `isAtLeastYearsOld`. The date is never sent and never stored; only the
   verdict is remembered (for the tab when adult, for a day on the device
   when not).
3. Under the threshold: no media request at all, a line that watching on pqp
   needs an account, which is also 18+, and no sign-up anywhere on the page.
4. Adult: the live page. The player (muted until tapped, full screen, a
   countdown bar that turns to the warning colour in the last 30 s), the
   party's title, the community with "Entrar na comunidade" and Share, an
   about card, the next sessions with "Me avisa", and a locked chat. On a
   phone the last three are tabs, and a sticky bar holds the countdown and
   "Criar conta e continuar assistindo".
5. When the window ends, "Sua prévia acabou" in a sheet with Clerk's own
   sign-up form inline. After sign-up the account joins the community (the
   `?join=<slug>` intent, or the invite path) and opens the channel it was
   watching (`stashLiveChannelIntent`, read by `refreshAfterJoin` through
   `pickArrivalPartyChannel`).

Every way to an account is pqp's Clerk sign-up, never a form of ours: the
inline `<SignUp>` in the end sheet and in the chat card, and the modal the
home page opens for every other button. All of them carry the same redirect
for sign-up and sign-in. The stashes run before the modal opens, and on the
first touch of the inline form. An inline sign-up that leaves the page (a
provider, an email link) comes back on `#/sso-callback` or another `#/...`
step, and `ClerkSignUpReturn` reopens the form in a sheet to finish it.

### What the listing tells the page

`GET /api/public/live-preview/communities/:slug` (and `.../invites/:code`)
answers, only while the flag is on for that community:

- per live channel, the party's **title** (`channel_sessions.title`, null
  without a party row) and the **account count** the app's live card shows:
  accounts on the playlist that hold no seat, plus accounts holding one. A
  count, never who. Preview visitors are never in it. Bounded at 500 ms, and
  absent when it could not be read in time;
- **upcoming**: at most three scheduled sessions, soonest first, only on
  public watch party channels @everyone can VIEW and only parties whose host
  turned "Prévia pública" on, with the title, the start and the channel name. No host, creator, description, cover or reminder
  count.

The community's tagline, category and member count come from
`GET /api/public/communities/:slug`, which already publishes them.

Umami events: `live_preview_view`, `live_preview_age_declined`,
`live_preview_play`, `live_preview_ended`, `live_preview_signup`. The account is
tagged `medium: live_preview` in its first-touch acquisition, unless a real
campaign link found the visitor first (first explicit touch wins).

### Who may be shown what

All of these, checked by the server every time, or nothing:

- `COMMUNITIES_ENABLED` is on, and `live_preview` is on for the server.
- The server is a community (`is_community`) and not suspended. Never a private
  server, never a DM.
- The channel is a server channel of type `watch_party`, not private, and the
  server's @everyone role can VIEW it after the channel's @everyone overwrite
  (the shared `computePermissions`). A visitor gets at most what a fresh member
  gets.
- The live party's host opted it in: "Prévia pública" in the party's options
  (`options.publicPreview` on its `channel_sessions` row), default off. The
  flag says a community may offer previews; the switch says this party does.
  A party with the switch off is not listed, `/start` refuses it with reason
  `not-public`, and its scheduled sessions stay out of `upcoming` too.
- A live HLS session is open on it. A screen share in an ordinary voice channel
  has no HLS transcode (the room gate above), so there is nothing to preview
  there without starting an egress for a stranger. That is deliberately not
  done.

### The host's switch

"Prévia pública" sits in the party's options: the setup card's Ajustes step
and the live "Opções" dialog. The hint gives the real window length
(`LIVE_PREVIEW_SECONDS`).

- It is drawn only where it can work. `GET /api/live-hls/config?serverId=`
  carries `livePreview: { seconds }` only while the flag is on for that server,
  and only then does the client ask `GET /api/channels/:id/live-preview`,
  which answers whether this channel passes every other rule (a community not
  suspended, a public watch party channel @everyone can view). With the flag
  off the config is unchanged and nothing more is asked.
- It is written through the party's ordinary options PATCH, so the same role
  table decides who may flip it: the host, a co-host, or MANAGE_CHANNELS
  (`edit` in `watch-party-session.ts`). A member with START_WATCH_PARTY who is
  not running this party cannot. The server validates the role, never the
  client.
- It can be flipped while the party is live. Off refuses new windows from the
  next `/start` (a fresh read), and the master playlist refuses new players
  within the 15 s fact cache. A player already running keeps its picture
  until its window ends, the same rule as the flag going off.
- Stored in the options JSONB, like every other per-party option, so there
  is no new column and no boot DDL. A row stored before the option existed
  reads as off.

### The window, enforced by the server

`POST /api/public/live-preview/start { channelId, ageConfirmed: true, ticket? }`
answers with the film's playlist URL and a ticket. The ticket is HMACed by the
API (a key derived from `CLERK_SECRET_KEY` for this purpose alone) and names a
random visitor id, the channel and the instant the window started. The playlist
URL carries a viewer token of purpose `preview` whose expiry IS the end of the
window. So:

- A reload, a second tab, the presenter restarting, and either API machine all
  continue the same window: the start time is in the ticket, not in memory.
- Nothing renews past the end. A ticket past its window is refused with
  `preview_ended` for `LIVE_PREVIEW_RESET_HOURS` (default 24).
- `LIVE_PREVIEW_SECONDS` (default 300) sets the window per visitor per channel.
- The window is NOT keyed on the address. Brazilian phones share carrier
  addresses, so "five minutes per IP" would give one visitor's window to a
  whole carrier. Clearing site data or a private window gets a new ticket.
  New tickets come from an address-keyed bucket (20, then one every 5 s), under
  the anon backstop, which bounds how fast that can repeat. The preview is a
  nudge towards a free account; the hard limits are the ones in the list above.

### What the token can open

The preview token shares the viewer token's key so the edge Worker
(`tools/hls-edge/`) plays it with no new secret, and enforces its expiry on
every request it answers. The Worker does need one deploy before the flag goes
on anywhere: it refuses a preview token on the camera rung (below). On this origin it opens one
door: the playlist proxy's header-less capability door, which asks for it by
name. On the session URL (the master playlist, fetched once per player) it then
re-checks the flag, the community and @everyone's VIEW (facts cached 15 s per
channel, the flag read live) and takes an address bucket. On a rendition it
does not: the edge coalesces every viewer's rendition poll into one origin
fetch carrying whichever token missed the cache, and shares the answer, so a
preview-only refusal there would reach the members polling the same rung. A
rendition names nobody, so a valid, unexpired preview token is enough for it.
**So switching the flag off, or a channel going private, stops new previews and
new players at once, and running players within the window**
(`LIVE_PREVIEW_SECONDS`), not within a playlist poll. Every other reader of a viewer
token (`verifyHlsViewerToken`, `decodeHlsViewerToken`, the replay proxy, the
downloads, the telemetry routes) refuses purpose `preview` unless it opts in.
A preview viewer also gets:

- **No party pass.** `stampPreviewStream` never adds `?pp=`, and the master
  playlist leaves it off for a preview token. The edge falls back to `?pp=`
  once `?t=` expires, so a pass would turn five minutes into six hours.
- **No camera, no presenter id, no seat, no socket, no chat.** The stream is
  `{ hlsUrl, startedAt, mode, partTargetMs }` and nothing else. The page never
  draws the presenter's camera, and the token cannot fetch it either. The
  token names the channel and the session, not a rung, so the rung is checked
  on its own. The origin answers a preview token only on the film's ladder
  (`livePreviewRungAllowed`, refusal `not-film`). The edge Worker refuses a
  preview token on the camera rung before its shared cache and its coalesced
  fetch (`previewRungRefused`), so the origin's refusal never rides a fetch a
  member shares. Deploy the Worker before turning the flag on: until then the
  edge can still answer the camera from its cache.
- **A valid Bearer always wins** (pitfall 16): a signed-in page that still holds
  a preview token is served on its own account.

**Viewer count: preview viewers are not counted.** The number is distinct
accounts on the playlist (`noteHlsViewer`), and a visitor id is free to rotate,
so counting them would let anybody inflate it. They are counted apart, as
`livePreview.playlistServed` on `GET /api/admin/metrics`.

The rare refusals are logged once per channel per reason per 30 s
(`livePreview.refused`, with `where` start or playlist), never with the ticket,
the token or the address.

### Trying it locally

The dev auth bypass signs every browser in, so the signed-out page is never
drawn. Two dev-only affordances, both inert in a production build:

1. Set `localStorage["pqp:dev-signed-out"] = "1"` in the browser and reload
   `/c/sandbox`. Under the bypass (and only in `vite dev`), the community page
   draws its signed-out half, preview included, and the sign-up button goes to
   `/app?join=sandbox`. Set `pqp:dev-user-suffix` too, so that button signs in
   as a fresh dev account and you see the arrival.
2. `node tools/live-preview-dev/fake-live.mjs` fakes a live watch party on the
   Sandbox (`#cinema`) with ffmpeg and a tiny local S3, no LiveKit. Start the
   API with the `LIVE_HLS_S3_*` lines it prints.

The invite gate is only drawn without the bypass, so trying the invite entry
point needs a client with a Clerk publishable key. Steps are in the PR that
added this.

### Code

- Server: `server/src/services/live-preview.ts` (eligibility, ticket, start,
  metrics), `server/src/api/live-preview-routes.ts` (the three public routes),
  the preview branch of `tryHlsCapabilityDoor` in `server/src/api/index.ts`,
  `mintHlsPreviewToken` and `stampPreviewStream` in
  `server/src/voice/hls-viewer-token.ts`.
- Client: `client/src/lib/live-preview.ts`,
  `client/src/components/live-preview/`, the shared date fields in
  `client/src/components/user/birth-date-fields.tsx`.
- Tests: `server/src/api/live-preview.test.ts` (flag off and on, per-server,
  private, suspended, expiry, dead Bearer), `server/src/voice/hls-preview-token.test.ts`,
  `client/src/lib/live-preview.test.ts`.

## How many people watched

Per broadcast (channel plus `startedAt`, the key the history dialog uses) the
server keeps three numbers: the **peak** of concurrent viewers, the **unique**
accounts that watched, and a **per-minute series** of concurrent viewers
(`hls_session_viewer_minutes`). Same for LL and conventional.

- **Where viewers are seen.** Every playing web viewer posts
  `POST /api/live-hls/presence` every 30 s with the `?t=` viewer token it
  already holds (`LIVE_HLS_PRESENCE_INTERVAL_MS`), so viewers the edge Worker
  serves entirely are counted too. Playlist responses this API serves and
  verified telemetry batches count as sightings as well, which covers tabs
  that predate the heartbeat and the native apps on the API path. The viewer
  is the authenticated account and must match the token's user, so an
  account can only count itself.
- **No write per poll.** A sighting is a map write in
  `server/src/voice/hls-viewer-counts.ts`. Each API process flushes at most
  once a minute per broadcast, in one statement: who it saw into
  `hls_session_viewers`, the concurrent reading into its minute and the
  running peak, and the accounts new to this broadcast added to the unique
  total in `hls_session_viewer_stats`.
- **Two API processes** write who they saw, not how many. Unique grows only
  by rows actually inserted (once per account), and the higher reading of a
  minute wins.
- **Concurrent means present at the same instant.** Each flush evaluates an
  instant 90 s in the past (by then both processes have written it) and
  counts viewers whose first-to-last-seen span covers it within 45 s (one
  heartbeat plus its timer). Fifty people who leave and fifty who arrive a
  minute later read as a peak of 50, not 100.
- **Watching now is a different number, and one number** (2026-10-04). The
  stored rows are flushed once a minute, so they are up to a flush behind and
  cannot answer "who is here this second". On 2026-10-03, in one live party,
  the app said 49, the operator dashboard said 96 and the rows said 73 within
  45 s and 97 within two minutes: three definitions, and the 73 was itself low
  by the flush lag. Each API process now also rewrites ONE row of its own
  every 10 s (`hls_session_presence`: the accounts it saw within the 45 s
  heartbeat tolerance, one upsert per process per broadcast, never per poll),
  and `presentHlsViewers` unions the fresh rows by account, so two machines
  never add and neither is a flush behind. A row older than 25 s is ignored,
  which is what takes a dead machine's viewers out. That is `liveViewers` on
  the dashboard (it was "seen in the last 120 s" over the stale rows) and, with
  the flag below, the in-app number, both leaving out accounts that hold a seat
  in the call (the roster counts those, the dashboard lists them as `inCall`;
  `voice_peers` answers for both machines, so with `VOICE_REGISTRY` off the
  dashboard reads every account on the playlist). It reads a few seconds old,
  not a minute.
  A rolling deploy dips it for about one heartbeat (30 to 40 s), because the
  new process starts with an empty map, and then it recovers.
- **An outage delays the count, it does not lose it.** A sighting no flush
  has stored is kept in memory until one does.
- **Privacy.** User ids stay in `hls_session_viewers`, are pruned 24 h after
  last seen, and nothing reads them back out: every reader counts rows.
- **Where it shows.** The past-broadcasts dialog ("pico de 12 pessoas · 31
  únicas"), `liveHls.viewers` on `GET /api/admin/metrics` (per live broadcast:
  now, peak, unique, plus this process's sightings and flush health), and a
  line under "transmissões" on the operator dashboard.
- **In the app: `watch_party_server_audience`** (per server, default off, a
  runtime flag: `docs/FEATURE_FLAGS.md`). The live card, the stage footer, the
  activity feed and the "busy" threshold all read `live.watching` plus the
  roster, and `watching` is a count of THIS process's sockets that sent
  `watch-live`: half the audience with two machines, nobody on a phone or an
  older tab that never sends it, and a person with three tabs three times. With
  the flag on, `channel-live` and `GET /api/channels/:id/live` also carry
  `viewers`, the distinct accounts on the playlist (above) minus whoever holds
  a seat (the roster is the client's own addend; `voice_peers` answers for the
  other machine's seats). Nothing local is mixed in, so every machine says the
  same number; the price is that a viewer the heartbeat has not noted yet (a
  few seconds) and a native player that sends `watch-live` but no heartbeat are
  not in it, which is also true of the dashboard. It is one optional integer in a
  frame that already goes to everybody who may view the channel every 30 s, read
  once per broadcast per fan-out from a 5 s shared cache, so the frame does not
  grow with the audience and a 500-person arrival wave is a handful of queries,
  not 500. The socket-auth catch-up and the 50 minute token renewal answer from
  the last read and never wait on the database. A client that does not know the
  field (every app already installed, a tab not yet reloaded) ignores it and
  shows `watching`, exactly as before; the web client reads
  `watchersWithoutSeat` (`@pqp/shared`). The number is absent, never zero, when
  it cannot be read. `liveHls.audienceViewers` on the metrics says it is
  running (`withViewers` climbs, `unavailable` belongs at zero), and
  `liveHls.viewers.here.presenceWrites` that the rows are landing. Native iOS
  and Android still show `watching` and are the follow-up.
- **Not counted:** native apps playing an LL session straight from the edge
  Worker (they do not send the heartbeat yet), and broadcasts from before
  this shipped.

## How you know it is running

The whole of the above can be deployed, configured and doing nothing, and for
a while that is exactly what it was. Three surfaces answer three different
questions, and none of them substitutes for another.

**Can it write a segment at all?** `GET /ready`, `checks.liveHls`. A signed
`HEAD` of a key that cannot exist against the `LIVE_HLS_S3_*` bucket, so a 404
is a pass and a 403 is the answer worth having. **It is not `checks.storage`**:
that is the attachment bucket, a different bucket with a different key pair,
and one being green has never implied anything about the other. Skipped, and
never a 503, while `LIVE_HLS_ENABLED` is not `"true"`.

**Did a transcode actually start?** `GET /api/admin/metrics`, the `liveHls`
block: `enabled`, `configured`, `allowlisted`, `ladder`, and `sessions` /
`maxSessions` / `rungs` / `oldestSessionMinutes` for the transcodes running on
the instance that answered. `sessions: 0` during a live watch party is the
egress not starting, which on the viewer's screen is a blank pane and in the
log is `voice.hlsStarted` never appearing. `sessions` sitting at `maxSessions`
with a party complaining of a blank pane is the concurrency cap
(`LIVE_HLS_MAX_SESSIONS`), and the log says so: `voice.hlsSessionsCapped`.

**Can the audience hear it?** The same block's `silentSessions`, against
`sessions`. Equal means every live party is going out with no audio at all,
which is a share picked without its own audio rather than a fault, and the host
is told in their own transmission panel. In the log it is
`voice.hlsStarted ... audio="none"`.

**Is the box carrying more transcodes than it should?** The same block's
`orphansStopped`. It belongs at zero. Anything else means a session leaked
handlers onto the media box and the monitor cleaned up after it; the log line is
`voice.hlsOrphanStopped`. See "When a session restarts" above for why this is
the number that bounds `LIVE_HLS_MAX_SESSIONS` actually meaning three.

**Are the recordings being deleted?** The same block's `uncleaned`: finished
sessions past their retention window that still hold objects. It belongs at
zero and self-corrects within a sweep tick (60 s) of each party ending.
**Climbing on its own is a dead sweep**, and it is the only symptom one has.

That last number exists because of a live production gap, which is worth
stating plainly since the shape recurs (CLAUDE.md pitfalls 9, 12 and 13).
`sweepHlsSessions` is a cold job, so it runs wherever `jobs.ts` runs.
Production splits that: `pqp-api` has every `LIVE_HLS_S3_*` secret and
`WORKER_MODE=api`, which skips every batch job; `pqp-worker` runs them and has
none of those secrets. So the sweep runs in the one process that cannot reach
the bucket, returns 0, and until now said nothing. Segments accumulate in R2
for good and the only evidence is the bill.

Two halves to closing it, and both are needed:

- **The code half** (done): the sweep logs `voice.hlsSweepMisconfigured` once
  per process when it is the one running and finds sessions it owes but cannot
  reach the bucket, and `uncleaned` on the dashboard makes the leak a number.
- **The operator half**: `pqp-worker` needs `LIVE_HLS_S3_*` **and**
  `LIVEKIT_*`. Not one or the other. The sweep's central rule is "ask the
  media server, do not trust the row". `ended_at` says when this cluster
  stopped believing in a session, and an API that restarted mid-share leaves a
  row ended while the egress keeps writing. Giving the worker the bucket
  without LiveKit would let it delete a live party's segments, which looks
  like corruption rather than a restart. `listActiveEgresses()` answers `null`
  ("could not ask") rather than `[]` ("nothing is running") when there is no
  media server to ask, and every caller treats null as leave-it-alone, so the
  half-configured worker now refuses instead of deleting. It is safe; it is
  just not sweeping, and `uncleaned` will say so.

## Turning it on in production

Everything below has to be true at once. Any one of them missing is the whole
feature off, and only two of them have a symptom you would notice.

### The state on 2026-09-09

| # | What | Where | State |
|---|---|---|---|
| 1 | `LIVE_HLS_ENABLED=true` | `pqp-api` | **missing** |
| 2 | `LIVE_HLS_S3_BUCKET` / `_ENDPOINT` / `_REGION` / `_ACCESS_KEY_ID` / `_SECRET_ACCESS_KEY` / `_FORCE_PATH_STYLE` | `pqp-api` | set, and the bucket was proved to accept a write, a read and a delete from that key pair on 2026-09-09 |
| 3 | `LIVE_HLS_DELAY_SECONDS` | `pqp-api` | set |
| 4 | `LIVE_HLS_PUBLIC_BASE_URL` | `pqp-api` | **not set, and correct**: signed mode is the default, the bucket stays private, and this is only read with `LIVE_HLS_SIGNED_URLS=false`. Never point it at `r2.dev` |
| 5 | `LIVEKIT_URL` / `_API_KEY` / `_API_SECRET` | `pqp-api` | set, `/ready` green |
| 6 | LiveKit **Egress** and Redis running beside the SFU | the media box | running (`livekit/egress:v1.14.1`, `redis:7-alpine`). **Stale since 2026-09-12** (corrected 2026-09-13, BROADCAST_PIPELINE B0.1): Egress moved off the SFU box onto a dedicated 4 vCPU Vultr worker, `216.238.108.42`, container `pqp-egress-prod`, config `/opt/sfu/hls/egress.prod.yaml`. Redis stayed behind on `sfu-pqp` (`216.238.114.79`), which is also still where LiveKit and the TURN relay run. See `docs/CAPACITY.md` §6b for the current split |
| 7 | `VITE_WATCH_PARTY_CHANNELS=true` at **web build time** | `deploy-web.yml` | **missing**. See "Client flag" below. This is the one no server setting can substitute for |
| 8 | `LIVE_HLS_S3_*` **and** `LIVEKIT_*` on `pqp-worker` | `pqp-worker` | **missing**, so the retention sweep cannot run anywhere. See "How you know it is running" |
| 9 | `LIVE_HLS_SERVER_ALLOWLIST` | `pqp-api` | unset, which means **every** server. It is now the *fallback* under `servers.live_hls_enabled`, which the operator dashboard writes with no restart. Either one keeps the create control off 908 other servers; the column is the one you can change at 21h on a Saturday. See below |
| 10 | `LIVE_HLS_MAX_SESSIONS` | `pqp-api` | unset, which means the default of 3 concurrent parties per process |

### What `LIVE_HLS_ENABLED=true` does, and no longer does

It used to do two things beyond making watch parties work, and both were
wider than the feature.

**It moved every server voice channel to the SFU.** `resolveVoiceTransport`
returned `livekit` with reason `hls` for any server channel as soon as live
HLS was on for that server, ahead of the size and community rules, so rooms
that are peer-to-peer and cost the media box nothing started being carried by
it. `docs/CAPACITY.md` §6b prices that: moving the peer-to-peer half onto the
box roughly doubles its bytes, and the monthly transfer allowance is what runs
out first, not the cores.

**Every screen share anywhere started a transcode.** `pushLiveHls` picked a
sharer with `sharingScreen && canStream` in any LiveKit room, `watch_party`
or not.

**Both are gone.** The promotion asks for a `watch_party` channel
(`liveHlsForcesSfu`), and so does the egress picker (`pickHlsSharer`'s room
gate). A party can only live in a `watch_party` channel: the create route
that the client actually calls,
`POST /api/servers/:serverId/watch-parties`, routes every party through
`findOrCreateWatchPartyRoom`, which finds or makes exactly that. So the flag
can be set instance-wide and an ordinary voice channel is decided by size,
community and its override exactly as it is with the flag off. The tests that
say so run with the environment variables really set:
`server/src/ws/voice-transport.test.ts` §"live HLS on" reads `profileReads`
to prove the member-count query still runs, which is the counter that catches
a narrow policy with a wide caller.

### The allowlist is now the ROLLOUT SWITCH, and that is the live reason

**Read this before reasoning from the old text.** The allowlist used to be
mandatory because of the blast radius above. That reason is gone: the flag no
longer touches an ordinary voice channel. Do not keep the allowlist because
of capacity, and do not drop it because capacity is handled. The reason it
still exists is a different one.

**`START_WATCH_PARTY` is not a rollout control.** The migration
(`start_watch_party_bit_2026_09`) ORed the bit onto every non-everyone role
already holding MANAGE_CHANNELS plus every seeded Moderator, which on this
instance is **2753 roles across 908 servers**. So `VITE_WATCH_PARTY_CHANNELS`
on globally, with the control gated on the bit alone, is a create button in
front of a few thousand moderators at once, most of them on servers where no
egress can run. That is not a quiet launch, and "they can press it, they just
get a party with no seatless audience" is the problem rather than a mitigation
of it.

**So the control follows the server too.** `canOfferWatchPartyCreate`
(`client/src/lib/watch-party-channels.ts`) needs BOTH the permission bit and
`enabled` from `GET /api/live-hls/config?serverId=`, which is the server-side
answer to `LIVE_HLS_ENABLED` + the bucket + the allowlist. `App.tsx` already
holds that answer for the open server (`useLiveHlsConfig`, fetched once per
server and cached for the page's lifetime, for the screen-share disclosure
sheet), so the gate costs no extra request. An unanswered config counts as
**no**, which is the opposite of `gateScreenShareStart` and deliberately so:
a button that appears a beat late costs a moderator nothing, a missed
disclosure costs a person a lot.

**The end state.** `VITE_WATCH_PARTY_CHANNELS=true` in the web build,
`LIVE_HLS_ENABLED=true` on `pqp-api`, and the servers that may run a party
turned on **in the dashboard** (`servers.live_hls_enabled`). Live in
production, invisible everywhere else.

**What a member on a non-allowlisted server sees: nothing.** Not a disabled
button, not an empty section, not a heading. `LivePartyBlock` returns `null`
when there is no live party and no create control, so the sidebar is byte for
byte the sidebar they had yesterday. Their voice channels are unaffected
(that is the narrowing above), and if somebody on an allowlisted server goes
live, only that server's members see the block. Pinned by
`the create control is absent on a server the operator has not allowlisted`
in `client/e2e/watch-party.spec.ts`, which flips only the config answer and
watches the same account with the same permission gain and lose the control.

### Widening it is a click now, not a secret

`LIVE_HLS_SERVER_ALLOWLIST` is a Fly environment variable, and
`fly secrets set` **restarts the machine**: every WebSocket closes, and the
old line here that said "no deploy, no rebuild" quietly skipped past that.
Worse, nothing anywhere showed which servers were on the list, so the only way
to answer "is Cinemoon allowed" was to read a secret.

So the per-server decision is a column: **`servers.live_hls_enabled`**, read
per request by `resolveLiveHlsForServer` (`server/src/voice/hls-egress.ts`),
the same pattern `COMMUNITY_HOME_ENABLED` and `is_community` already follow.
The operator dashboard's **controles** section searches the 908 servers by
name and writes it; `tools/admin-dashboard/README.md` has the screen.

**Three states, and which wins.**

| `live_hls_enabled` | Answer | Why that order |
|---|---|---|
| `TRUE` | on | a person decided about this server, from the dashboard, after whoever set the secret had left |
| `FALSE` | **off, even if the variable names the server** | this is the kill switch, and a kill switch that needs a deploy is not one |
| `NULL` | whatever `LIVE_HLS_SERVER_ALLOWLIST` says | nobody has decided; the environment is still the answer |

`LIVE_HLS_ENABLED` is above all three and is untouched: with it off, or
without the dedicated bucket, no row turns anything on. And the deploy that
added the column changed nothing, because every row was `NULL`.

**What "takes effect immediately" does and does not cover.** The server-side
capability is immediate: the next `join-voice-room` pins the transport with
the new answer, the next share reconcile starts or stops the egress, and the
next `GET /api/live-hls/config?serverId=` answers the new value. What is
**not** immediate is the create control in a tab that is already open:
`useLiveHlsConfig` caches the config per server for the page's lifetime, so a
host looking at the channel when you flip it has to reload before the button
appears. Flip it before the host opens the channel, or tell them to press F5.
The dashboard says so under the buttons.

Turning a server **off while a party is streaming** stops the egress at the
next reconcile and the audience loses the picture. That is the one control on
that page with a confirmation.

### Low latency is a click too (2026-09-25)

`LIVE_HLS_LL_ALLOWLIST` had the same problem `LIVE_HLS_SERVER_ALLOWLIST` had
before `live_hls_enabled`: adding a server meant an `.env` edit and a
container recreate. And low latency is the mode that makes many small parties
affordable: a conventional party transcodes and counts against
`LIVE_HLS_MAX_SESSIONS` (3), while an LL party is a `pqp-remux` passthrough
that only costs the camera rung and the voice archive (about 0.25 core
measured). So the per-server decision is a column too:
**`servers.live_hls_ll_enabled`**, the same tri-state, read the same way.

| `live_hls_ll_enabled` | Answer |
|---|---|
| `TRUE` | low latency is available on this server |
| `FALSE` | it is not, **even if `LIVE_HLS_LL_ALLOWLIST` names the server** |
| `NULL` | `LIVE_HLS_LL_ALLOWLIST` decides, exactly as before the column existed |

`LIVE_HLS_LL` and the edge playlist front (`LIVE_HLS_PLAYLIST_BASE_URL`) stay
the master switches above all three: no row can turn on a deployment that
cannot serve an LL playlist. Every existing row is NULL, so the deploy that
adds the column changes nothing, including for the servers production already
names in the variable.

**Where it is read.** `liveHlsLLServerOverride` (`server/src/voice/hls-remux.ts`)
reads the row per call, never cached, and a failed read answers NULL (the
variable), the same rule `liveHlsServerOverride` follows. Two readers:
`resolveHlsModeForChannel`, which reads it **only when the live party asked
for low latency** (with nothing requested the answer is `conventional`
whatever the row says, so the reconcile that runs on every roster event does
not pay a query for it), and `liveHlsConfigForServer`, which is what gives the
host the "Baixa latência (beta)" switch (`lowLatency.available`). A deployment
with `LIVE_HLS_LL` off issues no query at all. Pinned by "the per-server low
latency switch" in `server/src/voice/hls-ll-demotion.test.ts`, which runs with
`VOICE_REGISTRY=postgres` and `CLUSTER_BUS=postgres` set, and by the pure
matrix in `hls-remux.test.ts` ("NULL answers exactly what no override
answers").

**Where it is written.** The same operator route as availability:
`PUT /api/admin/server-live-hls` takes `{ serverId, enabled?, lowLatency? }`,
at least one of the two, and an omitted field is left as it is, so every body
the dashboard sent before this change means what it meant. The controles table
has a "baixa latência" column with its own three buttons, and the waitlist's
"Ativar" sets both at once. Audited as `server.live_hls_update` with a
`liveHlsLowLatency` change and logged as `operator.liveHlsLlServerSet`.

Like availability, the host's switch is cached for the page's lifetime
(`useLiveHlsConfig`), so a host who already has the channel open reloads
before "Baixa latência (beta)" appears.

### The one real cost left: concurrent parties

Measured on the same LiveKit and egress versions production runs (2026-09-09,
synthetic full-frame 30 fps motion, close to worst case for screen content):

| rung | cost |
|---|---|
| `720p30` | 0.51 core |
| `1080p30` | 0.88 core |

The default two-rung ladder is about 1.4 of the media box's 4 cores for one
party. `LIVE_HLS_MAX_LADDER_MBPS` prices the rungs, but read `decideLadder`'s
first rule: **the lowest rung always starts**, because a party with no
rendition is a party nobody can see. So the ladder budget degrades the second
and third party (they get their floor rung alone, 0.51 core each) and never
refuses one. Nothing bounded the count.

`LIVE_HLS_MAX_SESSIONS` does, default **3**: about 1.39 + 0.51 + 0.51, call
it 2.4 of 4 cores, leaving the SFU and the TURN relay the rest. The fourth
simultaneous party gets no transcode, logs `voice.hlsSessionsCapped`, and the
share still works over WebRTC for everyone seated in the room; only the
seatless audience misses out. Raise it for a bigger box; zero and anything
unreadable fall back to the default rather than turning the guard off.
`liveHls.sessions` and `liveHls.maxSessions` on `/api/admin/metrics` show how
close it is.

### The commands

Read the server id first; do not guess it.

```sh
# the event's server, by name
psql "$DATABASE_URL" -c "SELECT id, name FROM servers WHERE name ILIKE '%<part of the name>%'"
```

Then, in this order. Each is one command and each is reversible.

```sh
# 1. The web build. Nothing is visible without this, whatever the API says.
gh variable set VITE_WATCH_PARTY_CHANNELS --body true
gh workflow run deploy-web.yml --ref main

# 2. The retention sweep's process. BOTH, never one: the bucket without
#    LIVEKIT_* leaves the sweep unable to tell a finished session from a live
#    one. It refuses rather than deleting, so it is safe, but it does not sweep.
fly secrets set -a pqp-worker LIVEKIT_URL=- LIVEKIT_API_KEY=- LIVEKIT_API_SECRET=- \
  LIVE_HLS_S3_BUCKET=- LIVE_HLS_S3_ENDPOINT=- LIVE_HLS_S3_REGION=- \
  LIVE_HLS_S3_ACCESS_KEY_ID=- LIVE_HLS_S3_SECRET_ACCESS_KEY=- \
  LIVE_HLS_S3_FORCE_PATH_STYLE=-   # each value on stdin, never on the command line

# 3. The feature, confined to one server. Both in one command so there is
#    never a window where it is on for everybody.
fly secrets set -a pqp-api LIVE_HLS_ENABLED=- LIVE_HLS_SERVER_ALLOWLIST=-
```

The allowlist in step 3 is no longer a capacity guard, but it IS the rollout
switch: with the client flag on globally it is the only thing keeping the
create control off 908 other servers. Set it, and name only the servers the
launch is for. See "The allowlist is now the ROLLOUT SWITCH" above.

Step 3 restarts `pqp-api` and closes every `/ws`. Do it well before the event,
not during it.

### Reading it back, in order

```sh
curl -s https://api.pqp.gg/ready | jq '.checks.liveHls'
# {"ok":true,"ms":…}  not "skipped", which would mean the flag did not take

curl -s -H "Authorization: Bearer $ADMIN_METRICS_TOKEN" \
  https://api.pqp.gg/api/admin/metrics | jq '.liveHls'
# enabled true, configured true, allowlisted true, ladder listed,
# sessions 0, maxSessions 3, uncleaned 0,
# sweepsHere false (the sweep lives on pqp-worker)
```

Then, on a server that is NOT in the allowlist, confirm an account holding
START_WATCH_PARTY sees no Criar watch party control at all. That is the quiet
half of the launch and it is the half a metric cannot show you.

Then a real party on the allowlisted server, and during it:
`liveHls.sessions` at least 1, `liveHls.rungs` matching the ladder, and
`voice.hlsStarted` in the log. Ten minutes after it ends, `liveHls.uncleaned`
back at 0 and `voice.hlsSessionCleaned` in the log.

### Turning it back off

`fly secrets unset LIVE_HLS_ENABLED -a pqp-api`. One command, no deploy, and
a watch party goes back to the ordinary transport policy on its next pin.
Every other room was already on it. The
client flag can stay on: with the API answering `enabled: false` the create
surface still appears but nothing can broadcast, so unset
`VITE_WATCH_PARTY_CHANNELS` and redeploy web if the surface itself should go.

## Playlists at the edge

Every viewer's player polls the playlist proxy every 2 to 4 seconds for as
long as they watch, and the playlist body is identical for every viewer of a
given rendition at a given moment. At party scale that is hundreds of
identical requests a second landing on the API process that also owns the
Postgres pool. `tools/hls-edge/` is a Cloudflare Worker that sits in front of
that route, validates the viewer token itself and shares one origin fetch per
rendition per 2 seconds across every viewer instead of taking one request per
viewer. The numbers, and where this sits in a longer list of fixes for the
same underlying cost, are in
[`docs/plans/RELOAD_STORM.md`](./plans/RELOAD_STORM.md); the Worker's own
design (why only the rendition route is cached, why the token check stays
authoritative at the edge, the secret it holds and the one it deliberately
does not) is in [`tools/hls-edge/README.md`](../tools/hls-edge/README.md).

**Signed off 2026-09-14.** Sharing one origin fetch across every viewer of a
rendition means a ban or a lost VIEW permission (`hls-revocation.ts`) can, in
principle, keep reaching a revoked viewer for as long as OTHER viewers keep
that rung's cache entry warm — a structural trade-off of the caching itself,
not a bug. What closes it: `server/src/voice/hls-edge-revocation.ts` writes
every eviction to a Cloudflare KV denylist the Worker checks before EVERY
cache lookup, bounding the gap to 30 seconds wherever that KV namespace is
provisioned, and a party pass (the widest version of this gap, up to 6h) is
refused outright once the Worker's `ENVIRONMENT=production` and the KV
namespace is not. Read `tools/hls-edge/README.md` "What this Worker does NOT
make faster" and "Enabling in production" for the exact mechanism and the
provisioning steps before setting `LIVE_HLS_PLAYLIST_BASE_URL` in production
— the KV namespace is a separate operator action from the flag itself, worth
doing in the same sitting rather than after.

On the API's own proxy the list of who lost access is memory, and
`hls_revocations` is its copy: read before `listen()`, topped up every 30 s
(which also covers a bus frame the other instance missed), deleted once every
token it could catch has expired. No viewer request reads the table. If the
boot read fails, tokens from before that boot are checked against the real
permission once per viewer until a read gets through, and a check with no
answer keeps the viewer watching rather than cutting off an audience
(`voice/hls-revocation-store.ts`; logs `voice.hlsRevocationLoadFailed` and
`voice.hlsRevocationSaveFailed`).

### Deploying the Worker

```sh
cd tools/hls-edge
npm install
npx wrangler login                                 # once
npx wrangler secret put HLS_VIEWER_TOKEN_SECRET     # see README.md for the value -- NOT CLERK_SECRET_KEY
npx wrangler secret put HLS_PARTY_PASS_SECRET       # optional -- see README.md "The party pass"; omit to leave it off
npx wrangler deploy
```

Then in the Cloudflare dashboard add the DNS record: a proxied CNAME (or
A/AAAA, matching however the rest of `pqp.gg` is routed) for the proposed
`hls.pqp.gg` pointed at this Worker. `ORIGIN_BASE` in `wrangler.jsonc` already
points at `https://api.pqp.gg`; only the DNS record and the secret are
per-deploy setup.

### Turning it on: `LIVE_HLS_PLAYLIST_BASE_URL`

`restarts-api`. Unset (every deployment today) hands out the API-relative
playlist path exactly as before, untouched by anything in this section. Set
to the edge host (`https://hls.pqp.gg`), `viewerPlaylistUrl` /
`cameraPlaylistUrl` in `server/src/voice/hls-egress.ts` prepend it to the SAME
path a viewer's client already requests — no client rebuild, because
`resolveHlsUrl` in `client/src/lib/hls-playback.ts` already passes an absolute
URL through untouched (it exists for `LIVE_HLS_SIGNED_URLS=false`'s raw bucket
URLs, which are absolute the same way), and a master playlist's rung lines are
written as absolute PATHS that a player resolves against whichever host
actually served the master.

```sh
fly secrets set LIVE_HLS_PLAYLIST_BASE_URL=https://hls.pqp.gg -a pqp-api
```

Only affects SESSIONS THAT START after the deploy: `viewerPlaylistUrl` is read
once, when a session's `LiveHlsStream` is built, not on every playlist
request, so a party already underway keeps the URLs it was handed until it
restarts (a presenter reconnect, a ladder-restart) or a viewer reloads and
re-joins.

**Rollback**: `fly secrets unset LIVE_HLS_PLAYLIST_BASE_URL -a pqp-api`. The
next session started goes straight back to API-relative URLs. The Worker
itself needs no rollback of its own — with the flag unset, nothing ever points
at it, and it can be left deployed and idle.

### Two TTLs, two audiences: `LIVE_HLS_VIEWER_TOKEN_TTL_MS` and `LIVE_HLS_PARTY_PASS_TTL_MS`

`restarts-api` for either.

`LIVE_HLS_VIEWER_TOKEN_TTL_MS` moves the `?t=` token's lifetime off its
hardcoded hour (`HLS_VIEWER_TOKEN_TTL_MS` in `hls-viewer-token.ts`) without a
code change. `hls-revocation.ts` reads the same live value for how long it
remembers an eviction, so the two move together on purpose — raising the TTL
without also widening revocation's memory would let a stale grant outlive the
record of why it should not have.

`LIVE_HLS_PARTY_PASS_TTL_MS` sizes a SECOND, separate credential, `?pp=`,
that only the edge Worker ever checks (see `tools/hls-edge/README.md` "The
party pass" for the full design and its sharper revocation trade-off). It
defaults to and is hard-capped at six hours
(`LIVE_HLS_PARTY_PASS_MAX_TTL_MS`) regardless of what the env says — an
operator can shorten this window, never lengthen it past the ceiling, because
the ceiling bounds how long a leaked pass can cost a channel, not merely how
long a party is expected to run. Setting it to `0` disables the party pass
outright: nothing is minted, `?pp=` never appears on a stream URL, and the
edge Worker gates purely on `?t=`, exactly as before this existed. This is
the setting to reach for first if the revocation gap in the README is not
acceptable for an instance, short of building the KV denylist hook it
describes.

Neither env affects the other's credential: the API's own playlist proxy
(`hls-playlist-proxy.ts`) never looks at `?pp=`, by construction -- a party
pass is signed with a completely different derived key
(`partySecret()` vs `viewerSecret()`), so the origin cannot verify one even
if a caller pastes it into the `?t=` slot directly.

### What to watch

`voice.hlsPlaylistRejected` (the API's own counter) stays exactly what it was:
it only ever fires on a request that reached the origin, which with the edge
in front means a cache MISS whose token the origin re-checked, or a request
against the session/master route (always forwarded, never cached — see the
Worker README for why). It should read close to zero regardless of viewer
count, same as before.

The Worker has no counterpart to that pipeline — its own stdout is
Cloudflare's, read from the dashboard's Logs tab (Real-time Logs, or wire up
Logpush) or `wrangler tail --config tools/hls-edge/wrangler.jsonc`, not from
this repo's Grafana Loki. It logs three structured lines to watch there:
`hlsEdge.originFetch` (one per real origin round trip -- this is the number
that should stay flat as viewer count grows, since it no longer scales with
viewers, only with rungs × colos), `hlsEdge.cacheHits` (a periodic summary,
not per-request -- this is what SHOULD scale with viewer count, and is the
Worker doing its job), and `hlsEdge.playlistRejected` (a bad token at the
edge, rate-limited the same shape as the API's own rejection log). See
`tools/hls-edge/README.md` "Load shape" for what one Worker invocation costs
and what the numbers should look like at party scale.

If the party pass is on, one more line belongs at or near zero:
`hlsEdge.partyPassMissWithoutToken` -- a viewer authorised only by a party
pass hit a cache miss with no origin-verifiable `?t=` in hand (no token at
all, or one present but expired/invalid; see `tools/hls-edge/README.md` "The
party pass", point 2). Fires occasionally on an idle rung with few viewers;
fires often on a busy rung, which is worth investigating rather than just
watching, since a busy rung should almost never run its cache dry.

## Segments at the edge

**Built, behind `LIVE_HLS_SEGMENT_BASE_URL` (unset by default).** Playlists
at the edge (above) fixed the polling cost; this moves the segment BYTES off
R2's S3 endpoint and onto the same Worker. Unset, every segment line of a
rendered playlist is a presigned R2 URL, as it always was. Set to the Worker's
host (`https://hls.pqp.gg`), every segment line becomes
`/api/voice/hls-segment/:channelId/:startedAt/:name?s=<capability>` on that
host, and the Worker serves the object out of its colo cache, reading R2
through a binding on a miss.

**Why it was built after all.** This section used to say R2 had never been the
bottleneck. That was measured from London. From São Paulo on 2026-09-23 a
presigned GET of a 1.2 MB segment on `pqp-live-enam` took 177 ms to first byte
at p50 and 298 ms at p99, over HTTP/1.1 at ~40 Mbit/s per connection, because
the bucket is in eastern North America (R2 has no South America location) and
the S3 endpoint cannot be cached. The same object out of the Worker's GRU
cache: 20 ms at p50, 38 ms at p99, HTTP/2, 260 to 350 Mbit/s. On 2026-09-21
the conventional ladder stalled in 62% of viewer windows while replaying the
same archived segments locally gave zero stalls, which points at delivery.
The full table and the staging load test are in
`tools/hls-edge/README.md` §"Segments at the edge" and the PR that shipped it.

**Security is the presigned URL's, scoped tighter.** The capability names a
channel, a session, a rendition and an expiry equal to
`LIVE_HLS_URL_TTL_SECONDS`, and no viewer, because the playlist it sits in is
shared exactly as the presigned URLs were. The Worker rebuilds the object key
from the path, so a capability cannot reach another channel, session or rung.
It is signed with a fourth derived key (`HMAC(CLERK_SECRET_KEY,
"pqp-hls-segment")`, `HLS_SEGMENT_TOKEN_SECRET` on the Worker), so no viewer
token or party pass can pass as one. Revocation is unchanged: it lives on the
playlist route, and a URL already handed out lives out its TTL, as before.

**Turning it on, and off.** Worker first (secret, then `wrangler deploy` with
the `LIVE_SEGMENTS` binding), prove the route answers 401 to a tokenless
request, then set `LIVE_HLS_SEGMENT_BASE_URL` on the API. It is read per
render, so a party that is already live moves on its next playlist refresh,
and unsetting it moves it back the same way. Exact commands:
`tools/hls-edge/README.md` §"Segments at the edge".

What follows is the design record from before it was built, kept because it
explains why the Worker and not a public bucket domain.

**What the egress cannot do.** LiveKit egress 1.14's `S3Upload`
(`livekit.S3Upload` in `@livekit/protocol`) has no `Cache-Control` field, and
tracing it through to the actual PUT (`livekit/storage`'s `s3Storage.upload`,
`s3.go`) confirms the `s3.PutObjectInput` it builds never sets one either --
only `Metadata` (arbitrary `x-amz-meta-*` pairs, not a real header), an
optional `Tagging`, and `ContentDisposition` (defaulted to `"inline"`). There
is no config knob on the egress side, full stop; forking egress to add one
is out of proportion to what B1.4 is worth (see the plan doc). What DOES
already happen on the GET side: this proxy signs every segment URL with a
`response-cache-control=public, max-age=31536000, immutable` override (S3's
per-request response-header override, which R2 honors on `GetObject`), so
each viewer's OWN repeat fetches of a segment (a seek backward, a stall
retry) are answered from THAT viewer's browser cache. That is real and
shipped; it is not the same thing as the cross-viewer, CDN-level sharing this
section is about.

**The two ways to close the cross-viewer gap, and which one to build.**

1. **A Worker on GET, serving segment bytes off its own R2 credentials.**
   `tools/hls-edge/` already validates a viewer's token on every playlist
   request; the same Worker would answer `/{stream_id}/{rung}/{seq}.ts`
   itself from an R2 binding (ALWAYS_ON A1.2, not yet landed), set
   `Cache-Control: public, max-age=31536000, immutable`, and cache the
   response in the Workers Cache API keyed on the PATH alone, never the
   token — a segment is the same bytes for every viewer, so one colo fetch
   serves the whole city. The bucket stays private: no custom domain, no
   `r2.dev`, no signed URL ever reaches a browser. The playlist rewriter
   stops signing segment lines and emits Worker-relative paths instead,
   exactly the same swap `LIVE_HLS_PLAYLIST_BASE_URL` already does for
   playlists.
2. **A Cloudflare Cache Rule on a custom domain in front of the bucket.**
   R2 supports Custom Domains: point a hostname (e.g. `hls-cdn.pqp.gg`) at
   the bucket, then a zone-level Cache Rule matching the segment path
   (`*.ts$`) sets Edge TTL / Browser TTL to a year, overriding whatever (or
   nothing) the origin sends via `Cache Eligibility: Eligible for cache` plus
   an explicit Edge TTL -- R2 does not need to answer `Cache-Control` at all
   for this to work, since the rule can force caching independent of it.
   This is genuinely simpler to turn on (a DNS record and a dashboard rule,
   no Worker code) but it requires the bucket to be reachable at a public
   hostname, which is what `LIVE_HLS_PUBLIC_BASE_URL` staying unset has
   deliberately avoided so far, and it still leaves the presigned-URL
   question open: either the custom domain serves the bucket UNAUTHENTICATED
   (anyone with a segment's URL can fetch it forever, no viewer-token check
   at all -- a materially different exposure than today's per-viewer signed
   URL) or it still requires a signature, at which point the same
   per-viewer-URL problem that defeats caching today is back, just under a
   friendlier hostname.

**Chosen, and now built: option 1, the Worker.** It is the only one of the two that keeps
the bucket private AND gets cross-viewer sharing, because it puts a
viewer-token check back in front of the cache instead of removing the check
to get the cache. It costs more to build (the R2 binding, a route, tests) and
depends on ALWAYS_ON A1.2's credentials landing in `tools/hls-edge/` first;
option 2 is recorded here so a future reviewer does not re-propose it as a
quicker path without knowing what it trades away. Build it as B1.4 describes,
after A1.1 and A1.2: `docs/plans/BROADCAST_PIPELINE.md` §3, and
`docs/plans/ALWAYS_ON.md` task A1.x for the R2 credential seam this depends
on.

## Fast first frame (`party_fast_start`)

A runtime flag (`PARTY_FAST_START`, default off, per server, delivered as `fastStart` on `GET /api/live-hls/config`; dashboard: controles, interruptores, and the per-server override) that changes what a VIEWER's browser does while it waits for the first frame. Nothing about packaging, segment or part durations, egress, remux or LL moves. The client half is `client/src/lib/party-fast-start.ts`; the app shell writes the selected server's answer there and the player reads it once per mount.

What it does, with the flag on:

- **The bubbles film is held back.** The holding screen's looping film is 1.1 MB and downloads at exactly the moment the init segment and first media segment need the link. It stays a 36 KB poster for the first 8 s and is never fetched on a link the browser calls slow (`navigator.connection`). In the local bench this is the whole win when the app is service-worker controlled.
- **The player chunk is fetched early** (`preloadHlsEngine`, from the app shell as soon as the server's answer says on) instead of when the playlist URL arrives. Worth about 0.6 s on a cold browser (a first visit, an in-app browser), about nothing behind the service worker.
- **The wait is told truthfully.** Before the first frame the holding screen used to say "The stream stalled, reconnecting", the default answer of `resolveHoldingScreenReason`, which cannot tell a first load from a stall. It now says "Connecting to the stream", then "Loading the first seconds of the picture", then counts seconds out loud from 5 s. The two rotating lines with a censored swear are dropped.

- **The first segment downloaded is the first one shown.** Only matters on a ladder of two rungs or more. With `startLevel: -1` hls.js by default fetches the first segment of the lowest rung just to time it, throws it away ("will not be buffered") and fetches the same segment again from the rung it picked, so the picture waits for two downloads. The flag passes `testBandwidth: false`, and the rung is picked from the bandwidth estimate the player already seeds (`lib/hls-slow-start.ts`). In the bench, three rungs, flag on before and after this: Wi-Fi 0.50 to 0.31 s, 4G 1.79 to 1.15 s, fast 3G 7.8 to 5.2 s, 0.8 Mbit/s 17.0 to 13.8 s, same 480p first picture and no added stall. A single rung (the default ladder, and every LL master) was never tested and does not change.

What it deliberately does not do: pick a lower first rung, shorten manifest retries (the LL master retry is paced to the edge's `Retry-After` on purpose), or touch the LL governor's hold-back.

Measure it with `tools/party-first-frame-bench/` (README there): local mock HLS origin, CDP throttle, modelled numbers, not a real egress.

## Client flag

`VITE_WATCH_PARTY_CHANNELS=true` turns on the create affordance and the
distinct sidebar row (icon, description, pulsing `AO VIVO` pill with the
viewer count, off under `prefers-reduced-motion`). Default off: production
shows nothing new until Rafael flips it. With the flag off an existing
`watch_party` channel renders and joins as a plain voice channel.

**It is the outer gate, not the rollout.** The build flag is global by
construction (one bundle, every server), so it says whether this build has
watch parties in it at all. WHERE they are offered is
`canOfferWatchPartyCreate`: the permission bit AND the open server's
`GET /api/live-hls/config?serverId=` answer. Turning the build flag on
without an allowlist offers the control on every server whose moderators hold
a bit that was backfilled onto 2753 roles. See "The allowlist is now the
ROLLOUT SWITCH" above. With the dev
auth bypass on, `?watchParty=1|0` latches the flag for that tab
(`client/src/lib/watch-party-channels.ts`). `GET /api/live-hls/config` is on
main now, so this flag could follow it the way Baú follows
`/api/community-home/config`; it does not yet.

**How production turns it on.** It is a BUILD-TIME flag, so no API secret can
do it and no server flag implies it: the string has to be in the environment of
the `pnpm --filter @pqp/client build` step in `deploy-web.yml`, or the bundle
Cloudflare Pages serves simply has no watch party in it. Until 2026-09-09 the
name was not in that workflow at all, so the answer was permanently "off"
however `LIVE_HLS_ENABLED` was set on `pqp-api` — the server could start an
egress that the shipped client had no surface to show.

```sh
gh variable set VITE_WATCH_PARTY_CHANNELS --body true
gh workflow run deploy-web.yml --ref main       # rebuild and republish Pages
```

Then read it back off the deployed bundle rather than trusting the run:

```sh
curl -s https://pqp.gg/ | grep -o '/assets/index-[A-Za-z0-9]*\.js' | head -1
```

and check the sidebar shows Criar watch party for an account holding
START_WATCH_PARTY. `gh variable delete VITE_WATCH_PARTY_CHANNELS` plus another
web deploy is the way back off; it needs no code change either way. The same
applies to `VITE_WATCH_PARTY_SCHEDULE` (the sidebar's next-session hint) and
`VITE_LIVE_REACTIONS`. Staging sets all three to `true` by default
(`deploy-staging.yml`), which is why a thing can look shipped there and be
invisible in production.

## Convidados

Full plan: `docs/plans/WATCH_PARTY_GUESTS.md`. Steps 1-3 (the setting, the
client surfaces, the audio) shipped in PR #554; steps 4-5 (faces — canvas
tiles on the stage rung — and the fullscreen/viewer-stage-box changes) are
**pending**.

**The stage is gone, replaced by guests.** A watch party used to be a voice
room with an audience bolted on: `voiceEnabled` plus a `stageMode` decided who
could speak, and a plain viewer could take a silent seat in the room,
indistinguishable from someone the host had actually put up. Convidados
collapses that into one per-party setting, off by default, and the model
changes with it: **nobody but the presenter and accepted guests is ever in the
room.** A viewer never acquires a seat and never sees a seat count.

**The setting**, first in the options list, above slow mode
(`WatchPartyGuestsSetting`, mounted from `watch-party-options.tsx` — not one of
the two files frozen ahead of PR #538's rewrite):

| `guests` | pt-BR | what happens |
|---|---|---|
| `off` (default) | Ninguém, só assistem | No requests, no invites, no seats. |
| `invite` | Só quem eu chamar | The host and co-hosts call people up by name. |
| `request` | Podem pedir pra falar | A viewer may ask; the host accepts or passes. |

**Migration, read time only.** `channel_sessions.options` is JSONB, so there is
no column migration — `withDerivedWatchPartyGuests` (`packages/shared`) maps
the old `voiceEnabled`/`stageMode`/`raiseHand` triple to `guests` on every read
that lacks the key, and the server writes back a derived triple so a stale tab
or a native app that has not shipped `guests` yet keeps parsing a party it
understands. `everyone` has **no** replacement — it is retired outright,
mapped to `request` (which, unlike `everyone`, closes the floor) — because it
is what let the 2026-09-05 spike turn a 200-person room into an open
microphone in twenty minutes.

**A guest's lifecycle** is `channel_session_stage_invites` (still that table,
comment renamed to "the guests table"), with a new `accepted_at`:
`invited` (called up, or approved off the request queue — `accepted_at NULL`)
→ `join`, run by the invited person on themselves → `onAir` (`accepted_at`
set). `WATCH_PARTY_MAX_GUESTS = 3` bounds the **accepted** rows only; an
unanswered invitation never holds a slot, and the cap is enforced
transactionally on `join` (`joinWatchPartyGuestSlot`), which is the one
operation two people can race for the last one. The request queue is
`channel_session_raised_hands` with a new `declined_at`: a decline survives
the row (for `GUEST_REQUEST_COOLDOWN_MS`, five minutes) rather than deleting
it; a withdraw still deletes outright, no cooldown for changing your own mind.

**The route**: `POST /api/watch-parties/:id/guests` (`/stage` is kept as a URL
alias for one release, same handler, same eight-action body — see
`watchPartyGuestsRequestSchema`). `invite`/`accept`/`decline`/`remove` need the
new `manageGuests` permission-table action (host and co-host, deliberately
**not** a manager — the roster is the show's own call). `request`/`withdraw`
need only the ability to see the party, rate-limited, and refused unless
`guests === "request"`. `join`/`leave` are the invited person's own row.

**The publish grant's third axis.** `liveKitPublishGrant` gained
`canShowFace`: an accepted guest gets `canPublish: true, canPublishSources:
[microphone, camera]` and nothing else — never a screen share, so a guest can
never confuse `pickHlsSharer`. Resolved in the one place SPEAK/STREAM already
were, `resolveVoicePublish` (`server/src/voice/speak.ts`), so the WS join, the
SFU token mint and the live re-check after a permission change cannot
disagree about it. A seatless viewer's grant is structurally `{canPublish:
false}` — the token carries no microphone source for them, whatever a patched
client tries.

**The audio (step 3, what makes guests audible): the presenter's browser is
the mixer.** The audience never joins the room, so the only way a guest's
microphone reaches the stream is through the browser that is already hearing
them. `client/src/lib/stage-mix.ts` sums the presenter's own processed
microphone plus every accepted guest's subscribed mic stream (through a
limiter, the same reasoning `screen-mix.ts` uses for its own bus) and publishes
the result under the LiveKit track name `stage-mix`
(`STAGE_MIX_TRACK_NAME`, both in `client/src/lib/livekit-session.ts` and
`server/src/voice/hls-egress.ts`) — a second `Microphone` source, told apart
by name the same way `mic-archive` and `voice-track` already are (pitfall 14).
It **replaces** `voice-track`, never both at once: `pickScreenTracks` prefers
`stage-mix` when both happen to exist, and the client publishes one or the
other depending on `guests !== "off"`, wired through the existing
`syncVoiceTrackPublication`/`effectiveVoiceSeparated` machinery from PR #544 —
guests on forces "separada" the moment the party goes live, independent of the
host's own standing preference, so the stage rung exists from the first
second rather than switching mid-show. `pickScreenTracks` and
`reconcileCameraEgress` needed no other change: the slot, the rung name
(`cam360p30`) and the adoption path are exactly #544's.

**Out of scope for PR #554, i.e. what step 4-5 still owe:**
- **Faces.** `stage-tiles.ts` (a canvas composite of the presenter's and every
  guest's camera, published under `Track.Source.Camera` name `stage-tiles`)
  does not exist yet. Today's stage rung carries voice only; a party with
  guests but no presenter camera runs the same audio-only shape #544 already
  built (`VOICE_RUNG`).
- **The viewer's stage box.** Fullscreen still unmounts `WatchCameraPip`, the
  "hide" collapse, and the drift corrector between the stage rung and the
  film are all still open. §5.5 of the plan has the design.
- **The presenter's own tile preview and the activity feed's "{name} entrou/
  saiu no ar" rows** (§3.7) — tied to faces, deferred with them.
- **Retirement of the old stage keys and code paths.** `watch-party-panel.tsx`
  and `watch-party-transmission.tsx` are frozen ahead of PR #538's rewrite, so
  `mayTakeWatchPartySeat`, `watchPartySpeakAffordance`,
  `watchPartyStageRequestSchema`, `lib/watch-party-seat.ts` and the retired
  translation keys (`watchParty.live.joinCall`, `watchParty.stage.*`, …) are
  all still present, deliberately, as fossils that file still calls. They come
  out with #538, not before.

**Where the new client UI lives.** Nothing was added to
`watch-party-panel.tsx` or `watch-party-transmission.tsx` beyond what was
already there: every new control (`client/src/components/watch-party/
guests/`) is mounted from `App.tsx` as an independent overlay
(`WatchPartyGuestsOverlay`) rather than threaded through either frozen file —
the request button, the guest panel, the invitation dialog, the on-air strip,
and the header avatars all live there. `App.tsx` also owns
`voice.setWatchPartyGuests(mode, onAirUserIds)`, the one call that tells
`use-voice.ts`'s mixer what to carry, fired from an effect keyed on whichever
party this browser is presenting.

## The waitlist

Rafael, 2026-09-25: watch parties are gated per server because each one costs
media-box CPU, so treat the gate as a campaign. Everybody sees the button, the
button explains the feature and takes names, and the operator turns servers on
by hand. That doubles as a measure of demand: sodtz ran a 61-person film night
on a plain voice channel because his server did not have watch parties.

**Nothing here touches a server that runs parties, or a party that is
running.** The teaser is drawn only where `GET /api/live-hls/config?serverId=`
has answered `enabled: false` (`shouldOfferWatchPartyTeaser`,
`client/src/lib/watch-party-waitlist.ts`); `true` gets exactly the create
control it had before and `null` (not answered yet) gets nothing. The client
does not even ask the waitlist API for a server whose config said yes. On the
server, joining refuses a server where `resolveLiveHlsForServer` already says
yes (409). The one write that reaches the availability column is the
operator's own flip, and the waitlist follows it, never the other way round.
Pinned by "the waitlist teaser" in `live-party-block.test.tsx` (it never
replaces the create control and never covers a live party) and by
`client/e2e/watch-party.spec.ts` passing unchanged with the campaign on.

### What a person sees

- **The teaser.** In the sidebar slot where Criar watch party lives, for
  everybody in a server that does not have watch parties: "Watch party" with
  "Acesso antecipado" under it, or "Na lista" once they joined
  (`LivePartyBlock.teaser`). Only in the branch with no live party and no
  create control.
- **The dialog** (`components/watch-party/waitlist/`): an illustration of a
  party (`WatchPartyStageArt`: the landing's own hero photo as the film,
  the real `LivePill`, the presenter's camera in the corner layout, the chat
  column, reactions on the real `live-reaction-float` keyframe, which stop
  under reduced motion), the five things a party is, why it is gated, and then
  one of four endings, decided by the server:
  - `request`: the owner, an admin, or anybody holding MANAGE_CHANNELS or
    MANAGE_SERVER. Which server (defaults to the open one), roughly how many
    would watch (five ranges, required), what they want to watch (140
    characters, optional) and a Twitch or Kick channel (optional, normalised
    to `twitch.tv/name` or `kick.com/name`).
  - `member`: everybody else. "Peça para quem administra o servidor", and
    "Eu também quero", which records `interest`: counted, never acted on.
  - `serverless`: somebody with no server (typically arriving from the public
    page). Their interest has `server_id` NULL.
  - an existing row, shown as what it is: waiting ("Você está na lista",
    with "Editar pedido"), declined, or approved.
- **"Watch party liberada!"** when the operator turns a server on
  (`WatchPartyApprovedToasts`): live over the socket, and from
  `GET /api/watch-party/waitlist/approvals` at boot for anybody who was
  offline, until they press a button. "Abrir servidor" is a full load of
  `/app/server/<id>`, because the tab's live-hls answer is cached and still
  says no.

### The table, the routes, the notice

`watch_party_waitlist` (`schema.sql`): one row per person per server (a
partial unique index, plus one serverless row per person), `kind` request or
interest, `audience_bucket`, `note`, `twitch_or_kick`, `status`
waiting / approved / declined, `decided_at`, and `seen_at` for the card.

| Route | Who | What |
|---|---|---|
| `GET /api/watch-party/waitlist?serverId=` | a member (404 otherwise) | `{ campaign, canRequest, available, entry }`, the caller's own row only |
| `POST /api/watch-party/waitlist` | a member, or anybody with `serverId: null` | join or edit; the server picks the kind; the status never moves from here |
| `GET /api/watch-party/waitlist/approvals` | anybody | their unseen approvals, only for servers they are still in |
| `POST /api/watch-party/waitlist/approvals/ack` | anybody | dismiss one |
| `GET /api/admin/watch-party-waitlist` | operator (machine token or instance moderator) | per server (at most 200): the newest 20 requests with name, range, note and channel plus the total; interest, status counts and the range histogram aggregated in SQL |
| `PUT /api/admin/watch-party-waitlist/decline` | operator | the server's waiting rows, declined, silently |

Rate limited at five joins and then one every 30 seconds per account. Zod
lives in `packages/shared/src/watch-party-waitlist.ts`.

**Approving is by hand, and it is the availability flip.** Rafael's call:
there is no auto-approve. `setServerLiveHls` (`services/operator.ts`) calls
`approveWatchPartyWaitlist` whenever a write leaves the server effectively on
(`resolveLiveHlsForServer`, so a TRUE row under a master switch that is off
tells nobody "liberada"): the dashboard's "Ativar" on the waitlist (which also
sets `live_hls_ll_enabled`, see §"Low latency is a click too") and the plain
"ligar" in controles. Every waiting row of that server becomes approved, and
the people behind them get a `watch-party-waitlist-approved` frame on this
machine's sockets, the same frame relayed over `CLUSTER_BUS` to the other
machine (`watch-party.waitlist-approved`), and a push in their language, in
batches of 150 people. It runs after the column is written, so nothing a
party needs waits on it. The approval UPDATE may fail the request (the flip
is idempotent, so the operator presses it again); the notices are best
effort. A join that races the flip (checked "off", inserted after the sweep)
asks again after its INSERT and approves itself.

**The campaign switch.** `WATCH_PARTY_WAITLIST`: `on`, `off`, and unset
follows `isLiveHlsEnabled()`, so a self-host that cannot run a watch party
never teases one and the hosted deployment has it on until somebody sets
`off`. It is read per request; the client never needs a rebuild. The teaser
also sits behind the existing `VITE_WATCH_PARTY_CHANNELS` build flag, like
everything else in the sidebar block.

Since the runtime flags landed the variable is only the default: the
`watch_party_waitlist` flag (dashboard, **controles → interruptores**) turns
the campaign on or off globally, or for one server, with no restart, and an
open tab drops or shows the teaser on its next focus. See
`docs/FEATURE_FLAGS.md`.

**Counters.** `watchPartyWaitlist` on `GET /api/admin/metrics`: `joinsTotal`,
`joins7d`, `requestsTotal`, `interestTotal`, `serversWaiting`,
`approvedTotal`.

### The public page

`pqp.gg/watch-party` (and `/watchparty`, canonical `/watch-party`): the same
illustration and feature list, and a button that carries
`?intent=watch-party-waitlist` through sign-up (`lib/handle-intent.ts`, stashed
at boot and on the click, consumed after onboarding), so a new account lands
with the dialog open. Open Graph copy comes from `marketing-meta.ts`, pinned
to `watchPartyPage.seo.*` by its test; the card image is the default one.
Both words are reserved handles.

`pqp.gg/streamers` (and `/criadores`, canonical `/streamers`) is the page
outreach sends a streamer to (`pages/streamers-page.tsx`). Same list, no new
form: its button is the same intent with `&from=streamers`
(`STREAMERS_WAITLIST_HREF`), which survives sign-up in the same stash
(`watch-party-waitlist:streamers`) and makes the dialog send `source:
"streamers"`. The row keeps it in `watch_party_waitlist.source` (a closed
list, `WATCH_PARTY_WAITLIST_SOURCES`, sticky across an edit that sends none),
the dashboard tags the request **streamer**, and a streamer who asked before
having a server is listed by name under the table (`serverlessCampaign` on
`GET /api/admin/watch-party-waitlist`) instead of disappearing into the
`serverless` count; that one is also asked for their channel. Tracking one
outreach link per streamer is the existing acquisition parameter:
`pqp.gg/streamers?ref=<who>` lands in `users.acquisition_ref` with
`acquisition_landing = '/streamers'`. A reader with no JavaScript gets the
hero, the steps and the FAQ as HTML from the edge (`marketing-prerender.ts`).
The page never names what people watch; its FAQ says the presenter answers
for what they share and links the terms.

## Native apps

Both decode `type` as a plain string, so the new type never fails a parse.
This PR widened `isVoice` on both (`ios/pqp/Sources/Core/Models.swift`,
`android/.../core/Models.kt`) so a watch party lists as a voice room and joins
as audience; the server refuses their share claim like any other. Still to do
later, per app:

- iOS: the AUDIENCE half now exists (`ios/Voice/WatchStageView.swift`,
  `WatchModel.swift`, `WatchPlayer.swift`, `LiveStream.swift`). It decodes
  `voice-stream` and `channel-live`, subscribes with `watch-live` without
  taking a seat, seeds from `GET /api/channels/:id/live`, and plays the
  stamped playlist with `AVPlayer` above the channel's transcript, with the
  `AO VIVO` pill and the combined headcount.

  Three things about that player are worth knowing before changing it. The
  stamped `hlsUrl` is a different string every keyframe, so re-attaching on a
  changed URL means a re-buffer every 30 seconds for the whole film;
  `WatchStreamSwap` swaps on `startedAt`, on a failure and on the token clock
  only. `HLS_VIEWER_TOKEN_TTL_MS` is an hour and a film is longer, so the
  renewal at 50 minutes is load bearing rather than defensive. And a seat
  suppresses the player outright, because a seated viewer already has the
  presenter's screen as a WebRTC track with its own audio.

  **The player was not enough, and build 21 is the proof.** It shipped with
  everything above working and the first report from a real phone was "watch
  party shows as a regular voice channel". It was one, exactly: `isVoice` is
  true for `watch_party` and it was the ONLY question the app asked, so the
  row drew the same speaker glyph under the same Voice heading, the toolbar
  drew the same green phone, and `WatchStageView` rendered `EmptyView()` for
  the two states that are true whenever nothing is being broadcast. Nothing
  was broken. There was simply nothing on screen that said watch party until a
  stream existed, and most of the week no stream exists. Build 22 asks
  `Channel.isWatchParty` in the four places a person can see the difference:

  - **The channel list** (`ChannelListView`) puts parties in their own
    section, above Text, with the clapperboard the web draws, and filters them
    out of Voice and out of every category with one filter, the way
    `channel-list.tsx` does. A live one carries an `AO VIVO` pill fed by
    `channel-live`, which restates itself on the audience keyframe clock, so a
    list opened mid-party gains the pill within thirty seconds. There is no
    REST seed: the catch-up burst is sent at socket auth, long before this
    screen exists.
  - **The empty stage** says so. `unknown` and `idle` draw one card rather
    than two sentences a round trip apart, gated on the type, because this
    view is mounted over every voice channel's transcript.
  - **No seat is offered.** The chat toolbar's join button is not drawn in a
    watch party. A watcher costs one socket in a set; a seat costs a
    participant on the media box, a microphone prompt, and on the default
    party it buys nothing at all, because the default party has no voice and
    the server refuses the join outright. iOS has no presenter or stage
    surface, so there is nothing on that screen a seat unlocks. The trade is
    that an iOS host or co-host cannot take the room from the phone; hosting
    is a web and desktop job today anyway.

  **Build 23 is the player itself**, after the first report from a real phone
  against a live production stream: "the player is very simple, need to
  modernise", "need fullscreen", "no way to change quality", and "it's choppy,
  every 3 to 5 seconds it stops and I need to press play, which doesn't
  necessarily work".

  Read the stalls first, because they were not the player. A share that
  outlived its watch party counted as a finished session and the retention
  sweep deleted the files of a stream still being written to, roughly every
  ten minutes; the web stalled on it too. That is fixed separately and nothing
  on the phone should be tuned against it.

  What the phone did own, measured against production on 2026-09-09:

  - **The live window default is thirty seconds** (`LIVE_HLS_DELAY_SECONDS`).
    A ten second window (five two-second segments) is what production
    published when the iOS stalls were measured: `AVPlayer` joins three
    target durations from the end, so it holds about four seconds of runway.
    A player stopped longer than the window has the playlist slide past the
    playhead, and `play()` is powerless there. `WatchLiveEdge` is the seek
    back in. It lands eight seconds from the live edge on a wide window, and
    four seconds from the back on a short one — build 25 landed eight
    seconds back on a ten second playlist, decoded one frame, and sat.
    Measured from the END rather than the front, because
    `seekableTimeRanges` is not guaranteed to be only the current window.
  - **A stall is not free once it ends.** "It's so choppy it got very
    delayed" is a second bug, not a restatement of the first. `AVPlayer`
    resumes where it stopped, which is right for a recording and wrong for a
    broadcast, so every stall adds its own length to the distance behind live
    and none of it is paid back. Six of them is minutes, and minutes behind on
    a watch party means the chat is discussing a scene the viewer has not
    reached. `catchUpAfter` pays it back: the badge offers Pular pro ao vivo
    at ten seconds behind (the web's own `BEHIND_LIVE_THRESHOLD_SECONDS`, so
    the two clients call the same drift by the same name) and the player
    insists at forty five, where being left behind has stopped being a
    preference. Nothing buffers more. More buffer is more delay, which is the
    complaint. **2026-09-12:** the web threshold moved to thirty seconds
    (`BEHIND_LIVE_THRESHOLD_SECONDS` in `hls-live-edge.ts`) once the web
    player itself started sitting ~20 s behind live by design on 4 s
    segments — ten would have flagged every viewer sitting exactly where the
    player put them. iOS's own ten-second figure is untouched here; the two
    clients no longer share the number, only the intent.
  - **The delay readout was a constant.** It printed `delaySeconds` off the
    wire, which is the pipeline and the same figure for everybody, so a viewer
    two minutes behind was shown "~10s". It is now the pipeline plus the
    measured distance from the live edge (`WatchDelay`), and it turns amber
    once the badge says behind.
  - **The existing watchdog could not see any of it.** `WatchStallWatch`'s
    clock runs only while `timeControlStatus == .playing`. A starved player is
    `.waitingToPlayAtSpecifiedRate` and an interrupted one is `.paused`, so it
    returned false on every tick of the reported failure and the recovery it
    guards was unreachable. It is untouched and no threshold in it was
    relaxed; the new type sits beside it, and a test pins the blindness so
    nobody "fixes" it by widening the old one into calling a buffering player
    dead.
  - **Nothing was capping the decode.** `preferredMaximumResolution` was never
    set, so on a good link `AVPlayer` climbed to 1080p30 at about 4.6 Mbps and
    decoded it to draw a strip a phone wide. Auto was always adapting, which
    is worth stating because "no quality control" reads as "pinned"; what was
    missing was the ceiling and the honesty. `WatchLadder.resolutionCap` turns
    the surface's own pixels into the ceiling, so the same rule holds 720p
    inline and allows 1080p the moment the viewer taps expand, clamped so it
    never describes a rung the ladder does not publish.
  - **An audio session interruption was permanent.** A call, Siri or another
    app taking the session stops `AVPlayer` and leaves it stopped. Nothing was
    listening, so the film never came back.

  **Build 27 still played for a few seconds and then stopped.** The Auto
  ceiling above was written when `item.status == .readyToPlay`, and that
  flag means the master parsed, not that the picture is moving. Treating it
  as "already playing" skipped the write; `AVPlayer` ABR-climbed from the
  first rung to 1080 a few seconds in; the rendition switch on a ~10 s live
  window is a freeze. `WatchQualityRetune.hasStartedPlayback` now keys off
  `rate` and `timeControlStatus` only, the cap is applied *before* the first
  `play()`, Auto with no surface yet caps to the shortest published rung,
  and the item is tuned like the web player (`preferredForwardBufferDuration`
  6 s, `configuredTimeOffsetFromLive` 6 s since #480, matching
  `client/src/lib/hls-live-edge.ts`). Jump to live and
  `AVPlayerItemPlaybackStalled` land one 2 s segment behind the edge, same
  as `jumpToLiveTime`. Token TTL is still one hour; "X seconds" was never
  expiry.

  **Build 28 still hitched every ten to fifteen seconds, and none of it was
  the phone.** Rafael reported it from a live party on 2026-09-12 while a
  headless hls.js viewer on the same session showed zero stalls and a playlist
  edge two seconds old. Four things were suspected on the iOS side and all
  four are ruled out in the code: `WatchStreamSwap.next` keys on `startedAt`,
  not on the URL, so the restamped `hlsUrl` does not re-attach anything
  (`ios/pqp/Sources/Voice/LiveStream.swift:131`); `configuredTimeOffsetFromLive`
  is 6 s, three target durations, on a 30 s window, so the playhead is nowhere
  near the tip (`WatchQuality.swift:250`); the only periodic work in the app
  is a one second watchdog that seeks only on an overrun, 45 s of drift or a
  starve clock (`WatchStageView.swift:164`); and the rendition cap is written
  before the first `play()` and never again unless a person asks
  (`WatchQuality.swift:225`).

  It was the PLAYLIST PROXY, and the bug is one line of it.
  `renderSignedPlaylist` re-signs every segment line with the clock of that
  render, and it renders once a second, so **the same segment came back under
  a different presigned URL on every refresh**: `..._00230.ts` was listed
  three different ways in renders 1.5 s apart, different `X-Amz-Date`,
  different signature, same object. RFC 8216 6.2.1 allows a live playlist to
  append and remove entries and nothing else, because the URI is the
  segment's identity. hls.js keys fragments by media sequence number and
  Media3 keys chunks the same way, so web and Android never noticed; `AVPlayer`
  keys on the URI, as the specification says to. Every reload therefore looked
  to it like fifteen segments it had never seen and none of the ones it had
  already fetched, so it refetched its own buffer continuously and the picture
  hitched whenever a refetch lost the race to the playhead.

  The fix is server side and one argument: `segmentSigningTime` quantises the
  signing instant to a bucket (a third of `LIVE_HLS_URL_TTL_SECONDS`, capped
  at five minutes), so every render inside a bucket signs a given key to the
  same bytes, on this process and on any other. A segment keeps one URL for
  its whole life in the window; at a bucket boundary every URL changes once,
  which costs a cache miss and not a discontinuity, and a URL handed out at
  the very end of its bucket still has two thirds of its life left. Pinned by
  `server/src/voice/hls-playlist-proxy.test.ts` §"segment URLs are stable
  across playlist refreshes", which asserts on the URL that lands in the body
  rather than on the helper.

  The lesson is pitfall 16's, again: the failure existed only in the client
  our tests do not imitate, and the one test that could have caught it
  (`BROKEN KEY`, two renders agreeing) passed only because both renders
  happened inside the same second.

  **Build 29 fixed the same fixed-seconds assumption #480 shipped, this time
  against `LIVE_HLS_SEGMENT_SECONDS` moving from 2 s to 4 s the same day
  (#495).** `WatchQuality.swift` wrote `configuredTimeOffsetFromLive` as a
  literal 6 s — three target durations at 2 s segments, one and a half at
  4 s, close enough to the tip that the Android sibling player (same
  constants, same day, `MediaItem.LiveConfiguration`) stalled once a
  segment; see `docs/ANDROID.md`, "A hardcoded live offset held the playhead
  on the tip", for the mechanism, which applies here too even though the
  exact failure mode iOS hits differs slightly from Media3's band. Fixed by
  leaving it unset: `AVPlayerItem.recommendedTimeOffsetFromLive` is Apple's
  own reading of the actual playlist (RFC 8216 6.3.3 target duration, or
  LL-HLS HOLD-BACK), so `AVPlayerItem` resolves the same three-target-
  duration join on its own, correct at any segment length. `WatchLiveEdge`'s
  own rejoin, jump-to-live and tip-starve math took the same segment length,
  learned from that same property once available
  (`WatchLiveEdge.learnSegmentSeconds`), rather than the fixed 6 s / 4 s / 2 s
  it had assumed since it was written. `preferredForwardBufferDuration` has
  no AVFoundation equivalent to lean on, so it stayed a constant, re-tuned to
  today's 4 s (12 s, three target durations) rather than left at the 2 s
  figure.

  Inline the picture is an `AVPlayerLayer` with our cinema chrome
  (`WatchOverlay`). Fullscreen is a real `AVPlayerViewController` presented
  `.fullScreen` (`WatchTheater.swift`), the iOS equivalent of the web's
  `webkitEnterFullscreen` path: the film fills the screen, chat is not a
  column in that layout, controls autohide. A SwiftUI `.fullScreenCover`
  from the chat inset was leaving the transcript in the hierarchy. PiP and
  AirPlay stay on the overlay; collapsing still REMOVES the surface rather
  than squashing it to zero height.

  Tests: `ios/pqp/Tests/WatchLivePlayerTests.swift`,
  `ios/pqp/Tests/WatchPartyTests.swift`, `ios/pqp/Tests/WatchCameraPipTests.swift`.

  The presenter's camera (`cameraHlsUrl`) draws too, as a draggable corner
  PiP with the web's four layouts, remembered per phone
  (`WatchCameraPip.swift`).

  A plain voice channel with a share going out, and a watch party with
  nobody eligible to speak on it, both deliberately have NO "join the call"
  button anywhere on this stage: the web guards against exactly that third
  join button reappearing on a watch party channel (pass 5 of this doc), and
  iOS still has no stage/cohost/raise-hand surface that would make an
  unconditional join button mean anything different from taking a seat that
  cannot speak. Revisit once the party OBJECT below exists here.

  Still to do on iOS: the party OBJECT (`watch-party-update`, the host,
  cohosts, the stage, raise hand), the presenter side, hiding the share
  control unless `welcome.canStream`, past broadcasts (the web's
  `watch-party-history-dialog.tsx`), and the create sheet offering the type.
- Android: a distinct icon and the create sheet are still missing. The share
  control follows `welcome.canStream` rather than the transport now, so a host
  can present on a LiveKit room, which is the transport every watch party runs
  on; nothing about that has been run on a device. `WireProtocolTest` mirrors
  the shared enum and was updated here.

**Android watches the stream too**, and landed on the same rules as iOS without
either side reading the other. `voice-stream` and `channel-live` are handled
(`gg.pqp.app.watch`), the audience is seatless in the same way the web is
(`watch-live` and nothing else: no `join-voice-room`, no SFU token, no
microphone), and the playlist plays through Media3 above the transcript. The
channel row grows an `AO VIVO` pill.

The convergence is worth recording because it is the part that is easy to get
wrong twice: `watchSourceChanged` swaps on `startedAt` for exactly the reason
`WatchStreamSwap` does, and a seat is what suppresses the announcement rather
than the player. What Android does not have is the party *itself*:
`watch-party` and `watch-party-update` are still ignored, so the phone draws a
stream rather than a named event with a host and a state machine. See
`docs/ANDROID.md`, section "Watch party, the HLS path", for what is and is not
verified.

## Two hand-raises, settled

This used to be an open question — whether the party's queue should fold into
the general voice one. Settled by `docs/plans/WATCH_PARTY_GUESTS.md` §3.1: **it
should not.** They answer different questions for different people.

`docs/RAISED_HANDS.md` is a **general** raise-hand: any voice call, no party,
no session row. It is `voice_raised_hands (channel_id, user_id, raised_at)`,
carried on the roster as `handRaisedAt`, cleared when the person leaves, and
visible to everyone already seated in the room — a seated participant's public
gesture inside a call.

The party's own queue (`channel_session_raised_hands`, now the CONVIDADOS
request queue — see "Convidados" above) is a **seatless viewer** asking for
something they do not have. A viewer has no roster row to carry a timestamp
on, so it keeps its own table and borrows only the ordering rule from
`packages/shared/src/raised-hands.ts` (`guestRequestQueue`, oldest first, tied
on `userId`) rather than a second comparator.

