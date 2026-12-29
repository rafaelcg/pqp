import Foundation

/// Server → client frames the chat UI cares about.
///
/// Voice frames and anything unrecognised decode to `.other` rather than
/// throwing: the server sends `voice-roster` immediately after auth whether or
/// not you asked, so a strict decoder would fail on the very first frame.
enum RealtimeEvent: Sendable {
    case ready
    case messageCreated(Message, nonce: String?)
    case messageUpdated(Message)
    case messageDeleted(channelId: String, messageId: String)
    case reaction(channelId: String, messageId: String, emoji: String, userId: String, added: Bool, displayName: String?)
    case typing(channelId: String, userId: String, displayName: String)
    /// A `typing-broadcast` from a server bot that is working on a request:
    /// it carries `activity`, which a person's never does. Kept apart from
    /// `.typing` so a bot is never shown as "is typing".
    case botActivity(channelId: String, userId: String, displayName: String, tool: String?)
    /// `bot-notice`: a server bot did not answer YOU, and why. Unicast.
    case botNotice(BotNotice)
    case presence(channelId: String, users: [PresenceUser])
    /// `channel-activity`. `preview` is set only for a conversation, and only
    /// when the reader has in-app previews on: the server leaves the text out
    /// otherwise. See `ConversationActivityPreview`.
    case activity(channelId: String, serverId: String?, mention: Bool, preview: ConversationActivityPreview?)
    /// A thread on `messageId` was created, or gained a message. Fanned out to
    /// viewers of the PARENT channel — `channelId` is the parent, not the
    /// thread — and deliberately content-free: the thread's own messages travel
    /// only to the thread's own viewers, so this can never leak a body into a
    /// channel view.
    case threadUpdate(channelId: String, messageId: String, thread: ThreadSummary)
    /// The one WS refusal that explains itself. Every other refused frame is a
    /// silent drop; this one is unicast to the person who tried, so the client
    /// can say why the send vanished instead of showing a bug-shaped nothing.
    case sanctionNotice(SanctionNotice)
    /// The server refused a `message-create`, and said so. Unicast to the
    /// sender like `sanctionNotice`; `nonce` is the echo of the create frame,
    /// which is what finds the optimistic row to take down.
    ///
    /// For most of this app's life the only answer to a refused send was
    /// silence: the row stayed dimmed at 55% forever, nothing reaped it short
    /// of a reconnect, and the person walked away believing it had been sent.
    /// The server has explained itself since the web client's PR #204; this
    /// app dropped the explanation as `.other`.
    case messageRejected(MessageRejection)
    /// Your friendships changed — re-read them.
    ///
    /// Unicast, like `sanctionNotice`, and CONTENT-FREE by design: it names
    /// nobody, because the recipient learns who from `GET /api/friends`, which is
    /// access-controlled. `kind` is `request` (somebody asked you) or `accepted`
    /// (somebody said yes to you); nothing is sent for a decline, a cancel, an
    /// unfriend or a block, all of which are silent on purpose.
    ///
    /// Before this frame existed, a request reached this app only on a cold
    /// launch or a pull-to-refresh of the friends screen — there was no polling
    /// at all — so somebody holding their phone could be sitting on a request
    /// indefinitely and see nothing.
    case friendActivity(kind: FriendActivityKind)
    /// What you are allowed to see on `serverId` changed, so re-read it.
    ///
    /// Content-free on purpose, exactly like `friendActivity`: it names no
    /// channel and no bit, because the answer is whatever
    /// `GET /api/servers/:id/channels` gives back, and that endpoint already
    /// filters by VIEW_CHANNEL in the database. Sent to every member of the
    /// server, not to viewers of a channel, because losing access is precisely
    /// the case where you are no longer in the audience of the thing that
    /// changed.
    ///
    /// WHY IT MATTERS ON A PHONE. The server evicts a socket from a channel it
    /// may no longer see, so no content leaks either way. What leaks is the
    /// *name*: without this frame the channel sits in the sidebar until the app
    /// is relaunched, and tapping it opens a room the server will not talk
    /// about. The web client has refetched on this frame since roles shipped;
    /// this app dropped it on the floor as `.other`.
    case permissionsUpdate(serverId: String, version: Int?)
    /// `serverId`'s Baú changed (a publish, a comment, a deletion), so re-read
    /// it. Content-free like `permissionsUpdate`, and server-scoped: it goes to
    /// every member, never through a channel relay. Likes deliberately do not
    /// send it. See `packages/shared/src/community-home.ts`.
    case communityHomeUpdate(serverId: String)
    /// `serverId`'s channel list changed (created, renamed, moved, deleted,
    /// reordered), so re-read it, and re-read which list to draw (the mixed
    /// one may have just been switched on for this server). Content-free like
    /// `permissionsUpdate`, and only sent to people who can see what changed.
    case channelsUpdate(serverId: String)
    /// This account is no longer in `serverId` (`kicked`, `banned`) or the server
    /// is gone for everybody (`deleted`). Addressed per person, and it carries no
    /// name: a client that does not hold the server has nothing to say. Before it
    /// was handled, a removed server stayed on the list and its screens stayed
    /// open until the app was relaunched.
    case serverRemoved(serverId: String, reason: ServerRemovedReason)
    /// The status this account's OTHER device just picked (`online`, `dnd` or
    /// `invisible`; the raw choice, which only this account's own sockets see).
    case ownStatus(String)
    /// This account's OTHER tab or device dragged (or moved) its own server
    /// list, and `serverIds` is the order as saved. Per person, sent on every
    /// socket the account holds. `origin` is the random string the saving
    /// client sent with its `PUT /api/servers/order`, so that client can skip
    /// the echo of its own save (`ServerOrder.remoteAction`).
    case serverOrderUpdate(serverIds: [String], origin: String?)
    /// Somebody played a voice note. Goes to the author's sockets (in a
    /// conversation, where receipts are shown) and to the listener's OWN other
    /// sockets, so the unplayed dot clears on every device. `userId` says which
    /// of the two this is.
    case voiceNoteListened(channelId: String, messageId: String, attachmentId: String,
                           userId: String, listenedAt: Date?)
    /// A voice note changed after it was posted. `playbackReady` is true once
    /// the worker has made the AAC copy of an Opus note. The frame carries no
    /// message: the answer is to read the message again for `voice.playbackUrl`.
    case voiceNoteUpdated(channelId: String, messageId: String, attachmentId: String, playbackReady: Bool)
    /// A note's transcript settled, or was asked for and is now `pending`. Fanned
    /// out to the note's channel, so exactly the people who can hear the audio
    /// see the text. Merged into the attachment's `voice.transcript`.
    case voiceNoteTranscript(channelId: String, messageId: String, attachmentId: String, transcript: VoiceNoteTranscript)

    // Voice signalling. The server is a pure relay for offer/answer/candidate;
    // everything else here is room membership.
    /// `resumed` is true when the server reattached an existing peer id after a
    /// socket drop rather than minting a new one; `resumeToken` is the HMAC a
    /// later rejoin presents to ask for exactly that. Both optional on the wire.
    /// `canSpeak` is the server's SPEAK rule for this seat, resolved by
    /// `VoiceSpeakRule.resolve` from the top-level key and `self.canSpeak`.
    /// False means: join muted, keep the mic locked, offer no share or camera.
    case voiceWelcome(peerId: String, voiceChannelId: String, peers: [VoiceParticipant],
                      selfPeer: VoiceParticipant, transport: String?,
                      resumed: Bool, resumeToken: String?, canSpeak: Bool, canStream: Bool)
    case voicePeerJoined(VoiceParticipant)
    /// Somebody already in the room now shows a different name or picture.
    /// Distinct from `voicePeerJoined` on purpose: that one opens a peer
    /// connection, and a rename is not somebody walking in. The roster entry
    /// is replaced and NOTHING is renegotiated.
    case voicePeerUpdated(VoiceParticipant)
    case voicePeerLeft(peerId: String)
    /// The whole room, however the server described it.
    ///
    /// Two frames arrive here as one event. `voice-roster` carries every
    /// participant and is what a socket receives when it has negotiated
    /// nothing; `voice-roster-delta` carries only what changed, and
    /// `VoiceRosterTracker` turns it back into this before it is yielded. A
    /// delta the tracker refuses (a sequence gap, a size that disagrees)
    /// yields nothing at all, so a receiver of this case is always looking at
    /// a room the server and this client agree about.
    case voiceRoster(voiceChannelId: String, participants: [VoiceParticipant])
    /// The SPEAK rule for this seat changed mid-call: a role edit, a channel
    /// override, a timeout. `false` mutes and locks the controls; `true`
    /// unlocks them and leaves the unmute to the person. Unicast; the roster
    /// frame that follows carries the same bit for everybody else.
    case voiceSpeakChanged(voiceChannelId: String, canSpeak: Bool, canStream: Bool)
    /// The join was refused after we asked to resume (an ACL change, the
    /// orphan window elapsed, a block), or a cold mesh join was refused
    /// because the API is on more than one machine and this one cannot relay
    /// to the room's peers.
    ///
    /// A client that is HOLDING media when this lands has to hang up. It is
    /// not in the room, nobody can hear it, and it is absent from every
    /// roster, so sitting on a live microphone and a call screen is the same
    /// silent broken call a released seat produces.
    case voiceJoinRefused(voiceChannelId: String, reason: String?)
    /// A moderator acted on THIS client's seat: muted, unmuted, disconnected,
    /// or moved to another channel. `message` is the whole sentence, already
    /// written server side — rendering it verbatim is correct (the same rule
    /// as `sanctionNotice`). `movedToChannelId` is set only for `moved`; the
    /// server has already dropped the peer by the time this arrives, so a
    /// client holding live media for this room has to hang up rather than
    /// wait for a roster update that will not single itself out.
    case voiceModeration(voiceChannelId: String, action: String, movedToChannelId: String?, message: String)
    case voiceRoomFull(limit: Int)
    /// The call is already at the screen-share cap. Unicast to whoever tried.
    case voiceScreenShareDenied(voiceChannelId: String)
    /// The call is already at the camera cap. Unicast to whoever tried.
    case voiceCameraDenied(voiceChannelId: String)
    /// The server refused the join because this room is pinned to a transport
    /// we declared we cannot do. Nobody ever saw us in the roster.
    ///
    /// `reason` is `"promoted"` in the one case where this reaches a seat that
    /// already existed: the room moved to the SFU and this socket did not
    /// negotiate `voice-transport-changed`, so the server released the seat.
    /// Since this build DOES negotiate it, `promoted` now only arrives when
    /// the two ends disagree, which is worth a different sentence.
    case voiceTransportUnsupported(voiceChannelId: String, transport: String, reason: String?)
    /// THE ROOM MOVED UNDER US, ON PURPOSE, AND WE KEEP OUR SEAT.
    ///
    /// The server promoted this mesh room to the SFU (a fourth person, a
    /// camera past the mesh cap, a ninth at the door) and is telling every
    /// seat that negotiated the frame. Deliberately not a rejoin: the peer id
    /// and the seat are still ours, so nobody sees a leave and an arrival, and
    /// only the media path is rebuilt.
    ///
    /// `participants` is the room as the server holds it at that instant,
    /// **self included** (unlike `welcome.peers`, which excludes it), so the
    /// receiver can build its SFU session without waiting for a roster.
    /// `reason` only decides the sentence on screen. See
    /// `voicePromotionAction`.
    case voiceTransportChanged(voiceChannelId: String, transport: String, reason: String?,
                               participants: [VoiceParticipant])
    case voiceOffer(from: String, sdp: String)
    case voiceAnswer(from: String, sdp: String)
    case voiceCandidate(from: String, candidate: IceCandidatePayload?)

