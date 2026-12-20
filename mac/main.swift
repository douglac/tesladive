// SPDX-License-Identifier: GPL-3.0-only
import AppKit

@MainActor final class Menu: NSObject, NSApplicationDelegate {
    private let bar = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let menu = NSMenu()
    let presentation = DiveLaunch(arguments: CommandLine.arguments)
    private lazy var setup = SetupPanel(showsInDock: presentation.policy == .regular)
    private let computerSettings = ComputerSettings()

    private lazy var cars = CarsWindow()
    private var localCars: Bool {
        !attached && host.available && !host.sharing && (service == nil || state?.status == "offline")
    }
    @objc private func showCars() {
        guard localCars else { return }
        cars.show()
    }

    @objc private func showSettings() {
        guard !attached, let service, !host.sharing, state?.status == "offline" else { return }
        Task { await computerSettings.show(base: base, key: menuSession, service: service) }
    }
    private lazy var updates = Updates { [weak self] in
        guard let self else { return true }
        return self.host.sharing || (self.service != nil && self.state?.status != "offline")
    }
    private let permissions = PermissionHelper()
    private var state: Access?

    private var loading = false
    private var timer: Timer?
    private var service: Process?
    private var preparing: Process?
    private var preparationNote: String?
    private var starting = false
    private var startedAt = Date.distantPast
    private let verifyLocal = CommandLine.arguments.contains("--verify-local")
    private let attached = CommandLine.arguments.contains("--attached")
    private let parent = getppid()
    private let test = CommandLine.arguments.contains("--verify-stream")
    private let dedicatedOperator = CommandLine.arguments.contains("--fixed")
    private lazy var base = "http://127.0.0.1:" + (test ? "14879" : verifyLocal ? "14870" : dedicatedOperator ? "4768" : "4765")
    private lazy var host = Host(base: base, test: test, menuKey: menuSession)
    private var lastLaunch = Date.distantPast
    private var routeMessage: String?
    private var voiceDownload: Task<Void, Never>?
    private var voiceInstaller: VoiceInstaller?
    private var voiceDeadline: Date?
    private var lastVoiceState: VoiceState?
    private var previousMode = ""
    private var previousPermission = false
    private var previousClicks = ""
    private let menuSession = UUID().uuidString
    nonisolated static let loginKey = "AllowScreenSharingLogin"
    private var allowLogin: Bool {
        !test && !verifyLocal && !attached && UserDefaults.standard.bool(forKey: Self.loginKey)
    }
    private let display = DisplayActivity()
    private var displaySuspended = false
    private var keepDisplayAwake: Bool {
        !test && !verifyLocal && UserDefaults.standard.bool(forKey: DisplayActivity.preferenceKey)
    }

    @objc private func showSetup() {
        setup.show(activate: true)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        // A visible chat or permission helper is not a substitute for the setup window.
        if presentation.policy == .regular { showSetup() }
        return false
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        refreshPermissions()
    }

    private func refreshPermissions() {
        guard !test, !verifyLocal, setup.status.phase != .install else { return }
        permissions.dismiss()
        if service == nil && !attached {
            setup.status = beforeStart(setup.status.phase)
        } else {
            // Show the new AX result immediately, even if the next local poll is delayed.
            previousMode = ""
            if let state { render(state) }
            request("state")
        }
    }

