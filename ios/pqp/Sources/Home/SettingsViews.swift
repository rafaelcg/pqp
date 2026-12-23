import PhotosUI
import SwiftUI

/// Everything about you: profile, notifications, blocked people.
struct AccountSettingsView: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.dismiss) private var dismiss

    @State private var displayName = ""
    @State private var dmPrivacy = "server_members"
    @State private var preferences = UserPreferences()
    @State private var blocked: [PublicUser] = []
    @State private var saving = false
    @State private var saved = false
    @State private var error: String?
    @State private var confirmingDeletion = false
    /// The finished personal export, waiting for the share sheet. Held HERE
    /// rather than inside `YourDataSection` because a `.sheet` attached to a
    /// `Form` section is torn down when that section scrolls away. See the note
    /// on that view.
    @State private var exportFile: URL?
    /// Chamar a atenção is offered in Settings only while its flag is on.
    @State private var nudgeAvailable = false
    @State private var transcriptionAvailable = false
    /// `pqp_look`: whether the new look is offered to an account without it.
    @State private var newLookOffered = false

    // Resolved through `String(localized:)` rather than left as bare literals:
    // `Text(someString)` is the *verbatim* initialiser, so a picker built from
    // a `[(String, String)]` renders English however good the translation is.
    // These three lists had translations in the catalogue that no user ever saw.
    private let privacyOptions = [
        ("everyone", String(localized: "Anyone")),
        ("server_members", String(localized: "People I share a community with")),
        ("nobody", String(localized: "Nobody")),
    ]

    private let levels = [
        ("all", String(localized: "All messages")),
        ("mentions", String(localized: "Only @mentions")),
        ("none", String(localized: "Nothing")),
    ]

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section(quiet: "Profile") {
                        AvatarRow()
                        TextField("Display name", text: $displayName)
                        if let tag = session.currentUser?.tag {
                            // `name#1234`, which is how somebody adds you INSIDE the
                            // app. Deliberately labelled apart from the public link
                            // below: two name fields in one form is a design smell,
                            // so each has to say what it is for.
                            LabeledContent("Tag") { FormQuiet { Text(verbatim: tag) } }
                        }
                        HandleRow()
                    }

                    if newLookOffered || AppLook(appearance: session.preferences.appearance?.value) == .pqp {
                        AppearanceSection()
                    }

                    Section(quiet: "Who can message you") {
                        Picker("Direct messages", selection: $dmPrivacy) {
                            ForEach(privacyOptions, id: \.0) { Text($0.1).tag($0.0) }
                        }
                        .pickerStyle(.inline)
                        .labelsHidden()
                    }

                    Section(quiet: "Notifications") {
                        Picker("Default", selection: Binding(
                            get: { preferences.notifications?.default ?? "all" },
                            set: { value in
                                var notifications = preferences.notifications ?? NotificationPreferences()
                                notifications.default = value
                                preferences.notifications = notifications
                            }
                        )) {
                            ForEach(levels, id: \.0) { Text($0.1).tag($0.0) }
                        }
                        Toggle("Mute microphone when joining voice", isOn: Binding(
                            get: { preferences.muteOnJoin ?? false },
                            set: { preferences.muteOnJoin = $0 }
                        ))
                        Toggle("Show link previews", isOn: Binding(
                            get: { preferences.showLinkEmbeds ?? true },
                            set: { preferences.showLinkEmbeds = $0 }
                        ))
                        if nudgeAvailable {
                            // Both directions at once, so "off" cannot be used to
                            // poke people who cannot poke back.
                            Toggle(isOn: Binding(
                                get: { NudgeRules.allowed(preferences) },
                                set: { preferences.allowNudges = $0 }
                            )) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Let people nudge me")
                                    Text("Off, nobody shakes your phone and you can't nudge anybody either.")
                                        .font(Typography.caption)
                                        .foregroundStyle(Palette.paperMuted)
                                }
                            }
                            .accessibilityIdentifier("settings.allowNudges")
                        }
                    }

                    // Where transcription exists at all (the flag, and storage for the
                    // notes): a deployment without it has no switches for a thing that
                    // does not happen.
                    if transcriptionAvailable {
                        Section {
                            Toggle(isOn: Binding(
                                get: { preferences.transcribesMyNotes },
                                set: { preferences = preferences.settingTranscription(mine: $0) }
                            )) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Transcribe my voice messages")
                                    Text("Anyone who can hear them can read the text. The audio goes through a transcription service. It applies to the next messages you send; the ones already sent stay as they are.")
                                        .font(Typography.caption)
                                        .foregroundStyle(Palette.paperMuted)
                                }
                            }
                            .accessibilityIdentifier("settings.transcribeMine")
                            Toggle(isOn: Binding(
                                get: { preferences.showsTranscripts },
                                set: { preferences = preferences.settingTranscription(show: $0) }
                            )) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Show transcripts")
                                    Text("Shows the text under the voice messages you receive. Off, you see no transcripts at all.")
                                        .font(Typography.caption)
                                        .foregroundStyle(Palette.paperMuted)
                                }
                            }
                            .accessibilityIdentifier("settings.showTranscripts")
                        } header: {
                            FormQuiet {
                                Text("Voice messages")
                            }
                        } footer: {
                            FormNote("The text shows up under the audio, for people who would rather read.")
                        }
                    }

                    VideoQualitySection()

                    Section(quiet: "Blocked") {
                        if blocked.isEmpty {
                            Text("Nobody blocked.").foregroundStyle(Palette.paperMuted)
                        }
                        ForEach(blocked) { user in
                            HStack {
                                Text(user.displayName)
                                Spacer()
                                Button("Unblock") {
                                    Task {
                                        // Through the shared store, so the person
                                        // is back in every list at once.
                                        if (try? await session.blocked.unblock(user.id, using: session.api)) != nil {
                                            blocked.removeAll { $0.id == user.id }
                                        }
                                    }
                                }
                                .foregroundStyle(Palette.signal)
                            }
                        }
                    }

                    if let error {
                        Section { Text(error).foregroundStyle(Palette.danger) }
                    }

                    Section {
                        Button(saving ? "Saving…" : (saved ? "Saved" : "Save changes")) {
                            Task { await save() }
                        }
                        .disabled(saving)
                    }

                    YourDataSection(exportFile: $exportFile) { confirmingDeletion = true }

                    AboutSection()
                }
                .lookFormRows()
            }
            .scrollContentBackground(.hidden)
            .background(Palette.ink)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .task {
                let config = await session.api.funConfig()
                nudgeAvailable = config.nudge
                newLookOffered = config.pqpLook
            }
            .task {
                // The global value, which is what a conversation reads; the
                // switches are about the account, not one server.
                // A read that FAILED keeps the switches: hiding the opt-out
                // because the network blinked is the wrong way to be wrong.
                // Only an answer that says "not offered" removes them.
                if let config = try? await session.api.attachmentConfig(serverId: nil) {
                    transcriptionAvailable = config.offersTranscription
                } else {
                    transcriptionAvailable = true
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Done") { dismiss() }.tint(Palette.paperMuted)
                }
            }
            .sheet(isPresented: $confirmingDeletion) {
                DeleteAccountView {
                    confirmingDeletion = false
                    // The account is gone from the server, which makes this a
                    // sign-out with nothing left to sign out of: the Clerk
                    // identity was deleted with it, the socket was closed with
                    // 4003, and the device token row cascaded away. `signOut`
                    // is still the right teardown because everything it clears
                    // is *local* and none of it belongs to the next person to
                    // use this phone.
                    Task {
                        await session.signOut()
                        dismiss()
                    }
                }
            }
            .task { await load() }
        }
        // ON THE STACK, not on the `Form` alongside the confirmation above.
        // Two `.sheet` modifiers at the same level is a coin flip over which
        // one is honoured; at different levels both are unambiguous. The
        // in-app browser for the About links hangs here too, for the same
        // reason (and so it outlives the About section scrolling away).
        .inAppLegalLinks()
        .sheet(item: Binding(
            get: { exportFile.map { ShareItem(url: $0) } },
            set: { if $0 == nil { exportFile = nil } }
        )) { item in
            ShareSheet(url: item.url)
        }
    }

    private func load() async {
        displayName = session.currentUser?.displayName ?? ""
        dmPrivacy = session.currentUser?.dmPrivacy ?? "server_members"
        // From the session rather than a second `GET /api/me`: the account in
        // memory has carried its preferences since it was identified, and the
        // extra round trip only bought a chance for the two to disagree.
        preferences = session.preferences
        blocked = (try? await session.api.blocks()) ?? []
    }

    private func save() async {
        saving = true
        saved = false
        error = nil
        do {
            // Two calls because the server keeps them apart: the profile is
            // columns, the preferences are one merged JSON blob.
            // The name goes only when it changed, as on the web: a stored name
            // longer than the limit must not fail a save of the other fields.
            let trimmedName = displayName.trimmingCharacters(in: .whitespacesAndNewlines)
            let nameChanged = trimmedName != (session.currentUser?.displayName ?? "")
            _ = try await session.api.updateProfile(
                displayName: nameChanged ? trimmedName : nil,
                dmPrivacy: dmPrivacy
            )
            // Through the session, so what the server stored is what the next
            // voice join reads. Saving straight to the API left the account in
            // memory holding the *old* preferences, which is the shape of the
            // bug this fixes: "mute microphone when joining" was written here
            // and read nowhere.
            preferences = try await session.savePreferences(preferences)
            await session.refreshCurrentUser()
            saved = true
        } catch {
            if let shown = error.userFacingMessage { self.error = shown }
        }
        saving = false
    }
}

