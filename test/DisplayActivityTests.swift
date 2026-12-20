// SPDX-License-Identifier: GPL-3.0-only
import Foundation

@main struct DisplayActivityTests {
    @MainActor static func main() {
        var starts = 0
        var stops = 0
        let activity = DisplayActivity { mode in
            precondition(mode == .display)
            starts += 1
            return { stops += 1 }
        }

        // Disabled, no service, and an existing lock must all remain inactive.
        activity.update(enabled: false, serviceRunning: true, unlocked: true)
        activity.update(enabled: true, serviceRunning: false, unlocked: true)
        activity.update(enabled: true, serviceRunning: true, unlocked: false)
        precondition(starts == 0 && stops == 0)

        for _ in 0..<10 {
            activity.update(enabled: true, serviceRunning: true, unlocked: true)
        }
        precondition(starts == 1 && stops == 0)
        activity.update(enabled: true, serviceRunning: true, unlocked: false)
        precondition(starts == 1 && stops == 1)

        activity.update(enabled: true, serviceRunning: true, unlocked: true)
        activity.update(enabled: true, serviceRunning: false, unlocked: true)
        activity.update(enabled: true, serviceRunning: true, unlocked: true)
        activity.update(enabled: false, serviceRunning: true, unlocked: true)
        activity.update(enabled: true, serviceRunning: true, unlocked: true)
        activity.stop()
        activity.stop()
        precondition(starts == 4 && stops == starts)
        var modes: [DisplayActivity.Mode] = []
        var released = 0
        let login = DisplayActivity { mode in
            modes.append(mode)
            return { released += 1 }
        }
        login.update(enabled: false, serviceRunning: true, unlocked: false, waitingForLogin: true)
        login.update(enabled: true, serviceRunning: false, unlocked: false, waitingForLogin: true)
        precondition(modes.isEmpty)
        login.update(enabled: true, serviceRunning: true, unlocked: false, waitingForLogin: true)
        login.update(enabled: true, serviceRunning: true, unlocked: false, waitingForLogin: true)
        login.update(enabled: true, serviceRunning: true, unlocked: true)
        login.update(enabled: true, serviceRunning: true, unlocked: false, waitingForLogin: true)
        login.update(enabled: true, serviceRunning: true, unlocked: false)
        precondition(modes == [.system, .display, .system] && released == 3)
        print("Display assertion lifecycle verified using an in-memory substitute.")
    }
}
