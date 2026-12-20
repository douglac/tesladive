// SPDX-License-Identifier: GPL-3.0-only
import SwiftUI

enum DivePermission {
    case screen, accessibility

    var title: String { self == .screen ? "Screen Recording" : "Accessibility" }
    var symbol: String { self == .screen ? "display" : "accessibility" }
    var reason: String {
        self == .screen ? "Shows your Mac screen in your Tesla." : "Lets you click and type on your Mac from the car."
    }
    var settings: URL {
        let pane = self == .screen ? "Privacy_ScreenCapture" : "Privacy_Accessibility"
        return URL(string: "x-apple.systempreferences:com.apple.preference.security?" + pane)!
    }
    var granted: Bool {
        // Event posting is checked separately at the point of use by Host.
        self == .screen ? CGPreflightScreenCaptureAccess() : AXIsProcessTrusted()
    }
}

// Send a Finder-compatible file URL, never a movable file or an image attachment.
final class AppDragSource: NSView, NSDraggingSource {
    override var mouseDownCanMoveWindow: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
    var onDrag: () -> Void = {}
    override func mouseDown(with event: NSEvent) { onDrag() }

    static func item(for app: URL) -> NSDraggingItem {
        NSDraggingItem(pasteboardWriter: app as NSURL)
    }

    override func mouseDragged(with event: NSEvent) {
        let app = Bundle.main.bundleURL
        guard app.pathExtension == "app" else { return }
        let drag = Self.item(for: app)
        let point = convert(event.locationInWindow, from: nil)
        drag.setDraggingFrame(NSRect(x: point.x - 32, y: point.y - 32, width: 64, height: 64),
                              contents: NSWorkspace.shared.icon(forFile: app.path))
        beginDraggingSession(with: [drag], event: event, source: self)
    }

    func draggingSession(_ session: NSDraggingSession,
                         sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        context == .outsideApplication ? .copy : []
    }
}

private struct DragSurface: NSViewRepresentable {
    let onDrag: () -> Void
    func makeNSView(context: Context) -> AppDragSource { AppDragSource() }
    func updateNSView(_ view: AppDragSource, context: Context) { view.onDrag = onDrag }
}

// Keep window movement separate from the file drag and the close button.
private final class TitleDragView: NSView {
    var onMove: () -> Void = {}
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
    override func mouseDown(with event: NSEvent) {
        onMove()
        window?.performDrag(with: event)
    }
}

private struct TitleDragSurface: NSViewRepresentable {
    let onMove: () -> Void
    func makeNSView(context: Context) -> TitleDragView { TitleDragView() }
    func updateNSView(_ view: TitleDragView, context: Context) { view.onMove = onMove }
}

struct PermissionCard: View {
    let permission: DivePermission
    let icon: NSImage
    let dismiss: () -> Void
    var interactive = true
    var onMove: () -> Void = {}
    private let blue = Color.blue

    var body: some View {
        VStack(spacing: 14) {
            HStack {
                HStack(spacing: 8) {
                    Image(systemName: "line.3.horizontal").foregroundStyle(.secondary)
                    Text(permission.title).font(.system(size: 14, weight: .semibold))
                    Spacer(minLength: 0)
                }.frame(height: 26)
                    .overlay { if interactive { TitleDragSurface(onMove: onMove) } }
                    .help("Drag here to move this window")
                Button(action: dismiss) { Image(systemName: "xmark.circle.fill").font(.title3) }
                    .buttonStyle(.plain).accessibilityLabel("Close permission helper")
            }
            VStack(spacing: 3) {
                Image(nsImage: icon).resizable().frame(width: 76, height: 76)
                Text("Drag Tesla Dive").fontWeight(.semibold)
            }
            .padding(.bottom, 13).padding(.top, 4).frame(maxWidth: .infinity)
            .background(blue.opacity(0.09), in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(blue.opacity(0.7),
                       style: StrokeStyle(lineWidth: 1, dash: [5, 4])))
            .overlay { if interactive { DragSurface(onDrag: onMove) } }
            .foregroundStyle(blue)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Drag Tesla Dive into the permissions list or use the plus button in Settings")
            Text("Already listed? Turn it on.").font(.system(size: 12)).foregroundStyle(.secondary)
        }
        .font(.system(size: 13)).padding(16).frame(width: 254)
        .background(Color(nsColor: .windowBackgroundColor).overlay(Color.primary.opacity(0.035)))
        .clipShape(RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Color.primary.opacity(0.1)).allowsHitTesting(false))
    }
}

