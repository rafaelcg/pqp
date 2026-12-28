import ImageIO
import SwiftUI
import UIKit

/// Pictures decoded at the size they are drawn, and kept for scrolling back.
///
/// `AsyncImage` decodes the whole file: a 4032x3024 photo drawn at 260 pt holds
/// about 46 MB. This asks ImageIO for a copy whose longer edge is the number of
/// pixels on screen, so the full bitmap never exists. Opening or saving the
/// picture does not come through here and stays at full size.
///
/// The key names the object, not the address: a presigned URL changes its query
/// every time it is signed and still points at the same picture.
@MainActor
final class CachedImageStore {
    static let shared = CachedImageStore()

    /// Decoded bytes kept for rows that are no longer on screen.
    nonisolated static let memoryBudgetBytes = 48 * 1024 * 1024

    private let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.totalCostLimit = CachedImageStore.memoryBudgetBytes
        return cache
    }()

    /// One download shared by every view asking for the same address.
    private struct Flight {
        let id: UUID
        let task: Task<UIImage?, Never>
        var waiters: Int
    }

    private var flights: [String: Flight] = [:]
    private let fetch: @Sendable (URL) async throws -> Data

    init(fetch: @escaping @Sendable (URL) async throws -> Data = CachedImageStore.download) {
        self.fetch = fetch
        // The one instance that matters lives as long as the app; `[weak self]`
        // leaves a test's store free to go.
        NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.removeAll() }
        }
    }

    nonisolated static func download(_ url: URL) async throws -> Data {
        let (data, response) = try await URLSession.shared.data(from: url)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            throw URLError(.badServerResponse)
        }
        return data
    }

    func cached(_ key: String, maxPixel: Int, fill: Bool = false) -> UIImage? {
        cache.object(forKey: Self.name(key, maxPixel, fill) as NSString)
    }

    private nonisolated static func name(_ key: String, _ maxPixel: Int, _ fill: Bool) -> String {
        "\(key)|\(maxPixel)\(fill ? "|fill" : "")"
    }

    func removeAll() {
        cache.removeAllObjects()
    }

    /// Nil when there is no picture to be had. Cancelling the last view waiting
    /// on a download cancels the download.
    func image(key: String, url: URL, maxPixel: Int, fill: Bool = false) async -> UIImage? {
        if let hit = cached(key, maxPixel: maxPixel, fill: fill) { return hit }
        if Task.isCancelled { return nil }
        // By address, so a freshly signed URL does not wait on the expired one.
        let flightKey = Self.name(url.absoluteString, maxPixel, fill)
        if flights[flightKey] == nil {
            let fetch = fetch
            flights[flightKey] = Flight(
                id: UUID(),
                task: Task { await Self.load(url, maxPixel: maxPixel, fill: fill, fetch: fetch) },
                waiters: 0
            )
        }
        flights[flightKey]?.waiters += 1
        let flight = flights[flightKey]!
        let id = flight.id
        let image = await withTaskCancellationHandler {
            await flight.task.value
        } onCancel: {
            Task { @MainActor [weak self] in self?.abandon(flightKey, id: id) }
        }
        if flights[flightKey]?.id == flight.id { flights[flightKey] = nil }
        if let image, let cg = image.cgImage {
            let name = Self.name(key, maxPixel, fill) as NSString
            cache.setObject(image, forKey: name, cost: cg.bytesPerRow * cg.height)
        }
        return image
    }

    private func abandon(_ flightKey: String, id: UUID) {
        guard var flight = flights[flightKey], flight.id == id else { return }
        flight.waiters -= 1
        if flight.waiters <= 0 {
            flight.task.cancel()
            flights[flightKey] = nil
        } else {
            flights[flightKey] = flight
        }
    }

    /// Downloads and decodes off the main actor (a nonisolated async function
    /// does not inherit it).
    private nonisolated static func load(
        _ url: URL, maxPixel: Int, fill: Bool, fetch: @Sendable (URL) async throws -> Data
    ) async -> UIImage? {
        guard let data = try? await fetch(url), !Task.isCancelled else { return nil }
        return decode(data, maxPixel: maxPixel, fill: fill)
    }

    /// The first frame, turned the way its EXIF orientation says, no longer
    /// than `maxPixel` on its longer edge and never enlarged. The colour space
    /// and the transparency are the file's own. With `fill`, for a picture that
    /// is cropped to cover its box, it is the shorter edge that gets `maxPixel`.
    nonisolated static func decode(_ data: Data, maxPixel: Int, fill: Bool = false) -> UIImage? {
        let sourceOptions = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, sourceOptions) else { return nil }
        var longEdge = maxPixel
        if fill, let size = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
           let width = size[kCGImagePropertyPixelWidth] as? Int,
           let height = size[kCGImagePropertyPixelHeight] as? Int, min(width, height) > 0 {
            // Capped, so that a banner-shaped file cannot ask for a full decode.
            let ratio = min(Double(max(width, height)) / Double(min(width, height)), 4)
            longEdge = Int((Double(maxPixel) * ratio).rounded(.up))
        }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: longEdge,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
    }
}

/// `AsyncImage` for a picture drawn in a box no larger than `maxEdge` points,
/// fitted inside it or, with `fill`, covering it.
struct CachedImage<Content: View>: View {
    /// What the picture is: an id, or an address that does not change.
    let key: String
    let url: URL
    let maxEdge: CGFloat
    var fill = false
    @ViewBuilder let content: (AsyncImagePhase) -> Content

    @Environment(\.displayScale) private var displayScale
    /// With the key it was loaded for: SwiftUI may hand this view another
    /// picture's key, and the old one must not stand in for it.
    @State private var loaded: (key: String, image: UIImage)?
    @State private var failedURL: URL?

    private var maxPixel: Int { Int((maxEdge * displayScale).rounded(.up)) }

    private var phase: AsyncImagePhase {
        // The cache first, so a row scrolled back to draws with no placeholder.
        let held = loaded?.key == key ? loaded?.image : nil
        if let image = CachedImageStore.shared.cached(key, maxPixel: maxPixel, fill: fill) ?? held {
            return .success(Image(uiImage: image))
        }
        return failedURL == url ? .failure(URLError(.cannotDecodeContentData)) : .empty
    }

    var body: some View {
        content(phase)
            .task(id: url) {
                failedURL = nil
                let image = await CachedImageStore.shared.image(
                    key: key, url: url, maxPixel: maxPixel, fill: fill
                )
                guard !Task.isCancelled else { return }
                if let image {
                    loaded = (key, image)
                } else {
                    failedURL = url
                }
            }
            // A row off screen keeps its state; the bounded cache is what
            // should be holding the bitmap.
            .onDisappear { loaded = nil }
    }
}
