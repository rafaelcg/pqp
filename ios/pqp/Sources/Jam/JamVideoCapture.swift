import AVFoundation
import CoreMedia
import Foundation
import SwiftUI
import UIKit

/**
 THE CAMERA OF THE STUDIO: a capture session that only ever looks at the camera.

 NOT TOUCHING THE AUDIO. The take is recorded by one `AVAudioEngine` on the app's
 shared audio session, and its timing is measured on that route. This session has
 NO audio input (the file has no sound track, `JamVideoWriter`), and it is told
 not to use or configure the application's audio session
 (`automaticallyConfiguresApplicationAudioSession`, `usesApplicationAudioSession`),
 so starting it changes no category, no mode, no route and no latency. It is
 started when the person CHOOSES video, long before the count-in, so whatever a
 camera does to the device while it warms up happens while nothing is recorded.

 THE PICTURE. Front camera by default, flipped only before a take. 1280x720
 delivered, rotated to upright portrait at the connection (720x1280 in the
 file), not mirrored in the file (the self-view is mirrored, the way a mirror is,
 and the file is what everyone else sees, like the web's). The orientation is
 FIXED at upright portrait: the studio does not rotate the picture with the
 phone, so a phone held sideways records a sideways picture. That is the lowest
 risk choice (no per-camera rotation table that only a device could check), and
 the setup says to hold the phone upright.

 A FAKE CAMERA for the simulator, which has none: with the launch argument
 `-pqp.fakeJamCamera` (DEBUG builds only) frames are drawn, stamped with the host
 clock like the real ones, and flow through the same writer, upload and review.
 It proves the plumbing and nothing about a lens.
 */
final class JamVideoCapture: NSObject, @unchecked Sendable, AVCaptureVideoDataOutputSampleBufferDelegate {
    enum Facing: Sendable { case front, back }

