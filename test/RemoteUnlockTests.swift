// SPDX-License-Identifier: GPL-3.0-only
import Foundation

@main struct RemoteUnlockTests {
    static func main() throws {
        let data = FileHandle.standardInput.readDataToEndOfFile()
        precondition(data.count == 164)
        let menu = String(decoding: data.prefix(36), as: UTF8.self)
        let login = String(decoding: data[36..<100].prefix { $0 != 0 }, as: UTF8.self)
        let password = String(decoding: data[100...].prefix { $0 != 0 }, as: UTF8.self)
        for invalid in [
            "", "\0", "a\0b", String(repeating: "x", count: 64), String(repeating: "é", count: 32),
        ] {
            precondition(RemoteUnlock.packet(menu: menu, username: invalid, password: password) == nil)
            precondition(RemoteUnlock.packet(menu: menu, username: login, password: invalid) == nil)
        }
        precondition(RemoteUnlock.packet(menu: "invalid", username: login, password: password) == nil)
        let boundary = String(repeating: "é", count: 31) + "x"
        let full = RemoteUnlock.packet(menu: menu, username: boundary, password: boundary)!
        precondition(full.count == 164 && full[99] == 0 && full[163] == 0)

        // Test the actual anonymous pipe and helper from a freshly bundled
        // runtime. The test service is isolated from the production listener.
        var packet = RemoteUnlock.packet(menu: menu, username: login, password: password)!
        let task = try RemoteUnlock.start(
            &packet, node: CommandLine.arguments[1], runtime: URL(fileURLWithPath: CommandLine.arguments[2]),
            verifyLocal: true
        ) { _ in }
        precondition(packet.allSatisfy { $0 == 0 })
        precondition(task.environment?.isEmpty == true)
        task.waitUntilExit()
        exit(task.terminationStatus)
    }
}
