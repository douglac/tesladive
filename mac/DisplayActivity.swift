// SPDX-License-Identifier: GPL-3.0-only
import Foundation

/// Local opt-in. Never wakes the display, simulates input, or changes a lock policy.
@MainActor final class DisplayActivity {
    nonisolated static let preferenceKey = "KeepDisplayAwake"
    enum Mode { case display, system }
    typealias Release = () -> Void
    private let acquire: (Mode) -> Release
    private var mode: Mode?
    private var release: Release?

    init(
        acquire: @escaping (Mode) -> Release = { mode in
            let process = ProcessInfo.processInfo
            var options: ProcessInfo.ActivityOptions = [.idleSystemSleepDisabled]
            if mode == .display { options.insert(.idleDisplaySleepDisabled) }
            let token = process.beginActivity(
                options: options,
                reason: mode == .display
                    ? "Keeping the display awake while Tesla Dive is running"
                    : "Tesla Dive waiting for sign-in while the screen is locked")
            return { process.endActivity(token) }
        }
    ) {
        self.acquire = acquire
    }

    func update(enabled: Bool, serviceRunning: Bool, unlocked: Bool, waitingForLogin: Bool = false) {
        guard enabled && serviceRunning && (unlocked || waitingForLogin) else {
            stop()
            return
        }
        let next: Mode = unlocked ? .display : .system
        if next == mode { return }
        stop()
        mode = next
        release = acquire(next)
    }

    func stop() {
        release?()
        release = nil
        mode = nil
    }
}
