// SPDX-License-Identifier: GPL-3.0-only
import Foundation

// Does not open Installer, change audio input/output or write preferences.
@main struct VoiceSetupTests {
    @MainActor static func main() async throws {
        let resources = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        func state(_ loaded: Bool, _ installed: Bool, _ waiting: Bool = false,
                   input: Bool = false, output: Bool = false) -> VoiceState {
            VoiceState.resolve(loaded: loaded, installed: installed, waiting: waiting,
                               input: input, output: output)
        }
        precondition(state(false, false) == .absent)
        precondition(state(false, false, true) == .installing)
        precondition(state(false, true, true) == .restart)
        precondition(state(true, false) == .available)
        precondition(state(true, true, input: true) == .ready)
        precondition(state(true, true, input: true, output: true) == .wrongOutput)
        func response(_ status: Int, _ url: URL = VoiceInstaller.source, size: String = "103021") -> HTTPURLResponse {
            HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: ["Content-Length": size])!
        }
        precondition(VoiceInstaller.accepts(response(200)))
        precondition(!VoiceInstaller.accepts(response(302)))
        precondition(!VoiceInstaller.accepts(response(200, URL(string: "https://example.org/driver.pkg")!)))
        precondition(!VoiceInstaller.accepts(response(200, size: "103022")))
        precondition(!VoiceInstaller.trustedSigner(nil))
        precondition(!VoiceInstaller.trustedSigner("1. Developer ID Installer: Existential Audio Inc. (WRONGTEAM1)"))
        let folder = try await exercise(resources)
        precondition(!FileManager.default.fileExists(atPath: folder.path))
        let current = AudioRoute.state(waiting: false)
        if AudioRoute.device != nil { precondition(current != .absent && current != .restart) }
        print("Voice setup checks passed. Local state (read only):", current)
    }

    @MainActor static func exercise(_ scratch: URL) async throws -> URL {
        let driver = try await VoiceInstaller.fetch()
        let package = driver.package
        var opened = [URL]()
        func attempt(_ status: VoiceState, _ allowed: Bool) -> Bool {
            driver.open(state: status, allowed: allowed) { opened.append($0) }
        }
        for status in [VoiceState.available, .wrongOutput, .ready, .restart, .installing, .downloading, .verified] {
            precondition(!attempt(status, true))
        }
        precondition(!attempt(.absent, false))
        precondition(attempt(.absent, true))
        let copy = scratch.appendingPathComponent("driver.pkg")
        try FileManager.default.copyItem(at: package, to: copy)
        var damaged = try Data(contentsOf: package)
        damaged[0] ^= 1
        try FileManager.default.removeItem(at: package)
        try damaged.write(to: package)
        precondition(!attempt(.absent, true))
        try FileManager.default.removeItem(at: package)
        try FileManager.default.createSymbolicLink(at: package, withDestinationURL: copy)
        precondition(!attempt(.absent, true))
        precondition(opened == [package])
        return package.deletingLastPathComponent()
    }
}