/// Which look the app paints, and how bright. On the ACCOUNT, so it is the
/// web's choice too, and applied as it is tapped, with no save button.
private struct AppearanceSection: View {
    @Environment(SessionStore.self) private var session
    @State private var busy = false
    @State private var failed = false

    private var look: AppLook { AppLook(appearance: session.preferences.appearance?.value) }

    var body: some View {
        Section {
            Toggle(isOn: Binding(get: { look == .pqp }, set: { choose($0) })) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("New pqp look")
                    Text("Green lists, new type and light or dark. It changes on the web too.")
                        .font(Typography.caption)
                        .foregroundStyle(Palette.paperMuted)
                }
            }
            .accessibilityIdentifier("settings.newLook")
            if look == .pqp {
                Picker("Brightness", selection: Binding(
                    get: { AppBrightness(theme: session.preferences.theme) },
                    set: { value in write { try await session.saveLook(theme: value.rawValue) } }
                )) {
                    Text("Same as the phone").tag(AppBrightness.system)
                    Text("Light").tag(AppBrightness.light)
                    Text("Dark").tag(AppBrightness.dark)
                }
                .accessibilityIdentifier("settings.brightness")
            }
            if failed {
                Text("Couldn't save the look. Try again.").foregroundStyle(Palette.danger)
            }
        } header: {
            FormQuiet {
                Text("Appearance")
            }
        }
        .disabled(busy)
    }

    private func choose(_ on: Bool) {
        guard let account = session.currentUser?.id else { return }
        let current = session.preferences.appearance?.value
        write {
            if on {
                try await session.saveLook(appearance: AppLook.pqpAppearance)
                LookStore.remember(previous: current, for: account)
            } else {
                try await session.saveLook(appearance: LookStore.previousAppearance(for: account))
            }
        }
    }

    private func write(_ change: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        failed = false
        Task {
            do { try await change() } catch { failed = error.userFacingMessage != nil }
            busy = false
        }
    }
}

