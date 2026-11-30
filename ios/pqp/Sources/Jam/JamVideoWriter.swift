import AVFoundation
import CoreMedia
import Foundation

/**
 THE VIDEO FILE OF A TAKE: frames in, an MP4 whose time zero is the audio's.

 Camera frames arrive stamped on the HOST clock (the capture session's
 synchronisation clock, the very clock `mach_absolute_time` and the audio tap's
 `AVAudioTime.hostTime` read), and the take's first captured sample carries a
 host time too (`JamCaptureSink.Capture.startHostSeconds`). So aligning the two
 is not a measurement: the writer's session starts AT the audio's first sample
 (`startSession(atSourceTime:)`), the frame that was on the sensor at that instant
 is the file's first (`JamVideoClock.firstFrame`), and the file's time zero and
 the audio file's sample 0 are the same moment to within one frame. A wall clock
 is never read.

 THE ORDER OF THINGS. The audio's first buffer arrives a few tens of milliseconds
 after the engine starts, so the frames that matter are already here by then. The
 last few frames are kept in a short ring until `setAudioZero` says where zero is;
 then the writer starts, and from there on every frame is appended as it comes.
 Frames before zero are dropped (the count-in and the engine's start are in the
 audio file too, but its head is hidden by the take's trim, and so is the picture's).

 WHAT THE FILE IS. H.264 in a regular MP4 with `moov` first
 (`shouldOptimizeForNetworkUse`), no audio track, the camera's dimensions
 (`JamVideoSpec`): what the worker leaves alone (plan "none") and every phone and
 browser plays.

 All of it runs on one serial queue, so the camera's delegate and the audio tap
 can call in from their own threads.
 */
final class JamVideoWriter: @unchecked Sendable {
    struct Result: Equatable, Sendable {
        var url: URL
        var bytes: Int
        var frames: Int
        var droppedFrames: Int
        /// Seconds the first frame was from the audio's first sample (negative:
        /// captured before it). The sync error at the start, in seconds.
        var firstFrameErrorSeconds: Double
        var durationSeconds: Double
        var width: Int
        var height: Int
    }

    /// Frames kept before zero is known. Few: each one pins a buffer of the
    /// camera's small pool, and a pool starved for long drops frames.
    static let ringSize = 4

    private let url: URL
    /// A camera is real time and drops a frame the encoder is not ready for. A
    /// test feeds frames faster than a camera and asks to wait instead.
    private let realTime: Bool
    private let queue = DispatchQueue(label: "gg.pqp.jam.videowriter", qos: .userInitiated)
    /// Frames handed in and not yet handled. The handoff is bounded: past
    /// `maxQueued` a new frame is dropped at the door instead of retaining one
    /// more 720x1280 buffer behind a slow encoder.
    private let gate = NSLock()
    private var queued = 0
    private var shed = 0
    static let maxQueued = 6

    // Touched only on `queue`.
    private var writer: AVAssetWriter?
    private var input: AVAssetWriterInput?
    private var ring: [CMSampleBuffer] = []
    private var zero: Double?
    private var started = false
    private var closed = false
    private var frames = 0
    private var dropped = 0
    private var lastPTS = -Double.infinity
    private var lastDuration = 1.0 / Double(JamVideoSpec.framesPerSecond)
    private var firstError = 0.0
    private var width = 0
    private var height = 0

    init(url: URL, realTime: Bool = true) {
        self.url = url
        self.realTime = realTime
    }

    /// A frame from the camera, in order. Any thread.
    func offer(_ sample: CMSampleBuffer) {
        gate.lock()
        guard !realTime || queued < Self.maxQueued else {
            shed += 1
            gate.unlock()
            return
        }
        queued += 1
        gate.unlock()
        queue.async { [self] in
            gate.lock()
            queued -= 1
            gate.unlock()
            guard !closed else { return }
            if started {
                append(sample)
                return
            }
            ring.append(sample)
            if ring.count > Self.ringSize { ring.removeFirst() }
            tryStart()
        }
    }

    /// The host time (seconds) of the audio take's first captured sample. Any thread.
    func setAudioZero(_ seconds: Double) {
        queue.async { [self] in
            guard !closed, zero == nil else { return }
            zero = seconds
            tryStart()
        }
    }

