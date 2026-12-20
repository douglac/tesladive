// SPDX-License-Identifier: GPL-3.0-only
import AppKit

@main struct SingleDisplayTests {
    @MainActor static func main() async {
        let small = DiveScreen(id: 9, key: "small", name: "Panel", builtIn: false, area: 800 * 600)
        let big = DiveScreen(id: 8, key: "big", name: "Panel", builtIn: false, area: 2560 * 1440)
        let laptop = DiveScreen(id: 7, key: "internal", name: "Laptop", builtIn: true, area: 1440 * 900)
        precondition(DiveScreen.preferred([], key: nil) == nil)
        precondition(DiveScreen.preferred([big, small], key: nil)?.id == 9)
        precondition(DiveScreen.preferred([big, small, laptop], key: "missing")?.id == 7)
        precondition(DiveScreen.preferred([big, small, laptop], key: "big")?.id == 8)
        let session = SingleDisplay(test: true)
        precondition(!session.automatic && session.status == "ready")
        let enabled = await session.change(true)
        precondition(enabled && session.status == "on")
        session.release()
        session.release()
        precondition(session.status == "ready" && session.source == nil)
    }
}
