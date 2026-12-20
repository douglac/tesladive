// SPDX-License-Identifier: GPL-3.0-only
import AppKit
import Carbon.HIToolbox

// Text edits only. A viewer cannot choose a virtual key, modifiers or a process.
struct RemoteEdit: Decodable {
    enum Operation: String, Decodable { case insert, backspace, enter }
    let id: Int
    let op: Operation
    let text: String?

    static func parse(_ json: String) -> RemoteEdit? {
        guard json.utf8.count <= 1024, let edit = try? JSONDecoder().decode(Self.self, from: Data(json.utf8)),
            edit.id > 0
        else { return nil }
        if edit.op == .insert {
            guard let text = edit.text, !text.isEmpty, text.utf16.count <= 128,
                text.unicodeScalars.allSatisfy({
                    ![.control, .lineSeparator, .paragraphSeparator].contains($0.properties.generalCategory)
                })
            else { return nil }
        } else if edit.text != nil {
            return nil
        }
        return edit
    }

    func events() -> [CGEvent]? {
        var chunks: [[UniChar]] = [[]]
        // Keep long insertions within the Unicode payload of a Quartz key event.
        // Never split a UTF-16 surrogate pair or a composed character.
        for character in text ?? "" {
            let units = String(character).utf16
            guard units.count <= 20 else { return nil }
            if chunks[chunks.count - 1].count + units.count > 20 { chunks.append([]) }
            chunks[chunks.count - 1].append(contentsOf: units)
        }
        let key: CGKeyCode = op == .backspace ? 51 : op == .enter ? 36 : 0
        var events: [CGEvent] = []
        for units in chunks {
            for down in [true, false] {
                guard let event = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: down)
                else { return nil }
                event.flags = []
                if !units.isEmpty {
                    event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
                }
                events.append(event)
            }
        }
        return events
    }
}

struct FieldMetadata {
    let role: String
    let subrole: String?
    let enabled: Bool
    let protected: Bool
    let writable: Bool
    let bounds: CGRect

    func accepts(_ point: CGPoint) -> Bool {
        let roles = [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole]
        return roles.contains(role) && subrole != kAXSecureTextFieldSubrole && enabled
            && !protected && writable && bounds.contains(point)
    }
}

// AX lookups run off the main thread. Only the opaque identity of the focused
// element is retained. Never request the value, selected text, title or URL.
private struct FocusedField: @unchecked Sendable {
    let element: AXUIElement
    let pid: pid_t

    private static func attribute(_ item: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(item, name as CFString, &value) == .success else { return nil }
        return value
    }

    private static func settable(_ item: AXUIElement, _ name: String) -> Bool {
        var result = DarwinBoolean(false)
        return AXUIElementIsAttributeSettable(item, name as CFString, &result) == .success && result.boolValue
    }

    private static func frame(_ item: AXUIElement) -> CGRect? {
        var position = CGPoint.zero
        var size = CGSize.zero
        guard let origin = attribute(item, kAXPositionAttribute), CFGetTypeID(origin) == AXValueGetTypeID(),
            let dimensions = attribute(item, kAXSizeAttribute), CFGetTypeID(dimensions) == AXValueGetTypeID(),
            AXValueGetValue(origin as! AXValue, .cgPoint, &position),
            AXValueGetValue(dimensions as! AXValue, .cgSize, &size)
        else { return nil }
        return CGRect(origin: position, size: size)
    }

    static func find(pid: pid_t, at point: CGPoint, matching previous: FocusedField? = nil) -> Self? {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.1)
        guard let raw = attribute(app, kAXFocusedUIElementAttribute),
            CFGetTypeID(raw) == AXUIElementGetTypeID()
        else { return nil }
        let field = raw as! AXUIElement
        if let previous, previous.pid != pid || !CFEqual(previous.element, field) { return nil }
        AXUIElementSetMessagingTimeout(field, 0.1)
        guard let role = attribute(field, kAXRoleAttribute) as? String,
            let bounds = frame(field)
        else { return nil }
        let metadata = FieldMetadata(
            role: role, subrole: attribute(field, kAXSubroleAttribute) as? String,
            enabled: attribute(field, kAXEnabledAttribute) as? Bool == true,
            protected: attribute(field, "AXProtectedContent") as? Bool == true,
            writable: settable(field, kAXValueAttribute) || settable(field, kAXSelectedTextAttribute),
            bounds: bounds)
        guard metadata.accepts(point) else { return nil }
        return Self(element: field, pid: pid)
    }
}

/// A grant lasts for one successful tap and one focused field in one app.
@MainActor final class RemoteTyping {
    nonisolated static let preferenceKey = "AllowRemoteTyping"
    let id: Int
    private let point: CGPoint
    private let synthetic: Bool
    private var field: FocusedField?
    private var confirmed = false
    private var lastEdit = ProcessInfo.processInfo.systemUptime

    init(click: RemoteClick, bounds: CGRect, synthetic: Bool) {
        id = click.id
        point = click.location(in: bounds)
        self.synthetic = synthetic
    }

    private var foreground: pid_t? {
        guard !IsSecureEventInputEnabled(), let app = NSWorkspace.shared.frontmostApplication,
            app.processIdentifier != getpid()
        else { return nil }
        return app.processIdentifier
    }

    func detect() async -> Bool {
        guard !confirmed, ProcessInfo.processInfo.systemUptime - lastEdit < 2 else { return false }
        if synthetic {
            confirmed = CGRect(x: 160, y: 24, width: 320, height: 48).contains(point)
            return confirmed
        }
        // Screen Sharing and Quartz both acknowledge before the target app
        // has necessarily processed the click. Give focus a chance to settle.
        for delay in [50, 120] {
            try? await Task.sleep(for: .milliseconds(delay))
            guard !Task.isCancelled, let pid = foreground else { return false }
            let target = await Task.detached(priority: .userInitiated) { [point] in
                FocusedField.find(pid: pid, at: point)
            }.value
            if let target, foreground == pid {
                field = target
                confirmed = true
                return true
            }
        }
        return false
    }

    func valid() async -> Bool {
        guard confirmed, ProcessInfo.processInfo.systemUptime - lastEdit < 90 else { return false }
        if synthetic { return true }
        guard let field, field.pid == foreground else { return false }
        let same = await Task.detached(priority: .userInitiated) { [point] in
            FocusedField.find(pid: field.pid, at: point, matching: field) != nil
        }.value
        return same && field.pid == foreground
    }

    func deliver(_ edit: RemoteEdit) -> Bool {
        guard confirmed, edit.id == id else { return false }
        lastEdit = ProcessInfo.processInfo.systemUptime
        if synthetic {
            print("Synthetic edit received")
            fflush(stdout)
            return true
        }
        guard let pid = field?.pid, let events = edit.events(), pid == foreground else { return false }
        for event in events { event.postToPid(pid) }
        return true
    }
}