    /// Close the file. Nil when no frame ever started it (the camera gave
    /// nothing, or the take ended first): nothing is left on disk then.
    func finish() async -> Result? {
        await withCheckedContinuation { (continuation: CheckedContinuation<Result?, Never>) in
            queue.async { [self] in
                guard !closed else {
                    continuation.resume(returning: nil)
                    return
                }
                closed = true
                ring.removeAll()
                guard started, let writer, let input, writer.status == .writing else {
                    writer?.cancelWriting()
                    try? FileManager.default.removeItem(at: url)
                    continuation.resume(returning: nil)
                    return
                }
                input.markAsFinished()
                let end = max(lastPTS, zero ?? lastPTS) + lastDuration
                writer.endSession(atSourceTime: CMTime(seconds: end, preferredTimescale: 1_000_000_000))
                writer.finishWriting { [self] in
                    queue.async { [self] in
                        guard writer.status == .completed else {
                            try? FileManager.default.removeItem(at: url)
                            continuation.resume(returning: nil)
                            return
                        }
                        let bytes = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0
                        gate.lock()
                        let shedAtTheDoor = shed
                        gate.unlock()
                        continuation.resume(returning: Result(
                            url: url, bytes: bytes, frames: frames, droppedFrames: dropped + shedAtTheDoor,
                            firstFrameErrorSeconds: firstError,
                            durationSeconds: max(0, end - (zero ?? end)), width: width, height: height
                        ))
                    }
                }
            }
        }
    }

    /// Drop everything and delete the file.
    func cancel() {
        queue.async { [self] in
            guard !closed else { return }
            closed = true
            ring.removeAll()
            writer?.cancelWriting()
            try? FileManager.default.removeItem(at: url)
        }
    }

    // MARK: On the queue

    private static func seconds(_ sample: CMSampleBuffer) -> Double {
        CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample))
    }

    private func tryStart() {
        guard let zero, !ring.isEmpty else { return }
        guard let choice = JamVideoClock.firstFrame(ptsSeconds: ring.map(Self.seconds), zeroSeconds: zero) else { return }
        guard let first = ring[safe: choice.index], let description = CMSampleBufferGetFormatDescription(first) else { return }
        let dimensions = CMVideoFormatDescriptionGetDimensions(description)
        width = Int(dimensions.width)
        height = Int(dimensions.height)
        do {
            try? FileManager.default.removeItem(at: url)
            let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
            writer.shouldOptimizeForNetworkUse = true
            let settings: [String: Any] = [
                AVVideoCodecKey: AVVideoCodecType.h264,
                AVVideoWidthKey: width,
                AVVideoHeightKey: height,
                AVVideoCompressionPropertiesKey: [
                    AVVideoAverageBitRateKey: JamVideoSpec.bitsPerSecond,
                    AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                    AVVideoExpectedSourceFrameRateKey: JamVideoSpec.framesPerSecond,
                    AVVideoMaxKeyFrameIntervalKey: JamVideoSpec.keyFrameInterval,
                    AVVideoAllowFrameReorderingKey: false,
                ] as [String: Any],
            ]
            let input = AVAssetWriterInput(mediaType: .video, outputSettings: settings, sourceFormatHint: description)
            input.expectsMediaDataInRealTime = realTime
            guard writer.canAdd(input) else { return fail() }
            writer.add(input)
            guard writer.startWriting() else { return fail() }
            writer.startSession(atSourceTime: CMTime(seconds: zero, preferredTimescale: 1_000_000_000))
            self.writer = writer
            self.input = input
        } catch {
            return fail()
        }
        started = true
        firstError = choice.errorSeconds
        let kept = Array(ring[choice.index...])
        ring.removeAll()
        for (i, sample) in kept.enumerated() {
            if i == 0, choice.retimeToZero, let moved = Self.retimed(sample, to: zero) {
                append(moved)
            } else {
                append(sample)
            }
        }
    }

    private func fail() {
        closed = true
        ring.removeAll()
        writer?.cancelWriting()
        try? FileManager.default.removeItem(at: url)
    }

    private func append(_ sample: CMSampleBuffer) {
        guard let writer, let input, writer.status == .writing else { return }
        let pts = Self.seconds(sample)
        if !realTime {
            var waited = 0
            while !input.isReadyForMoreMediaData, waited < 3000 {
                usleep(1000)
                waited += 1
            }
        }
        guard pts > lastPTS, input.isReadyForMoreMediaData else {
            dropped += 1
            return
        }
        if input.append(sample) {
            frames += 1
            lastPTS = pts
            let duration = CMTimeGetSeconds(CMSampleBufferGetDuration(sample))
            if duration.isFinite, duration > 0 { lastDuration = duration }
        } else {
            dropped += 1
        }
    }

    /// The same frame stamped at `seconds`.
    static func retimed(_ sample: CMSampleBuffer, to seconds: Double) -> CMSampleBuffer? {
        var timing = CMSampleTimingInfo(
            duration: CMSampleBufferGetDuration(sample),
            presentationTimeStamp: CMTime(seconds: seconds, preferredTimescale: 1_000_000_000),
            decodeTimeStamp: .invalid
        )
        var out: CMSampleBuffer?
        let status = CMSampleBufferCreateCopyWithNewTiming(
            allocator: kCFAllocatorDefault, sampleBuffer: sample, sampleTimingEntryCount: 1,
            sampleTimingArray: &timing, sampleBufferOut: &out
        )
        return status == noErr ? out : nil
    }
}

private extension Array {
    subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}
