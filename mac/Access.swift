// SPDX-License-Identifier: GPL-3.0-only
import Foundation

struct Access: Decodable, Equatable {
    let status: String
    let site: String
    let name: String
    let linked: Bool
    let connected: Bool
    let mailReady: Bool
    let differentServer: Bool?
    let viaLogin: Bool?
    let prepared: Bool?
}

// Only map user-facing cloud destinations. The agent keeps its original server origin.
extension Access {
    static let cloudApp = "https://tesladive.ai/app"

    static func viewerSite(_ origin: String) -> String {
        guard let url = URLComponents(string: origin), url.scheme?.lowercased() == "https",
              let host = url.host?.lowercased(), ["dive.stateroom.build", "tesladive.ai"].contains(host),
              url.port == nil || url.port == 443, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, ["", "/", "/app", "/app/"].contains(url.path)
        else { return origin }
        return cloudApp
    }

    var viewerSite: String { Self.viewerSite(site) }
}
