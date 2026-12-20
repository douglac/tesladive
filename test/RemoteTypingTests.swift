// SPDX-License-Identifier: GPL-3.0-only
import AppKit

@main
struct RemoteTypingTests {
    static func main() {
        func accepts(
            _ role: String, _ subrole: String? = nil, enabled: Bool = true, protected: Bool = false,
            writable: Bool = true, x: Double = 60
        ) -> Bool {
            FieldMetadata(
                role: role, subrole: subrole, enabled: enabled, protected: protected,
                writable: writable, bounds: CGRect(x: 20, y: 10, width: 100, height: 40)
            )
            .accepts(CGPoint(x: x, y: 30))
        }
        precondition(accepts(kAXTextFieldRole))
        precondition(accepts(kAXTextAreaRole))
        precondition(accepts(kAXTextFieldRole, kAXSearchFieldSubrole))
        precondition(accepts(kAXComboBoxRole))
        for role in [kAXButtonRole, kAXStaticTextRole, "AXLink", kAXGroupRole] {
            precondition(!accepts(role))
        }
        precondition(!accepts(kAXTextFieldRole, kAXSecureTextFieldSubrole))
        precondition(!accepts(kAXTextFieldRole, protected: true))
        precondition(!accepts(kAXTextFieldRole, enabled: false))
        precondition(!accepts(kAXTextAreaRole, writable: false))
        precondition(!accepts(kAXTextFieldRole, x: 10))

        for invalid in [
            "{}", #"{"id":1,"op":"shortcut"}"#, #"{"id":1,"op":"insert","text":""}"#,
            #"{"id":1,"op":"insert","text":"a\nb"}"#, #"{"id":1,"op":"insert","text":"\u001b"}"#,
            #"{"id":1,"op":"enter","text":"x"}"#, #"{"id":0,"op":"backspace"}"#,
            #"{"id":1,"op":"insert","text":"\#(String(repeating: "a", count: 129))"}"#,
        ] {
            precondition(RemoteEdit.parse(invalid) == nil)
        }
        // Build and inspect Quartz events in memory. Never post to any process.
        for (op, code) in [("backspace", 51), ("enter", 36)] {
            let edit = RemoteEdit.parse(#"{"id":1,"op":"\#(op)"}"#)!
            let events = edit.events()!
            precondition(events.map(\.type) == [.keyDown, .keyUp])
            precondition(
                events.allSatisfy {
                    $0.getIntegerValueField(.keyboardEventKeycode) == code && $0.flags.isEmpty
                })
        }
        let sample = "example text with ã🙂🌎"
        let edit = RemoteEdit.parse(#"{"id":1,"op":"insert","text":"\#(sample)"}"#)!
        let events = edit.events()!
        precondition(events.count == 4)
        var text = ""
        for event in events where event.type == .keyDown {
            var units = [UniChar](repeating: 0, count: 20)
            var length = 0
            event.keyboardGetUnicodeString(
                maxStringLength: 20, actualStringLength: &length, unicodeString: &units)
            text += String(decoding: units.prefix(length), as: UTF16.self)
        }
        precondition(text == sample)
    }
}
