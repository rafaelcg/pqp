import ImageIO
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import pqp

/// Chat pictures are decoded at the size they are drawn (`CachedImageStore`).
/// What must survive that: the turn EXIF asks for, transparency, a wide colour
/// space, one download for many askers, and a cache that a new signature on the
/// same object does not miss.
@MainActor
final class CachedImageTests: XCTestCase {
    private nonisolated static func picture(
        width: Int, height: Int, type: UTType = .png, alpha: CGFloat = 1,
        colorSpace: CFString = CGColorSpace.sRGB, orientation: Int? = nil
    ) -> Data {
        let space = CGColorSpace(name: colorSpace)!
        let context = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )!
        context.setFillColor(CGColor(colorSpace: space, components: [1, 0, 0, alpha])!)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let data = NSMutableData()
        let destination = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil)!
        var properties: [CFString: Any] = [:]
        if let orientation { properties[kCGImagePropertyOrientation] = orientation }
        CGImageDestinationAddImage(destination, context.makeImage()!, properties as CFDictionary)
        CGImageDestinationFinalize(destination)
        return data as Data
    }

    /// Counts downloads, and can hold one until the test lets it go.
    private actor Server {
        private(set) var requests: [URL] = []
        private(set) var cancellations = 0
        var held = false
        var failures = 0
        let data: Data

        init(_ data: Data) { self.data = data }

        func hold(_ value: Bool) { held = value }
        func failNext(_ count: Int) { failures = count }

        func get(_ url: URL) async throws -> Data {
            requests.append(url)
            while held {
                if Task.isCancelled {
                    cancellations += 1
                    throw CancellationError()
                }
                try? await Task.sleep(for: .milliseconds(5))
            }
            if failures > 0 {
                failures -= 1
                throw URLError(.badServerResponse)
            }
            return data
        }
    }

    private func store(_ server: Server) -> CachedImageStore {
        CachedImageStore(fetch: { try await server.get($0) })
    }

    private let url = URL(string: "https://files.example/a.png?sig=one")!
    private let resigned = URL(string: "https://files.example/a.png?sig=two")!

    private func until(_ condition: () async -> Bool) async {
        for _ in 0..<400 {
            if await condition() { return }
            try? await Task.sleep(for: .milliseconds(5))
        }
        XCTFail("timed out")
    }

    func testDecodesToTheDrawnSize() throws {
        let data = Self.picture(width: 4032, height: 3024, type: .jpeg)
        let cg = try XCTUnwrap(CachedImageStore.decode(data, maxPixel: 780)?.cgImage)
        XCTAssertEqual(cg.width, 780)
        XCTAssertEqual(cg.height, 585)
    }

    func testAPictureThatFillsItsBoxKeepsItsShorterEdge() throws {
        let data = Self.picture(width: 800, height: 400)
        let cg = try XCTUnwrap(CachedImageStore.decode(data, maxPixel: 100, fill: true)?.cgImage)
        XCTAssertEqual([cg.width, cg.height], [200, 100])
    }

    func testNeverEnlarges() throws {
        let cg = try XCTUnwrap(CachedImageStore.decode(Self.picture(width: 40, height: 20), maxPixel: 780)?.cgImage)
        XCTAssertEqual(cg.width, 40)
    }

    func testAppliesTheExifOrientation() throws {
        let data = Self.picture(width: 400, height: 200, type: .jpeg, orientation: 6)
        let cg = try XCTUnwrap(CachedImageStore.decode(data, maxPixel: 100)?.cgImage)
        XCTAssertEqual([cg.width, cg.height], [50, 100])
    }

    func testKeepsTransparency() throws {
        let cg = try XCTUnwrap(
            CachedImageStore.decode(Self.picture(width: 400, height: 400, alpha: 0.5), maxPixel: 100)?.cgImage
        )
        XCTAssertFalse([.none, .noneSkipFirst, .noneSkipLast].contains(cg.alphaInfo))
    }

    func testKeepsAWideColourSpace() throws {
        let data = Self.picture(width: 400, height: 400, colorSpace: CGColorSpace.displayP3)
        let cg = try XCTUnwrap(CachedImageStore.decode(data, maxPixel: 100)?.cgImage)
        XCTAssertEqual(cg.colorSpace?.name, CGColorSpace.displayP3)
    }

    func testBytesThatAreNotAPictureAreNothing() {
        XCTAssertNil(CachedImageStore.decode(Data("<html>".utf8), maxPixel: 100))
    }

    func testTwoViewsAskingAtOnceShareOneDownload() async {
        let server = Server(Self.picture(width: 20, height: 20))
        await server.hold(true)
        let store = store(server)
        let first = Task { await store.image(key: "a", url: url, maxPixel: 100) }
        let second = Task { await store.image(key: "a", url: url, maxPixel: 100) }
        await until { await server.requests.count == 1 }
        await server.hold(false)
        let images = [await first.value, await second.value]
        XCTAssertEqual(images.compactMap { $0 }.count, 2)
        let count = await server.requests.count
        XCTAssertEqual(count, 1)
    }

    func testANewSignatureOnTheSameObjectIsNotDownloadedAgain() async {
        let server = Server(Self.picture(width: 20, height: 20))
        let store = store(server)
        _ = await store.image(key: "a", url: url, maxPixel: 100)
        let again = await store.image(key: "a", url: resigned, maxPixel: 100)
        XCTAssertNotNil(again)
        let count = await server.requests.count
        XCTAssertEqual(count, 1)
    }

    func testAFailureIsNotRememberedSoAFreshAddressWorks() async {
        let server = Server(Self.picture(width: 20, height: 20))
        await server.failNext(1)
        let store = store(server)
        let failed = await store.image(key: "a", url: url, maxPixel: 100)
        XCTAssertNil(failed)
        let retried = await store.image(key: "a", url: resigned, maxPixel: 100)
        XCTAssertNotNil(retried)
    }

    func testTheDownloadStopsWhenTheLastViewLeaves() async {
        let server = Server(Self.picture(width: 20, height: 20))
        await server.hold(true)
        let store = store(server)
        let only = Task { await store.image(key: "a", url: url, maxPixel: 100) }
        await until { await server.requests.count == 1 }
        only.cancel()
        await until { await server.cancellations == 1 }
        let image = await only.value
        XCTAssertNil(image)
    }

    func testOneViewLeavingDoesNotStopTheOthers() async {
        let server = Server(Self.picture(width: 20, height: 20))
        await server.hold(true)
        let store = store(server)
        let leaving = Task { await store.image(key: "a", url: url, maxPixel: 100) }
        let staying = Task { await store.image(key: "a", url: url, maxPixel: 100) }
        await until { await server.requests.count == 1 }
        // Both are waiting before one leaves.
        try? await Task.sleep(for: .milliseconds(50))
        leaving.cancel()
        try? await Task.sleep(for: .milliseconds(50))
        await server.hold(false)
        let image = await staying.value
        XCTAssertNotNil(image)
        let cancellations = await server.cancellations
        XCTAssertEqual(cancellations, 0)
    }

    func testAMemoryWarningEmptiesTheCache() async {
        let server = Server(Self.picture(width: 20, height: 20))
        let store = store(server)
        _ = await store.image(key: "a", url: url, maxPixel: 100)
        XCTAssertNotNil(store.cached("a", maxPixel: 100))
        NotificationCenter.default.post(name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
        await until { store.cached("a", maxPixel: 100) == nil }
    }
}
