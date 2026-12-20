// SPDX-License-Identifier: GPL-3.0-only
import AppKit
import Security

// No password preference or Keychain entry. The short-lived helper needs only
// the current local menu identity and the two fixed-width Apple login fields.
enum RemoteUnlock {
    static func packet(menu: String, username: String, password: String) -> Data? {
        guard menu.utf8.count == 36, UUID(uuidString: menu) != nil else { return nil }
        var data = Data(count: 36 + 128)
        let status = data.withUnsafeMutableBytes { bytes in
            SecRandomCopyBytes(kSecRandomDefault, bytes.count, bytes.baseAddress!)
        }
        guard status == errSecSuccess else { return nil }
        data.replaceSubrange(0..<36, with: menu.utf8)
        for (start, text) in [(36, username), (100, password)] {
            let count = text.utf8.count
            guard (1...63).contains(count), !text.utf8.contains(0) else {
                data.resetBytes(in: data.indices)
                return nil
            }
            data.replaceSubrange(start..<(start + count), with: text.utf8)
            data[start + count] = 0
        }
        return data
    }

    // Only offer the local login while Apple's Screen Sharing service owns
    // its configured listener. Never accept a destination from a viewer.
    static func screenSharingEnabled() -> Bool {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        task.arguments = ["print", "system/com.apple.screensharing"]
        task.environment = [:]
        let output = Pipe()
        task.standardInput = FileHandle.nullDevice
        task.standardOutput = output
        task.standardError = FileHandle.nullDevice
        do {
            try task.run()
            let status = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            task.waitUntilExit()
            return task.terminationStatus == 0
                && status.contains("path = /System/Library/LaunchDaemons/com.apple.screensharing.plist")
                && status.contains("service name = vnc-server")
        } catch { return false }
    }

    @MainActor static func prompt(menu: String) -> Data? {
        let box = NSAlert()
        box.messageText = "Prepare Remote Unlock"
        box.informativeText =
            "Sign in to Screen Sharing as \(NSUserName()) before you lock this Mac. "
            + "Your password is used once on this Mac and never saved. "
            + "A signed-in viewer can then see and interact with your lock screen. "
            + "The connection closes when the session ends or you cancel it."
        let password = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 310, height: 28))
        password.placeholderString = "Mac password"
        password.setAccessibilityLabel("Mac password")
        box.accessoryView = password
        box.addButton(withTitle: "Prepare")
        box.addButton(withTitle: "Cancel")
        box.window.initialFirstResponder = password
        defer {
            password.currentEditor()?.string = ""
            password.abortEditing()
            password.stringValue = ""
            box.accessoryView = nil
        }
        guard box.runModal() == .alertFirstButtonReturn else { return nil }
        return packet(menu: menu, username: NSUserName(), password: password.stringValue)
    }

    static func start(
        _ input: inout Data, node: String, runtime: URL, verifyLocal: Bool = false,
        completion: @escaping @Sendable (Int32) -> Void
    ) throws -> Process {
        defer { input.resetBytes(in: input.indices) }
        let task = Process()
        let directory = runtime.deletingLastPathComponent()
        task.currentDirectoryURL = directory
        task.executableURL = URL(fileURLWithPath: node)
        task.arguments = ["--no-addons", directory.appendingPathComponent("mac-auth.js").path]
        if verifyLocal { task.arguments?.append("--verify-local") }
        task.environment = [:]
        let pipe = Pipe()
        task.standardInput = pipe
        task.standardOutput = FileHandle.nullDevice
        task.standardError = FileHandle.nullDevice
        task.terminationHandler = { child in completion(child.terminationStatus) }
        try task.run()
        do {
            try pipe.fileHandleForWriting.write(contentsOf: input)
            try pipe.fileHandleForWriting.close()
        } catch {
            task.terminate()
            throw error
        }
        return task
    }
}