/// Camera and screen-share quality, plus what is actually going out.
///
/// ITS OWN VIEW WITH NO SAVE BUTTON, unlike everything above it in this form.
/// The choice is device-local (`UserDefaults`, like the web's `LocalSettings`)
/// because what a phone can encode and what its uplink can carry are facts about
/// the phone, not about the account: syncing it would push a laptop's answer
/// onto a handset. It applies the moment it is tapped, live senders included.
///
/// THE READOUT IS THE POINT OF THE SECTION, not decoration. A quality control
/// that can only report what it *asked* for is how the web ladder shipped broken
/// for weeks: every rung below 1080p set a bitrate ceiling, no rung changed the
/// size, and every test passed because they all compared a request against a
/// request. These numbers come from `outbound-rtp` on the live connection, which
/// is the encoder saying what it produced. `qualityLimitationReason` is the
/// second half of the answer, and the one nobody can guess from a screenshot: a
/// small picture because of the link, because of this phone, or because of the
/// setting right above it are three different problems.
private struct VideoQualitySection: View {
    var body: some View {
        @Bindable var settings = VideoQualitySettings.shared
        let report = VideoSendReport.shared

        return Section {
            Picker("Camera and screen quality", selection: $settings.quality) {
                ForEach(VideoQuality.allCases, id: \.self) { quality in
                    Text(quality.label).tag(quality)
                }
            }
            if let screen = report.screen {
                LabeledContent("Screen going out") { FormQuiet { Text(verbatim: Self.line(screen)) } }
            }
            if let camera = report.camera {
                LabeledContent("Camera going out") { FormQuiet { Text(verbatim: Self.line(camera)) } }
            }
            if report.screen == nil, report.camera == nil {
                Text("Turn your camera on or share your screen during a call to see what is really going out.")
                    .font(Typography.caption)
                    .foregroundStyle(Palette.paperMuted)
            }
        } header: {
            FormQuiet {
                Text("Video")
            }
        } footer: {
            FormNote("One choice for your camera and your screen share. Auto asks the camera for 720p and lets the connection decide from there. A fixed choice asks for that size and sends your screen at that size too. Your screen is captured at 720p on a phone whatever you pick, so 1080p and 720p send the same picture with more bits behind it. The picture still drops below your choice when the link cannot carry it.")
        }
    }

    /// Deliberately not localised beyond the words: a size, a rate and a rate
    /// are values, and `Text(verbatim:)` is what keeps them out of the
    /// catalogue as a key no translator could do anything with.
    private static func line(_ stats: VideoSendStats) -> String {
        var text = "\(stats.size) at \(stats.frameRate) fps, \(stats.kbps) kbps"
        if stats.limitation != "none" {
            text += " (\(limitationLabel(stats.limitation)))"
        }
        return text
    }

