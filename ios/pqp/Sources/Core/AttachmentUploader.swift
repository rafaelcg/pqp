import Foundation
import UIKit

struct AttachmentConfig: Decodable, Sendable {
    let enabled: Bool
    let maxBytes: Int
    /// The `voice_notes` flag for the server asked about (`?serverId=`), or the
    /// global value for a conversation. Absent on a server that predates voice
    /// notes, which reads as off. Only means anything when `enabled` is true:
    /// a note is an upload.
    let voiceNotes: Bool?
    /// The `voice_note_transcription` flag where this was asked (a server, or
    /// the global value for a conversation). A transcript only exists for a
    /// note, so it needs both flags.
    let voiceTranscription: Bool?

    var offersVoiceNotes: Bool { enabled && voiceNotes == true }
    var offersTranscription: Bool { offersVoiceNotes && voiceTranscription == true }
}

/// The `voice` block of a mint request: the recorder's own measurements.
struct VoiceMintBlock: Encodable, Sendable, Equatable {
    let durationMs: Int
    /// 64 peaks, base64.
    let waveform: String
}

/// A file picked locally and on its way up.
struct PendingAttachment: Identifiable, Sendable {
    let id = UUID()
    let filename: String
    let contentType: String
    let data: Data
    let width: Int?
    let height: Int?
    /// Set for a voice note; rides on the mint so the server can budget the
    /// bytes against the duration.
    var voice: VoiceMintBlock? = nil
    var progress: Double = 0
    /// Set once the mint succeeds; this is what goes on `message-create`.
    var attachmentId: String?
    var failed: Bool = false

    var byteSize: Int { data.count }
}

/// The phone's own copy of a photo whose message is still on its way out, so
/// its row can show it. The `Outbox` deletes it with the message.
enum UnsentMedia {
    private static let folder = FileManager.default.temporaryDirectory
        .appendingPathComponent("unsent-media", isDirectory: true)

    /// What the row draws. Under the id the server gave it, so the picture is
    /// already decoded when the confirmed message takes the row's place. If the
    /// file cannot be written, the row falls back to the attachment's name.
    nonisolated static func keep(_ item: PendingAttachment, as id: String) async -> Attachment {
        let file = folder.appendingPathComponent(id)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? item.data.write(to: file)
        return Attachment(
            id: id, filename: item.filename, contentType: item.contentType, byteSize: item.byteSize,
            width: item.width, height: item.height, url: file.absoluteString
        )
    }

    /// Only files of this folder: a voice note's recording has its own keeper.
    static func drop(_ attachments: [Attachment]) {
        for attachment in attachments {
            guard let url = URL(string: attachment.url), url.isFileURL,
                  url.deletingLastPathComponent().lastPathComponent == folder.lastPathComponent else { continue }
            try? FileManager.default.removeItem(at: url)
        }
    }

    /// Left behind by a run of the app that ended with messages unsent.
    static func dropAll() { try? FileManager.default.removeItem(at: folder) }
}

/// Uploads follow the server's three-step dance, and the order matters:
///
/// 1. `POST /api/channels/:id/attachments` mints a row and a presigned PUT.
/// 2. The bytes go **straight to storage**, never through the API.
/// 3. The id rides on `message-create`, which is where the claim happens.
///
/// The size is signed into the presigned PUT, so sending a different number of
/// bytes than declared fails at the storage layer rather than being silently
/// accepted — which is why `byteSize` is taken from the data itself and never
/// from anything the caller supplies separately.
actor AttachmentUploader {
    private let api: APIClient
    private let backend: Backend
    private let session: URLSession

    init(api: APIClient, backend: Backend = .current) {
        self.api = api
        self.backend = backend
        let config = URLSessionConfiguration.default
        config.waitsForConnectivity = false
        config.timeoutIntervalForResource = 120
        self.session = URLSession(configuration: config)
    }

    struct MintResponse: Decodable, Sendable {
        let attachmentId: String
        let uploadUrl: String
    }

    /// Returns the attachment id to pass to `message-create`.
    func upload(_ pending: PendingAttachment, channelId: String) async throws -> String {
        struct Body: Encodable {
            let filename: String
            let contentType: String
            let byteSize: Int
            let width: Int?
            let height: Int?
            let voice: VoiceMintBlock?
        }

        let mint: MintResponse = try await api.post(
            "/api/channels/\(channelId)/attachments",
            body: Body(
                filename: pending.filename,
                contentType: pending.contentType,
                byteSize: pending.byteSize,
                width: pending.width,
                height: pending.height,
                voice: pending.voice
            )
        )

        guard let url = URL(string: mint.uploadUrl) else {
            throw APIError.transport("Storage returned an unusable upload URL")
        }

        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        // Must match the type that was signed, exactly. A mismatch is rejected
        // by storage with a signature error rather than a helpful message.
        request.setValue(pending.contentType, forHTTPHeaderField: "Content-Type")

        let (_, response) = try await session.upload(for: request, from: pending.data)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            throw APIError.transport("Upload rejected by storage (\(status))")
        }

        return mint.attachmentId
    }
}

extension APIClient {
    /// Memoised for the life of the process: storage is either configured on
    /// the deployment or it is not, and re-asking on every channel open was a
    /// round trip the first message had to queue behind.
    func attachmentConfig() async throws -> AttachmentConfig {
        if let attachmentConfigCache { return attachmentConfigCache }
        let config: AttachmentConfig = try await get("/api/attachments/config")
        attachmentConfigCache = config
        return config
    }

    /// The attachment config as THIS conversation sees it. Not memoised, unlike
    /// `attachmentConfig()`: `voiceNotes` is a runtime flag an operator flips
    /// per server with no deploy, so the answer has to be read each time a
    /// conversation opens. `serverId` is nil for a conversation, which reads the
    /// global value.
    func attachmentConfig(serverId: String?) async throws -> AttachmentConfig {
        let query = serverId.map { [URLQueryItem(name: "serverId", value: $0)] } ?? []
        return try await get("/api/attachments/config", query: query)
    }

    /// A freshly signed URL for an attachment whose presigned link has expired.
    /// The server answers 404 both for "gone" and "not yours to see".
    func attachmentUrl(id: String) async throws -> String {
        struct Response: Decodable { let url: String }
        let response: Response = try await get("/api/attachments/\(id)/url")
        return response.url
    }
}

extension PendingAttachment {
    /// Builds one from a picked image.
    ///
    /// JPEG rather than the original representation: HEIC is what an iPhone
    /// actually stores, and a web client cannot display it. Re-encoding here
    /// means the other end of the conversation can see what was sent.
    static func fromImage(_ image: UIImage, filename: String = "photo.jpg") -> PendingAttachment? {
        guard let data = image.jpegData(compressionQuality: 0.85) else { return nil }
        return PendingAttachment(
            filename: filename,
            contentType: "image/jpeg",
            data: data,
            width: Int(image.size.width * image.scale),
            height: Int(image.size.height * image.scale)
        )
    }
}
