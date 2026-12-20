// SPDX-License-Identifier: GPL-3.0-only
import AppKit
import CoreImage
import ScreenCaptureKit
import UniformTypeIdentifiers

// Serialize conversion off the UI thread and keep only the latest frame.
final class Capture: NSObject, SCStreamOutput, SCStreamDelegate {
    private var stream: SCStream?
    private let queue = DispatchQueue(label: "local.tesladive.frames", qos: .userInitiated)
    private let context = CIContext(options: [.cacheIntermediates: false])
    private let space = CGColorSpaceCreateDeviceRGB()
    private let lock = NSLock()
    private var latest: Data?
    private var pcm = Data()
    private var stopped = false
    @MainActor private(set) var displayTarget: CapturedDisplay?
    let test: Bool
    var onSound: ((Data) -> Void)?
    var onFailure: (() -> Void)?
    private var testClock: Timer?
    private var tick = 0

    init(test: Bool) { self.test = test }
    private func publish(_ image: CGImage) {
        for quality in [0.79, 0.57, 0.34] {
            let bytes = NSMutableData()
            guard
                let dest = CGImageDestinationCreateWithData(bytes, UTType.jpeg.identifier as CFString, 1, nil)
            else { return }
            CGImageDestinationAddImage(
                dest, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
            if CGImageDestinationFinalize(dest), bytes.length <= 500000 {
                lock.lock()
                latest = bytes as Data
                lock.unlock()
                return
            }
        }
        DispatchQueue.main.async { self.onFailure?() }
    }
    func frame() -> Data? {
        lock.lock()
        defer { lock.unlock() }
        return latest
    }
    @MainActor func start(displayID: CGDirectDisplayID? = nil) async -> String {
        if test {
            // Only used by explicit tests on an isolated port.
            fixture()
            scheduleFixture()
            return "ready"
        }
        guard CGPreflightScreenCaptureAccess() else { return "permission" }
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(
                false, onScreenWindowsOnly: true)
            guard !stopped, let display = content.displays.first(where: { $0.displayID == (displayID ?? CGMainDisplayID()) })
            else { return "unavailable" }
            displayTarget = CapturedDisplay(display.displayID)
            let own = content.applications.filter { $0.processID == getpid() }
            let filter = SCContentFilter(display: display, excludingApplications: own, exceptingWindows: [])
            let cfg = SCStreamConfiguration()
            let scale = min(1.0, 1600.0 / Double(max(display.width, display.height)))
            cfg.width = max(2, Int(Double(display.width) * scale) / 2 * 2)
            cfg.height = max(2, Int(Double(display.height) * scale) / 2 * 2)
            cfg.minimumFrameInterval = CMTime(value: 1, timescale: 15)
            cfg.queueDepth = 3
            cfg.showsCursor = true
            cfg.pixelFormat = kCVPixelFormatType_32BGRA
            cfg.capturesAudio = true
            cfg.excludesCurrentProcessAudio = true
            cfg.sampleRate = 24000
            cfg.channelCount = 1
            let running = SCStream(filter: filter, configuration: cfg, delegate: self)
            try running.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
            try running.addStreamOutput(self, type: .audio, sampleHandlerQueue: queue)
            stream = running
            try await running.startCapture()
            if stopped {
                try? await running.stopCapture()
                return "unavailable"
            }
            for _ in 0..<80 {
                if stopped { return "unavailable" }
                if frame() != nil { return "ready" }
                try await Task.sleep(nanoseconds: 50_000_000)
            }
        } catch {
            // The UI reports failure without logging screen content.
        }
        stop()
        return "unavailable"
    }
    func stop() {
        stopped = true
        testClock?.invalidate()
        testClock = nil
        onFailure = nil
        onSound = nil
        stream?.stopCapture(completionHandler: nil)
        stream = nil
        lock.lock()
        latest = nil
        lock.unlock()
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        DispatchQueue.main.async { self.onFailure?() }
    }
    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType)
    {
        guard sample.isValid else { return }
        if type == .audio {
            guard let desc = sample.formatDescription?.audioStreamBasicDescription,
                desc.mSampleRate == 24000, desc.mChannelsPerFrame == 1,
                desc.mFormatID == kAudioFormatLinearPCM, desc.mBitsPerChannel == 32,
                desc.mFormatFlags & kAudioFormatFlagIsFloat != 0,
                let block = sample.dataBuffer
            else { return }
            var samples = [Float](repeating: 0, count: sample.numSamples)
            let status = samples.withUnsafeMutableBytes { raw in
                CMBlockBufferCopyDataBytes(
                    block, atOffset: 0, dataLength: raw.count, destination: raw.baseAddress!)
            }
            if status == noErr { append(samples) }
            return
        }
        guard type == .screen, let pixel = sample.imageBuffer,
            let list = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]],
            let info = list.first,
            let raw = info[SCStreamFrameInfo.status] as? Int,
            SCFrameStatus(rawValue: raw) == .complete
        else { return }
        let image = CIImage(cvPixelBuffer: pixel)
        if let cg = context.createCGImage(image, from: image.extent, format: .RGBA8, colorSpace: space) {
            publish(cg)
        }
    }
    private func append(_ samples: [Float]) {
        let out = samples.map { Int16(max(-1, min(1, $0)) * 32767) }
        out.withUnsafeBytes { pcm.append(contentsOf: $0) }
        while pcm.count >= 1920 {
            let block = Data(pcm.prefix(1920))
            pcm.removeFirst(1920)
            DispatchQueue.main.async { self.onSound?(block) }
        }
    }
    @MainActor private func scheduleFixture() {
        testClock = Timer.scheduledTimer(
            timeInterval: 0.04, target: self, selector: #selector(fixture), userInfo: nil, repeats: true)
    }
    @objc private func fixture() {
        tick += 1
        let c = CGContext(
            data: nil, width: 640, height: 360, bitsPerComponent: 8, bytesPerRow: 0,
            space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        c.setFillColor(red: 0.05, green: 0.12, blue: 0.25, alpha: 1)
        c.fill(CGRect(x: 0, y: 0, width: 640, height: 360))
        c.setFillColor(red: 1, green: 0.4, blue: 0.2, alpha: 1)
        c.fill(CGRect(x: (tick * 10) % 560, y: 90, width: 80, height: 180))
        // Matching synthetic field in top-left image coordinates (160, 24).
        c.setFillColor(red: 0.94, green: 0.96, blue: 1, alpha: 1)
        c.fill(CGRect(x: 160, y: 288, width: 320, height: 48))
        publish(c.makeImage()!)
        append((0..<960).map { Float(sin(Double($0) * Double.pi / 24) * 0.15) })
    }
}
