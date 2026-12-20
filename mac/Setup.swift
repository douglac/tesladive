// SPDX-License-Identifier: GPL-3.0-only
import SwiftUI

// Decide once at launch. Choosing a service later from setup must not hide the Dock icon.
struct DiveLaunch {
    enum Mode: String, CaseIterable {
        case fixed = "--fixed"
        case cloud = "--cloud"
        case agent = "--agent"
        case connect = "--connect"
        case selfHosted = "--self-host"
        case quick = "--quick"
        case local = "--local"
    }

    let mode: Mode?
    let policy: NSApplication.ActivationPolicy

    init(arguments: [String]) {
        mode = Mode.allCases.first { arguments.contains($0.rawValue) }
        let background = arguments.contains {
            ["--attached", "--background", "--headless", "--managed", "--no-menu", "--check-setup",
             "--test", "--preview"].contains($0) || $0.hasPrefix("--verify-")
        }
        policy = mode == nil && !background ? .regular : .accessory
    }
}

@MainActor protocol SetupWindow: AnyObject {
    var isMiniaturized: Bool { get }
    func deminiaturize(_ sender: Any?)
    func makeKeyAndOrderFront(_ sender: Any?)
}

extension NSWindow: SetupWindow {}

struct DiveStatus: Equatable {
    enum Phase: Equatable {
        case install, welcome, failed(String), starting, unavailable, wrongServer, mail, permission, accessibility, voice, link
        case checking, reconnecting, locked, ready, connecting, sharing, unlocking
    }

    var phase: Phase = .welcome
    var name = ""
    var site = ""
    var accessible = false
    var speaking = false

    var serviceReady = false
    var recording = false
    var linked = false
    var online = false
    var voiceReady = false
    var canConfigure = false
    var managed = false

    // These are independent observations, never an index inferred from the current page.
    static func snapshot(_ access: Access?, recording: Bool, unlocked: Bool, sharing: Bool,
                         accessible: Bool, voiceReady: Bool, speaking: Bool, managed: Bool) -> Self {
        let phase = phase(for: access, recording: recording, unlocked: unlocked, sharing: sharing,
                          accessible: accessible, voiceReady: voiceReady)
        let linked = access?.linked == true && access?.differentServer != true
        return Self(phase: phase, name: access?.name ?? "This Mac", site: access?.viewerSite ?? "",
                    accessible: accessible, speaking: speaking, serviceReady: access?.mailReady == true,
                    recording: recording, linked: linked,
                    online: linked && access?.connected == true && unlocked && recording && access?.mailReady == true,
                    voiceReady: voiceReady,
                    canConfigure: access?.status == "offline" && unlocked && !sharing && !speaking,
                    managed: managed)
    }

    struct Step: Identifiable {
        enum ID: Int, CaseIterable {
            case service, permission, accessibility, voice, link, online
            var next: ID? { ID(rawValue: rawValue + 1) }
        }
        var symbol: String {
            switch id {
            case .service: "power"
            case .permission: DivePermission.screen.symbol
            case .accessibility: DivePermission.accessibility.symbol
            case .voice: "waveform"
            case .link: "link"
            case .online: "wifi"
            }
        }
        let id: ID
        let title: String
        let done: Bool
        var detail: String = ""
        var button: String?
        var action: DiveAction?
        var destination: ID?
    }

    var suggested: Step.ID {
        switch phase {
        case .permission: .permission
        case .accessibility: .accessibility
        case .voice: .voice
        case .wrongServer, .link: .link
        case .locked, .reconnecting, .ready: .online
        default: .service
        }
    }

