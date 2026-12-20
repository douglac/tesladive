// SPDX-License-Identifier: GPL-3.0-only
import AppKit
import Sparkle

@MainActor final class Updates: NSObject, SPUUpdaterDelegate, NSMenuItemValidation {
    private var controller: SPUStandardUpdaterController?
    private var pendingInstall: (() -> Void)?
    private let busy: () -> Bool

    init(busy: @escaping () -> Bool) {
        self.busy = busy
    }

    func start() {
        guard controller == nil else { return }
        let controller = SPUStandardUpdaterController(
            startingUpdater: false, updaterDelegate: self, userDriverDelegate: nil)
        self.controller = controller
        controller.startUpdater()
    }

    func append(to menu: NSMenu) {
        guard controller != nil else { return }
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? ""
        let build = info?["CFBundleVersion"] as? String ?? ""
        let item = NSMenuItem(title: "Tesla Dive \(version) (\(build))", action: nil, keyEquivalent: "")
        let options = NSMenu()
        item.submenu = options
        menu.addItem(item)
        for (title, selector) in [
            ("Check for Updates…", #selector(check)),
            ("Check Automatically", #selector(toggleChecks)),
            ("Install Automatically on Quit", #selector(toggleInstall)),
        ] {
            options.addItem(withTitle: title, action: selector, keyEquivalent: "").target = self
        }
        menu.addItem(.separator())
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        guard let updater = controller?.updater else { return false }
        switch item.action {
        case #selector(check):
            return !busy() && updater.canCheckForUpdates
        case #selector(toggleChecks):
            item.state = updater.automaticallyChecksForUpdates ? .on : .off
            return true
        case #selector(toggleInstall):
            item.state = updater.automaticallyDownloadsUpdates ? .on : .off
            return updater.automaticallyChecksForUpdates
        default: return false
        }
    }

    @objc private func check() {
        guard !busy(), let updater = controller?.updater, updater.canCheckForUpdates else { return }
        updater.checkForUpdates()
    }

    @objc private func toggleChecks() {
        controller?.updater.automaticallyChecksForUpdates.toggle()
    }

    @objc private func toggleInstall() {
        controller?.updater.automaticallyDownloadsUpdates.toggle()
    }

    func updater(_ updater: SPUUpdater, mayPerform updateCheck: SPUUpdateCheck) throws {
        if busy() {
            throw NSError(domain: "TeslaDive.Updates", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: "End the session before checking for updates."])
        }
    }

    // An update may have started before a session came in.
    func updater(_ updater: SPUUpdater, shouldPostponeRelaunchForUpdate item: SUAppcastItem,
                 untilInvokingBlock installHandler: @escaping () -> Void) -> Bool {
        guard busy() else { return false }
        pendingInstall = installHandler
        return true
    }

    func resumeIfIdle() {
        guard !busy(), let install = pendingInstall else { return }
        pendingInstall = nil
        install()
    }
}
