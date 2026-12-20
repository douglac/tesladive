// SPDX-License-Identifier: GPL-3.0-only
import AppKit
import WebKit

@MainActor
final class Host: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
    private let url: URL
    private let base: String
    private let menuKey: String
    private let test: Bool
    private var browser: WKWebView?
    private var panel: NSWindow?
    private var capture: Capture?
    private lazy var layout = SingleDisplay(test: test)
    private var changingLayout = false
    private var voice: Voice?
    private var queuedSound = 0
    private var activity: NSObjectProtocol?
    private var watchdog: Timer?
    private var lastRequest = Date.distantPast
    private var streamID: String?
    private var lastClickID = 0
    private var lastScroll = -Double.infinity
    private var lastClick = -Double.infinity
    private var typing: RemoteTyping?
    private var discovery: Task<Bool, Never>?
    var viaLogin = false
    var locked = false
    var changed: (() -> Void)?
    var speaking = false
    var sharing: Bool { capture != nil }
    var available: Bool {
        if test { return true }
        guard !locked, let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
        return session["CGSSessionScreenIsLocked"] as? Bool != true
            && session["kCGSSessionOnConsoleKey"] as? Bool == true
            && session["kCGSessionLoginDoneKey"] as? Bool == true
    }
    // Fail closed on log-out, fast user switching and ambiguous console states.
    nonisolated static var signedInConsole: Bool {
        guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
        return session["kCGSSessionOnConsoleKey"] as? Bool == true
            && session["kCGSessionLoginDoneKey"] as? Bool == true
    }
    nonisolated static var lockedConsole: Bool {
        guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
        return session["CGSSessionScreenIsLocked"] as? Bool == true
            && session["kCGSSessionOnConsoleKey"] as? Bool == true
            && session["kCGSessionLoginDoneKey"] as? Bool == true
    }
    init(base: String, test: Bool, menuKey: String) {
        url = URL(string: base + "/mac")!
        self.base = base
        self.test = test
        self.menuKey = menuKey
    }
    var allowClicks: Bool { test || UserDefaults.standard.bool(forKey: RemoteClick.preferenceKey) }
    var allowTyping: Bool { test || UserDefaults.standard.bool(forKey: RemoteTyping.preferenceKey) }
    var typingAuthorized: Bool { test || (AXIsProcessTrusted() && CGPreflightPostEventAccess()) }
    private var typingReady: Bool {
        allowTyping && typingAuthorized && clickStatus == "ready" && Date().timeIntervalSince(lastRequest) < 3
    }
    func stopTyping() {
        discovery?.cancel()
        discovery = nil
        typing = nil
    }

    private func textInput(_ action: String, data: String) async -> Bool {
        guard let current = typing else { return false }
        let edit = action == "edit" ? RemoteEdit.parse(data) : nil
        guard (action == "edit" ? edit?.id : Int(data)) == current.id else { return false }
        guard action != "dismissInput", typingReady else {
            stopTyping()
            return false
        }
        let ok: Bool
        if action == "detectInput" {
            let task = Task { await current.detect() }
            discovery = task
            ok = await task.value
        } else {
            ok = await current.valid()
        }
        guard current === typing else { return false }
        guard ok, typingReady, edit.map(current.deliver) ?? true else {
            stopTyping()
            return false
        }
        return true
    }
    private var useScreenSharing: Bool { viaLogin && NSScreen.screens.count == 1 }
    var clickStatus: String {
        guard allowClicks, sharing, available, streamID != nil else { return "off" }
        if test { return "ready" }
        guard let target = capture?.displayTarget, !target.bounds.isEmpty,
            target == CapturedDisplay(layout.source ?? CGMainDisplayID())
        else { return "display" }
        return useScreenSharing || CGPreflightPostEventAccess() ? "ready" : "permission"
    }
    // Read only system UI identifiers, never window names or contents.
    private nonisolated static func desktopsVisible() -> Bool? {
        guard AXIsProcessTrusted() else { return nil }
        let modern = ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 27
        let owner = modern ? "com.apple.WindowManager" : "com.apple.dock"
        guard let pid = NSRunningApplication.runningApplications(withBundleIdentifier: owner).first?.processIdentifier
        else { return nil }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.15)
        var children: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXChildrenAttribute as CFString, &children) == .success,
              let groups = children as? [AXUIElement] else { return nil }
        return groups.contains { group in
            var identifier: CFTypeRef?
            return AXUIElementCopyAttributeValue(group, kAXIdentifierAttribute as CFString, &identifier) == .success
                && identifier as? String == (modern ? "mc.display" : "mc")
        }
    }
    private func showDesktops(_ data: String) -> String {
        let status = clickStatus
        guard status == "ready" else { return status }
        let now = ProcessInfo.processInfo.systemUptime
        guard let id = Int(data), id > lastClickID, now - lastClick >= 0.4,
            Date().timeIntervalSince(lastRequest) < 3 else { return "stale" }
        lastClickID = id
        lastClick = now
        stopTyping()
        if test { return "sent" }
        let missionControl = URL(fileURLWithPath: "/System/Applications/Mission Control.app")
        return NSWorkspace.shared.open(missionControl) ? "sent" : "unavailable"
    }
    private func click(_ json: String) async -> String {
        stopTyping()
        let status = clickStatus
        guard status == "ready", let streamID else { return status }
        let now = ProcessInfo.processInfo.systemUptime
        guard let point = RemoteClick.parse(json), point.id > lastClickID,
            (point.kind == "scroll" ? now - lastScroll >= 0.025 : now - lastClick >= 0.1), Date().timeIntervalSince(lastRequest) < 3
        else { return "stale" }
        lastClickID = point.id
        if point.kind == "scroll" { lastScroll = now } else { lastClick = now }
        // The synthetic host has no path to Screen Sharing or the event system.
        if test {
            if let kind = point.kind {
                print("Synthetic \(kind) received")
                fflush(stdout)
                return "sent"
            }
            typing = RemoteTyping(
                click: point, bounds: CGRect(x: 0, y: 0, width: 640, height: 360), synthetic: true)
            print("Synthetic click received")
            fflush(stdout)
            return "sent"
        }
        guard let bounds = capture?.displayTarget?.bounds else { return "display" }
        if useScreenSharing {
            guard
                let request = try? point.screenSharingRequest(
                    base: base, menuKey: menuKey, channel: streamID, bounds: bounds),
                let (_, response) = try? await URLSession.shared.data(for: request),
                (response as? HTTPURLResponse)?.statusCode == 200
            else { return "unavailable" }
        } else {
            guard CGPreflightPostEventAccess(), let events = point.mouseEvents(in: bounds)
            else { return "permission" }
            for event in events { event.post(tap: .cghidEventTap) }
        }
        if point.kind == nil, self.streamID == streamID, point.id == lastClickID, typingReady {
            typing = RemoteTyping(click: point, bounds: bounds, synthetic: false)
        }
        return "sent"
    }
    var availability: String {
        if test { return "online" }
        guard available else { return "locked" }
        return CGPreflightScreenCaptureAccess() ? "online" : "permission"
    }
    func open(show: Bool, refresh: Bool) {
        if browser == nil {
            let cfg = WKWebViewConfiguration()
            cfg.websiteDataStore = .nonPersistent()
            cfg.preferences.inactiveSchedulingPolicy = .none
            cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "dive")
            let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 970, height: 660), configuration: cfg)
            view.navigationDelegate = self
            browser = view
            view.load(URLRequest(url: url))
        } else if refresh && !sharing {
            browser?.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
        }
        guard show else { return }
        if panel == nil {
            let window = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 970, height: 660),
                styleMask: [.titled, .closable, .resizable, .miniaturizable],
                backing: .buffered, defer: false)
            window.title = "Tesla Dive"
            window.isReleasedWhenClosed = false
            window.contentView = browser
            window.center()
            panel = window
        }
        panel?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    func webView(
        _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        decisionHandler(
            navigationAction.request.url == url && navigationAction.targetFrame?.isMainFrame == true
                ? .allow : .cancel)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { stop() }
    func mute() {
        voice?.stop()
        voice = nil
        speaking = false
        changed?()
    }
    func stop() {
        stopTyping()
        watchdog?.invalidate()
        watchdog = nil
        capture?.stop()
        capture = nil
        layout.release()
        changingLayout = false
        streamID = nil
        if let activity { ProcessInfo.processInfo.endActivity(activity) }
        activity = nil
        mute()
    }
    private func disconnect(interrupted: Bool = false) {
        stop()
        browser?.evaluateJavaScript("window.diveStopped?.(\(interrupted))")
    }
    private func prepareCapture() -> Capture {
        let next = Capture(test: test)
        capture = next
        changed?()
        next.onFailure = { [weak self, weak next] in
            guard let self, let next, self.capture === next else { return }
            self.disconnect()
        }
        next.onSound = { [weak self, weak next] data in
            guard let self, let next, self.capture === next, self.queuedSound < 4, let view = self.browser
            else { return }
            self.queuedSound += 1
            view.evaluateJavaScript("window.diveAudio('" + data.base64EncodedString() + "')") {
                [weak self] _, _ in
                self?.queuedSound -= 1
            }
        }
        return next
    }
    private func setSingleDisplay(_ enable: Bool) async -> String {
        guard let current = capture, let streamID, available, !changingLayout,
              layout.status == (enable ? "ready" : "on") else { return "unavailable" }
        changingLayout = true
        stopTyping()
        current.stop()
        let next = prepareCapture()
        let changed = await layout.change(enable)
        guard capture === next, self.streamID == streamID else { return "unavailable" }
        let result = await next.start(displayID: layout.source)
        guard capture === next else { return "unavailable" }
        changingLayout = false
        guard result == "ready", available else {
            disconnect()
            return "unavailable"
        }
        lastRequest = Date()
        return changed ? layout.status : "unavailable"
    }
    private func start(channel: String?) async -> String {
        guard available, !sharing else { return "unavailable" }
        let next = prepareCapture()
        activity = ProcessInfo.processInfo.beginActivity(
            options: [.userInitiated, .idleSystemSleepDisabled],
            reason: "Tesla Dive screen sharing is active")
        lastRequest = Date()
        watchdog = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                if !self.available || !self.layout.intact {
                    self.disconnect()
                } else if Date().timeIntervalSince(self.lastRequest) > 12 {
                    self.disconnect(interrupted: true)
                }
            }
        }
        if layout.automatic && layout.status == "ready" && CGPreflightScreenCaptureAccess() {
            _ = await layout.change(true)
            guard capture === next else { return "unavailable" }
        }
        let result = await next.start(displayID: layout.source)
        guard capture === next else { return "unavailable" }
        if result != "ready" {
            stop()
        } else {
            streamID = channel
            lastClickID = 0
            lastScroll = -Double.infinity
            lastClick = -Double.infinity
            changed?()
        }
        return result
    }
    func userContentController(
        _ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard message.webView === browser, message.frameInfo.isMainFrame,
            message.frameInfo.request.url == url,
            let body = message.body as? [String: String], let action = body["action"]
        else {
            return replyHandler(nil, "Invalid origin")
        }
        switch action {
        case "start": Task { @MainActor in replyHandler(await start(channel: body["data"]), nil) }
        case "displayStatus": replyHandler(layout.status, nil)
        case "singleDisplay":
            let current = capture
            Task { @MainActor in
                guard let current, current === capture, let data = body["data"], ["on", "off"].contains(data)
                else { return replyHandler("unavailable", nil) }
                replyHandler(await setSingleDisplay(data == "on"), nil)
            }
        case "desktopsVisible":
            guard !test, sharing, available, allowClicks, let current = capture else {
                return replyHandler(nil, nil)
            }
            Task { @MainActor in
                let visible = await Task.detached(priority: .utility) { Host.desktopsVisible() }.value
                replyHandler(current === capture && sharing && allowClicks ? visible : nil, nil)
            }
        case "missionControl": replyHandler(showDesktops(body["data"] ?? ""), nil)
        case "clickStatus": replyHandler(clickStatus, nil)
        case "detectInput", "dismissInput", "checkInput", "edit":
            let current = capture
            Task { @MainActor in
                guard let current, current === capture, let data = body["data"]
                else { return replyHandler(false, nil) }
                replyHandler(await textInput(action, data: data), nil)
            }
        case "click":
            let current = capture
            Task { @MainActor in
                guard let current, current === capture, let data = body["data"]
                else { return replyHandler("off", nil) }
                replyHandler(await click(data), nil)
            }
        case "frame":
            lastRequest = Date()
            replyHandler(capture?.frame()?.base64EncodedString() ?? "", nil)
        case "voice":
            mute()
            if sharing && available {
                if test {
                    speaking = true
                } else {
                    let output = Voice()
                    if output.start() {
                        voice = output
                        speaking = true
                    } else {
                        output.stop()
                    }
                }
            }
            changed?()
            replyHandler(speaking, nil)
        case "pcm":
            guard sharing, speaking, let str = body["data"], str.count <= 2800,
                let data = Data(base64Encoded: str)
            else { return replyHandler(false, nil) }
            if test {
                if data.contains(where: { $0 != 0 }) {
                    print("PCM received")
                    fflush(stdout)
                }
                replyHandler(true, nil)
            } else {
                replyHandler(voice?.enqueue(data) ?? false, nil)
            }
        case "mute":
            mute()
            replyHandler(true, nil)
        case "stop":
            stop()
            replyHandler(true, nil)
        default: replyHandler(nil, "Invalid operation")
        }
    }
}