    var steps: [Step] {
        var service = Step(id: .service, title: "Tesla Dive", done: serviceReady)
        switch phase {
        case .welcome:
            service.detail = "Connect this Mac to Tesla Dive Cloud."
            service.button = "Start"
            service.action = .start
        case .failed(let error):
            service.detail = error
            service.button = "Retry"
            service.action = .start
        case .starting:
            service.detail = "Starting the local service…"
        case .unavailable, .mail:
            service.detail = phase == .mail ? "Set up email delivery on your server." : "Waiting for the local service."
            service.button = "Retry"
            service.action = .retry
        default:
            service.detail = "Viewer at " + site.replacingOccurrences(of: "https://", with: "")
            service.button = "Check"
            service.action = .retry
        }

        let screen = Step(id: .permission, title: "Screen Recording", done: recording,
                          detail: DivePermission.screen.reason, button: recording ? "Review" : "Allow", action: .permission)
        let controls = Step(id: .accessibility, title: "Accessibility", done: accessible,
                            detail: DivePermission.accessibility.reason, button: accessible ? "Review" : "Allow", action: .accessibility)
        var voice = Step(id: .voice, title: "Skydive Voice", done: voiceReady,
                         detail: "Sends your voice from the car to this Mac.")
        if canConfigure {
            voice.button = voiceReady ? "Review" : "Set up"
            voice.action = .voice
        } else if phase != .locked && !serviceReady {
            voice.button = "Start first"
            voice.destination = .service
        }
        var link = Step(id: .link, title: linked ? "Mac paired" : "Pair this Mac", done: linked,
                        detail: linked ? "Paired as " + name : "Links this Mac to your account.")
        if phase == .wrongServer {
            link.detail = "Unlink from the previous server in Dive."
        } else if !serviceReady {
            link.button = "Start first"
            link.destination = .service
        } else if canConfigure {
            link.button = linked ? "Manage" : "Sign in"
            link.action = .account
        }
        var connection = Step(id: .online, title: online ? "Mac online" : "Make available", done: online)
        if online {
            connection.detail = "Choose this Mac in your parked Tesla."
            connection.button = "Open"
            connection.action = .account
        } else if phase == .locked {
            connection.detail = "Unlock this Mac to make it available."
        } else if !serviceReady {
            connection.detail = "Makes your Mac available in your Tesla."
            connection.destination = .service
            connection.button = "Start first"
        } else if !linked {
            connection.detail = "Pair this Mac before connecting."
            connection.destination = .link
            connection.button = "Pair first"
        } else if !recording {
            connection.detail = "Screen Recording is required to share."
            connection.destination = .permission
            connection.button = "Review"
        } else {
            connection.detail = "Check your network. Dive will retry."
            connection.button = "Retry"
            connection.action = .retry
        }
        if phase == .locked {
            return [service, screen, controls, voice, link, connection].map {
                Step(id: $0.id, title: $0.title, done: $0.done, detail: $0.detail)
            }
        }
        return [service, screen, controls, voice, link, connection]
    }

    var completed: Int { [serviceReady, recording, accessible, voiceReady, linked, online].filter { $0 }.count }
    var title: String {
        switch phase {
        case .ready: "Ready to connect"
        case .reconnecting: "Reconnecting…"
        case .locked: "Mac locked"
        case .failed: "Couldn’t start Dive"
        case .wrongServer: "Different server"
        case .mail: "Email setup required"
        default: "Set up Tesla Dive"
        }
    }

    static func phase(for access: Access?, recording: Bool, unlocked: Bool, sharing: Bool,
                      accessible: Bool, voiceReady: Bool) -> Phase {
        if sharing || access?.status == "live" { return .sharing }
        guard let access else { return .unavailable }
        if access.status == "checking" { return .checking }
        if access.status == "unlocking" { return .unlocking }
        if access.status != "offline" { return .connecting }
        if access.differentServer == true { return .wrongServer }
        if !access.mailReady { return .mail }
        if !unlocked { return .locked }
        if !recording { return .permission }
        if !access.linked {
            if !accessible { return .accessibility }
            if !voiceReady { return .voice }
            return .link
        }
        if !access.connected { return .reconnecting }
        return .ready
    }
}

enum InstallerShortcut {
    // A quarantined app can run from a randomized read-only location instead of the DMG.
    // Only reveal a matching mounted installer. Never launch or copy another application.
    static func reveal(_ app: URL, mountedInstallers: () -> [URL],
                       select: (URL) -> Bool, openFolder: (URL) -> Bool) -> Bool {
        var target = app
        if app.pathComponents.contains("AppTranslocation") {
            let matches = mountedInstallers()
            if matches.count == 1 { target = matches[0] }
        }
        return select(target) || openFolder(target.deletingLastPathComponent())
    }

    static func mountedInstallers() -> [URL] {
        let files = FileManager.default
        let volumes = files.mountedVolumeURLs(includingResourceValuesForKeys: [.volumeIsReadOnlyKey],
                                              options: .skipHiddenVolumes) ?? []
        return volumes.compactMap { volume in
            guard volume.lastPathComponent.hasPrefix("Tesla Dive"),
                  (try? volume.resourceValues(forKeys: [.volumeIsReadOnlyKey]))?.volumeIsReadOnly == true,
                  (try? files.destinationOfSymbolicLink(atPath: volume.appendingPathComponent("Applications").path)) == "/Applications"
            else { return nil }
            let app = volume.appendingPathComponent(Bundle.main.bundleURL.lastPathComponent)
            return files.fileExists(atPath: app.path) ? app : nil
        }
    }
}

