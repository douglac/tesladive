// SPDX-License-Identifier: GPL-3.0-only
import AppKit

struct DiveScreen {
    let id: CGDirectDisplayID
    let key: String
    let name: String
    let builtIn: Bool
    let area: Double

    @MainActor static func connected() -> [Self] {
        NSScreen.screens.compactMap { screen in
            guard let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? UInt32,
                CGDisplayIsActive(id) != 0, CGDisplayIsInMirrorSet(id) == 0,
                let uuid = CGDisplayCreateUUIDFromDisplayID(id)?.takeRetainedValue()
            else { return nil }
            let bounds = CGDisplayBounds(id)
            return Self(id: id, key: CFUUIDCreateString(nil, uuid) as String,
                        name: screen.localizedName, builtIn: CGDisplayIsBuiltin(id) != 0,
                        area: bounds.width * bounds.height)
        }
    }

    static func preferred(_ screens: [Self], key: String?) -> Self? {
        if let chosen = screens.first(where: { $0.key == key }) { return chosen }
        return screens.min {
            if $0.builtIn != $1.builtIn { return $0.builtIn }
            return $0.area < $1.area
        }
    }
}

// Scope the temporary layout to a short-lived process. WindowServer restores
// the session layout when it exits. EOF also releases it if the parent dies.
@MainActor final class SingleDisplay {
    static let modeKey = "SingleDisplayMode"
    static let screenKey = "SingleDisplaySource"
    static let heightKey = "SingleDisplayHeight"
    private var lease: Pipe?
    private var worker: Process?
    private let test: Bool
    private(set) var source: CGDirectDisplayID?
    private var simulated = false
    init(test: Bool) { self.test = test }

    var intact: Bool {
        guard let source else { return true }
        return worker?.isRunning == true && CGDisplayIsActive(source) != 0
            && CGDisplayIsInMirrorSet(source) != 0
    }
    var automatic: Bool { !test && UserDefaults.standard.integer(forKey: Self.modeKey) == 2 }
    var status: String {
        if test { return simulated ? "on" : "ready" }
        if source != nil { return "on" }
        guard Self.screens().count > 1 else { return "single" }
        return [1, 2].contains(UserDefaults.standard.integer(forKey: Self.modeKey)) ? "ready" : "disabled"
    }
    private static func screens() -> [DiveScreen] {
        let screens = DiveScreen.connected()
        return screens.count == NSScreen.screens.count ? screens : []
    }

    func release() {
        simulated = false
        source = nil
        try? lease?.fileHandleForWriting.close()
        lease = nil
        worker = nil
    }

    func change(_ enabled: Bool) async -> Bool {
        if test { simulated = enabled; return true }
        if !enabled {
            let old = worker
            release()
            for _ in 0..<40 {
                if old?.isRunning != true && Self.screens().count > 1 { return true }
                try? await Task.sleep(nanoseconds: 50_000_000)
            }
            return false
        }
        let defaults = UserDefaults.standard
        let displays = Self.screens()
        guard status == "ready", displays.count > 1, worker == nil,
              let chosen = DiveScreen.preferred(displays, key: defaults.string(forKey: Self.screenKey)),
              let executable = Bundle.main.executableURL else { return false }
        let process = Process()
        let pipe = Pipe()
        process.executableURL = executable
        process.arguments = ["--temporary-mirror", String(chosen.id),
                             String(defaults.integer(forKey: Self.heightKey))] + displays.map { String($0.id) }
        process.standardInput = pipe
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch { return false }
        worker = process
        lease = pipe
        for _ in 0..<60 {
            try? await Task.sleep(nanoseconds: 50_000_000)
            guard worker === process else { return false }
            if !process.isRunning { break }
            if CGDisplayIsActive(chosen.id) != 0 && CGDisplayIsInMirrorSet(chosen.id) != 0 && displays.allSatisfy({ $0.id == chosen.id || CGDisplayMirrorsDisplay($0.id) == chosen.id }) {
                source = chosen.id
                return true
            }
        }
        release()
        return false
    }

    static func runWorker(_ args: [String]) -> Never {
        guard args.count >= 6, let source = UInt32(args[2]), let height = Int(args[3]),
              [0, 720, 1080].contains(height), isatty(STDIN_FILENO) == 0 else { exit(1) }
        let ids = args.dropFirst(4).compactMap { UInt32($0) }
        guard ids.count >= 2, ids.contains(source), Set(ids) == Set(screens().map(\.id)),
              ids.count == Set(ids).count else { exit(1) }
        var config: CGDisplayConfigRef?
        guard CGBeginDisplayConfiguration(&config) == .success, let config else { exit(1) }
        func check(_ error: CGError) {
            if error != .success { CGCancelDisplayConfiguration(config); exit(1) }
        }
        if height != 0 {
            let bounds = CGDisplayBounds(source)
            let modes = CGDisplayCopyAllDisplayModes(source, nil) as? [CGDisplayMode] ?? []
            let matching = modes.filter {
                $0.height > 0 && $0.isUsableForDesktopGUI() &&
                abs(Double($0.width) / Double($0.height) - bounds.width / bounds.height) < 0.05
            }
            if let mode = matching.min(by: { abs($0.height - height) < abs($1.height - height) }) {
                check(CGConfigureDisplayWithDisplayMode(config, source, mode, nil))
            }
        }
        for id in ids where id != source {
            check(CGConfigureDisplayMirrorOfDisplay(config, id, source))
        }
        guard CGCompleteDisplayConfiguration(config, .forAppOnly) == .success else { exit(1) }
        _ = FileHandle.standardInput.readData(ofLength: 1)
        exit(0)
    }
}
