// SPDX-License-Identifier: GPL-3.0-only
import AppKit

private final class SettingsTransport: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor final class ComputerSettings {
    private var open = false
    private struct Reply: Decodable {
        let enabled: Bool?
        let error: String?
    }

    func show(base: String, key: String, service: Process) async {
        guard !open, service.isRunning else { return }
        open = true
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.connectionProxyDictionary = [:]
        let session = URLSession(configuration: config, delegate: SettingsTransport(), delegateQueue: nil)
        defer {
            session.invalidateAndCancel()
            open = false
        }
        func post(_ action: String, current: String = "", password: String = "") async -> Reply? {
            guard service.isRunning else { return nil }
            var request = URLRequest(url: URL(string: base + "/computer-password")!)
            request.httpMethod = "POST"
            request.timeoutInterval = 8
            request.setValue(base, forHTTPHeaderField: "Origin")
            request.setValue("local", forHTTPHeaderField: "X-Dive")
            request.setValue(key, forHTTPHeaderField: "X-Dive-Menu")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONEncoder().encode(["action": action, "current": current, "password": password])
            guard let (data, _) = try? await session.data(for: request) else { return nil }
            return try? JSONDecoder().decode(Reply.self, from: data)
        }
        // Reserve the Mac before showing any fields, including while the user is typing.
        if let enabled = await post("open")?.enabled {
            let settings = NSAlert()
            settings.messageText = "Settings"
            settings.informativeText = "Choose how this Mac shares its displays or manage its connection password."
            settings.addButton(withTitle: "Display…")
            settings.addButton(withTitle: "Computer Password…")
            settings.addButton(withTitle: "Cancel")
            let category = settings.runModal()
            if category == .alertFirstButtonReturn { displaySettings() }
            var error: String?
            while category == .alertSecondButtonReturn && service.isRunning {
                let panel = NSAlert()
                panel.messageText = "Settings · Computer password"
                panel.informativeText = error ?? (enabled
                    ? "On for this Mac. Enter your current Dive password to change or remove it."
                    : "Optional. Require a separate Tesla Dive password before each connection, including remote unlock. Use 12–128 characters. Do not reuse your macOS password.")
                let fields = NSStackView()
                fields.orientation = .vertical
                fields.spacing = 10
                func field(_ title: String) -> NSSecureTextField {
                    let input = NSSecureTextField()
                    input.placeholderString = title
                    input.setAccessibilityLabel(title)
                    input.controlSize = .large
                    input.widthAnchor.constraint(equalToConstant: 320).isActive = true
                    fields.addArrangedSubview(input)
                    return input
                }
                let old = enabled ? field("Current Dive password") : nil
                let next = field("New password · 12–128 characters")
                let confirm = field("Confirm new password")
                fields.frame.size = fields.fittingSize
                panel.accessoryView = fields
                panel.addButton(withTitle: enabled ? "Change Password" : "Enable Password")
                panel.addButton(withTitle: "Cancel")
                if enabled { panel.addButton(withTitle: "Remove Password").hasDestructiveAction = true }
                panel.window.initialFirstResponder = old ?? next
                panel.window.sharingType = .none
                let result = panel.runModal()
                let remove = enabled && result == .alertThirdButtonReturn
                guard remove || result == .alertFirstButtonReturn else { break }
                if !remove && next.stringValue.utf8.elementsEqual(confirm.stringValue.utf8) == false {
                    error = "Passwords don’t match. Please try again."
                    continue
                }
                let reply = await post(remove ? "remove" : "save", current: old?.stringValue ?? "",
                                       password: remove ? "" : next.stringValue)
                if let saved = reply?.enabled {
                    notify(saved ? "Computer password enabled" : "Computer password removed")
                    break
                }
                if reply?.error == "current" { error = "Incorrect current Dive password." }
                else if reply?.error == "length" { error = "Use 12–128 characters, excluding outer spaces." }
                else {
                    notify("Couldn’t confirm the change. Reopen Settings to check.")
                    break
                }
            }
        } else {
            notify("End the session and make sure Dive is running before opening Settings.")
        }
        _ = await post("close")
    }

    private func displaySettings() {
        let defaults = UserDefaults.standard
        let panel = NSAlert()
        panel.messageText = "Settings · Single Display Mode"
        panel.informativeText = "Mirrors your desktop on all connected screens while sharing. External monitors stay on and show the same content. The previous layout returns automatically when sharing stops."
        let stack = NSStackView()
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 8
        func option(_ label: String, _ values: [String], _ index: Int) -> NSPopUpButton {
            let text = NSTextField(labelWithString: label)
            text.font = .boldSystemFont(ofSize: 12)
            stack.addArrangedSubview(text)
            let menu = NSPopUpButton()
            menu.setAccessibilityLabel(label)
            menu.addItems(withTitles: values)
            menu.selectItem(at: values.indices.contains(index) ? index : 0)
            menu.widthAnchor.constraint(equalToConstant: 340).isActive = true
            stack.addArrangedSubview(menu)
            return menu
        }
        let mode = option("Single Display Mode", ["Off", "Allow from viewer toolbar", "Start automatically"],
                          defaults.integer(forKey: SingleDisplay.modeKey))
        let screens = DiveScreen.connected()
        let keys = [""] + screens.map(\.key)
        let titles = screens.enumerated().map { "\($0.offset + 1) · \($0.element.name)" }
        let preferred = option("Preferred display", ["Automatic · Built-in, then smallest"] + titles,
            keys.firstIndex(of: defaults.string(forKey: SingleDisplay.screenKey) ?? "") ?? 0)
        let heights = [0, 1080, 720]
        let height = option("Resolution · closest available", ["Automatic", "1080p", "720p"],
            heights.firstIndex(of: defaults.integer(forKey: SingleDisplay.heightKey)) ?? 0)
        stack.frame.size = stack.fittingSize
        panel.accessoryView = stack
        panel.addButton(withTitle: "Save")
        panel.addButton(withTitle: "Cancel")
        guard panel.runModal() == .alertFirstButtonReturn else { return }
        defaults.set(mode.indexOfSelectedItem, forKey: SingleDisplay.modeKey)
        defaults.set(keys[preferred.indexOfSelectedItem], forKey: SingleDisplay.screenKey)
        defaults.set(heights[height.indexOfSelectedItem], forKey: SingleDisplay.heightKey)
    }

    private func notify(_ message: String) {
        let panel = NSAlert()
        panel.messageText = message
        panel.runModal()
    }
}