@MainActor final class PermissionHelper {
    // Window bounds use a top-left origin on the primary screen. No window contents,
    // titles, accessibility APIs or screenshots are needed.
    private static func settingsFrame() -> CGRect? {
        guard let pid = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences").first?.processIdentifier,
              let top = NSScreen.screens.first?.frame.maxY,
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                       kCGNullWindowID) as? [[String: Any]]
        else { return nil }
        for window in windows {
            guard window[kCGWindowOwnerPID as String] as? pid_t == pid,
                  window[kCGWindowLayer as String] as? Int == 0,
                  let dict = window[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: dict),
                  rect.width >= 400, rect.height >= 300 else { continue }
            return CGRect(x: rect.minX, y: top - rect.maxY, width: rect.width, height: rect.height)
        }
        return nil
    }

    static func origin(size: CGSize, visible: CGRect, settings: CGRect?) -> CGPoint {
        let gap: CGFloat = 12
        let low = visible.minX + gap, high = visible.maxX - size.width - gap
        var x = low
        var y = visible.midY - size.height / 2
        if let settings {
            // Prefer the sidebar side. On narrow screens leave the permission list exposed.
            if settings.minX - gap - size.width >= low { x = settings.minX - gap - size.width }
            else if settings.maxX + gap <= high { x = settings.maxX + gap }
            y = settings.maxY - size.height
        }
        return CGPoint(x: max(low, min(x, high)), y: max(visible.minY + gap, min(y, visible.maxY - size.height - gap)))
    }

    private func position(_ panel: NSPanel, beside settings: CGRect?) {
        let screen = settings.flatMap { rect in
            NSScreen.screens.first { $0.frame.contains(CGPoint(x: rect.midX, y: rect.midY)) }
        } ?? NSScreen.main
        guard let visible = screen?.visibleFrame else { return }
        panel.setFrameOrigin(Self.origin(size: panel.frame.size, visible: visible, settings: settings))
    }

    private var positioning = false
    private var panel: NSPanel?
    private var timer: Timer?

    func dismiss() {
        timer?.invalidate()
        timer = nil
        panel?.orderOut(nil)
        panel = nil
    }

    func open(_ permission: DivePermission) {
        dismiss()
        guard NSWorkspace.shared.open(permission.settings), !permission.granted else { return }
        let card = PermissionCard(permission: permission, icon: NSApp.applicationIconImage,
                                  dismiss: { [weak self] in self?.dismiss() },
                                  onMove: { [weak self] in self?.positioning = false })
        let view = NSHostingView(rootView: card)
        let size = view.fittingSize
        let panel = NSPanel(contentRect: NSRect(origin: .zero, size: size),
                            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.contentView = view
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.isMovableByWindowBackground = false
        panel.hidesOnDeactivate = false
        panel.level = .floating
        panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        position(panel, beside: nil)
        positioning = true
        // Settings may still be launching or resizing. Never undo a manual move.
        for delay in [0.2, 0.6, 1.4, 2.4] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self, weak panel] in
                guard let self, let panel, self.panel === panel, self.positioning,
                      let rect = Self.settingsFrame() else { return }
                self.position(panel, beside: rect)
            }
        }
        self.panel = panel
        panel.orderFrontRegardless()
        // Dropping only adds the app to Settings. Only macOS can confirm consent.
        let expiry = Date().addingTimeInterval(180)
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] timer in
            MainActor.assumeIsolated {
                guard let self else { timer.invalidate(); return }
                if permission.granted || Date() >= expiry { self.dismiss() }
            }
        }
    }
}