    private static func limitationLabel(_ reason: String) -> String {
        switch reason {
        case "bandwidth": String(localized: "limited by your connection")
        case "cpu": String(localized: "limited by this phone")
        default: String(localized: "limited by the encoder")
        }
    }
}

/// The public handle — `pqp.gg/@rafa` — claimed, copied and shared.
///
/// ITS OWN VIEW, AND ITS OWN SAVE, for the same reason `AvatarRow` is: this does
/// not share the form's save cycle. A handle claim is the one field here that
/// can fail for a reason nothing else can — somebody else already holds it — and
/// a collision must never be swept into a retry of the whole profile. The
/// server's PATCH handler splits it for exactly that reason; this is the client
/// half of the same split.
///
/// WHAT IS DRAWN DEPENDS ON WHETHER ONE IS HELD. With a handle it is a LINK: a
/// piece of text you own, with Copy and Share beside it. Without one it is a
/// FIELD: a thing you are editing, which you can abandon. Collapsing the two
/// would mean a copy button that copies a draft.
private struct HandleRow: View {
    @Environment(SessionStore.self) private var session

    @State private var typed = ""
    @State private var busy = false
    @State private var error: String?
    @State private var copied = false

    private var handle: String? {
        guard let held = session.currentUser?.handle, !held.isEmpty else { return nil }
        return held
    }

    /// Nil while the account has never claimed one, or once the window is over.
    private var renameAvailableAt: Date? {
        guard !HandleRules.canRename(
            changedAt: session.currentUser?.handleChangedDate,
            currentHandle: handle
        ) else { return nil }
        return HandleRules.renameAvailableAt(
            changedAt: session.currentUser?.handleChangedDate,
            currentHandle: handle
        )
    }

    /// The mirror's verdict on what is typed, or nil while it is too short to
    /// judge — nagging somebody who has entered two characters of a name they
    /// have not finished is noise, not help.
    private var localRefusal: String? {
        guard typed.count >= HandleRules.minLength else { return nil }
        return HandleRules.validate(typed).map(HandleRules.message(for:))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let handle {
                // A plain row rather than `LabeledContent`: that container
                // rewrites its value view into the row's own accessibility
                // element, which swallows the identifier and leaves the link
                // unaddressable from a UI test.
                VStack(alignment: .leading, spacing: 3) {
                    Text("Public link")
                        .font(Typography.caption)
                        .foregroundStyle(Palette.paperMuted)
                    Text(HandleRules.displayUrl(handle))
                        .font(Typography.mono)
                        .foregroundStyle(Palette.signal)
                        .textSelection(.enabled)
                        .accessibilityIdentifier("settings.handle.url")
                }

                HStack(spacing: 16) {
                    Button(copied ? "Copied" : "Copy") {
                        UIPasteboard.general.string =
                            HandleRules.shareUrl(handle)?.absoluteString
                        copied = true
                    }
                    .font(Typography.caption)
                    .foregroundStyle(Palette.signal)
                    .accessibilityIdentifier("settings.handle.copy")

                    if let url = HandleRules.shareUrl(handle) {
                        // The point of a handle is that it travels — by
                        // WhatsApp, by screenshot, by being read aloud. On a
                        // phone the share sheet IS how a link leaves the app.
                        ShareLink(item: url) {
                            Text("Share")
                                .font(Typography.caption)
                                .foregroundStyle(Palette.signal)
                        }
                        .accessibilityIdentifier("settings.handle.share")
                    }
                }

                if let available = renameAvailableAt {
                    // The anti-squatting rule, stated as a date rather than as a
                    // refusal: without it, one account can hold every desirable
                    // handle in rotation.
                    Text("You can change it again from \(available, format: .dateTime.day().month(.wide).year()).")
                        .font(Typography.caption)
                        .foregroundStyle(Palette.warning)
                } else {
                    claimField(label: String(localized: "Change it"))
                }
            } else {
                Text("Claim a public link. Anyone can open it, even without an account.")
                    .font(Typography.caption)
                    .foregroundStyle(Palette.paperMuted)
                claimField(label: String(localized: "Claim your link"))
            }

            if let message = error ?? localRefusal {
                Text(message)
                    .font(Typography.caption)
                    .foregroundStyle(Palette.danger)
            }
        }
        .onChange(of: copied) { _, isCopied in
            guard isCopied else { return }
            Task {
                try? await Task.sleep(for: .seconds(2))
                copied = false
            }
        }
    }

    @ViewBuilder
    private func claimField(label: String) -> some View {
        HStack(spacing: 0) {
            Text("pqp.gg/@")
                .font(Typography.mono)
                .foregroundStyle(Palette.paperMuted)
            TextField("seunome", text: $typed)
                .font(Typography.mono)
                .textFieldStyle(.plain)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .accessibilityIdentifier("settings.handle.field")
                .accessibilityLabel(Text(label))
                // Normalised on every keystroke rather than validated on submit:
                // `ç` and a capital letter become the handle they meant instead
                // of an error message, which is the difference between a field
                // people finish and one they leave.
                .onChange(of: typed) { _, value in
                    let normalised = HandleRules.normalize(value)
                    if normalised != value { typed = normalised }
                    error = nil
                }
            Button(busy ? "Saving…" : "Save") { Task { await claim() } }
                .font(Typography.caption)
                .foregroundStyle(Palette.signal)
                .disabled(busy || localRefusal != nil || typed.count < HandleRules.minLength)
                .accessibilityIdentifier("settings.handle.save")
        }
    }

    private func claim() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            _ = try await session.api.claimHandle(typed)
            await session.refreshCurrentUser()
            typed = ""
        } catch {
            // VERBATIM. "That handle is taken" is not a property of the string —
            // only the unique index can say it — so the local mirror cannot
            // produce this sentence and must not paraphrase it.
            if let shown = error.userFacingMessage { self.error = shown }
        }
    }
}