    let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "gg.pqp.jam.camera", qos: .userInitiated)
    private let lock = NSLock()
    private var writer: JamVideoWriter?
    private var configured = false
    private var output: AVCaptureVideoDataOutput?
    private var timer: DispatchSourceTimer?
    private(set) var facing: Facing = .front
    private var frameIndex = 0

    /// A fake camera is drawing the frames (DEBUG builds with the launch argument).
    static var isFake: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("-pqp.fakeJamCamera")
        #else
        false
        #endif
    }

    var isFake: Bool { Self.isFake }

    static func hasCamera(_ facing: Facing) -> Bool {
        isFake || device(for: facing) != nil
    }

    private static func device(for facing: Facing) -> AVCaptureDevice? {
        AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: facing == .front ? .front : .back)
    }

    static var permission: JamCameraPermission {
        if isFake { return .granted }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return .granted
        case .denied, .restricted: return .denied
        default: return .undetermined
        }
    }

    static func requestAccess() async -> JamCameraPermission {
        if isFake { return .granted }
        _ = await AVCaptureDevice.requestAccess(for: .video)
        return permission
    }

    // MARK: Running

    /// Open the camera and start the session. False when there is no camera or
    /// it could not be opened (another app holds it).
    func start(facing wanted: Facing) async -> Bool {
        await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            queue.async { [self] in
                facing = wanted
                if Self.isFake {
                    startFakeFrames()
                    continuation.resume(returning: true)
                    return
                }
                continuation.resume(returning: configureAndRun(facing: wanted))
            }
        }
    }

    func stop() {
        queue.async { [self] in
            stopFakeFrames()
            if session.isRunning { session.stopRunning() }
        }
    }

    /// Switch cameras. Only before a take: a swap mid-take would drop frames
    /// under a running writer.
    func flip() async -> Bool {
        let next: Facing = facing == .front ? .back : .front
        guard Self.hasCamera(next) else { return false }
        return await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            queue.async { [self] in
                lock.lock()
                let recording = writer != nil
                lock.unlock()
                guard !recording else {
                    continuation.resume(returning: false)
                    return
                }
                facing = next
                if Self.isFake {
                    continuation.resume(returning: true)
                    return
                }
                continuation.resume(returning: configureAndRun(facing: next))
            }
        }
    }

    private func configureAndRun(facing wanted: Facing) -> Bool {
        guard let device = Self.device(for: wanted), let input = try? AVCaptureDeviceInput(device: device) else { return false }
        // Not the app's audio session: see the header.
        session.automaticallyConfiguresApplicationAudioSession = false
        session.usesApplicationAudioSession = false
        session.beginConfiguration()
        for existing in session.inputs { session.removeInput(existing) }
        if session.canSetSessionPreset(.hd1280x720) { session.sessionPreset = .hd1280x720 }
        guard session.canAddInput(input) else {
            session.commitConfiguration()
            return false
        }
        session.addInput(input)
        if output == nil {
            let out = AVCaptureVideoDataOutput()
            out.alwaysDiscardsLateVideoFrames = true
            out.setSampleBufferDelegate(self, queue: queue)
            if session.canAddOutput(out) {
                session.addOutput(out)
                output = out
            }
        }
        guard let output else {
            session.commitConfiguration()
            return false
        }
        if let connection = output.connection(with: .video) {
            if connection.isVideoRotationAngleSupported(90) { connection.videoRotationAngle = 90 }
            // The file is not mirrored (the self-view is).
            connection.automaticallyAdjustsVideoMirroring = false
            if connection.isVideoMirroringSupported { connection.isVideoMirrored = false }
        }
        // 30 fps where the format allows it.
        if (try? device.lockForConfiguration()) != nil {
            let duration = CMTime(value: 1, timescale: CMTimeScale(JamVideoSpec.framesPerSecond))
            device.activeVideoMinFrameDuration = duration
            device.activeVideoMaxFrameDuration = duration
            device.unlockForConfiguration()
        }
        session.commitConfiguration()
        if !session.isRunning { session.startRunning() }
        return session.isRunning
    }

    // MARK: Recording

    /// Begin keeping frames for a take: a writer waits for the audio's zero.
    func arm(url: URL) {
        let writer = JamVideoWriter(url: url)
        lock.lock()
        self.writer = writer
        lock.unlock()
    }

    /// The host time (seconds) of the take's first captured sample.
    func setAudioZero(_ seconds: Double) {
        lock.lock()
        let writer = self.writer
        lock.unlock()
        writer?.setAudioZero(seconds)
    }

    /// Close the take's video. Nil when it never started.
    func finish() async -> JamVideoWriter.Result? {
        let writer = takeWriter()
        return await writer?.finish()
    }

    private func takeWriter() -> JamVideoWriter? {
        lock.lock()
        defer { lock.unlock() }
        let writer = self.writer
        self.writer = nil
        return writer
    }

    func cancelRecording() {
        lock.lock()
        let writer = self.writer
        self.writer = nil
        lock.unlock()
        writer?.cancel()
    }

    // MARK: Frames

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        lock.lock()
        let writer = self.writer
        lock.unlock()
        writer?.offer(sampleBuffer)
    }

    // MARK: The fake camera (DEBUG, simulator)

    private func startFakeFrames() {
        guard timer == nil else { return }
        let source = DispatchSource.makeTimerSource(queue: queue)
        source.schedule(deadline: .now(), repeating: .milliseconds(33), leeway: .milliseconds(2))
        source.setEventHandler { [weak self] in self?.emitFakeFrame() }
        timer = source
        source.resume()
    }

    private func stopFakeFrames() {
        timer?.cancel()
        timer = nil
    }

    private func emitFakeFrame() {
        lock.lock()
        let writer = self.writer
        lock.unlock()
        guard let writer else { return }
        frameIndex += 1
        guard let sample = Self.fakeFrame(index: frameIndex) else { return }
        writer.offer(sample)
    }

    /// A 360x640 frame: a hue that drifts and a bar that sweeps, stamped with
    /// the host clock the way a camera's are.
    static func fakeFrame(index: Int, width: Int = 360, height: Int = 640, hostSeconds: Double? = nil) -> CMSampleBuffer? {
        var pixels: CVPixelBuffer?
        let attributes: [String: Any] = [kCVPixelBufferCGImageCompatibilityKey as String: true, kCVPixelBufferCGBitmapContextCompatibilityKey as String: true]
        guard CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, attributes as CFDictionary, &pixels) == kCVReturnSuccess,
              let pixels else { return nil }
        CVPixelBufferLockBaseAddress(pixels, [])
        defer { CVPixelBufferUnlockBaseAddress(pixels, []) }
        if let base = CVPixelBufferGetBaseAddress(pixels),
           let context = CGContext(
            data: base, width: width, height: height, bitsPerComponent: 8,
            bytesPerRow: CVPixelBufferGetBytesPerRow(pixels), space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
           ) {
            let hue = Double(index % 300) / 300
            context.setFillColor(UIColor(hue: hue, saturation: 0.55, brightness: 0.5, alpha: 1).cgColor)
            context.fill(CGRect(x: 0, y: 0, width: width, height: height))
            context.setFillColor(UIColor.white.cgColor)
            context.fill(CGRect(x: (index * 6) % width, y: 0, width: 10, height: height))
        }
        var format: CMVideoFormatDescription?
        CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: pixels, formatDescriptionOut: &format)
        guard let format else { return nil }
        let host = hostSeconds ?? CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock()))
        var timing = CMSampleTimingInfo(
            duration: CMTime(value: 1, timescale: 30),
            presentationTimeStamp: CMTime(seconds: host, preferredTimescale: 1_000_000_000),
            decodeTimeStamp: .invalid
        )
        var sample: CMSampleBuffer?
        CMSampleBufferCreateReadyWithImageBuffer(
            allocator: nil, imageBuffer: pixels, formatDescription: format, sampleTiming: &timing, sampleBufferOut: &sample
        )
        return sample
    }
}