    // The broadcast. Both frames carry the same object and mean two different
    // things about who is being told.
    /// The room's current HLS broadcast, to the SEATS only. `nil` is a stop.
    /// Sent after `welcome` if one is already running, and whenever the egress
    /// starts, stops or changes URL.
    case voiceStream(voiceChannelId: String, stream: LiveHlsStream?)
    /// The channel's current HLS broadcast, to EVERYONE who may view the
    /// channel, seat or no seat. This is the one a watcher lives on: it
    /// arrives without joining the voice room, on socket auth for every live
    /// channel the account can see, on every start and stop, and on the
    /// audience keyframe clock (30 s) with a freshly stamped URL and the
    /// current headcount.
    ///
    /// `watching` counts seatless viewers ONLY; seats are on the roster. The
    /// two are disjoint by construction, which is what makes a watch party
    /// cost one media-server participant no matter how many people watch.
    case channelLive(channelId: String, stream: LiveHlsStream?, watching: Int)

    /// A `watch_party` channel's party changed shape: created, went live,
    /// ended, or this account's own `viewerRole` in it changed. Sent to
    /// everyone who may see the channel (the same audience `channelLive`
    /// reaches), on every mutation and again on catch-up at socket auth for
    /// every party the account may currently see. `party: nil` means the
    /// channel has no active party at all. See `WatchPartyHostController`.
    case watchPartyUpdate(channelId: String, party: WatchPartyPayload?)

    // Conversation calls. A DM "rings" where a server voice channel is
    // join-when-you-want; these three frames are that whole lifecycle as the
    // client sees it. Accepting a ring is not a frame — it is `join-voice-room`.
    case callIncoming(IncomingCall)
    /// Stop ringing. `reason` is `answered` | `declined` | `cancelled` | `timeout`.
    case callRingCancelled(conversationId: String, reason: String)
    /// Somebody we were waiting for said no; the call itself continues.
    case callDeclined(conversationId: String, userId: String)

    /// A forum post appeared or changed: published, bumped by a reply,
    /// retitled, retagged, pinned, closed, resolved. Sent to whoever joined
    /// the FORUM (`join-channel` on the forum id); see `ForumList.upsert`.
    case forumPostUpsert(forumId: String, post: ForumPostSummary)
    /// A forum post was deleted. Sent to the forum's viewers and to the
    /// post's own, so an open post can say so.
    case forumPostRemoved(forumId: String, postId: String)
    /// Staff saved the forum's tags or its settings: the new copy, whichever
    /// half changed, so an open composer follows without reopening.
    case forumConfigUpdate(forumId: String, tags: [ForumTag]?, settings: ForumSettings?)
    /// One of the seven jam frames (`jam-song-created` ... `jam-track-votes`),
    /// sent to whoever joined the jam channel. Applied by id, idempotently: a
    /// change reaches the writer's own socket too.
    case jam(JamFrame)
    /// `jam-public-notice` (the starter's live nudge that an outside take
    /// arrived) or `jam-take-decision` (the sender's: the starter accepted or
    /// declined it). Sent to ONE account, on every socket it holds, so they are
    /// not tied to a channel the way `jam` is.
    case jamPublic(JamPublicFrame)
    /// One of the six activity frames (`channel-app`, `app-session`, `app-state`,
    /// `app-event`, `app-ended`, `app-error`; docs/APPS.md "Sessions"). Only sent
    /// for a server whose `apps` flag is on, so a server without the feature
    /// never produces one.
    case apps(AppsFrame)
    /// `nudge-refused`: a chamar a atenção this socket sent did not land.
    case nudgeRefused(NudgeRefusal)
    /// `stories-update`: content-free, refetch the strip it names. Never sent
    /// on a view, a reaction or an expiry.
    case storiesUpdate(StoriesUpdate)
    case other
}

/// `friendActivitySchema`'s `kind`. A closed set rather than a `String` so a
/// spelling the server never sends cannot reach a `switch` — an unknown value is
/// dropped at decode, which for a nudge means "do nothing" rather than
/// "refresh for a reason we invented".
enum FriendActivityKind: String, Sendable {
    case request
    case accepted
}

/// `message-rejected`, as the client keeps it. The reason is left as the
/// wire token rather than an enum: a token this build has never heard of is
/// still a refusal, and it must still take the dimmed row down and put the
/// text back. The copy for an unknown token is the generic one.
///
/// `retryAfterMs` arrives for `slow-mode` (and may for `rate-limited`), and is
/// what drives the countdown under the composer. It is a duration, not a
/// deadline: the clocks on a phone and a server do not agree well enough for
/// the server to send a timestamp.
struct MessageRejection: Hashable, Sendable {
    let channelId: String
    let nonce: String?
    let reason: String
    let retryAfterMs: Int?
    /// `automod` only: the rule's own copy, when the owner wrote one.
    var automodMessage: String? = nil
}

/// `sanctionNoticeSchema` — currently always a timeout. `message` is the whole
/// sentence, pre-written by the server; rendering it verbatim is correct.
struct SanctionNotice: Codable, Hashable, Sendable {
    let sanction: String
    let serverId: String
    let channelId: String
    let expiresAt: Date
    let reason: String?
    let message: String
}

struct VoiceParticipant: Codable, Identifiable, Hashable, Sendable {
    let peerId: String
    let userId: String
    let displayName: String
    let avatarUrl: String?
    /// Defaulted: older servers predate screen share and omit the key.
    var sharingScreen: Bool = false
    /// The sender-side MediaStream id of this participant's camera capture, or
    /// nil when their camera is off.
    ///
    /// Load-bearing on the mesh receive path and nowhere else: an arriving video
    /// track carries only its stream id, and one peer may legitimately be
    /// sending two (camera *and* screen). This is what files each under the
    /// right tile instead of guessing from arrival order.
    var cameraStreamId: String?
    /// The stream id of this participant's screen capture WHEN it carries
    /// sound, or nil. Announced on `set-sharing-screen` and re-sent with every
    /// one, so a reconnect cannot leave a stale id on the roster.
    ///
    /// Load-bearing for the server mute, which is the reason it is decoded at
    /// all on this platform: a moderator's mute silences a person's
    /// microphone and NOT their share. The watch-party case is a host muting
    /// chatter while the film keeps playing; zeroing the presenter's screen
    /// audio would defeat the point. Receivers can only make that distinction
    /// if they know which incoming audio track is the screen's, and the stream
    /// id is the only thing an arriving track carries.
    var screenAudioStreamId: String?
    /// Self-reported over `set-voice-state`; display only, never enforcement.
    var muted: Bool = false
    var deafened: Bool = false
    /// A moderator muted this person, and the server is the one holding the
    /// flag: their own `set-muted false` is refused and the roster snaps back.
    ///
    /// THE ONLY ENFORCEMENT ON MESH IS THE RECEIVER. The server never touches
    /// media in a peer-to-peer room, so it cannot stop the bytes; what it can
    /// do is put this on the roster and rely on every phone in the call to play
    /// that person at zero, exactly the way eviction already works by changing
    /// the roster and letting each client act on it. A client that decodes the
    /// key and ignores it keeps hearing somebody the whole room agreed not to.
    ///
    /// Defaulted false for the same reason as `muted`: an older server omits
    /// it, and absent has to read as "nobody is muted", not as a failed frame.
    var serverMuted: Bool = false
    /// Set by the server, never self-reported: the channel's SPEAK permission
    /// resolved for this person. The MICROPHONE grant, and only that. Absent
    /// on a server that predates the field, which reads as true, exactly as
    /// `welcome.canSpeak` does on the web.
    var canSpeak: Bool = true
    /// The channel's STREAM permission, which is the camera and screen share
    /// grant and is a SEPARATE bit from `canSpeak`.
    ///
    /// Defaulted to `canSpeak` rather than to true, and decoded after it for
    /// that reason: absent means a server from before the grants were split,
    /// where SPEAK gated publishing too. See `VoiceSpeakRule.resolveStream`.
    var canStream: Bool = true

