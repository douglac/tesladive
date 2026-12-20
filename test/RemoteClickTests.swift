// SPDX-License-Identifier: GPL-3.0-only
import AppKit

@main
struct RemoteClickTests {
    static func main() throws {
        for bad in [
            "{}", "null", #"{"id":0,"x":0,"y":0}"#, #"{"id":1,"x":true,"y":0}"#,
            #"{"id":2,"x":-0.1,"y":0}"#, #"{"id":1,"x":0,"y":1}"#,
            #"{"id":1,"x":"0.5","y":0}"#, String(repeating: "X", count: 201),
        ] {
            precondition(RemoteClick.parse(bad) == nil)
        }
        let click = RemoteClick.parse(#"{"id":2,"x":0.25,"y":0.75}"#)!
        let bounds = CGRect(x: -100, y: 125, width: 1728, height: 1117)
        let target = CGPoint(x: 332, y: 962)
        precondition(click.location(in: bounds) == target)
        // Inspect in-memory objects only. Never post these events.
        let events = click.mouseEvents(in: bounds)!
        precondition(events.map(\.type) == [.mouseMoved, .leftMouseDown, .leftMouseUp])
        precondition(events.allSatisfy { $0.location == target && $0.flags.isEmpty })
        precondition(events[1].getIntegerValueField(.mouseEventClickState) == 1)
        let scroll = RemoteClick.parse(#"{"id":3,"x":0.25,"y":0.75,"kind":"scroll","dx":0,"dy":-120}"#)!
        let wheel = scroll.mouseEvents(in: bounds)!
        precondition(wheel.map(\.type) == [.mouseMoved, .scrollWheel])
        precondition(wheel[1].location == target)
        precondition(wheel[1].getIntegerValueField(.scrollWheelEventPointDeltaAxis1) == -120)
        let drag = RemoteClick.parse(#"{"id":4,"x":0.25,"y":0.75,"kind":"drag","endX":0.5,"endY":0.5}"#)!
        let path = drag.mouseEvents(in: bounds)!
        precondition(path[1].type == .leftMouseDown && path[1].location == target)
        precondition(path[2...9].allSatisfy { $0.type == .leftMouseDragged })
        precondition(path.last!.type == .leftMouseUp && path.last!.location == CGPoint(x: 764, y: 683))
        precondition(RemoteClick.parse(#"{"id":5,"x":0,"y":0,"kind":"drag","endX":1,"endY":0}"#) == nil)
        precondition(RemoteClick.parse(#"{"id":6,"x":0,"y":0,"kind":"scroll","dx":0,"dy":-481}"#) == nil)
        let base = "http://127.0.0.1:14887"
        let request = try click.screenSharingRequest(
            base: base, menuKey: "fixture", channel: "stream", bounds: bounds)
        precondition(request.httpMethod == "POST" && request.url?.absoluteString == base + "/click")
        precondition(request.value(forHTTPHeaderField: "Origin") == base)
        precondition(request.value(forHTTPHeaderField: "X-Dive-Menu") == "fixture")
        let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
        precondition(body.count == 6 && body["channel"] as? String == "stream")
        precondition(body["width"] as? Int == 1728 && body["height"] as? Int == 1117)
        precondition(body["x"] as? Double == 0.25 && body["y"] as? Double == 0.75)
    }
}
