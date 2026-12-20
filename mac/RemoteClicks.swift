// SPDX-License-Identifier: GPL-3.0-only
import AppKit

// The image is scaled independently of the Mac's display and the RFB framebuffer.
// Keep coordinates relative to the captured image until we know the destination.
struct RemoteClick: Decodable {
    static let preferenceKey = "AllowRemoteClicks"
    let id: Int
    let x: Double
    let y: Double
    let kind: String?
    let dx: Int32?
    let dy: Int32?
    let endX: Double?
    let endY: Double?

    static func parse(_ json: String) -> RemoteClick? {
        guard json.utf8.count <= 200,
            let point = try? JSONDecoder().decode(Self.self, from: Data(json.utf8)),
            point.id > 0, (0..<1).contains(point.x), (0..<1).contains(point.y)
        else { return nil }
        switch point.kind {
        case nil: break
        case "scroll":
            guard let dx = point.dx, let dy = point.dy, (-480...480).contains(dx),
                (-480...480).contains(dy), dx != 0 || dy != 0 else { return nil }
        case "drag":
            guard let x = point.endX, let y = point.endY, (0..<1).contains(x),
                (0..<1).contains(y), x != point.x || y != point.y else { return nil }
        default: return nil
        }
        return point
    }

    func location(in bounds: CGRect) -> CGPoint {
        CGPoint(x: bounds.minX + floor(x * bounds.width), y: bounds.minY + floor(y * bounds.height))
    }

    // Build a complete gesture locally, including release, before posting any events.
    func mouseEvents(in bounds: CGRect) -> [CGEvent]? {
        let position = location(in: bounds)
        var events: [CGEvent] = []
        var steps: [(CGEventType, CGPoint)] = [(.mouseMoved, position)]
        if kind != "scroll" {
            steps.append((.leftMouseDown, position))
            var destination = position
            if kind == "drag", let endX, let endY {
                destination = CGPoint(x: bounds.minX + floor(endX * bounds.width),
                                      y: bounds.minY + floor(endY * bounds.height))
                for index in 1...8 {
                    let t = CGFloat(index) / 8
                    steps.append((.leftMouseDragged, CGPoint(
                        x: position.x + t * (destination.x - position.x),
                        y: position.y + t * (destination.y - position.y))))
                }
            }
            steps.append((.leftMouseUp, destination))
        }
        for (type, position) in steps {
            guard
                let event = CGEvent(
                    mouseEventSource: nil, mouseType: type, mouseCursorPosition: position, mouseButton: .left)
            else { return nil }
            event.flags = []
            if type != .mouseMoved { event.setIntegerValueField(.mouseEventClickState, value: 1) }
            events.append(event)
        }
        if kind == "scroll" {
            guard let dx, let dy, let wheel = CGEvent(scrollWheelEvent2Source: nil,
                units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0)
            else { return nil }
            wheel.location = position
            wheel.flags = []
            events.append(wheel)
        }
        return events
    }

    // Only the menu knows this per-process key. Never expose it to the WebView.
    func screenSharingRequest(base: String, menuKey: String, channel: String, bounds: CGRect) throws
        -> URLRequest
    {
        var request = URLRequest(url: URL(string: base + "/click")!)
        request.httpMethod = "POST"
        request.timeoutInterval = 1
        request.setValue(base, forHTTPHeaderField: "Origin")
        request.setValue("local", forHTTPHeaderField: "X-Dive")
        request.setValue(menuKey, forHTTPHeaderField: "X-Dive-Menu")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body: [String: Any] = [
            "channel": channel, "id": id, "x": x, "y": y, "width": bounds.width, "height": bounds.height,
        ]
        body["kind"] = kind
        if kind == "scroll" {
            body["dx"] = dx
            body["dy"] = dy
        } else if kind == "drag" {
            body["endX"] = endX
            body["endY"] = endY
        }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return request
    }
}

struct CapturedDisplay: Equatable {
    let id: CGDirectDisplayID
    let bounds: CGRect

    init(_ id: CGDirectDisplayID) {
        self.id = id
        bounds = CGDisplayBounds(id)
    }
}