    var id: String { peerId }

    enum CodingKeys: String, CodingKey {
        case peerId, userId, displayName, avatarUrl, sharingScreen
        case cameraStreamId, screenAudioStreamId, muted, deafened, serverMuted
        case canSpeak, canStream
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        peerId = try c.decode(String.self, forKey: .peerId)
        userId = try c.decode(String.self, forKey: .userId)
        displayName = try c.decodeIfPresent(String.self, forKey: .displayName) ?? "Someone"
        avatarUrl = try c.decodeIfPresent(String.self, forKey: .avatarUrl)
        sharingScreen = try c.decodeIfPresent(Bool.self, forKey: .sharingScreen) ?? false
        cameraStreamId = try c.decodeIfPresent(String.self, forKey: .cameraStreamId)
        screenAudioStreamId = try c.decodeIfPresent(String.self, forKey: .screenAudioStreamId)
        muted = try c.decodeIfPresent(Bool.self, forKey: .muted) ?? false
        deafened = try c.decodeIfPresent(Bool.self, forKey: .deafened) ?? false
        serverMuted = try c.decodeIfPresent(Bool.self, forKey: .serverMuted) ?? false
        canSpeak = try c.decodeIfPresent(Bool.self, forKey: .canSpeak) ?? true
        canStream = try c.decodeIfPresent(Bool.self, forKey: .canStream) ?? canSpeak
    }
}

/// `callerSummarySchema` — who is ringing, as `call-incoming` carries them.
struct CallerSummary: Codable, Hashable, Sendable {
    let userId: String
    let displayName: String
    let avatarUrl: String?
}

/// Mirrors `iceCandidateInitSchema`. Every field is optional on the wire, and
/// an end-of-candidates signal arrives as an explicit `null` candidate.
struct IceCandidatePayload: Codable, Hashable, Sendable {
    let candidate: String?
    let sdpMid: String?
    let sdpMLineIndex: Int?
}

struct PresenceUser: Codable, Identifiable, Hashable, Sendable {
    let id: String
    /// The wire key here is `name`, not `displayName` — the one payload in the
    /// protocol that differs.
    let name: String
    let avatarUrl: String?
}

enum RealtimeStatus: Equatable, Sendable {
    case idle
    case connecting
    case online
    case reconnecting
    case unauthorized
}

