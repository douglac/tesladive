import AVFoundation
// SPDX-License-Identifier: GPL-3.0-only
import AppKit
import CoreAudio

// Always route audio to the two-channel virtual device.
enum AudioRoute {
    static let system = AudioObjectID(kAudioObjectSystemObject)
    static func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(
            mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain)
    }
    static func devices() -> [AudioDeviceID] {
        var prop = address(kAudioHardwarePropertyDevices)
        var length: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(system, &prop, 0, nil, &length) == noErr else { return [] }
        var list = [AudioDeviceID](repeating: 0, count: Int(length) / 4)
        guard AudioObjectGetPropertyData(system, &prop, 0, nil, &length, &list) == noErr else { return [] }
        return list
    }
    static func name(_ id: AudioDeviceID, uid: Bool = false) -> String {
        var prop = address(uid ? kAudioDevicePropertyDeviceUID : kAudioObjectPropertyName)
        var value: Unmanaged<CFString>?
        var size = UInt32(MemoryLayout.size(ofValue: value))
        guard AudioObjectGetPropertyData(id, &prop, 0, nil, &size, &value) == noErr,
            let value
        else { return "" }
        return value.takeRetainedValue() as String
    }
    static func current(_ selector: AudioObjectPropertySelector) -> AudioDeviceID {
        var prop = address(selector)
        var id: AudioDeviceID = 0
        var size: UInt32 = 4
        guard AudioObjectGetPropertyData(system, &prop, 0, nil, &size, &id) == noErr else { return 0 }
        return id
    }
    static var input: AudioDeviceID { current(kAudioHardwarePropertyDefaultInputDevice) }
    static var device: AudioDeviceID? {
        devices().first { name($0, uid: true) == "BlackHole2ch_UID" || name($0) == "BlackHole 2ch" }
    }
    static func state(waiting: Bool) -> VoiceState {
        let target = device
        let path = "/Library/Audio/Plug-Ins/HAL/BlackHole2ch.driver"
        return VoiceState.resolve(
            loaded: target != nil, installed: FileManager.default.fileExists(atPath: path),
            waiting: waiting, input: input == target,
            output: current(kAudioHardwarePropertyDefaultOutputDevice) == target)
    }
    static var ready: Bool {
        guard let d = device else { return false }
        return input == d && current(kAudioHardwarePropertyDefaultOutputDevice) != d
    }
    static func select(_ id: AudioDeviceID) -> Bool {
        var value = id
        var prop = address(kAudioHardwarePropertyDefaultInputDevice)
        return AudioObjectSetPropertyData(system, &prop, 0, nil, 4, &value) == noErr
    }
    static func prepare() -> Bool {
        guard let target = device, current(kAudioHardwarePropertyDefaultOutputDevice) != target else {
            return false
        }
        if input == target { return true }
        let previous = name(input, uid: true)
        guard !previous.isEmpty, select(target) else { return false }
        UserDefaults.standard.set(previous, forKey: "previousInput")
        return true
    }
    static func restore() -> Bool {
        guard let uid = UserDefaults.standard.string(forKey: "previousInput"),
            let id = devices().first(where: { name($0, uid: true) == uid }),
            input == device, select(id)
        else { return false }
        UserDefaults.standard.removeObject(forKey: "previousInput")
        return true
    }
}

final class Voice {
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private let format = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!
    private var buffered = 0
    private var device: AudioDeviceID = 0
    private var attached = false
    private func checkDevice() -> Bool {
        var id: AudioDeviceID = 0
        var length: UInt32 = 4
        guard let unit = engine.outputNode.audioUnit else { return false }
        return AudioUnitGetProperty(
            unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global,
            0, &id, &length) == noErr && id == device && AudioRoute.input == device
    }
    func start() -> Bool {
        guard AudioRoute.ready, let id = AudioRoute.device, let unit = engine.outputNode.audioUnit else {
            return false
        }
        device = id
        var destination = id
        guard
            AudioUnitSetProperty(
                unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global,
                0, &destination, 4) == noErr, checkDevice()
        else { return false }
        engine.attach(player)
        attached = true
        engine.connect(player, to: engine.mainMixerNode, format: format)
        do { try engine.start() } catch { return false }
        guard checkDevice() else {
            stop()
            return false
        }
        player.play()
        return true
    }
    func enqueue(_ data: Data) -> Bool {
        guard engine.isRunning, checkDevice(), data.count > 0, data.count <= 2048, data.count % 2 == 0 else {
            return false
        }
        if buffered >= 7 { return true }
        let frames = AVAudioFrameCount(data.count / 2)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames),
            let samples = buffer.floatChannelData?[0]
        else { return false }
        buffer.frameLength = frames
        data.withUnsafeBytes { bytes in
            for i in 0..<Int(frames) {
                samples[i] = Float(bytes.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)) / 32768
            }
        }
        buffered += 1
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async { self?.buffered -= 1 }
        }
        return true
    }
    func stop() {
        if attached {
            player.stop()
            engine.stop()
        }
    }
}