/// Pick, upload and clear the account's profile picture.
///
/// Its own view rather than lines in `AccountSettingsView` because it does not
/// share that screen's save cycle at all: an upload writes the avatar the
/// moment it lands, and "Save changes" below has nothing of its to apply.
/// Folding the two together would put an avatar behind a button that does not
/// govern it.
///
/// The whole control is absent on a deployment with no object storage — the
/// same shape the attach button and the GIF button take — rather than present
/// and answering 503. There is no URL field here, unlike the web client's
/// picker: typing a URL on a phone is not a thing anybody does, and the
/// server keeps accepting one from any other client regardless.
private struct AvatarRow: View {
    @Environment(SessionStore.self) private var session

    @State private var canUpload = false
    @State private var picked: PhotosPickerItem?
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 14) {
                Avatar(
                    name: session.currentUser?.displayName ?? "?",
                    seed: session.currentUser?.id ?? "self",
                    size: 56,
                    url: session.currentUser?.avatarUrl
                )
                if canUpload {
                    VStack(alignment: .leading, spacing: 6) {
                        PhotosPicker(
                            selection: $picked,
                            matching: .images,
                            photoLibrary: .shared()
                        ) {
                            Text(busy ? "Uploading…" : "Choose a photo")
                                .font(Typography.bodyMedium)
                                .foregroundStyle(Palette.signal)
                        }
                        .disabled(busy)
                        .accessibilityIdentifier("settings.avatar.pick")

                        if session.currentUser?.avatarUrl != nil {
                            Button(role: .destructive) {
                                Task { await clear() }
                            } label: {
                                FormDanger("Remove")
                            }
                            .font(Typography.caption)
                            .disabled(busy)
                            .accessibilityIdentifier("settings.avatar.remove")
                        }
                    }
                } else {
                    Text("Photo uploads are off here.")
                        .font(Typography.caption)
                        .foregroundStyle(Palette.paperMuted)
                }
            }
            if let error {
                Text(error)
                    .font(Typography.caption)
                    .foregroundStyle(Palette.danger)
            }
        }
        .task {
            canUpload = ((try? await session.api.avatarConfig())?.enabled) ?? false
        }
        .onChange(of: picked) { _, item in
            guard let item else { return }
            Task { await upload(item) }
        }
    }

    private func upload(_ item: PhotosPickerItem) async {
        busy = true
        error = nil
        defer {
            busy = false
            // Cleared so choosing the same photo again after a failure still
            // fires `onChange`.
            picked = nil
        }
        do {
            guard let data = try await item.loadTransferable(type: Data.self),
                  let image = UIImage(data: data) else {
                error = "That photo could not be read."
                return
            }
            let uploader = AvatarUploader(api: session.api)
            _ = try await uploader.upload(image)
            // From the server rather than from the response, so the account in
            // memory matches every other field it holds.
            await session.refreshCurrentUser()
        } catch {
            if let shown = error.userFacingMessage { self.error = shown }
        }
    }

    private func clear() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            _ = try await session.api.deleteAvatar()
            await session.refreshCurrentUser()
        } catch {
            if let shown = error.userFacingMessage { self.error = shown }
        }
    }
}