/// The WebSocket half of the API.
///
/// Sending a message is a WS frame, not an HTTP call — there is no
/// `POST /api/channels/:id/messages`. That makes this connection load-bearing
/// rather than an enhancement, which is why it reconnects rather than giving up.
actor RealtimeClient {
    private let backend: Backend
    private let tokenProvider: any TokenProviding
    private var task: URLSessionWebSocketTask?
    private var session: URLSession
    private var continuation: AsyncStream<RealtimeEvent>.Continuation?
    private var statusHandler: (@Sendable (RealtimeStatus) -> Void)?
    private var reconnectAttempt = 0
    /// Told every third failed reconnect in a row (`scheduleReconnect`).
    private var authSuspectHandler: (@Sendable () -> Void)?
    private var joinedChannelId: String?
    /// Who holds the primary slot, so a screen's late `leave` cannot drop the
    /// join of a newer screen for the same channel (`leave(channelId:owner:)`).
    private var joinedOwner: String?
    /// The thread panel's slot, re-asserted on reconnect for the same reason
    /// the primary channel is: the server forgets both when the socket dies.
    private var joinedThreadChannelId: String?
    private var isStopped = false
    private var pingTask: Task<Void, Never>?
    private var missedPongs = 0
    /// One reconnect at a time — see `scheduleReconnect`.
    private var isReconnecting = false
    /// `ready` arrived on the current socket. A `message-create` before that is
    /// answered by the server closing the connection.
    private var isReady = false
    /// A socket is about to exist: the token for it is being fetched.
    private var isOpening = false
    /// Coming back to the app: when, and the two things it starts.
    private var activeSince: ContinuousClock.Instant?
    private var firstWait: Task<Void, Never>?
    private var returnCheck: Task<Void, Never>?
    /// When the current socket last delivered anything.
    private var lastHeardAt = ContinuousClock.now
    /// The baseline every `voice-roster-delta` is applied to. Kept here rather
    /// than in `VoiceModel` or `CallModel` because the sequence is a property
    /// of the SOCKET, not of whichever room this device happens to be in: both
    /// of those models see only their own channel, and neither is alive at all
    /// while the phone is merely sitting in a text channel receiving the
    /// rosters this change exists to shrink. See `VoiceRosterTracker`.
    private var rosterTracker = VoiceRosterTracker()
    /// The baseline every `presence-delta` is applied to. Here for the same
    /// reason `rosterTracker` is: the sequence belongs to the SOCKET, and this
    /// client is sent presence for every channel it has open, not only the one
    /// on screen. See `PresenceTracker`.
    private var presenceTracker = PresenceTracker()

    /**
     OPTIONAL WIRE FEATURES THIS BUILD UNDERSTANDS, declared on `auth`.

     The server keeps sending the old frames to anything that does not ask,
     which is the only reason a wire change can ship at all while an app store
     review sits between a merge and a phone. An entry here is a promise about
     THIS build, so it is added alongside the handler for the frame and never
     before it.

     `voice-roster-delta`: send what changed in a voice room instead of the
     whole room. Applied by `VoiceRosterTracker` under the convergence rule
     written on `voiceRosterDeltaMessageSchema` in `@pqp/shared`. The web
     client declares the identical string in `client/src/lib/realtime.ts` and
     the server reads it in `server/src/ws/sockets.ts`.

     `voice-transport-changed`: keep the seat when the server moves a mesh room
     onto the SFU mid call, instead of being released and told to rejoin.
     Applied by `followPromotion` in `VoiceModel` and `CallModel`, under
     `voicePromotionAction`.

     THIS ONE IS NOT AN OPTIMISATION, and its failure runs the other way from
     the roster delta's. Declaring the roster delta and mishandling it costs a
     stale list. Declaring THIS and mishandling it means the server stops
     releasing our seat on a promotion, so the person stays seated in a room
     whose media they cannot reach: a silent broken call rather than a visible
     drop, which is strictly worse than never asking. It is here only because
     both models act on it and the SFU half of `welcome` already existed to be
     reused.

     `presence-delta`: send what changed in a channel's viewer list instead of
     the whole list. Applied by `PresenceTracker` under the same convergence
     rule as the roster delta's, on purpose. Bytes only, like the roster
     delta: the viewer list this app reconstructs is byte for byte the one it
     was already being sent, and every phone on mobile data was paying for the
     whole of it every time anybody opened or closed a channel.

     `sfu-region`: this build dials whatever `url` `POST /api/voice/token`
     answers (`LiveKitVoiceClient.connect`, `room.connect(url: info.url)`), so
     a room it opens may be placed on any SFU region. The server no longer
     requires the declaration by default (every shipped build already keeps
     this promise, audited 2026-09-24); it is sent so the promise is explicit
     and survives the rollback switch `LIVEKIT_REGION_REQUIRE_CAP`.
     */
    static let wireCaps = ["voice-roster-delta", "voice-transport-changed", "presence-delta", "sfu-region"]

    /**
     The handshake, as a value rather than as a side effect.

     Pulled out of `openSocket` so a test can read what this build actually
     declares. A capability this app can apply but forgets to ask for costs
     nothing visible: the server keeps sending whole rosters, everything
     carries on working, and the only trace is a phone quietly paying for
     frames it did not need. That is the failure this whole change exists to
     remove, so it is pinned from inside rather than hoped for.
     */
    static func authFrame(token: String) -> [String: Any] {
        ["type": "auth", "token": token, "caps": wireCaps]
    }

    /// Matches the web client (`PING_INTERVAL_MS` / `MAX_MISSED_PONGS`). The
    /// server answers `{"type":"ping"}` with `{"type":"pong"}`; two misses in a
    /// row means the link is dead even though the OS still thinks it is open —
    /// which is exactly the state a phone leaving Wi-Fi produces.
    private static let pingInterval: Duration = .seconds(20)
    private static let maxMissedPongs = 2

    /// How long the connection may stay silent after the app comes back. Long
    /// enough for a slow link that works: a 5.2 s round trip was measured.
    static let returnAnswerLimit: Duration = .seconds(8)
    /// A connection found closed this soon after coming back was lost while the
    /// app was away. Later than this it may be a server restart, and then
    /// everybody keeps the wait.
    static let justBack: Duration = .seconds(10)

    /// The wait before reconnect number `attempt` (from 1): 1, 2, 4... 20 s,
    /// and nothing for the first one after the app comes back.
    static func reconnectDelay(attempt: Int, sinceActive: Duration?) -> Duration {
        if attempt == 1, let sinceActive, sinceActive < justBack { return .zero }
        return .seconds(min(pow(2, Double(attempt)) * 0.5, 20))
    }

    /// Whether the connection that was asked on return is dead. Never in a
    /// call: reconnecting tears down and rebuilds peer-to-peer media, and the
    /// heartbeat still finds a dead connection there.
    static func isDeadAfterReturn(
        isSameSocket: Bool, heardSince: Bool, inCall: Bool
    ) -> Bool {
        isSameSocket && !heardSince && !inCall
    }

    init(backend: Backend = .current, tokenProvider: any TokenProviding) {
        self.backend = backend
        self.tokenProvider = tokenProvider
        let config = URLSessionConfiguration.default
        // Same reasoning as APIClient: waiting for connectivity here would
        // swallow the failure that drives reconnection, so the socket would
        // never retry on its own schedule.
        config.waitsForConnectivity = false
        // NOT `timeoutIntervalForResource`. That is a ceiling on the whole
        // resource load, and a WebSocket *is* the resource — a 30s ceiling
        // meant every socket was timed out by URLSession thirty seconds after
        // it opened. The failure was invisible: already-buffered frames kept
        // arriving through the pending `receive`, so presence, other people's
        // messages and incoming call rings all worked, while every outgoing
        // frame was silently dropped by the `.running` guard in `send`. That is
        // why answering a DM call sat on "Connecting…" forever (the
        // `join-voice-room` never left) and why a message sent after half a
        // minute vanished. A long-lived socket gets no lifetime ceiling; the
        // heartbeat below is what detects a link that has actually died.
        //
        // The per-request timeout is an *idle* timeout, so it has to be
        // comfortably longer than the ping interval or the keepalive itself
        // would trip it.
        config.timeoutIntervalForRequest = 60
        self.session = URLSession(configuration: config)
    }

    func events() -> AsyncStream<RealtimeEvent> {
        AsyncStream { continuation in
            self.continuation = continuation
        }
    }

    func onAuthSuspect(_ handler: @escaping @Sendable () -> Void) {
        authSuspectHandler = handler
    }

    func onStatusChange(_ handler: @escaping @Sendable (RealtimeStatus) -> Void) {
        statusHandler = handler
    }

    func connect() async {
        isStopped = false
        await openSocket()
    }

    func stop() {
        isStopped = true
        pingTask?.cancel()
        pingTask = nil
        returnCheck?.cancel()
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
        isReady = false
        joinedChannelId = nil
        statusHandler?(.idle)
    }

    private func openSocket() async {
        guard !isStopped else { return }
        statusHandler?(reconnectAttempt == 0 ? .connecting : .reconnecting)

        // Resolved per attempt, never captured once: a token read at app launch
        // is expired by the time a reconnect happens an hour later.
        isOpening = true
        let resolved = await tokenProvider.currentToken()
        isOpening = false
        guard let token = resolved else {
            statusHandler?(.unauthorized)
            return
        }

        isReady = false
        let socket = session.webSocketTask(with: backend.webSocketURL)
        task = socket
        socket.resume()

        // A new socket, so every roster sequence this app was following belongs
        // to a connection that is gone, and possibly to a server process that
        // has restarted its numbering. The full rosters the server sends right
        // after `auth` are what re-baseline whatever is still live.
        rosterTracker.forgetAll()
        presenceTracker.forgetAll()
        await send(raw: RealtimeClient.authFrame(token: token))
        listen()
        // The channel re-joins wait for `ready`. The server verifies the token
        // asynchronously, and any frame that lands during that window hits an
        // unauthenticated socket, which answers 4401 "Auth required" — so a
        // reconnect with a channel open (a server restart mid-conversation,
        // precisely) sent auth and join back-to-back and lost the race every
        // time, looping on "Reconnecting…" forever. First connects never hit
        // it: there is nothing to rejoin yet.

        startHeartbeat()
    }

    private func startHeartbeat() {
        pingTask?.cancel()
        missedPongs = 0
        pingTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: RealtimeClient.pingInterval)
                guard !Task.isCancelled, let self else { return }
                await self.beat()
            }
        }
    }

    private func beat() async {
        guard !isStopped, task != nil else { return }
        if missedPongs >= Self.maxMissedPongs {
            // Rebuild rather than merely cancelling and trusting the pending
            // receive to fail: a socket URLSession has already given up on can
            // keep delivering buffered frames, so the failure that was supposed
            // to drive the reconnect never arrives.
            await scheduleReconnect()
            return
        }
        missedPongs += 1
        await send(raw: ["type": "ping"])
    }

    private func listen() {
        guard let task else { return }
        task.receive { [weak self] result in
            guard let self else { return }
            Task { await self.handle(result: result, from: task) }
        }
    }

    private func handle(
        result: Result<URLSessionWebSocketTask.Message, any Error>,
        from socket: URLSessionWebSocketTask
    ) async {
        // A socket already replaced has nothing to say about the new one: its
        // late failure would tear down a connection that works.
        guard task === socket else { return }
        lastHeardAt = .now
        switch result {
        case .success(let message):
            if case .string(let text) = message, let data = text.data(using: .utf8) {
                ingest(data)
            }
            listen()
        case .failure:
            guard !isStopped else { return }
            await scheduleReconnect()
        }
    }

    /// Tear the socket down and open a new one, once.
    ///
    /// Guarded because there are now three callers — a failed receive, a
    /// heartbeat that ran out of pongs, and a send that could not leave — and
    /// two of them can fire for the same dead socket. Without the flag that
    /// opens two sockets, and the server keeps one peer per socket.
    private func scheduleReconnect() async {
        // `isOpening`: a new socket is already on its way.
        guard !isStopped, !isReconnecting, !isOpening else { return }
        isReconnecting = true
        task?.cancel(with: .abnormalClosure, reason: nil)
        task = nil
        isReady = false
        missedPongs = 0
        statusHandler?(.reconnecting)
        reconnectAttempt += 1
        // A server that closes every socket with 4401 looks, from here, exactly
        // like a network that keeps dropping. Ask the owner of the session to
        // check, every third time; it answers with one cheap request and only
        // acts on a dead session.
        if reconnectAttempt % 3 == 0 { authSuspectHandler?() }
        // Capped exponential backoff. Without the cap a long outage pushes the
        // next attempt hours out and the app never comes back on its own.
        let delay = Self.reconnectDelay(
            attempt: reconnectAttempt, sinceActive: activeSince.map { .now - $0 }
        )
        if reconnectAttempt == 1, delay > .zero {
            // A socket that died while the app was away can report it a moment
            // before iOS says the app is back: `appStateChanged` ends this one.
            let wait = Task { _ = try? await Task.sleep(for: delay) }
            firstWait = wait
            await wait.value
            firstWait = nil
        } else {
            try? await Task.sleep(for: delay)
        }
        isReconnecting = false
        await openSocket()
    }

    // MARK: - Sending

    private func send(raw: [String: Any]) async {
        guard let data = try? JSONSerialization.data(withJSONObject: raw),
              let text = String(data: data, encoding: .utf8) else { return }
        // `.running` is checked because sending on a task the OS tore down
        // while the app slept crashes inside CFNetwork itself (a null deref in
        // -[__NSURLSessionWebSocketTask _onqueue_sendMessage:], seen from
        // TestFlight on wake-from-lock). The state read races the teardown in
        // principle, but it closes the window that actually fired: a heartbeat
        // queued against a socket that died during suspension.
        //
        // A frame that cannot leave is NOT swallowed. This connection is the
        // only way to send anything, so a silent drop is a client that looks
        // online and does nothing — messages that never send, calls that never
        // answer, voice rooms that are never joined. Reconnecting is the only
        // honest response.
        guard let socket = task, socket.state == .running else {
            await scheduleReconnect()
            return
        }
        do {
            try await socket.send(.string(text))
        } catch {
            // Only if this is still the live socket: a reconnect that already
            // happened has made this failure history.
            guard task === socket else { return }
            await scheduleReconnect()
        }
    }

    /// Called on scene-phase changes. Suspension kills sockets out from under
    /// the process, and a ping fired into that corpse is the crash above —
    /// so the heartbeat pauses in the background and the foreground transition
    /// nudges the socket instead: a live one answers the immediate ping, a
    /// dead one fails the pending receive, which is the reconnect path.
    ///
    /// One that died without a word answers nothing and fails nothing, and the
    /// heartbeat needs up to a minute to be sure. On return somebody is waiting
    /// to read, so silence is given `returnAnswerLimit` instead.
    func appStateChanged(
        active: Bool, inCall: @escaping @MainActor @Sendable () -> Bool
    ) async {
        returnCheck?.cancel()
        returnCheck = nil
        guard active else {
            activeSince = nil
            pingTask?.cancel()
            pingTask = nil
            return
        }
        activeSince = .now
        firstWait?.cancel()
        guard let asked = task, !isStopped else { return }
        // Only one that was up: opening takes several round trips.
        if isReady {
            let askedAt = ContinuousClock.now
            returnCheck = Task { [weak self] in
                try? await Task.sleep(for: Self.returnAnswerLimit)
                guard !Task.isCancelled else { return }
                await self?.judge(asked, askedAt: askedAt, inCall: inCall)
            }
        }
        startHeartbeat()
        await beat()
    }

    private func judge(
        _ asked: URLSessionWebSocketTask, askedAt: ContinuousClock.Instant,
        inCall: @MainActor @Sendable () -> Bool
    ) async {
        let busy = await inCall()
        guard !Task.isCancelled, Self.isDeadAfterReturn(
            isSameSocket: task === asked, heardSince: lastHeardAt > askedAt, inCall: busy
        ) else { return }
        // Its own task: leaving the app again cancels this one, and a cancelled
        // task sleeps for no time at all.
        Task { await scheduleReconnect() }
    }

    func join(channelId: String, owner: String? = nil) async {
        joinedChannelId = channelId
        joinedOwner = owner
        await send(raw: ["type": "join-channel", "channelId": channelId])
    }

    /// Gives up the primary channel slot, but only if `channelId` is still the
    /// one held: a screen is torn down AFTER the next one's model is built, and
    /// by then the next one has joined its own channel, which a blind leave
    /// would drop.
    ///
    /// WHY IT MATTERS. The server does not send `channel-activity` for the
    /// channel a socket is joined to (it is already receiving the messages).
    /// This client never left one, so after reading #geral and going back, every
    /// new message in #geral was swallowed: no badge on the list, none on the
    /// server's tile, until some other channel was opened. The live unread on
    /// the server list found it.
    ///
    /// `owner` is the screen that joined. Closing and reopening the same chat
    /// puts the old screen's leave (an unstructured task) behind the new
    /// screen's join, and both name the same channel: only the owner's own
    /// leave may take the slot back.
    func leave(channelId: String, owner: String? = nil) async {
        guard joinedChannelId == channelId else { return }
        if let owner, let holder = joinedOwner, holder != owner { return }
        joinedChannelId = nil
        joinedOwner = nil
        await send(raw: ["type": "leave-channel"])
    }

    /// Open a thread's live view *beside* the primary channel.
    ///
    /// Deliberately not `join-channel`: a connection has exactly one primary
    /// channel slot, and joining a thread through it would silently stop
    /// delivery for the channel the panel is open next to. The server holds one
    /// extra slot per connection for exactly this.
    ///
    /// The phone shows one conversation at a time, so opening a thread as a
    /// full screen uses `join(channelId:)` — a thread id IS a channel id. This
    /// pair exists for a side-by-side view (iPad, or a future split layout) and
    /// keeps the client honest about the frame the server already speaks.
    func joinThread(channelId: String) async {
        joinedThreadChannelId = channelId
        await send(raw: ["type": "thread-join", "channelId": channelId])
    }

    func leaveThread() async {
        joinedThreadChannelId = nil
        await send(raw: ["type": "thread-leave"])
    }

    /// Leaves the thread slot only if it still holds `channelId`. Closing one
    /// forum post and opening the next races: the old screen's leave can land
    /// after the new screen's join, and the frame names no channel, so
    /// without this it would empty the slot the new post just took.
    func leaveThread(channelId: String) async {
        guard joinedThreadChannelId == channelId else { return }
        await leaveThread()
    }

    /// Puts one message on the wire and says whether it left. Leaving is not
    /// arriving: there is no ack frame, and a connection that died silently
    /// takes frames for a while. The echo on `message-broadcast` confirms a
    /// send and `message-rejected` refuses one, both by nonce; `Outbox` holds
    /// the message until then and is the only caller.
    ///
    /// Never waits for a reconnect, unlike `send(raw:)`: it starts one and
    /// answers false.
    func sendMessage(_ message: OutgoingMessage) async -> Bool {
        guard let socket = task, socket.state == .running else {
            Task { await scheduleReconnect() }
            return false
        }
        guard isReady,
              let data = try? JSONSerialization.data(withJSONObject: message.frame),
              let text = String(data: data, encoding: .utf8) else { return false }
        do {
            try await socket.send(.string(text))
        } catch {
            if task === socket { Task { await scheduleReconnect() } }
            return false
        }
        // Posting joins the server's side of this socket to the channel when it
        // is in none, and the server then stops counting that channel as
        // unread. A message sent after its screen closed must not do that.
        if joinedChannelId == nil {
            Task { if joinedChannelId == nil { await send(raw: ["type": "leave-channel"]) } }
        }
        return true
    }

    // MARK: - Voice

    /// `transports` is a capability declaration, not a preference: this client
    /// speaks mesh and LiveKit, and saying exactly that lets the server refuse a
    /// room pinned to anything else *before* a peer exists, instead of us
    /// appearing in the roster and then hearing nobody. Omitting it means
    /// "assume everything", which would be a lie the day a third one ships.
    ///
    /// `declaresResume` and `resume` are the two halves of surviving a socket
    /// drop in an SFU room; see `joinVoiceRoomFrame` for what each means.
    func joinVoice(
        channelId: String,
        declaresResume: Bool = false,
        resume: VoiceResumeClaim? = nil
    ) async {
        await send(raw: joinVoiceRoomFrame(
            channelId: channelId, declaresResume: declaresResume, resume: resume
        ))
    }

    func leaveVoice() async {
        await send(raw: ["type": "leave-voice-room"])
    }

    /**
     "I am watching this channel's broadcast, and I am not in its voice room."

     THIS IS THE SEATLESS PATH, AND IT IS THE WHOLE POINT. It is not a lighter
     `join-voice-room`; it never touches that code. The server rate-limits it,
     checks VIEW on the channel, puts this socket in a per-channel `Set` and
     answers this socket alone with a `channel-live`. No peer is created, no
     LiveKit token is minted, no row is written, and nothing appears on
     anybody's roster. So a watcher costs one socket in a set, and six hundred
     of them cost the media server exactly what one presenter costs.

     Taking a seat is the other path, and the server drops this socket from the
     count the moment it does, so the two never double count one person.

     `watching: false` on leaving. The server also drops the socket on close,
     so a killed app is not a stuck viewer, but saying so is a frame and
     waiting for a close is a timeout.
     */
    func watchLive(channelId: String, watching: Bool) async {
        await send(raw: [
            "type": "watch-live", "channelId": channelId, "watching": watching,
        ])
    }

    func sendOffer(to peerId: String, from selfPeerId: String, sdp: String) async {
        await send(raw: ["type": "offer", "from": selfPeerId, "to": peerId, "sdp": sdp])
    }

    func sendAnswer(to peerId: String, from selfPeerId: String, sdp: String) async {
        await send(raw: ["type": "answer", "from": selfPeerId, "to": peerId, "sdp": sdp])
    }

    func sendCandidate(
        to peerId: String,
        from selfPeerId: String,
        sdp: String,
        sdpMid: String?,
        sdpMLineIndex: Int32
    ) async {
        await send(raw: [
            "type": "ice-candidate",
            "from": selfPeerId,
            "to": peerId,
            "candidate": [
                "candidate": sdp,
                "sdpMid": sdpMid as Any,
                "sdpMLineIndex": Int(sdpMLineIndex),
            ],
        ])
    }

    // MARK: - Conversation calls

    /// Ring the conversation's absent participants.
    ///
    /// Only ever sent *after* `welcome` for that same conversation: the server
    /// refuses a ring from anyone who is not already a live peer of exactly this
    /// room, which is what stops a forged ring from reaching a stranger.
    func ringCall(conversationId: String) async {
        await send(raw: ["type": "call-ring", "conversationId": conversationId])
    }

    /// Refuse a ring. There is no matching "accept" — accepting is joining.
    func declineCall(conversationId: String) async {
        await send(raw: ["type": "call-decline", "conversationId": conversationId])
    }

    /// Declare the camera to the room. `streamId` is our local capture's
    /// MediaStream id, or nil for "camera off". Receivers cannot tell our camera
    /// from a screen share without this.
    func setCamera(streamId: String?) async {
        // `NSNull`, not `nil as Any`: JSONSerialization rejects an Optional and
        // `send` swallows the throw, so the "camera off" frame would simply
        // never leave — and the far end would keep drawing a frozen face.
        let value: Any = streamId ?? NSNull()
        await send(raw: ["type": "set-camera", "streamId": value])
    }

    /// Declare a screen share to the room.
    ///
    /// Separate from the media: the track travels over WebRTC, this is what puts
    /// `sharingScreen` on everyone's roster — which is what draws "X is
    /// presenting", and what the server checks against the per-transport cap.
    /// The web client sends exactly this (`use-voice.ts`), so a share announced
    /// any other way is invisible to it.
    ///
    /// `audioNeedsSfu` asks the server to move a mesh room to the voice server
    /// so the share's sound goes out (see `shareAudioNeedsSfu`).
    func setSharingScreen(_ sharing: Bool, audioNeedsSfu: Bool = false) async {
        await send(raw: Self.sharingScreenFrame(sharing: sharing, audioNeedsSfu: audioNeedsSfu))
    }

    /// The `set-sharing-screen` frame. `audioNeedsSfu` only rides a share that
    /// is starting, and is left out otherwise, so every other frame is byte
    /// for byte what this build always sent.
    static func sharingScreenFrame(sharing: Bool, audioNeedsSfu: Bool) -> [String: Any] {
        var frame: [String: Any] = ["type": "set-sharing-screen", "sharing": sharing]
        if sharing && audioNeedsSfu {
            frame["audioNeedsSfu"] = true
        }
        return frame
    }

    /// Mute/deafen, for the roster badges people outside the call see. Display
    /// state — the actual silencing is local and already done by the time this
    /// goes out.
    func setVoiceState(muted: Bool, deafened: Bool) async {
        await send(raw: ["type": "set-voice-state", "muted": muted, "deafened": deafened])
    }

    /// Chamar a atenção: `{type: "nudge", channelId, nonce}`. No body; the
    /// server writes the message, or answers `nudge-refused`.
    // MARK: - Activities

    /// `app-join`: take (or resume) a seat. The server answers `app-session`, or
    /// `app-error` with the reason.
    func appJoin(sessionId: String, asSpectator: Bool) async {
        var frame: [String: Any] = ["type": "app-join", "sessionId": sessionId]
        if asSpectator { frame["asSpectator"] = true }
        await send(raw: frame)
    }

    /// `app-leave`: the seat is released, not held for the resume window.
    func appLeave(sessionId: String) async {
        await send(raw: ["type": "app-leave", "sessionId": sessionId])
    }

    /// `app-state-patch`: a JSON Merge Patch over the session state, optionally
    /// conditional on `baseRev`. Answered by the next `app-state`.
    func appStatePatch(sessionId: String, baseRev: Int?, patch: JSONValue) async {
        var frame: [String: Any] = [
            "type": "app-state-patch", "sessionId": sessionId, "patch": patch.foundationObject,
        ]
        if let baseRev { frame["baseRev"] = baseRev }
        await send(raw: frame)
    }

    /// `app-event-send`: ephemeral, relayed to the other seats, never stored.
    func appEventSend(sessionId: String, name: String, data: JSONValue) async {
        await send(raw: [
            "type": "app-event-send", "sessionId": sessionId, "name": name, "data": data.foundationObject,
        ])
    }

    func sendNudge(channelId: String, nonce: String) async {
        await send(raw: ["type": "nudge", "channelId": channelId, "nonce": nonce])
    }

    func sendTyping(channelId: String) async {
        await send(raw: ["type": "typing", "channelId": channelId])
    }

    /// Idle is socket-scoped and dies with the connection, so the caller must
    /// re-send it after a reconnect if the device is still asleep.
    func sendIdle(_ idle: Bool) async {
        await send(raw: ["type": "set-idle", "idle": idle])
    }

    func toggleReaction(channelId: String, messageId: String, emoji: String) async {
        await send(raw: [
            "type": "reaction-toggle",
            "channelId": channelId,
            "messageId": messageId,
            "emoji": emoji,
        ])
    }

    // MARK: - Decoding

    private struct Envelope: Decodable {
        let type: String
        let nonce: String?
        let message: Message?
        let channelId: String?
        let messageId: String?
        let emoji: String?
        let userId: String?
        let displayName: String?
        let added: Bool?
        let users: [PresenceUser]?
        let serverId: String?
        /// `server-order-update`: the saved order of this account's servers.
        let serverIds: [String]?
        let origin: String?
        /// `own-status`: the raw manual choice.
        let status: String?
        let mention: Bool?
        /// `channel-activity` for a conversation: the redacted preview line
        /// and who wrote it. All three absent for a server channel, and for a
        /// reader with in-app previews off.
        let preview: String?
        let authorName: String?
        let authorId: String?
        /// `"nudge"` when the message behind a `channel-activity` is one.
        let systemKind: String?
        // Voice
        let peerId: String?
        let voiceChannelId: String?
        let peers: [VoiceParticipant]?
        let participants: [VoiceParticipant]?
        let peer: VoiceParticipant?
        let selfPeer: VoiceParticipant?
        let sdp: String?
        let from: String?
        let candidate: IceCandidatePayload?
        let limit: Int?
        let transport: String?
        /// Roster frames only: where this frame sits in the room's sequence.
        /// Absent on a `voice-roster` from a server that predates deltas, and
        /// absent reads as 0. See `VoiceRosterTracker`.
        let seq: Int?
        /// `voice-roster-delta` only: how many participants the room has once
        /// the frame has been applied. The second, independent check on a
        /// delta, and the one that catches divergence `seq` cannot see.
        let size: Int?
        /// `voice-roster-delta` only. Absent means "nothing of this kind
        /// changed", never "nobody is here".
        let joined: [VoiceParticipant]?
        let updated: [VoiceParticipant]?
        /// `voice-roster-delta` only: peer ids, not participants.
        let left: [String]?
        /// `welcome` only. See `RealtimeEvent.voiceWelcome`.
        let resumed: Bool?
        let resumeToken: String?
        /// `welcome` (top level, same value as `self.canSpeak`) and
        /// `voice-speak-changed`.
        let canSpeak: Bool?
        /// `welcome` (top level, same value as `self.canStream`) and
        /// `voice-speak-changed`. Absent means a server from before SPEAK and
        /// STREAM were separate grants.
        let canStream: Bool?
        /// `permissions-update` only. Optional because the frame is advisory:
        /// the client refetches either way, and a missing version just means
        /// "refetch anyway" (`shouldApplyPermissionsVersion` on the web).
        let version: Int?
        // Conversation calls
        let conversationId: String?
        let kind: String?
        let caller: CallerSummary?
        let reason: String?
        // Threads
        let thread: ThreadSummary?
        /// `message-rejected` only: how long the sender must wait, when the
        /// refusal is a temporary one.
        let retryAfterMs: Int?
        /// `message-rejected` with `reason: automod`: the rule's own copy.
        let automodMessage: String?
        /// `typing-broadcast` from a server bot at work. Lossy: a shape this
        /// build cannot read must not cost the typing frame itself.
        let activity: Lossy<BotTypingActivity>?

        enum CodingKeys: String, CodingKey {
            case type, nonce, message, channelId, messageId, emoji, userId
            case displayName, added, users, serverId, mention
            case preview, authorName, authorId, systemKind
            case peerId, voiceChannelId, peers, participants, peer, sdp, from
            case candidate, limit, transport, version, resumed, resumeToken
            case canSpeak, canStream
            case serverIds, origin, status
            case seq, size, joined, updated, left
            case conversationId, kind, caller, reason, thread, retryAfterMs, automodMessage, activity
            // `self` is a Swift keyword, so the wire key is remapped.
            case selfPeer = "self"
        }
    }

    /// `sanction-notice` reuses the key `message` for a *string* where every
    /// chat frame uses it for an object, so it cannot share the envelope — the
    /// shared decode would fail on exactly the frame that explains a refusal.
    private struct SanctionFrame: Decodable {
        let sanction: String
        let serverId: String
        let channelId: String
        let expiresAt: Date
        let reason: String?
        let message: String
    }

    /// `voice-note-listened`: `{channelId, messageId, attachmentId, userId,
    /// listenedAt}`. Decoded on its own so `listenedAt` is allowed to be absent
    /// or unreadable without taking the frame down with it.
    private struct VoiceNoteListenedFrame: Decodable {
        let channelId: String
        let messageId: String
        let attachmentId: String
        let userId: String
        let listenedAt: Date?

        private enum CodingKeys: String, CodingKey {
            case channelId, messageId, attachmentId, userId, listenedAt
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            channelId = try c.decode(String.self, forKey: .channelId)
            messageId = try c.decode(String.self, forKey: .messageId)
            attachmentId = try c.decode(String.self, forKey: .attachmentId)
            userId = try c.decode(String.self, forKey: .userId)
            listenedAt = (try? c.decodeIfPresent(Date.self, forKey: .listenedAt)) ?? nil
        }
    }

    /// `stories-update`: `{scope, serverId?, removedStoryIds?}`.
    private struct StoriesUpdateFrame: Decodable {
        let scope: String
        let serverId: String?
        let removedStoryIds: [String]?
    }

    /// `voice-note-updated`: `{channelId, messageId, attachmentId,
    /// playbackReady}`, exactly the shape in `packages/shared/src/chat.ts`. No
    /// message body rides on it.
    private struct VoiceNoteUpdatedFrame: Decodable {
        let channelId: String
        let messageId: String
        let attachmentId: String
        let playbackReady: Bool
    }

    /// `voice-moderation` reuses `message` for a *string* the way
    /// `sanction-notice` does, so it hits the same trap `SanctionFrame` exists
    /// for: decoded through the shared `Envelope`, whose `message` is
    /// `Message?` (a chat message object), the decode THROWS and `try?`
    /// swallows the whole frame. Before this type existed, that meant a
    /// moderator's disconnect ended the call with no reason on screen, and a
    /// move dropped the target with nothing telling them where they went —
    /// not a missing feature, a frame the client never even saw arrive.
    ///
    /// `reason` and `aloneMinutes` (the idle-disconnect case) are decoded for
    /// completeness but unused today: the schema's own comment says a client
    /// that renders nothing but `message` verbatim is a correct client, and
    /// that is what this build does.
    private struct VoiceModerationFrame: Decodable {
        let action: String
        let voiceChannelId: String
        let movedToChannelId: String?
        let message: String
    }

    /**
     `presence-delta`, decoded on its own rather than through `Envelope`.

     It has to be, and the reason is a live trap in this file. `Envelope.joined`
     is `[VoiceParticipant]?`, because the voice roster delta got there first
     and the two frames happen to share a key name. A `PresenceUser` is
     `{id, name, avatarUrl}` and a `VoiceParticipant` needs `peerId`,
     `userId` and `displayName`, so decoding a presence delta through
     `Envelope` THROWS on that one field, `try?` swallows it, and every frame
     is dropped with nothing anywhere saying so. That would look exactly like
     the capability having no effect, which is the failure shape this repo
     keeps getting bitten by. `SanctionFrame` exists for the same reason.
     */
    private struct PresenceDeltaFrame: Decodable {
        let channelId: String
        let seq: Int
        let size: Int
        let joined: [PresenceUser]?
        let left: [String]?
    }

    /**
     `voice-stream` and `channel-live`, decoded on their own.

     Not because `Envelope` would throw on them, which is why `SanctionFrame`
     and `PresenceDeltaFrame` exist, but because it would do something worse:
     decode CLEANLY and silently drop the payload. `stream` and `watching` are
     not among its `CodingKeys`, and an unlisted key is ignored, so routing
     these through the envelope yields a frame that arrived, parsed and said
     nothing. That is the failure this repo keeps paying for, and the fix is a
     type whose fields ARE the frame.

     `watching` is absent on `voice-stream`, which addresses the room rather
     than the channel and carries no headcount.
     */
    private struct LiveStreamFrame: Decodable {
        let channelId: String
        /// Present-and-null is a stop; the whole point of the frame. Absent
        /// would be a server that does not send this, and reads the same way.
        let stream: LiveHlsStream?
        let watching: Int?
    }

    /**
     `watch-party-update`, decoded on its own, for the same reason
     `LiveStreamFrame` above is: `Envelope` would decode this CLEANLY and
     silently drop `party`, which is not among its `CodingKeys`. A frame that
     arrives, parses and says nothing is worse than one that fails loudly,
     which is the whole reason `LiveStreamFrame` and this type exist rather
     than one more key added to `Envelope`.
     */
    /// `forum-post-upsert`: `{forumId, post}`. Its own type because `post` is
    /// a key no other frame uses, and a summary this build cannot read must
    /// drop the frame rather than the socket.
    private struct ForumPostUpsertFrame: Decodable {
        let forumId: String
        let post: ForumPostSummary
    }

    /// `forum-post-removed`: `{forumId, postId}`.
    private struct ForumPostRemovedFrame: Decodable {
        let forumId: String
        let postId: String
    }

    /// `forum-config-update`: `{forumId, tags?, settings?}`. Either half may be
    /// absent; a half this build cannot read drops the whole frame, which
    /// leaves the copy read on open, and the server still enforces the rule.
    private struct ForumConfigUpdateFrame: Decodable {
        let forumId: String
        let tags: [ForumTag]?
        let settings: ForumSettings?
    }

    private struct WatchPartyUpdateFrame: Decodable {
        let channelId: String
        let party: WatchPartyPayload?
    }

    private struct TypeProbe: Decodable { let type: String }

    /// Internal rather than private so tests can feed frames straight in —
    /// the decode rules ARE the wire contract, and they are exactly the kind
    /// of thing that silently drifts.
    func ingest(_ data: Data) {
        guard let probe = try? Coding.decoder.decode(TypeProbe.self, from: data) else {
            return
        }

        if probe.type == "pong" {
            missedPongs = 0
            return
        }

        if probe.type == "sanction-notice" {
            guard let frame = try? Coding.decoder.decode(SanctionFrame.self, from: data) else { return }
            continuation?.yield(.sanctionNotice(SanctionNotice(
                sanction: frame.sanction,
                serverId: frame.serverId,
                channelId: frame.channelId,
                expiresAt: frame.expiresAt,
                reason: frame.reason,
                message: frame.message
            )))
            return
        }

        // Unicast to the member the bot did not answer. A frame this build
        // cannot read (a new reason, a missing field) is dropped, not guessed.
        if probe.type == "bot-notice" {
            if let notice = BotNotice.parse(data) {
                continuation?.yield(.botNotice(notice))
            }
            return
        }

        // BEFORE `Envelope`, for the same reason as `sanction-notice` above:
        // see `VoiceModerationFrame`.
        if probe.type == "voice-moderation" {
            guard let frame = try? Coding.decoder.decode(VoiceModerationFrame.self, from: data)
            else { return }
            continuation?.yield(.voiceModeration(
                voiceChannelId: frame.voiceChannelId,
                action: frame.action,
                movedToChannelId: frame.movedToChannelId,
                message: frame.message
            ))
            return
        }

        // BEFORE `Envelope`, and it has to be: see `PresenceDeltaFrame` for the
        // key collision that makes decoding this frame through the shared
        // envelope throw and vanish.
        //
        // Only ever sent to a socket that asked for it on `auth`. A frame the
        // tracker refuses is not an error and is deliberately silent: nothing
        // is emitted, whoever is reading keeps the list they had, and the
        // server's next whole list repairs it wholesale.
        if probe.type == "presence-delta" {
            guard let frame = try? Coding.decoder.decode(PresenceDeltaFrame.self, from: data),
                  let users = presenceTracker.apply(
                      deltaFor: frame.channelId,
                      seq: frame.seq,
                      size: frame.size,
                      joined: frame.joined ?? [],
                      left: frame.left ?? []
                  )
            else { return }
            continuation?.yield(.presence(channelId: frame.channelId, users: users))
            return
        }

        // The jam frames, before `Envelope` for the same reason as the rest of
        // this block: they carry `song` and `track` objects the shared envelope
        // has no field for. A frame this build cannot read is dropped.
        if JamFrame.types.contains(probe.type) {
            if let frame = JamFrame.parse(data) { continuation?.yield(.jam(frame)) }
            return
        }

        // The two take-notice frames, before `Envelope`: both carry `kind` or
        // `decision` words the shared envelope has no field for. A frame this
        // build cannot read is dropped.
        if JamPublicFrame.types.contains(probe.type) {
            if let frame = JamPublicFrame.parse(data) { continuation?.yield(.jamPublic(frame)) }
            return
        }

        // The activity frames, before `Envelope` for the same reason: `session`,
        // `state` and `value` are objects the shared envelope has no field for,
        // and `channel-app` carries a whole session summary. A frame this build
        // cannot read is dropped.
        if AppsFrame.types.contains(probe.type) {
            if let frame = AppsFrame.parse(data) { continuation?.yield(.apps(frame)) }
            return
        }

        // BEFORE `Envelope` too, but for the opposite reason: nothing here
        // collides with it, the fields are just new. A lenient frame of its own
        // means a date format this build cannot read costs the timestamp, not
        // the dot clearing.
        if probe.type == "voice-note-listened" {
            guard let frame = try? Coding.decoder.decode(VoiceNoteListenedFrame.self, from: data)
            else { return }
            continuation?.yield(.voiceNoteListened(
                channelId: frame.channelId, messageId: frame.messageId,
                attachmentId: frame.attachmentId, userId: frame.userId,
                listenedAt: frame.listenedAt
            ))
            return
        }

        if probe.type == "stories-update" {
            // Decoded on its own: `removedStoryIds` is in no other frame, and
            // the scope/serverId pairing is the contract's to enforce.
            guard let frame = try? Coding.decoder.decode(StoriesUpdateFrame.self, from: data),
                  ["server", "friends", "own"].contains(frame.scope),
                  (frame.scope == "server") == (frame.serverId != nil)
            else { return }
            continuation?.yield(.storiesUpdate(StoriesUpdate(
                scope: frame.scope, serverId: frame.serverId,
                removedStoryIds: frame.removedStoryIds ?? []
            )))
            return
        }

        if probe.type == "voice-note-transcript" {
            guard let frame = try? Coding.decoder.decode(VoiceNoteTranscriptFrame.self, from: data)
            else { return }
            continuation?.yield(.voiceNoteTranscript(
                channelId: frame.channelId, messageId: frame.messageId,
                attachmentId: frame.attachmentId, transcript: frame.transcript
            ))
            return
        }

        if probe.type == "voice-note-updated" {
            guard let frame = try? Coding.decoder.decode(VoiceNoteUpdatedFrame.self, from: data)
            else { return }
            continuation?.yield(.voiceNoteUpdated(
                channelId: frame.channelId, messageId: frame.messageId,
                attachmentId: frame.attachmentId, playbackReady: frame.playbackReady
            ))
            return
        }

        guard let envelope = try? Coding.decoder.decode(Envelope.self, from: data) else {
            return
        }

        let event: RealtimeEvent
        switch envelope.type {
        case "ready":
            reconnectAttempt = 0
            missedPongs = 0
            isReady = true
            statusHandler?(.online)
            // Now — and only now — the socket is authenticated, so the slots
            // the server forgot on disconnect can be re-asserted.
            Task { [joinedChannelId, joinedThreadChannelId] in
                if let joinedChannelId {
                    await self.send(raw: ["type": "join-channel", "channelId": joinedChannelId])
                }
                if let joinedThreadChannelId {
                    await self.send(raw: ["type": "thread-join", "channelId": joinedThreadChannelId])
                }
            }
            event = .ready
        case "message-broadcast":
            guard let message = envelope.message else { return }
            event = .messageCreated(message, nonce: envelope.nonce)
        case "message-update":
            guard let message = envelope.message else { return }
            event = .messageUpdated(message)
        case "message-rejected":
            // `reason` is required by the schema; a frame without one is not
            // a refusal this client can act on. `nonce` is optional on the
            // wire, though this app always sends one, so a refusal that comes
            // back without it is passed along and the model decides.
            guard let channelId = envelope.channelId, let reason = envelope.reason else { return }
            event = .messageRejected(MessageRejection(
                channelId: channelId,
                nonce: envelope.nonce,
                reason: reason,
                retryAfterMs: envelope.retryAfterMs,
                automodMessage: envelope.automodMessage
            ))
        // Two spellings on the wire — `message-deleted` is a legacy duplicate
        // that is still emitted, so both are handled.
        case "message-delete", "message-deleted":
            guard let channelId = envelope.channelId, let messageId = envelope.messageId else { return }
            event = .messageDeleted(channelId: channelId, messageId: messageId)
        case "reaction-broadcast":
            guard let channelId = envelope.channelId, let messageId = envelope.messageId,
                  let emoji = envelope.emoji, let userId = envelope.userId,
                  let added = envelope.added else { return }
            event = .reaction(channelId: channelId, messageId: messageId,
                              emoji: emoji, userId: userId, added: added,
                              displayName: envelope.displayName)
        case "nudge-refused":
            guard let channelId = envelope.channelId, let reason = envelope.reason else { return }
            event = .nudgeRefused(NudgeRefusal(
                channelId: channelId,
                nonce: envelope.nonce,
                reason: reason,
                retryAfterMs: envelope.retryAfterMs
            ))
        case "typing-broadcast":
            guard let channelId = envelope.channelId, let userId = envelope.userId,
                  let displayName = envelope.displayName else { return }
            if let activity = envelope.activity?.value {
                event = .botActivity(channelId: channelId, userId: userId,
                                     displayName: displayName, tool: activity.tool)
            } else {
                event = .typing(channelId: channelId, userId: userId, displayName: displayName)
            }
        case "presence-update":
            guard let channelId = envelope.channelId else { return }
            let users = envelope.users ?? []
            // Recorded even though the list is passed on verbatim: a snapshot
            // is the baseline every following delta is measured against, and
            // its `seq` is the number they have to follow on from.
            presenceTracker.apply(snapshot: users, channelId: channelId, seq: envelope.seq)
            event = .presence(channelId: channelId, users: users)
        case "channel-activity":
            guard let channelId = envelope.channelId else { return }
            let preview = envelope.authorId.map { authorId in
                ConversationActivityPreview(
                    authorId: authorId,
                    authorName: envelope.authorName ?? "",
                    preview: envelope.preview,
                    systemKind: envelope.systemKind
                )
            }
            event = .activity(channelId: channelId, serverId: envelope.serverId,
                              mention: envelope.mention ?? false, preview: preview)
        case "thread-update":
            guard let channelId = envelope.channelId, let messageId = envelope.messageId,
                  let thread = envelope.thread else { return }
            event = .threadUpdate(channelId: channelId, messageId: messageId, thread: thread)
        case "friend-activity":
            // Reuses the envelope's `kind`, which the call frames already carry.
            // A value outside the enum is dropped rather than defaulted: a nudge
            // whose reason we cannot name is a refresh with no story behind it.
            guard let raw = envelope.kind, let kind = FriendActivityKind(rawValue: raw)
            else { return }
            event = .friendActivity(kind: kind)
        case "permissions-update":
            guard let serverId = envelope.serverId else { return }
            event = .permissionsUpdate(serverId: serverId, version: envelope.version)
        case "server-removed":
            guard let serverId = envelope.serverId, let raw = envelope.reason,
                  let reason = ServerRemovedReason(rawValue: raw) else { return }
            event = .serverRemoved(serverId: serverId, reason: reason)
        case "own-status":
            guard let status = envelope.status else { return }
            event = .ownStatus(status)
        case "server-order-update":
            guard let ids = envelope.serverIds else { return }
            event = .serverOrderUpdate(serverIds: ids, origin: envelope.origin)
        case "community-home-update":
            guard let serverId = envelope.serverId else { return }
            event = .communityHomeUpdate(serverId: serverId)
        case "channels-update":
            guard let serverId = envelope.serverId else { return }
            event = .channelsUpdate(serverId: serverId)

        case "welcome":
            guard let peerId = envelope.peerId,
                  let voiceChannelId = envelope.voiceChannelId,
                  let selfPeer = envelope.selfPeer else { return }
            event = .voiceWelcome(peerId: peerId, voiceChannelId: voiceChannelId,
                                  peers: envelope.peers ?? [], selfPeer: selfPeer,
                                  transport: envelope.transport,
                                  resumed: envelope.resumed ?? false,
                                  resumeToken: envelope.resumeToken,
                                  canSpeak: VoiceSpeakRule.resolve(
                                      topLevel: envelope.canSpeak,
                                      selfPeer: selfPeer.canSpeak
                                  ),
                                  canStream: VoiceSpeakRule.resolveStream(
                                      topLevel: envelope.canStream,
                                      selfPeer: selfPeer.canStream,
                                      canSpeak: VoiceSpeakRule.resolve(
                                          topLevel: envelope.canSpeak,
                                          selfPeer: selfPeer.canSpeak
                                      )
                                  ))
        case "peer-joined":
            guard let peer = envelope.peer else { return }
            event = .voicePeerJoined(peer)
        case "peer-updated":
            guard let peer = envelope.peer else { return }
            event = .voicePeerUpdated(peer)
        case "peer-left":
            guard let peerId = envelope.peerId else { return }
            event = .voicePeerLeft(peerId: peerId)
        // BOTH ROSTER FRAMES LEAVE HERE AS THE SAME EVENT, carrying the whole
        // room. A snapshot brings its own list; a delta produces one by
        // patching the list this client already held. Everything downstream
        // reads one case and therefore cannot behave differently depending on
        // which frame the server happened to send, which is the property worth
        // having: `VoiceModel` and `CallModel` both fold a roster into their
        // peers by peer id and remove nobody (departures are `peer-left`, which
        // still arrives for the room this device is in), so a complete list is
        // exactly what both of them already expect.
        case "voice-roster":
            guard let voiceChannelId = envelope.voiceChannelId else { return }
            let participants = envelope.participants ?? []
            // Recorded even though the list is passed on verbatim: a snapshot
            // is the baseline every following delta is measured against, and
            // its `seq` is the number they have to follow on from.
            rosterTracker.apply(snapshot: participants,
                                voiceChannelId: voiceChannelId,
                                seq: envelope.seq)
            event = .voiceRoster(voiceChannelId: voiceChannelId, participants: participants)
        case "voice-roster-delta":
            // Only ever sent to a socket that asked for it on `auth`. A frame
            // the tracker refuses is not an error and is deliberately silent:
            // nothing is emitted, the models keep the room they had, and the
            // server's next full roster repairs the state wholesale.
            guard let voiceChannelId = envelope.voiceChannelId,
                  let seq = envelope.seq,
                  let size = envelope.size,
                  let participants = rosterTracker.apply(
                      deltaFor: voiceChannelId,
                      seq: seq,
                      size: size,
                      joined: envelope.joined ?? [],
                      updated: envelope.updated ?? [],
                      left: envelope.left ?? []
                  )
            else { return }
            event = .voiceRoster(voiceChannelId: voiceChannelId, participants: participants)
        case "voice-speak-changed":
            guard let voiceChannelId = envelope.voiceChannelId,
                  let canSpeak = envelope.canSpeak else { return }
            // `canStream` absent means a server from before the grants were
            // split, where SPEAK carried both. Never `true`: defaulting a
            // missing permission open is the wrong direction to be wrong in.
            event = .voiceSpeakChanged(
                voiceChannelId: voiceChannelId,
                canSpeak: canSpeak,
                canStream: envelope.canStream ?? canSpeak
            )
        case "voice-join-refused":
            guard let voiceChannelId = envelope.voiceChannelId else { return }
            event = .voiceJoinRefused(voiceChannelId: voiceChannelId, reason: envelope.reason)
        case "voice-room-full":
            event = .voiceRoomFull(limit: envelope.limit ?? 0)
        case "screen-share-denied":
            guard let voiceChannelId = envelope.voiceChannelId else { return }
            event = .voiceScreenShareDenied(voiceChannelId: voiceChannelId)
        case "camera-denied":
            guard let voiceChannelId = envelope.voiceChannelId else { return }
            event = .voiceCameraDenied(voiceChannelId: voiceChannelId)
        case "voice-transport-unsupported":
            guard let voiceChannelId = envelope.voiceChannelId,
                  let transport = envelope.transport else { return }
            event = .voiceTransportUnsupported(voiceChannelId: voiceChannelId,
                                               transport: transport,
                                               reason: envelope.reason)
        case "voice-transport-changed":
            // `participants` is required rather than defaulted to empty. The
            // whole point of the frame carrying the room is that the follower
            // does not have to wait for a roster, and an empty list would move
            // this session to the SFU holding a roster of nobody, so everyone
            // else in the call would vanish from the screen until a keyframe
            // arrived. A frame without it is one this build does not
            // understand, and dropping it leaves the seat exactly where it is
            // rather than half moving it.
            guard let voiceChannelId = envelope.voiceChannelId,
                  let transport = envelope.transport,
                  let participants = envelope.participants else { return }
            event = .voiceTransportChanged(voiceChannelId: voiceChannelId,
                                           transport: transport,
                                           reason: envelope.reason,
                                           participants: participants)
        // Decoded from `data` rather than from `envelope`: see `LiveStreamFrame`
        // for why the envelope parses these and throws the payload away.
        case "voice-stream":
            guard let frame = try? Coding.decoder.decode(LiveStreamFrame.self, from: data)
            else { return }
            event = .voiceStream(voiceChannelId: frame.channelId, stream: frame.stream)
        case "channel-live":
            guard let frame = try? Coding.decoder.decode(LiveStreamFrame.self, from: data)
            else { return }
            // A count the server did not send is 0 watchers, not "unknown":
            // the frame's whole job is to state the current audience.
            event = .channelLive(channelId: frame.channelId,
                                 stream: frame.stream,
                                 watching: frame.watching ?? 0)
        case "watch-party-update":
            guard let frame = try? Coding.decoder.decode(WatchPartyUpdateFrame.self, from: data)
            else { return }
            event = .watchPartyUpdate(channelId: frame.channelId, party: frame.party)
        case "forum-post-upsert":
            guard let frame = try? Coding.decoder.decode(ForumPostUpsertFrame.self, from: data)
            else { return }
            event = .forumPostUpsert(forumId: frame.forumId, post: frame.post)
        case "forum-post-removed":
            guard let frame = try? Coding.decoder.decode(ForumPostRemovedFrame.self, from: data)
            else { return }
            event = .forumPostRemoved(forumId: frame.forumId, postId: frame.postId)
        case "forum-config-update":
            guard let frame = try? Coding.decoder.decode(ForumConfigUpdateFrame.self, from: data)
            else { return }
            event = .forumConfigUpdate(forumId: frame.forumId, tags: frame.tags, settings: frame.settings)
        case "offer":
            guard let from = envelope.from, let sdp = envelope.sdp else { return }
            event = .voiceOffer(from: from, sdp: sdp)
        case "answer":
            guard let from = envelope.from, let sdp = envelope.sdp else { return }
            event = .voiceAnswer(from: from, sdp: sdp)
        case "ice-candidate":
            guard let from = envelope.from else { return }
            event = .voiceCandidate(from: from, candidate: envelope.candidate)

        case "call-incoming":
            guard let conversationId = envelope.conversationId,
                  let caller = envelope.caller else { return }
            event = .callIncoming(IncomingCall(
                conversationId: conversationId,
                // Absent would be a server that predates group calls; a 1:1 is
                // the safe read and the only shape iOS draws differently.
                kind: envelope.kind ?? "dm",
                callerUserId: caller.userId,
                callerName: caller.displayName,
                callerAvatarUrl: caller.avatarUrl
            ))
        case "call-ring-cancelled":
            guard let conversationId = envelope.conversationId else { return }
            event = .callRingCancelled(conversationId: conversationId,
                                       reason: envelope.reason ?? "cancelled")
        case "call-declined":
            guard let conversationId = envelope.conversationId,
                  let userId = envelope.userId else { return }
            event = .callDeclined(conversationId: conversationId, userId: userId)
        default:
            event = .other
        }
        continuation?.yield(event)
    }
}

/// `serverRemovedSchema.reason` in `packages/shared/src/moderation.ts`.
enum ServerRemovedReason: String, Sendable, Equatable {
    case kicked, banned, deleted
}
