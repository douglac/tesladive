// SPDX-License-Identifier: GPL-3.0-only
import SwiftUI

@MainActor private final class WindowProbe: SetupWindow {
    var isMiniaturized: Bool
    var events: [String] = []

    init(minimized: Bool) { isMiniaturized = minimized }

    func deminiaturize(_ sender: Any?) {
        events.append("restore")
        isMiniaturized = false
    }

    func makeKeyAndOrderFront(_ sender: Any?) {
        precondition(!isMiniaturized)
        events.append("front")
    }
}

@main struct SetupTests {
    @MainActor static func main() throws {
        let normal = DiveLaunch(arguments: ["TeslaDive"])
        precondition(normal.policy == .regular && normal.mode == nil)
        precondition(DiveLaunch(arguments: ["TeslaDive", "-psn_0_123"]).policy == .regular)
        for mode in DiveLaunch.Mode.allCases {
            let launch = DiveLaunch(arguments: ["TeslaDive", mode.rawValue])
            precondition(launch.mode == mode && launch.policy == .accessory)
        }
        for flag in ["--attached", "--background", "--headless", "--test", "--managed", "--no-menu",
                     "--check-setup", "--verify-local", "--verify-stream", "--preview"] {
            precondition(DiveLaunch(arguments: ["TeslaDive", flag]).policy == .accessory)
        }
        let window = WindowProbe(minimized: true)
        SetupPanel.restore(window) { window.events.append("activate") }
        precondition(window.events == ["activate", "restore", "front"])
        window.events = []
        SetupPanel.restore(window) { window.events.append("activate") }
        precondition(window.events == ["activate", "front"])
        print("Verified launch policies and simulated window restoration without activating the app.")

        func snapshot(_ state: String = "offline", linked: Bool = true, connected: Bool = true,
                   mail: Bool = true, wrongServer: Bool = false, recording: Bool = true,
                   unlocked: Bool = true, sharing: Bool = false, accessible: Bool = true,
                   voice: Bool = true) throws -> DiveStatus {
            let json = """
                {"status":"\(state)","site":"https://example.test","name":"Test Mac",
                 "linked":\(linked),"connected":\(connected),"mailReady":\(mail),
                 "differentServer":\(wrongServer)}
                """
            let access = try JSONDecoder().decode(Access.self, from: Data(json.utf8))
            return DiveStatus.snapshot(access, recording: recording, unlocked: unlocked, sharing: sharing,
                                       accessible: accessible, voiceReady: voice, speaking: false, managed: true)
        }
        let checks: [(DiveStatus.Phase, DiveStatus.Phase)] = try [
            (snapshot(linked: false, accessible: false).phase, .accessibility), (snapshot(linked: false, voice: false).phase, .voice),
            (snapshot(recording: false).phase, .permission), (snapshot(linked: false).phase, .link),
            (snapshot(connected: false).phase, .reconnecting), (snapshot().phase, .ready),
            (snapshot(wrongServer: true, recording: false).phase, .wrongServer), (snapshot(mail: false).phase, .mail),
            (snapshot(unlocked: false).phase, .locked), (snapshot("requested").phase, .connecting),
            (snapshot("pairing").phase, .connecting), (snapshot("unlocking").phase, .unlocking),
            (snapshot("checking").phase, .checking), (snapshot("live").phase, .sharing), (snapshot(sharing: true).phase, .sharing),
            (DiveStatus.phase(for: nil, recording: true, unlocked: true, sharing: false, accessible: false, voiceReady: false), .unavailable)
        ]
        for (actual, expected) in checks { precondition(actual == expected) }
        print("Verified \(checks.count) setup states.")

        func verify(_ status: DiveStatus, _ flags: [Bool], _ action: DiveAction?) {
            precondition(status.steps.map(\.done) == flags)
            precondition(status.completed == flags.filter { $0 }.count)
            precondition(status.steps[status.suggested.rawValue].action == action)
            precondition(status.steps.allSatisfy { ($0.action != nil || $0.destination != nil) == ($0.button != nil) })
        }
        verify(DiveStatus(), [false, false, false, false, false, false], .start)
        verify(DiveStatus(recording: true), [false, true, false, false, false, false], .start)
        verify(try snapshot(linked: false, recording: false, accessible: false, voice: false),
               [true, false, false, false, false, false], .permission)
        verify(try snapshot(linked: false, accessible: false, voice: false),
               [true, true, false, false, false, false], .accessibility)
        verify(try snapshot(linked: false, voice: false), [true, true, true, false, false, false], .voice)
        verify(try snapshot(linked: false), [true, true, true, true, false, false], .account)
        verify(try snapshot(connected: false), [true, true, true, true, true, false], .retry)
        verify(try snapshot(unlocked: false), [true, true, true, true, true, false], nil)
        verify(try snapshot(wrongServer: true), [true, true, true, true, false, false], nil)
        verify(try snapshot(mail: false), [false, true, true, true, true, false], .retry)
        verify(try snapshot(), [true, true, true, true, true, true], .account)
        // Revocation on a linked Mac must immediately remove the corresponding check.
        verify(try snapshot(recording: false), [true, false, true, true, true, false], .permission)
        verify(try snapshot(accessible: false), [true, true, false, true, true, true], .account)
        verify(try snapshot(voice: false), [true, true, true, false, true, true], .account)
        for mask in 0..<8 {
            let status = try snapshot(recording: mask & 1 != 0, accessible: mask & 2 != 0, voice: mask & 4 != 0)
            precondition((status.phase == .ready) == (mask & 1 != 0))
            precondition(status.steps.allSatisfy { !$0.detail.isEmpty })
            precondition(status.steps.allSatisfy { NSImage(systemSymbolName: $0.symbol, accessibilityDescription: nil) != nil })
        }
        let busy = try snapshot("checking", accessible: false, voice: false)
        precondition(!busy.canConfigure && busy.phase == .checking)
        let navigation = SetupPanel()
        var dispatched = [DiveAction]()
        navigation.perform = { dispatched.append($0) }
        navigation.status = busy
        for step in busy.steps { navigation.run(step.id) }
        precondition(dispatched.isEmpty)
        navigation.status = try snapshot(linked: false, accessible: false, voice: false)
        precondition(navigation.current == .accessibility && navigation.status.completed == 2)
        navigation.advance()
        precondition(navigation.current == .voice && dispatched.isEmpty)
        navigation.run(.voice)
        navigation.status = try snapshot(linked: false, accessible: false)
        precondition(navigation.current == .link && !navigation.status.accessible)
        navigation.run(.link)
        precondition(dispatched == [.voice, .account])
        navigation.status = try snapshot(accessible: false)
        precondition(navigation.current == .online && navigation.status.online && navigation.status.completed == 5)
        navigation.run(.accessibility)
        navigation.status = try snapshot()
        precondition(navigation.status.completed == 6 && navigation.current == .online)
        for id in DiveStatus.Step.ID.allCases {
            navigation.run(id)
            precondition(navigation.current == id && navigation.status.completed == 6)
        }
        precondition(dispatched.suffix(6) == [.retry, .permission, .accessibility, .voice, .account, .account])
        dispatched = []
        navigation.status = DiveStatus()
        navigation.run(.voice)
        navigation.run(.link)
        navigation.run(.online)
        precondition(navigation.current == .service && dispatched.isEmpty)
        navigation.status = try snapshot(recording: false, accessible: false, voice: false)
        navigation.run(.online)
        precondition(navigation.current == .permission && !navigation.status.online && dispatched.isEmpty)
        navigation.status = try snapshot(wrongServer: true)
        navigation.run(.link)
        navigation.status = try snapshot(unlocked: false)
        navigation.run(.voice)
        navigation.run(.online)
        precondition(dispatched.isEmpty)
        print("Verified free navigation, manual progress, live readiness and prerequisite checks.")

        for origin in ["https://dive.stateroom.build", "https://dive.stateroom.build/",
                       "https://tesladive.ai", "https://tesladive.ai/app"] {
            precondition(Access.viewerSite(origin) == "https://tesladive.ai/app")
        }
        for origin in ["https://dive.example.test", "http://127.0.0.1:4765",
                       "https://dive.stateroom.build.example.test", "https://tesladive.ai:8443"] {
            precondition(Access.viewerSite(origin) == origin)
        }
        let custom = try snapshot()
        precondition(custom.site == "https://example.test")
        let size = CGSize(width: 294, height: 350)
        let visible = CGRect(x: -1500, y: -200, width: 1500, height: 920)
        for x in [-1500, -1100, -750] {
            let settings = CGRect(x: CGFloat(x), y: 120, width: 720, height: 650)
            let origin = PermissionHelper.origin(size: size, visible: visible, settings: settings)
            let helper = CGRect(origin: origin, size: size)
            precondition(visible.contains(helper) && !helper.intersects(settings))
        }
        let small = CGRect(x: 0, y: 0, width: 900, height: 700)
        for bounds in [nil, small] {
            let origin = PermissionHelper.origin(size: size, visible: small, settings: bounds)
            precondition(small.contains(CGRect(origin: origin, size: size)))
        }
        print("Verified cloud and self-hosted destinations, multi-screen placement and fallback.")

        let onDisk = URL(fileURLWithPath: "/Volumes/Tesla Dive/Tesla Dive.app")
        let relocated = URL(fileURLWithPath: "/private/tmp/AppTranslocation/test/d/Tesla Dive.app")
        precondition(InstallerShortcut.reveal(onDisk, mountedInstallers: { fatalError() },
                                               select: { $0 == onDisk }, openFolder: { _ in fatalError() }))
        precondition(InstallerShortcut.reveal(relocated, mountedInstallers: { [onDisk] },
                                               select: { _ in false },
                                               openFolder: { $0 == onDisk.deletingLastPathComponent() }))
        precondition(!InstallerShortcut.reveal(relocated, mountedInstallers: { [] },
                                                select: { _ in false }, openFolder: { _ in false }))
        print("Verified simulated Finder navigation without opening Finder.")

        let app = URL(fileURLWithPath: "/Applications/Tesla Dive.app", isDirectory: true)
        let drag = AppDragSource.item(for: app)
        let pasteboard = NSPasteboard.withUniqueName()
        defer { pasteboard.releaseGlobally() }
        precondition(pasteboard.writeObjects([drag.item as! NSURL]))
        precondition(pasteboard.string(forType: .fileURL) == app.absoluteString)
        precondition(DivePermission.screen.settings.absoluteString.hasSuffix("Privacy_ScreenCapture"))
        precondition(DivePermission.accessibility.settings.absoluteString.hasSuffix("Privacy_Accessibility"))
        print("Verified app file URL and permission destinations.")

        // Optional offscreen review. No app delegate, network, permissions or user preferences.
        guard CommandLine.arguments.contains("--preview") else { return }
        let application = NSApplication.shared
        application.setActivationPolicy(.prohibited)
        let dark = CommandLine.arguments.contains("--dark-preview")
        application.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        let icon = NSImage(contentsOfFile: "Dive.icns")!
        for permission in [DivePermission.screen, .accessibility] {
            let card = PermissionCard(permission: permission, icon: icon, dismiss: {}, interactive: false)
            let preview = ImageRenderer(content: card.padding(10).environment(\.colorScheme, dark ? .dark : .light))
            preview.scale = 2
            let bitmap = NSBitmapImageRep(cgImage: preview.cgImage!)
            try bitmap.representation(using: .png, properties: [:])!.write(
                to: URL(fileURLWithPath: "widget-\(permission).png"))
        }
        let scenes: [(String, DiveStatus.Phase)] = [
            ("install", .install), ("welcome", .welcome), ("permission", .permission),
            ("accessibility", .accessibility), ("voiceSetup", .voice),
            ("voiceWithoutAX", .voice), ("pairWithoutAX", .link), ("readyWithoutAX", .ready),
            ("link", .link), ("ready", .ready), ("sharing", .sharing), ("connecting", .connecting),
            ("checking", .checking), ("locked", .locked), ("wrongServer", .wrongServer), ("mail", .mail),
            ("failed", .failed("Reinstall Tesla Dive from the disk image and try again.")),
            ("unlocking", .unlocking), ("starting", .starting), ("unavailable", .unavailable),
            ("reconnecting", .reconnecting), ("voice", .voice), ("voiceReady", .voice),
            ("voiceInstalled", .voice), ("voiceInstalling", .voice), ("voiceRestart", .voice),
        ]
        for (name, phase) in scenes {
            let model = SetupPanel()
            switch phase {
            case .permission: model.status = try snapshot(linked: false, recording: false, accessible: false, voice: false)
            case .accessibility: model.status = try snapshot(linked: false, accessible: false, voice: false)
            case .voice: model.status = try snapshot(linked: false, voice: name == "voiceReady")
            case .link: model.status = try snapshot(linked: false)
            case .locked: model.status = try snapshot(unlocked: false)
            case .reconnecting: model.status = try snapshot(connected: false)
            case .wrongServer: model.status = try snapshot(wrongServer: true)
            case .mail: model.status = try snapshot(linked: false, mail: false, recording: false, accessible: false, voice: false)
            case .ready: model.status = try snapshot()
            default: model.status = DiveStatus(phase: phase)
            }
            if name == "voiceWithoutAX" {
                model.status = try snapshot(linked: false, accessible: false, voice: false)
                model.advance()
            } else if name == "pairWithoutAX" {
                model.status = try snapshot(linked: false, accessible: false)
                model.selection = .link
            } else if name == "readyWithoutAX" {
                model.status = try snapshot(accessible: false)
            }
            model.status.name = "MacBook Pro"
            model.status.site = Access.viewerSite("https://dive.stateroom.build")
            let screens: [String: VoiceState] = ["voice": .verified, "voiceReady": .ready,
                                                 "voiceInstalled": .available, "voiceInstalling": .installing,
                                                 "voiceRestart": .restart]
            model.voice = screens[name]
            // Render AppKit-backed controls (including progress indicators) offscreen.
            let window = model.makeWindow()
            window.appearance = application.appearance
            let view = window.contentView!
            precondition(!window.isVisible && window.styleMask.contains(.fullSizeContentView))
            window.layoutIfNeeded()
            window.displayIfNeeded()
            precondition((view as? NSHostingView<SetupView>)?.safeAreaRegions.isEmpty == true)
            precondition(view.bounds.size == window.frame.size)
            precondition(view.bounds.size == CGSize(width: 476, height: phase == .install ? 318 : 628))
            let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds)!
            view.cacheDisplay(in: view.bounds, to: bitmap)
            // A transparent title bar must not leave a bare strip below the SwiftUI footer.
            for y in [1, bitmap.pixelsHigh - 2] {
                let pixel = bitmap.colorAt(x: bitmap.pixelsWide / 2, y: y)!
                precondition(pixel.alphaComponent > 0.99)
            }
            try bitmap.representation(using: .png, properties: [:])!.write(
                to: URL(fileURLWithPath: "\(name).png"))
        }
    }
}