/// Owner/admin controls for a server.
struct ServerSettingsView: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.dismiss) private var dismiss
    let server: Server
    /// The account's resolved bits for this server, from the channel list. Nil
    /// until they have loaded; the role covers the owner meanwhile.
    var permissions: PermissionsSnapshot?
    let onChanged: (Server) -> Void
    /// The room's public address went on or off (the header's flag follows).
    var onCommunityChanged: (Bool) -> Void = { _ in }
    let onDeleted: () -> Void

    @State private var community: CommunitySettingsModel?
    @State private var name = ""
    @State private var retention: Int?
    @State private var ssoDomain = ""
    @State private var audit: [AuditEntry] = []
    @State private var error: String?
    @State private var confirmingDelete = false
    @State private var deleteConfirmText = ""
    @State private var exporting = false
    @State private var exportSummary: String?
    @State private var transferCandidates: [ServerMember] = []
    @State private var transferTo = ""
    @State private var shareURL: URL?

    private var isOwner: Bool { server.role == "owner" }
    private var communityRules: CommunityEditRules {
        CommunityEditRules(role: server.role, permissions: permissions)
    }

    // Same verbatim trap as the pickers in `AccountSettingsView`: see the
    // comment there.
    private let retentionOptions: [(Int?, String)] = [
        (nil, String(localized: "Keep forever")),
        (30, String(localized: "30 days")),
        (90, String(localized: "90 days")),
        (365, String(localized: "1 year")),
    ]

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section(quiet: "Name") {
                        TextField("Community name", text: $name)
                        Button("Rename") { Task { await rename() } }
                            .disabled(!isOwner || name.trimmingCharacters(in: .whitespaces).isEmpty)
                    }

                    if let community {
                        CommunitySettingsSections(model: community, rules: communityRules)
                    }

                    if isOwner {
                        Section(quiet: "Message retention") {
                            Picker("Delete messages older than", selection: Binding(
                                get: { retention },
                                set: { value in
                                    retention = value
                                    Task { await setRetention(value) }
                                }
                            )) {
                                ForEach(retentionOptions, id: \.1) { option in
                                    Text(option.1).tag(option.0)
                                }
                            }
                            Text("Pinned messages are never touched.")
                                .font(Typography.caption)
                                .foregroundStyle(Palette.paperMuted)
                        }

                        Section(quiet: "SSO email domain") {
                            TextField("acme.com", text: $ssoDomain)
                                .autocorrectionDisabled()
                                .textInputAutocapitalization(.never)
                            Button("Save domain") { Task { await saveSso() } }
                            Text("Anyone with a verified email at this domain can join without an invite.")
                                .font(Typography.caption)
                                .foregroundStyle(Palette.paperMuted)
                        }
                    }

                    Section(quiet: "Audit log") {
                        if audit.isEmpty {
                            Text("Nothing recorded yet.").foregroundStyle(Palette.paperMuted)
                        }
                        ForEach(audit.prefix(30)) { entry in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: "\(entry.actorName ?? String(localized: "A departed account")) "
                                 + AuditLabels.describe(entry.action))
                                    .font(Typography.callout)
                                Text(entry.createdAt, format: .dateTime.day().month().hour().minute())
                                    .font(Typography.caption)
                                    .foregroundStyle(Palette.paperMuted)
                            }
                        }
                    }

                    if let error {
                        Section { Text(error).foregroundStyle(Palette.danger) }
                    }

                    if isOwner {
                        Section(quiet: "Data") {
                            Button(exporting ? "Exporting…" : "Export community data") {
                                Task { await export() }
                            }
                            .disabled(exporting)
                            if let exportSummary {
                                Text(exportSummary)
                                    .font(Typography.caption)
                                    .foregroundStyle(Palette.paperMuted)
                            }
                        }

                        Section(quiet: "Transfer ownership") {
                            if transferCandidates.isEmpty {
                                Text("Nobody else is in this community.")
                                    .foregroundStyle(Palette.paperMuted)
                            } else {
                                Picker("New owner", selection: $transferTo) {
                                    Text("Choose someone").tag("")
                                    ForEach(transferCandidates) { member in
                                        Text(member.displayName).tag(member.id)
                                    }
                                }
                                Button(role: .destructive) {
                                    Task { await transfer() }
                                } label: {
                                    FormDanger("Transfer")
                                }
                                .disabled(transferTo.isEmpty)
                            }
                        }

                        Section {
                            Button(role: .destructive) { confirmingDelete = true } label: {
                                FormDanger("Delete community")
                            }
                        } footer: {
                            FormNote("Every channel, message, and invite is deleted for everyone.")
                        }
                    }
                }
                .lookFormRows()
            }
            .scrollContentBackground(.hidden)
            .background(Palette.ink)
            .navigationTitle("Community settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Done") { dismiss() }.tint(Palette.paperMuted)
                }
            }
            .sheet(item: Binding(
                get: { shareURL.map { ShareItem(url: $0) } },
                set: { if $0 == nil { shareURL = nil } }
            )) { item in
                ShareSheet(url: item.url)
            }
            .alert(
                communityConfirmTitle,
                isPresented: Binding(
                    get: { community?.confirm != nil },
                    // The buttons clear it themselves. Clearing it here would
                    // run before "Make public" reads which switch was asked.
                    set: { _ in }
                )
            ) {
                Button("Cancel", role: .cancel) { community?.confirm = nil }
                Button(communityConfirmAction) {
                    Task { await community?.confirmed() }
                }
            } message: {
                Text(communityConfirmMessage)
            }
            .alert("Delete \(server.name)?", isPresented: $confirmingDelete) {
                // Typed confirmation, matching the web client: a destructive
                // action this total should cost more than one tap.
                TextField("Type the community name", text: $deleteConfirmText)
                Button("Cancel", role: .cancel) { deleteConfirmText = "" }
                Button("Delete forever", role: .destructive) {
                    guard deleteConfirmText == server.name else { return }
                    Task { await deleteServer() }
                }
            } message: {
                Text("This cannot be undone. Type \"\(server.name)\" to confirm.")
            }
            .task {
                let model = CommunitySettingsModel(serverId: server.id, api: session.api)
                // The parent applies the flag to its own, current copy of the
                // server, so a rename made a moment earlier is not undone.
                model.onSaved = { saved in onCommunityChanged(saved.isCommunity) }
                community = model
                await model.load(rules: communityRules)
            }
            .task {
                name = server.name
                retention = server.messageRetentionDays
                ssoDomain = server.ssoEmailDomain ?? ""
                audit = (try? await session.api.auditLog(serverId: server.id)) ?? []
                transferCandidates = ((try? await session.api.members(serverId: server.id)) ?? [])
                    .filter { $0.id != session.currentUser?.id }
            }
        }
    }

    /// The warning before a door opens. Says plainly who gets in and what they
    /// can read, because the switch is one tap and the consequence is not.
    private var communityConfirmTitle: LocalizedStringKey {
        community?.confirm == .directory
            ? "List in the directory?" : "Make this community public?"
    }

    private var communityConfirmAction: LocalizedStringKey {
        community?.confirm == .directory ? "List it" : "Make public"
    }

    private var communityConfirmMessage: LocalizedStringKey {
        community?.confirm == .directory
            ? "Anyone with a pqp account will be able to find this community and join without an invite. They will see every channel that is not restricted. Reports about it go to the people who run pqp, who can take the listing down."
            : "Anyone with the link pqp.gg/c/… will be able to join with one tap, no invite. They will see every channel that is not restricted. Reports about it go to the people who run pqp."
    }

    private func rename() async {
        do {
            onChanged(try await session.api.renameServer(id: server.id, name: name))
        } catch { self.error = message(error) }
    }

    private func setRetention(_ days: Int?) async {
        do {
            onChanged(try await session.api.setRetention(serverId: server.id, days: days))
        } catch { self.error = message(error) }
    }

    private func saveSso() async {
        let trimmed = ssoDomain.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            onChanged(try await session.api.setSsoDomain(
                serverId: server.id, domain: trimmed.isEmpty ? nil : trimmed
            ))
        } catch { self.error = message(error) }
    }

    private func deleteServer() async {
        do {
            try await session.api.deleteServer(id: server.id)
            onDeleted()
            dismiss()
        } catch { self.error = message(error) }
    }

    /// The export is a JSON download. On a phone there is nowhere useful to
    /// "download" to, so it is written to a temp file and handed to the share
    /// sheet — which is how a file leaves an iOS app.
    private func export() async {
        exporting = true
        exportSummary = nil
        do {
            let data = try await session.api.exportServer(id: server.id)
            let url = FileManager.default.temporaryDirectory
                .appendingPathComponent("\(server.name)-export.json")
            try data.write(to: url)
            exportSummary = "Saved \(ByteCountFormatter.string(fromByteCount: Int64(data.count), countStyle: .file))"
            shareURL = url
        } catch { self.error = message(error) }
        exporting = false
    }

    private func transfer() async {
        do {
            onChanged(try await session.api.transferOwnership(serverId: server.id, to: transferTo))
            dismiss()
        } catch { self.error = message(error) }
    }

    private func message(_ error: any Error) -> String {
        (error as? APIError)?.errorDescription ?? error.localizedDescription
    }
}