enum DiveAction {
    case finder, settings, cars, start, permission, account, accessibility, stop, retry, site, quit, voice, installVoice, enableVoice, restoreVoice, back
}

@MainActor final class SetupPanel: ObservableObject {
    let showsInDock: Bool

    init(showsInDock: Bool = true) {
        self.showsInDock = showsInDock
    }

    static func restore(_ window: SetupWindow, activate: () -> Void) {
        activate()
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
    }

    @Published var selection: DiveStatus.Step.ID?
    var current: DiveStatus.Step.ID { selection ?? status.suggested }

    func advance() {
        if let next = current.next { selection = next }
    }

    func run(_ id: DiveStatus.Step.ID) {
        switch status.phase {
        case .install, .checking, .connecting, .unlocking, .sharing, .locked: return
        default: break
        }
        selection = id
        let step = status.steps[id.rawValue]
        if let destination = step.destination { selection = destination }
        else if let action = step.action { perform(action) }
    }

    @Published var status = DiveStatus() {
        didSet {
            // Navigation never grants a permission. Advance only on observed completion.
            guard let selection else { return }
            let index = selection.rawValue
            if (status.online && !oldValue.online) || status.phase == .locked ||
                (status.phase != oldValue.phase && (status.phase == .starting || status.phase == .welcome)) {
                self.selection = nil
            } else if !oldValue.steps[index].done && status.steps[index].done {
                self.selection = status.online ? .online : selection.next
            }
        }
    }
    @Published var voice: VoiceState?
    @Published var voiceMessage: String?
    @Published var finderFailed = false
    var visible: Bool { window?.isVisible == true }
    var perform: (DiveAction) -> Void = { _ in }
    private var window: NSWindow?

    static func resource(_ name: String) -> NSImage? {
        guard let url = Bundle.main.resourceURL?.appendingPathComponent(name) else { return nil }
        return NSImage(contentsOf: url)
    }

    static let mark: NSImage = {
        let icon = resource("tesla-dive.svg") ?? NSImage(size: NSSize(width: 19, height: 15))
        icon.size = NSSize(width: 19, height: 15)
        icon.isTemplate = true
        return icon
    }()

    // Measure the full-bleed view without a title-bar inset. Construct the window
    // with its final style so AppKit never adds a second title-bar height.
    func makeWindow() -> NSWindow {
        let view = NSHostingView(rootView: SetupView(model: self))
        view.safeAreaRegions = []
        let size = view.fittingSize
        let panel = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                             styleMask: [.titled, .closable, .miniaturizable, .fullSizeContentView],
                             backing: .buffered, defer: false)
        panel.titlebarAppearsTransparent = true
        panel.titleVisibility = .hidden
        panel.title = "Tesla Dive"
        panel.backgroundColor = .windowBackgroundColor
        panel.isReleasedWhenClosed = false
        panel.isMovableByWindowBackground = true
        panel.contentView = view
        panel.setFrame(NSRect(origin: panel.frame.origin, size: size), display: false)
        return panel
    }

    func show(activate: Bool) {
        if window == nil {
            let panel = makeWindow()
            panel.center()
            window = panel
        }
        guard let window else { return }
        if activate {
            Self.restore(window) {
                if NSApp.isHidden { NSApp.unhide(nil) }
                NSApp.activate()
            }
        } else {
            window.orderFront(nil)
        }
    }
}

struct SetupView: View {
    @ObservedObject var model: SetupPanel
    private var status: DiveStatus { model.status }
    private static let icon = SetupPanel.resource("Dive.icns") ?? NSApp.applicationIconImage!
    private let blue = Color.blue