    private func updateSetup(_ next: Access?, permission: Bool) {
        guard !test, !verifyLocal, attached || service != nil else { return }
        let status = DiveStatus.snapshot(
            next, recording: permission, unlocked: host.available, sharing: host.sharing,
            accessible: DivePermission.accessibility.granted, voiceReady: AudioRoute.ready,
            speaking: host.speaking, managed: !attached)
        if setup.status != status { setup.status = status }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let workspace = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.willSleepNotification, NSWorkspace.sessionDidResignActiveNotification] {
            workspace.addObserver(self, selector: #selector(interrupted), name: name, object: nil)
        }
        for name in [NSWorkspace.didWakeNotification, NSWorkspace.sessionDidBecomeActiveNotification] {
            workspace.addObserver(self, selector: #selector(resumed), name: name, object: nil)
        }
        DistributedNotificationCenter.default().addObserver(
            self, selector: #selector(interrupted),
            name: Notification.Name("com.apple.screenIsLocked"), object: nil)
        DistributedNotificationCenter.default().addObserver(
            self, selector: #selector(unlocked),
            name: Notification.Name("com.apple.screenIsUnlocked"), object: nil)
        host.changed = { [weak self] in
            guard let self else { return }
            self.render(self.state)
        }
        bar.menu = menu
        bar.button?.image = SetupPanel.mark
        bar.button?.imagePosition = .imageLeading
        bar.button?.toolTip = "Tesla Dive"
        setup.perform = { [weak self] action in
            guard let self else { return }
            switch action {
            case .voice: self.prepare()
            case .installVoice: self.installVoice()
            case .enableVoice: self.enableVoice()
            case .restoreVoice: self.restore()
            case .back: self.leaveVoiceSetup()
            case .start: self.cloud()
            case .site:
                if let url = URL(string: self.state?.viewerSite ?? Access.cloudApp) { NSWorkspace.shared.open(url) }
            case .settings: self.showSettings()
            case .cars: self.showCars()
            case .finder:
                guard self.setup.status.phase == .install, !self.test, !self.verifyLocal, !self.attached else { return }
                let shown = InstallerShortcut.reveal(
                    Bundle.main.bundleURL, mountedInstallers: InstallerShortcut.mountedInstallers,
                    select: { NSWorkspace.shared.selectFile($0.path, inFileViewerRootedAtPath: "") },
                    openFolder: { NSWorkspace.shared.open($0) })
                if shown { self.quit() } else { self.setup.finderFailed = true }
            case .quit: self.quit()
            case .permission: self.permissions.open(.screen)
            case .account: self.account()
            case .stop: self.stop()
            case .retry: self.refreshPermissions()
            case .accessibility: self.permissions.open(.accessibility)
            }
        }
        let volume = try? Bundle.main.bundleURL.resourceValues(forKeys: [.volumeIsReadOnlyKey])
        if !verifyLocal && !test && !attached {
            if volume?.volumeIsReadOnly == true {
                setup.status = DiveStatus(phase: .install)
                bar.button?.title = " Dive"
                item("Install Tesla Dive…", #selector(showSetup))
                item("Quit Tesla Dive", #selector(quit))
                if presentation.policy == .regular { setup.show(activate: false) }
                return
            }
            if volume?.volumeIsReadOnly == false { updates.start() }
        }
        if verifyLocal {
            launch(.local)
            DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
                self.service?.terminate()
                exit(1)
            }
        } else if attached {
            render(nil)
            request("state")
        } else if let mode = presentation.mode {
            launch(mode)
        } else {
            chooseMode()
            if presentation.policy == .regular { setup.show(activate: false) }
        }
        // Keep presence fresh during the local password dialog.
        let heartbeat = Timer(
            timeInterval: 0.7, target: self, selector: #selector(poll), userInfo: nil, repeats: true)
        RunLoop.main.add(heartbeat, forMode: .common)
        RunLoop.main.add(heartbeat, forMode: .modalPanel)
        timer = heartbeat
    }
    private func updateDisplay() {
        display.update(
            enabled: keepDisplayAwake,
            serviceRunning: attached || service?.isRunning == true,
            unlocked: !displaySuspended && host.available, waitingForLogin: allowLogin && Host.lockedConsole)
    }
    @objc private func toggleLogin() {
        UserDefaults.standard.set(!allowLogin, forKey: Self.loginKey)
        if !allowLogin { cancelUnlock() }
        updateDisplay()
        previousMode = ""
        render(state)
        if !allowLogin && (state?.status == "unlocking" || state?.viaLogin == true) { stop() }
        request("state")
    }
    private var canPrepare: Bool {
        allowLogin && host.available && !host.sharing && state?.status == "offline"
            && state?.connected == true && state?.linked == true && state?.prepared != true
            && CGPreflightScreenCaptureAccess() && service?.isRunning == true && preparing == nil
    }
    @objc private func prepareUnlock() {
        guard canPrepare else { return }
        preparationNote = nil
        defer {
            previousMode = ""
            render(state)
            request("state")
        }
        guard RemoteUnlock.screenSharingEnabled() else {
            preparationNote = "Enable Screen Sharing in System Settings"
            return
        }
        guard var input = RemoteUnlock.prompt(menu: menuSession) else { return }
        defer { input.resetBytes(in: input.indices) }
        guard canPrepare else { return }
        do {
            let paths = try servicePaths()
            preparing = try RemoteUnlock.start(&input, node: paths.node, runtime: paths.runtime) {
                [weak self] result in
                DispatchQueue.main.async {
                    guard let self, self.preparing != nil else { return }
                    self.preparing = nil
                    if result != 0 {
                        self.preparationNote =
                            result == 2
                            ? "Screen Sharing rejected the sign-in"
                            : "Check Screen Sharing and try again"
                    }
                    self.previousMode = ""
                    self.render(self.state)
                    self.request("state")
                }
            }
        } catch {
            preparationNote = "Could not prepare Screen Sharing"
        }
    }
    @objc private func cancelUnlock() {
        if preparing?.isRunning == true { preparing?.terminate() }
        preparing = nil
        preparationNote = nil
        if !attached && !test && !verifyLocal { request("unprepare") }
    }
    @objc private func toggleClicks() {
        host.stopTyping()
        UserDefaults.standard.set(!host.allowClicks, forKey: RemoteClick.preferenceKey)
        previousMode = ""
        render(state)
        request("state")
    }
    @objc private func toggleTyping() {
        host.stopTyping()
        UserDefaults.standard.set(!host.allowTyping, forKey: RemoteTyping.preferenceKey)
        previousMode = ""
        render(state)
    }
    @objc private func grantClicks() {
        if !CGRequestPostEventAccess() { permissions.open(.accessibility) }
    }
    @objc private func toggleDisplay() {
        UserDefaults.standard.set(!keepDisplayAwake, forKey: DisplayActivity.preferenceKey)
        updateDisplay()
        previousMode = ""
        render(state)
    }
    private func beforeStart(_ phase: DiveStatus.Phase) -> DiveStatus {
        DiveStatus(phase: phase, accessible: DivePermission.accessibility.granted,
                   recording: DivePermission.screen.granted, voiceReady: AudioRoute.ready)
    }
    @objc private func poll() {
        if !attached && !verifyLocal && !test && service == nil && setup.visible {
            let current = beforeStart(setup.status.phase)
            if current != setup.status { setup.status = current }
        }
        if attached && getppid() != parent { NSApp.terminate(nil) }
        if attached || service != nil {
            if !test && !verifyLocal { refreshVoice() }
            updateDisplay()
            request("state")
        }
    }
    func applicationWillTerminate(_ notification: Notification) {
        leaveVoiceSetup()
        display.stop()
        host.stop()
        if preparing?.isRunning == true { preparing?.terminate() }
        if service?.isRunning == true { service?.terminate() }
    }
    private func chooseMode(_ message: String = "Tesla Dive") {
        display.stop()
        if preparing?.isRunning == true { preparing?.terminate() }
        preparing = nil
        preparationNote = nil
        state = nil
        leaveVoiceSetup()
        updates.resumeIfIdle()
        menu.removeAllItems()
        bar.button?.title = " Dive"
        setup.status = beforeStart(message == "Tesla Dive" ? .welcome : .failed(message))
        item(message)
        item("Open Tesla Dive…", #selector(showSetup))
        item("My Cars…", #selector(showCars)).isEnabled = localCars
        menu.addItem(.separator())
        item("Use Tesla Dive Cloud", #selector(cloud))
        item("Connect to My Server", #selector(connect))
        menu.addItem(.separator())
        if let paths = try? servicePaths(),
            FileManager.default.isReadableFile(atPath: paths.root + "/.tunnel/tesla-dive.json")
        {
            item("Start Tesla Dive Cloud Tunnel", #selector(fixed))
        }
        item("Host on This Mac with Your Own HTTPS", #selector(selfHosted))
        item("Start Cloudflare Test Tunnel", #selector(quick))
        item("Use on This Mac Only", #selector(local))
        menu.addItem(.separator())
        updates.append(to: menu)
        item("Quit Tesla Dive", #selector(quit))
    }
    private struct Paths {
        let node: String
        let runtime: URL
        let root: String
    }

    private func servicePaths() throws -> Paths {
        let files = FileManager.default
        let node = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/node").path
        guard files.isExecutableFile(atPath: node), let resources = Bundle.main.resourceURL else {
            throw CocoaError(.fileNoSuchFile)
        }
        let runtime = resources.appendingPathComponent("runtime/mac.js")
        guard files.isReadableFile(atPath: runtime.path) else { throw CocoaError(.fileNoSuchFile) }

        if verifyLocal {
            return Paths(node: node, runtime: runtime, root: resources.path)
        }
        // Source builds retain the checkout's private state. A moved app stores it per user.
        let parent = Bundle.main.bundleURL.deletingLastPathComponent()
        let source = parent.deletingLastPathComponent()
        if parent.lastPathComponent == "artifacts",
            files.fileExists(atPath: source.appendingPathComponent("mac/build.sh").path)
        {
            return Paths(node: node, runtime: runtime, root: source.path)
        }
        let support = try files.url(
            for: .applicationSupportDirectory, in: .userDomainMask,
            appropriateFor: nil, create: true
        ).appendingPathComponent("Tesla Dive", isDirectory: true)
        try files.createDirectory(
            at: support, withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700])
        return Paths(node: node, runtime: runtime, root: support.path)
    }

    @objc func cloud() { launch(.cloud) }
    @objc func connect() { launch(.connect) }
    @objc func selfHosted() { launch(.selfHosted) }
    @objc func fixed() { launch(.fixed) }
    @objc func quick() { launch(.quick) }
    @objc func local() { launch(.local) }
    private func launch(_ mode: DiveLaunch.Mode) {
        guard service == nil, !attached else { return }
        do {
            let paths = try servicePaths()
            let task = Process()
            task.executableURL = URL(fileURLWithPath: paths.node)
            task.currentDirectoryURL = URL(fileURLWithPath: paths.root)
            task.arguments = [
                paths.runtime.path, "--no-menu", "--managed", verifyLocal ? "--verify-local" : mode.rawValue,
            ]
            task.environment = [
                // Only operator-run tunnel modes look for an external cloudflared.
                "PATH": mode == .quick || mode == .fixed
                    ? "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin" : "/usr/bin:/bin",
                "HOME": NSHomeDirectory(),
                "DIVE_MENU_SESSION": menuSession,
            ]
            if dedicatedOperator && mode == .fixed {
                task.environment?["DIVE_DEDICATED_OPERATOR"] = "1"
            }
            if mode != .cloud && mode != .agent && !verifyLocal {
                let names =
                    mode == .connect
                    ? ["DIVE_SERVER_URL"]
                    : [
                        "RESEND_API_KEY", "RESEND_FROM", "DIVE_EMAILS", "DIVE_SERVER_URL", "PUBLIC_ORIGIN",
                        "DIVE_LINK_KEY",
                    ]
                for name in names {
                    if let value = ProcessInfo.processInfo.environment[name] {
                        task.environment?[name] = value
                    }
                }
            }
            task.terminationHandler = { _ in
                DispatchQueue.main.async {
                    self.service = nil
                    let hint =
                        mode == .connect
                        ? "Check DIVE_SERVER_URL and the local port."
                        : mode == .cloud || mode == .agent
                            ? "Check the local port and your network connection."
                            : "Check the .env file, ports and tunnel."
                    self.chooseMode("Service stopped. " + hint)
                }
            }
            try task.run()
            startedAt = Date()
            starting = mode != .local
            service = task
            updateDisplay()
            menu.removeAllItems()
            if !verifyLocal && !test { setup.status = beforeStart(.starting) }
            item("Starting…")
            item("Open Tesla Dive…", #selector(showSetup))
            updates.append(to: menu)
            item("Quit Tesla Dive", #selector(quit))
        } catch { chooseMode("Reinstall Tesla Dive from the disk image and try again.") }
    }
    private func request(_ action: String) {
        if !attached && service == nil { return }
        if loading && action == "state" { return }
        loading = true
        var request = URLRequest(url: URL(string: base + "/" + action)!)
        request.httpMethod = "POST"
        request.timeoutInterval = 3
        request.setValue(base, forHTTPHeaderField: "Origin")
        request.setValue("local", forHTTPHeaderField: "X-Dive")
        if !attached && (action == "state" || action == "unprepare") {
            request.setValue(menuSession, forHTTPHeaderField: "X-Dive-Menu")
        }
        if action == "state" {
            if allowLogin && Host.signedInConsole {
                request.setValue("on", forHTTPHeaderField: "X-Dive-Prepare")
            }
            if host.allowClicks { request.setValue("on", forHTTPHeaderField: "X-Dive-Clicks") }
            let login = allowLogin && Host.lockedConsole && CGPreflightScreenCaptureAccess()
            request.setValue(
                login ? "unlockable" : host.availability, forHTTPHeaderField: "X-Dive-Availability")
        }
        URLSession.shared.dataTask(with: request) { data, _, _ in
            let result = data.flatMap { try? JSONDecoder().decode(Access.self, from: $0) }
            DispatchQueue.main.async {
                self.loading = false
                if !self.attached && self.service == nil { return }
                if self.starting && result?.site.hasPrefix("https://") != true {
                    if Date().timeIntervalSince(self.startedAt) > 10 {
                        self.updateSetup(nil, permission: DivePermission.screen.granted)
                    }
                    return
                }
                self.starting = false
                if result?.status == "requested", Date().timeIntervalSince(self.lastLaunch) > 4 {
                    self.lastLaunch = Date()
                    self.cars.close()
                    self.host.viaLogin = result?.viaLogin == true
                    self.host.open(show: false, refresh: true)
                }
                if result?.status == "offline" || result?.status == "checking" {
                    self.lastLaunch = .distantPast
                    if self.host.sharing { self.host.stop() }
                }
                self.render(result)
                if self.verifyLocal, result?.site == self.base, result?.status == "offline",
                    self.service?.isRunning == true, self.menu.items.count >= 4
                {
                    print("Menu and local service connected.")
                    NSApp.terminate(nil)
                }
            }
        }.resume()
    }
    @discardableResult
    private func item(_ title: String, _ action: Selector? = nil) -> NSMenuItem {
        let option = NSMenuItem(title: title, action: action, keyEquivalent: "")
        option.target = self
        menu.addItem(option)
        return option
    }
    private func render(_ next: Access?) {
        let mode = host.speaking ? "voice" : host.sharing ? "screen" : "idle"
        let permission = test || CGPreflightScreenCaptureAccess()
        updateSetup(next, permission: permission)
        let clicks = host.clickStatus
        if menu.items.count > 0 && next == state && previousMode == mode && previousPermission == permission
            && previousClicks == clicks
        {
            return
        }
        previousMode = mode
        previousClicks = clicks
        previousPermission = permission
        state = next
        if !localCars { cars.close() }
        if !canConfigureVoice { leaveVoiceSetup() }
        updates.resumeIfIdle()
        let live = host.sharing || next?.status == "live"
        bar.button?.title =
            next?.status == "unlocking"
            ? "🔐 Dive · Sign-in"
            : host.speaking
                ? "🔴 Dive · Voice"
                : live
                    ? (clicks == "ready" ? "🔴 Dive · Clicks" : "🔴 Dive")
                    : next?.prepared == true ? "🔐 Dive · Ready" : " Dive"
        bar.button?.toolTip = "Tesla Dive"
        menu.removeAllItems()
        item("Open Tesla Dive…", #selector(showSetup))
        item("My Cars…", #selector(showCars)).isEnabled = localCars
        menu.addItem(.separator())
        if let access = next {
            if !attached && !verifyLocal && !test {
                item("Settings…", #selector(showSettings)).isEnabled = !live && access.status == "offline"
            }
            let idle: String
            if access.differentServer == true {
                idle = "Linked to a different server"
            } else if !access.mailReady {
                idle = "Set up Resend"
            } else if !access.linked {
                idle = "Link this Mac"
            } else if !access.connected {
                idle = "Reconnecting"
            } else {
                idle = permission ? "Ready" : "Screen recording permission required"
            }
            let label = [
                "checking": "Waiting for computer password",
                "offline": idle, "requested": "Connecting", "pairing": "Connecting", "live": "Sharing",
                "unlocking": "Remote sign-in in progress",
            ]
            item("Tesla Dive · " + (label[access.status] ?? "Connecting"))
            if access.viaLogin == true {
                item("Local Screen Sharing active")
            }
            if live { item(clicks == "ready" ? "Remote clicks allowed" : "View only") }
            if live && clicks == "ready" && host.allowTyping && host.typingAuthorized {
                item("Remote typing allowed")
            }
            item(access.viewerSite)
            if access.linked { item(access.name) }
            menu.addItem(.separator())
            if !permission { item("Allow Screen Recording", #selector(permissionRequest)) }
            if live { item("Open Chat", #selector(showMac)) }
            if access.status != "offline" { item("End Session", #selector(stop)) }
            if access.differentServer == true {
                item("Unlink this Mac from the previous server first.")
            } else {
                item(access.linked ? "My Computers" : "Sign In and Link This Mac", #selector(account))
            }
            item("Copy Address", #selector(copyLink))
            if access.linked {
                menu.addItem(.separator())
                item("Unlink This Mac", #selector(unlink))
            }
            if !test && !verifyLocal {
                menu.addItem(.separator())
                if let routeMessage { item(routeMessage) }
                if AudioRoute.ready {
                    item("Mac input · BlackHole 2ch")
                    if UserDefaults.standard.string(forKey: "previousInput") != nil && !host.speaking {
                        item("Restore Previous Audio Input", #selector(restore))
                    }
                } else if canConfigureVoice {
                    item("Set Up Skydive Voice…", #selector(prepare))
                } else {
                    item("End the session to set up voice")
                }
            }
        } else {
            item("Tesla Dive · Disconnected")
        }
        if !test && !verifyLocal {
            menu.addItem(.separator())
            let clicks = item("Allow Remote Clicks", #selector(toggleClicks))
            clicks.state = host.allowClicks ? .on : .off
            clicks.toolTip = "Anyone viewing your live screen can click, scroll and drag on your Mac."
            let typing = item("Allow Remote Typing", #selector(toggleTyping))
            typing.state = host.allowTyping ? .on : .off
            typing.toolTip =
                "Viewers can type in editable fields they click. Requires remote clicks and Accessibility."
            if host.allowClicks && !CGPreflightPostEventAccess() {
                let permission = item("Allow Clicks Without VNC…", #selector(grantClicks))
                permission.toolTip = "Grant Accessibility access for sessions started on an unlocked Mac."
            } else if host.allowClicks && host.allowTyping && !host.typingAuthorized {
                item("Allow Accessibility for Typing…", #selector(grantTyping))
            }
            if !attached {
                let login = item("Allow Remote Unlock via VNC (Experimental)", #selector(toggleLogin))
                login.state = allowLogin ? .on : .off
                login.toolTip =
                    "Prepare a local Screen Sharing connection before locking this Mac."
                if allowLogin {
                    if next?.prepared == true {
                        item("Remote unlock ready · Screen Sharing active")
                        item("Cancel Remote Unlock", #selector(cancelUnlock))
                    } else if preparing != nil {
                        item("Preparing remote unlock…")
                        item("Cancel Remote Unlock", #selector(cancelUnlock))
                    } else if next?.status == "offline" {
                        if let preparationNote { item(preparationNote) }
                        if canPrepare {
                            item("Prepare Remote Unlock…", #selector(prepareUnlock))
                        } else {
                            item("Link and unlock this Mac to prepare")
                        }
                    }
                }
            }
            let active = item("Keep Display Awake While Dive Is Running", #selector(toggleDisplay))
            active.state = keepDisplayAwake ? .on : .off
            active.toolTip = "Prevents idle sleep. Keep your Mac in a secure location."
        }
        menu.addItem(.separator())
        updates.append(to: menu)
        item("Quit Tesla Dive", #selector(quit))
    }
    @objc private func grantTyping() {
        permissions.open(.accessibility)
    }
    @objc func permissionRequest() {
        if !CGRequestScreenCaptureAccess() { permissions.open(.screen) }
    }
    private var canConfigureVoice: Bool {
        !test && !verifyLocal && !host.sharing && !host.speaking && state?.status == "offline"
    }

    private func cancelVoiceDownload() {
        voiceDownload?.cancel()
        voiceDownload = nil
        voiceInstaller = nil
    }

    private func leaveVoiceSetup() {
        cancelVoiceDownload()
        voiceDeadline = nil
        if setup.voice != nil { setup.voice = nil }
        if setup.voiceMessage != nil { setup.voiceMessage = nil }
    }

    @objc func prepare() {
        guard canConfigureVoice, host.available else { return }
        setup.show(activate: true)
        guard voiceDownload == nil else { return }
        setup.voiceMessage = nil
        let voice = AudioRoute.state(waiting: voiceDeadline != nil)
        setup.voice = voice
        guard voice == .absent else { return }
        if voiceInstaller != nil {
            setup.voice = .verified
            return
        }
        setup.voice = .downloading
        voiceDownload = Task { [weak self] in
            do {
                let driver = try await VoiceInstaller.fetch()
                guard !Task.isCancelled, let self else { return }
                self.voiceDownload = nil
                guard self.canConfigureVoice, self.host.available, self.setup.visible,
                      self.setup.voice == .downloading else {
                    self.leaveVoiceSetup()
                    return
                }
                self.voiceInstaller = driver
                self.refreshVoice()
            } catch {
                guard !Task.isCancelled, let self else { return }
                self.voiceDownload = nil
                self.refreshVoice()
                if self.setup.voice == .absent {
                    self.setup.voiceMessage = error is URLError
                        ? "Check your connection and try again."
                        : "The driver did not pass verification. Nothing was installed."
                }
            }
        }
    }

    private func refreshVoice() {
        if setup.voice != nil && (!setup.visible || !canConfigureVoice || !host.available) {
            leaveVoiceSetup()
        }
        if let deadline = voiceDeadline, Date() >= deadline { voiceDeadline = nil }
        var voice = AudioRoute.state(waiting: voiceDeadline != nil)
        if lastVoiceState != voice {
            lastVoiceState = voice
            previousMode = ""
            routeMessage = nil
        }
        guard setup.voice != nil else { return }
        if voice == .absent {
            if voiceDownload != nil { voice = .downloading }
            else if voiceInstaller != nil { voice = .verified }
        } else if voice != .installing {
            cancelVoiceDownload()
        }
        if setup.voice != voice {
            setup.voiceMessage = nil
            setup.voice = voice
        }
        // Detect installation, but changing the system input requires a separate click.
        if voice == .available || voice == .ready || voice == .wrongOutput {
            voiceDeadline = nil
        }
    }

    private func installVoice() {
        guard canConfigureVoice, setup.voice == .verified, let driver = voiceInstaller,
              voiceDeadline == nil else { return }
        let opened = driver.open(state: AudioRoute.state(waiting: false), allowed: host.available) {
            [weak self] package in
            guard let self else { return }
            self.voiceDeadline = Date().addingTimeInterval(300)
            self.setup.voice = .installing
            self.setup.voiceMessage = nil
            let installer = URL(fileURLWithPath: "/System/Library/CoreServices/Installer.app")
            NSWorkspace.shared.open([package], withApplicationAt: installer, configuration: .init()) {
                [weak self] application, error in
                Task { @MainActor in
                    if let application, error == nil {
                        // Installer may still be reading the package after Dive's panel closes.
                        while !Task.isCancelled && !application.isTerminated {
                            try? await Task.sleep(for: .seconds(2))
                        }
                        withExtendedLifetime(driver) {}
                    }
                    guard let self, self.voiceInstaller === driver, self.setup.voice == .installing else { return }
                    self.voiceDeadline = nil
                    self.refreshVoice()
                    if error != nil { self.setup.voiceMessage = "Couldn’t open macOS Installer. Try again." }
                }
            }
        }
        if !opened {
            cancelVoiceDownload()
            refreshVoice()
            if setup.voice == .absent { setup.voiceMessage = "Couldn’t verify the installer. Try again." }
        }
    }

    private func enableVoice() {
        guard canConfigureVoice, host.available, setup.voice == .available else { return }
        voiceDeadline = nil
        setup.voiceMessage = AudioRoute.prepare() ? nil : "Check your input in System Settings → Sound."
        refreshVoice()
    }

    @objc func restore() {
        guard !host.speaking else { return }
        voiceDeadline = nil
        let restored = AudioRoute.restore()
        refreshVoice()
        routeMessage = restored ? "Audio input restored" : "Check the audio input in System Settings"
        if setup.voice != nil { setup.voiceMessage = routeMessage }
        previousMode = ""
        request("state")
    }
    @objc func resumed() {
        displaySuspended = false
        updateDisplay()
    }
    @objc func unlocked() {
        host.locked = false
        resumed()
        request("state")
    }
    @objc func interrupted(_ notification: Notification) {
        cars.close()
        leaveVoiceSetup()
        displaySuspended = true
        display.stop()
        if notification.name.rawValue == "com.apple.screenIsLocked" { host.locked = true }
        if notification.name == NSWorkspace.willSleepNotification
            || notification.name == NSWorkspace.sessionDidResignActiveNotification
        {
            cancelUnlock()
        }
        stop()
    }
    @objc func account() {
        guard let site = state?.viewerSite, let url = URL(string: site) else { return }
        NSWorkspace.shared.open(url)
    }
    @objc func unlink() {
        cancelUnlock()
        host.stop()
        request("unlink")
    }
    @objc func stop() {
        host.stop()
        request("stop")
    }
    @objc func quit() { NSApp.terminate(nil) }
    @objc func copyLink() {
        guard let access = state else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(access.viewerSite, forType: .string)
    }
    @objc func showMac() {
        host.open(show: true, refresh: state?.status == "offline")
    }
}

if CommandLine.arguments.dropFirst().first == "--temporary-mirror" {
    MainActor.assumeIsolated { SingleDisplay.runWorker(CommandLine.arguments) }
}

if CommandLine.arguments.contains("--check-setup") {
    print("ScreenCaptureKit authorized:", CGPreflightScreenCaptureAccess())
    print("BlackHole 2ch available:", AudioRoute.device != nil)
    print("Virtual input selected:", AudioRoute.ready)
    print("Keep display awake:", UserDefaults.standard.bool(forKey: DisplayActivity.preferenceKey))
    print("VNC unlock:", UserDefaults.standard.bool(forKey: Menu.loginKey))
    print("Remote clicks:", UserDefaults.standard.bool(forKey: RemoteClick.preferenceKey))
    print("Clicks without VNC authorized:", CGPreflightPostEventAccess())
    print("Remote typing:", UserDefaults.standard.bool(forKey: RemoteTyping.preferenceKey))
    print("Accessibility authorized:", AXIsProcessTrusted())
    print("Console locked:", Host.lockedConsole)
    exit(0)
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = Menu()
    app.setActivationPolicy(delegate.presentation.policy)
    app.delegate = delegate
    withExtendedLifetime(delegate) { app.run() }
}