/// Audit actions are an enum on the wire; this is the human phrasing.
///
/// Kept in one place because the web client learned the hard way that adding an
/// action without adding its label renders the raw enum string to users.
enum AuditLabels {
    // `String(localized:)` per phrase, not bare literals: a `[String: String]`
    // never reaches the string catalogue, so the whole log rendered in English
    // however complete the translation looked.
    private static let map: [String: String] = [
        "member.kick": String(localized: "kicked a member"),
        "member.ban": String(localized: "banned a member"),
        "member.unban": String(localized: "unbanned a member"),
        "member.role_update": String(localized: "changed a member's role"),
        "member.sso_join": String(localized: "joined via SSO email domain"),
        "channel.create": String(localized: "created a channel"),
        "channel.update": String(localized: "updated a channel"),
        "channel.delete": String(localized: "deleted a channel"),
        "channel.move": String(localized: "reordered a channel"),
        "message.delete": String(localized: "deleted someone's message"),
        "server.update": String(localized: "renamed the community"),
        "server.retention_update": String(localized: "changed message retention"),
        "server.sso_domain_update": String(localized: "changed the SSO email domain"),
        "server.ownership_transfer": String(localized: "transferred ownership"),
        "server.data_export": String(localized: "exported the community's data"),
        "invite.create": String(localized: "created an invite"),
        "invite.delete": String(localized: "revoked an invite"),
        "webhook.create": String(localized: "created a webhook"),
        "webhook.delete": String(localized: "deleted a webhook"),
    ]