// MARK: - Asking the system

/// What the studio asks the system about the camera, in one place so a test can
/// answer for a device that has none (the simulator) or one that said no.
struct JamCameraAccess: Sendable {
    var current: @Sendable () -> JamCameraPermission
    var request: @Sendable () async -> JamCameraPermission
    var hasCamera: @Sendable (JamVideoCapture.Facing) -> Bool

    static let system = JamCameraAccess(
        current: { JamVideoCapture.permission },
        request: { await JamVideoCapture.requestAccess() },
        hasCamera: { JamVideoCapture.hasCamera($0) }
    )
}

// MARK: - The self-view

/// The camera, mirrored like a mirror. In the fake camera's world (no lens) it
/// draws a plain panel that says so.
struct JamCameraPreview: UIViewRepresentable {
    let capture: JamVideoCapture

    final class LayerView: UIView {
        override static var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
        let note = UILabel()

        override init(frame: CGRect) {
            super.init(frame: frame)
            note.textAlignment = .center
            note.numberOfLines = 0
            note.font = .systemFont(ofSize: 11, weight: .semibold)
            note.textColor = UIColor(white: 1, alpha: 0.7)
            note.isHidden = true
            addSubview(note)
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

        override func layoutSubviews() {
            super.layoutSubviews()
            note.frame = bounds.insetBy(dx: 6, dy: 6)
        }
    }

    func makeUIView(context: Context) -> LayerView {
        let view = LayerView()
        view.backgroundColor = UIColor(white: 0.08, alpha: 1)
        view.previewLayer.videoGravity = .resizeAspectFill
        if capture.isFake {
            view.note.text = "Fake camera"
            view.note.isHidden = false
        } else {
            view.previewLayer.session = capture.session
        }
        return view
    }

    func updateUIView(_ view: LayerView, context: Context) {}
}