    var body: some View {
        VStack(spacing: 14) {
            Image(nsImage: Self.icon).resizable().frame(width: 56, height: 56).accessibilityHidden(true)
            if status.phase == .install {
                heading("Install Tesla Dive", "Drag Tesla Dive to Applications in Finder, then open it from Applications.")
                if model.finderFailed { Text("Open the disk image in Finder.").foregroundStyle(.secondary) }
                action("Show in Finder & Quit", .finder)
                Button("Quit") { model.perform(.quit) }.buttonStyle(.plain)
            } else if let voice = model.voice {
                voiceContent(voice)
            } else {
                content
            }
        }
        .padding(.horizontal, 26).padding(.top, 28).padding(.bottom, 18)
        .frame(width: 476, height: status.phase == .install ? 318 : 628)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(nsColor: .windowBackgroundColor).overlay(Color.primary.opacity(0.035)).ignoresSafeArea())
        .foregroundStyle(.primary).font(.system(size: 13)).tint(blue)
        .ignoresSafeArea()
    }

    private func heading(_ title: String, _ detail: String) -> some View {
        VStack(spacing: 6) {
            Text(title).font(.system(size: 22, weight: .bold)).tracking(-0.5)
            Text(detail).lineSpacing(2).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }.multilineTextAlignment(.center)
    }

    private func row(_ symbol: String, _ title: String, _ detail: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).font(.system(size: 17)).foregroundStyle(blue)
                .frame(width: 34, height: 34).background(blue.opacity(0.1), in: RoundedRectangle(cornerRadius: 9))
            VStack(alignment: .leading, spacing: 4) {
                Text(title).fontWeight(.semibold).lineLimit(1).truncationMode(.middle)
                Text(detail).font(.system(size: 12)).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }.padding(14).background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 14))
    }

    private func action(_ title: String, _ action: DiveAction) -> some View {
        Button { model.perform(action) } label: {
            Text(title).fontWeight(.medium).padding(.horizontal, 16).frame(height: 32)
                .foregroundStyle(.white).background(action == .stop ? Color.red : blue, in: Capsule())
                .contentShape(Capsule())
        }.buttonStyle(.plain)
    }

    @ViewBuilder private func voiceContent(_ voice: VoiceState) -> some View {
        Button("← Back to Dive") { model.perform(.back) }.buttonStyle(.plain).foregroundStyle(blue)
        switch voice {
        case .downloading:
            heading("Preparing Skydive Voice", "Downloading BlackHole 2ch directly from Existential Audio and checking its signature with macOS.")
            ProgressView().controlSize(.small)
            Text("Go back to cancel. Nothing will install without your approval.").foregroundStyle(blue)
        case .absent:
            heading("Driver unavailable", "Check your connection and retry to finish voice setup.")
            action("Try Download Again", .voice)
        case .verified:
            heading("Set up Skydive Voice", "Install the audio driver, then confirm the microphone input separately.")
            row("checkmark.shield", "BlackHole 2ch verified", "From Existential Audio. macOS will ask for approval and may require a restart.")
            row("mic", "Mac microphone input", "You’ll choose BlackHole 2ch after installation. You can restore your previous input later.")
            action("Open macOS Installer…", .installVoice)
        case .installing:
            heading("Continue in Installer", "Review the driver and approve installation in macOS. Dive will detect it automatically.")
            row("clock", "Waiting for BlackHole 2ch", "If you cancelled, go back to Dive and start setup again.")
        case .restart:
            heading("Driver installed", "BlackHole 2ch is on this Mac. If it doesn’t appear in Sound settings, restart your Mac and reopen Dive.")
            row("arrow.clockwise", "No need to reinstall", "Choose Set Up Skydive Voice again after restarting.")
        case .wrongOutput:
            heading("Choose an audio output", "In System Settings → Sound, select speakers or headphones for output. Keep BlackHole 2ch for input only.")
        case .available:
            heading("Enable Skydive Voice", "BlackHole 2ch is installed. Use it as the Mac’s microphone input to receive voice from your car.")
            action("Use BlackHole 2ch", .enableVoice)
        case .ready:
            heading("Voice is ready", "Open Skydive on this Mac. In your parked Tesla, turn on the microphone during a Dive session.")
            row("checkmark.circle.fill", "Mac input · BlackHole 2ch", "Your speakers or headphones stay selected for output.")
            action("Continue setup", .back)
            if UserDefaults.standard.string(forKey: "previousInput") != nil {
                Button("Restore Previous Audio Input") { model.perform(.restoreVoice) }
                    .buttonStyle(.plain).foregroundStyle(blue)
            }
        }
        if let message = model.voiceMessage {
            Text(message).foregroundStyle(blue).font(.callout).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func tileColor(_ id: DiveStatus.Step.ID) -> Color {
        switch id {
        case .service: .gray
        case .permission: .indigo
        case .accessibility: .blue
        case .voice: .orange
        case .link: .teal
        case .online: .green
        }
    }

    private func checklistRow(_ step: DiveStatus.Step) -> some View {
        let current = model.current == step.id
        let shape = RoundedRectangle(cornerRadius: 15, style: .continuous)
        return HStack(spacing: 8) {
            Button { model.selection = step.id } label: {
                HStack(spacing: 13) {
                    Image(systemName: step.symbol).font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(.white).frame(width: 32, height: 32)
                        .background(tileColor(step.id).gradient, in: RoundedRectangle(cornerRadius: 8))
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 5) {
                            Text(step.title).font(.system(size: 14, weight: .semibold))
                            if step.done {
                                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                            }
                        }
                        Text(step.detail).font(.system(size: 12)).foregroundStyle(.secondary)
                            .lineLimit(1).minimumScaleFactor(0.88).truncationMode(.middle)
                    }
                    Spacer(minLength: 0)
                }.padding(.leading, 14).frame(height: 58).contentShape(Rectangle())
            }.buttonStyle(.plain)
                .accessibilityLabel("Step \(step.id.rawValue + 1), \(step.title)")
                .accessibilityValue(step.done ? "Completed" : "Pending")
                .accessibilityAddTraits(current ? .isSelected : [])
            if let title = step.button {
                Button { model.run(step.id) } label: {
                    Text(title).font(.system(size: 12, weight: .medium))
                        .padding(.horizontal, 13).frame(height: 25)
                        .foregroundStyle(current ? Color.white : Color.primary)
                        .background(current ? blue : Color.primary.opacity(0.08), in: Capsule())
                        .contentShape(Capsule())
                }.buttonStyle(.plain).fixedSize().padding(.trailing, 14)
                    .accessibilityLabel("\(title), \(step.title)")
            }
        }
        .background {
            shape.fill(Color(nsColor: .controlBackgroundColor).opacity(0.82))
                .shadow(color: .black.opacity(0.09), radius: 5, y: 2)
        }
        .overlay(shape.strokeBorder(current && step.button == nil ? blue.opacity(0.6) : Color.primary.opacity(0.065))
            .allowsHitTesting(false))
        .accessibilityElement(children: .contain)
    }

    private var checklist: some View {
        let steps = status.steps
        return VStack(spacing: 15) {
            heading(status.title, "\(status.completed) of \(steps.count) complete · Choose any step.")
            VStack(spacing: 9) {
                ForEach(steps) { step in checklistRow(step) }
            }
            HStack(spacing: 14) {
                Button {
                    model.perform(.site)
                } label: {
                    Text((status.site.isEmpty ? Access.cloudApp : status.site)
                        .replacingOccurrences(of: "https://", with: "") + " ↗")
                        .lineLimit(1).truncationMode(.middle)
                }
                Spacer(minLength: 4)
                if status.managed && status.canConfigure {
                    Button("Settings…") { model.perform(.settings) }.help("Display and computer password")
                }
                if model.current == .accessibility {
                    Button("Recheck") { model.perform(.retry) }
                }
                if model.current.next != nil {
                    Button("Next →") { model.advance() }.help("Move on without changing permissions")
                }
            }.buttonStyle(.plain).foregroundStyle(blue).font(.system(size: 12, weight: .medium))
            if status.managed && status.canConfigure {
                Button { model.perform(.cars) } label: {
                    Label("My Cars · Optional", systemImage: "car.fill")
                }.buttonStyle(.plain).font(.system(size: 13, weight: .medium)).foregroundStyle(blue)
                    .help("Connect your Tesla or preview sample cars. You can skip this and use Dive normally.")
            } else {
                Text(model.showsInDock ? "Reopen from the Dock or menu bar." : "Reopen from Dive in the menu bar.")
                    .font(.system(size: 11)).foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder private var content: some View {
        switch status.phase {
        case .sharing, .connecting, .unlocking, .checking:
            heading(status.phase == .sharing ? "Sharing your screen" :
                        status.phase == .unlocking ? "Remote sign-in" :
                        status.phase == .checking ? "Waiting for password" : "Connecting…",
                    status.phase == .checking ? "Enter the computer password in your viewer. Your screen is still private." :
                    "End the session here or from the Dive menu.")
            row(status.phase == .checking ? "lock" : "record.circle", status.name, status.speaking ? "Voice active" : status.site)
            action(status.phase == .checking ? "Cancel Request" : "End Session", .stop)
        default:
            checklist
        }
    }
}