    static func describe(_ action: String) -> String {
        map[action] ?? action
    }
}

/// Incoming webhooks for a channel.
struct WebhooksView: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.dismiss) private var dismiss
    let channel: Channel

    @State private var webhooks: [Webhook] = []
    @State private var name = ""
    @State private var loading = true
    @State private var error: String?
    @State private var copied: String?

    var body: some View {
        NavigationStack {
            ZStack {
                Palette.ink.ignoresSafeArea()
                VStack(spacing: 12) {
                    HStack(spacing: 8) {
                        TextField("Build Bot", text: $name)
                            .textFieldStyle(.plain)
                            .foregroundStyle(Palette.paper)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 11)
                            .pqpSurface(cornerRadius: 20)
                        Button("Create") { Task { await create() } }
                            .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
                            .foregroundStyle(Palette.signal)
                    }
                    .padding(.horizontal, Metrics.hPadding)

                    if let error {
                        Text(error).font(Typography.callout).foregroundStyle(Palette.danger)
                    }

                    if loading {
                        ProgressView().tint(Palette.signal)
                    } else if webhooks.isEmpty {
                        Text("No webhooks yet. Anything that can POST JSON can post here.")
                            .font(Typography.callout)
                            .foregroundStyle(Palette.paperMuted)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 32)
                    }

                    ScrollView {
                        LazyVStack(spacing: 8) {
                            ForEach(webhooks) { webhook in
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack {
                                        Text(webhook.name)
                                            .font(Typography.bodyMedium)
                                            .foregroundStyle(Palette.paper)
                                        Spacer()
                                        Button("Delete", role: .destructive) {
                                            Task { await remove(webhook) }
                                        }
                                        .font(Typography.caption)
                                        .foregroundStyle(Palette.danger)
                                    }
                                    HStack {
                                        Text(fullUrl(webhook))
                                            .font(.system(size: 11, design: .monospaced))
                                            .foregroundStyle(Palette.paperMuted)
                                            .lineLimit(1)
                                        Spacer()
                                        Button(copied == webhook.id ? "Copied" : "Copy") {
                                            UIPasteboard.general.string = fullUrl(webhook)
                                            copied = webhook.id
                                        }
                                        .font(Typography.caption)
                                        .foregroundStyle(Palette.signal)
                                    }
                                }
                                .padding(12)
                                .pqpSurface()
                            }
                        }
                        .padding(.horizontal, Metrics.hPadding)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.top, 8)
            }
            .navigationTitle("Webhooks")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Done") { dismiss() }.tint(Palette.paperMuted)
                }
            }
            .task { await load() }
        }
    }

    /// The server returns a path, not a URL — it cannot know its own public
    /// origin — so the base is added here.
    private func fullUrl(_ webhook: Webhook) -> String {
        Backend.current.apiBaseURL.absoluteString + webhook.url
    }

    private func load() async {
        loading = true
        do {
            webhooks = try await session.api.webhooks(channelId: channel.id)
            error = nil
        } catch {
            if let shown = error.userFacingMessage { self.error = shown }
        }
        loading = false
    }

    private func create() async {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        name = ""
        do {
            webhooks.append(try await session.api.createWebhook(channelId: channel.id, name: trimmed))
        } catch {
            if let shown = error.userFacingMessage { self.error = shown }
        }
    }

    private func remove(_ webhook: Webhook) async {
        do {
            try await session.api.deleteWebhook(id: webhook.id)
            webhooks.removeAll { $0.id == webhook.id }
        } catch {
            if let shown = error.userFacingMessage { self.error = shown }
        }
    }
}


/// Not `private`: `AccountDataViews` hands the personal export to the same
/// sheet, and a second copy of a UIKit shim is how two share sheets start
/// behaving differently.
struct ShareItem: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}

/// UIKit's share sheet, which SwiftUI has no direct equivalent for when the
/// thing being shared is a file on disk.
struct ShareSheet: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url], applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
