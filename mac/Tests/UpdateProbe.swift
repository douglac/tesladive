// SPDX-License-Identifier: GPL-3.0-only
import AppKit
import Sparkle

@main @MainActor final class UpdateProbe: NSObject, SPUUpdaterDelegate {
    func updater(_ updater: SPUUpdater, didFindValidUpdate item: SUAppcastItem) {
        var active = true
        let gate = Updates { active }
        var resumed = 0
        let postponed = gate.updater(updater, shouldPostponeRelaunchForUpdate: item) { resumed += 1 }
        gate.resumeIfIdle()
        precondition(postponed && resumed == 0)
        active = false
        gate.resumeIfIdle()
        gate.resumeIfIdle()
        precondition(resumed == 1)
        print("available", item.versionString)
        exit(0)
    }

    func updaterDidNotFindUpdate(_ updater: SPUUpdater) {
        print("current")
        exit(0)
    }

    func updater(_ updater: SPUUpdater, didAbortWithError error: Error) {
        print("rejected", (error as NSError).code)
        exit(0)
    }

    static func main() throws {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let probe = UpdateProbe()
        let controller = SPUStandardUpdaterController(
            startingUpdater: false, updaterDelegate: probe, userDriverDelegate: nil)
        let updater = controller.updater
        let gate = Updates(busy: { true })
        precondition(gate.responds(to: NSSelectorFromString("updater:mayPerformUpdateCheck:error:")))
        precondition(gate.responds(to: NSSelectorFromString("updater:shouldPostponeRelaunchForUpdate:untilInvokingBlock:")))
        do {
            try gate.updater(updater, mayPerform: SPUUpdateCheck(rawValue: 1)!)
            fatalError("Background check allowed during a session")
        } catch {
            precondition((error as NSError).domain == "TeslaDive.Updates")
        }
        try updater.start()
        updater.checkForUpdateInformation()
        DispatchQueue.main.asyncAfter(deadline: .now() + 12) { exit(2) }
        withExtendedLifetime((probe, controller)) { app.run() }
    }
}
