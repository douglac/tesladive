// SPDX-License-Identifier: GPL-3.0-only
import AuthenticationServices
import CryptoKit
import LocalAuthentication

struct FleetError: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

struct FleetOperation: Decodable, Identifiable {
    struct Field: Decodable {
        let name: String
        let type: String
        let choices: [String]?
        let optional: Bool?
        let min: Double?
        let max: Double?
        var label: String {
            let names = [
                "driver_temp": "Driver °C", "passenger_temp": "Passenger °C",
                "lat": "Latitude", "lon": "Longitude", "password": "Vehicle PIN",
                "days_of_week": "Days (All or Monday,Tuesday)",
                "climate_keeper_mode": "0 Off · 1 Keep · 2 Dog · 3 Camp",
                "cop_temp": "0 Low · 1 Medium · 2 High",
            ]
            let label = names[name] ?? name.replacingOccurrences(of: "_", with: " ").capitalized
            return label + (optional == true ? " (optional)" : "")
        }
    }
    let id: String
    let group: String
    let title: String
    let fields: [Field]
    var readOnly: Bool { group == "Reports" || id == "fleet_status" }
    static let all: [Self] = {
        guard let path = Bundle.main.url(forResource: "catalog", withExtension: "json"),
            let data = try? Data(contentsOf: path),
            let items = try? JSONDecoder().decode([Self].self, from: data)
        else { return [] }
        return items + [
            Self(id: "wake_up", group: "Access", title: "Wake up", fields: []),
            Self(id: "fleet_status", group: "Reports", title: "Virtual key status", fields: []),
        ]
    }()
    func parameters(_ values: [String: String]) throws -> [String: Any] {
        var result = [String: Any]()
        for f in fields {
            let value = (values[f.name] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if value.isEmpty && f.optional == true { continue }
            let error = FleetError("Check " + f.label)
            guard !value.isEmpty else { throw error }
            switch f.type {
            case "bool":
                guard let bool = Bool(value) else { throw error }
                result[f.name] = bool
            case "int", "decimal":
                guard let n = Double(value.replacingOccurrences(of: ",", with: ".")), n.isFinite,
                    n >= (f.min ?? 0), n <= (f.max ?? .infinity),
                    f.type == "decimal" || n.rounded() == n
                else { throw error }
                result[f.name] = n
            case "pin":
                guard value.range(of: "^[0-9]{4}$", options: .regularExpression) != nil else { throw error }
                result[f.name] = value
            default: result[f.name] = value
            }
        }
        return result
    }
}

private enum FleetKey {
    static let match: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "local.tesladive.menu.fleet",
        kSecAttrAccount as String: "session",
    ]
    static func load() -> String? {
        var query = match
        query[kSecReturnData as String] = true
        var stored: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &stored) == errSecSuccess,
            let data = stored as? Data
        else { return nil }
        return String(data: data, encoding: .utf8)
    }
    static func store(_ key: String?) throws {
        let deleted = SecItemDelete(match as CFDictionary)
        guard deleted == errSecSuccess || deleted == errSecItemNotFound else {
            throw FleetError("Unlock Keychain and try again.")
        }
        guard let key else { return }
        var item = match
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        item[kSecValueData as String] = Data(key.utf8)
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else {
            throw FleetError("Could not save the session to Keychain.")
        }
    }
}

private final class FleetTransport: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

@MainActor final class FleetAPI: NSObject, ASWebAuthenticationPresentationContextProviding {
    let origin = "https://fleet.tesladive.ai"
    weak var window: NSWindow?
    private var auth: ASWebAuthenticationSession?
    private var context: LAContext?
    private let session = URLSession(
        configuration: .ephemeral, delegate: FleetTransport(), delegateQueue: nil)
    private(set) lazy var key = FleetKey.load()
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        window ?? NSWindow()
    }
    func stop() {
        window = nil
        auth?.cancel()
        context?.invalidate()
        session.invalidateAndCancel()
    }
    func authorize(_ reason: String) async throws {
        let check = LAContext()
        context = check
        guard try await check.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason),
            window?.isVisible == true
        else { throw CancellationError() }
    }
    func connect(_ region: String) async throws {
        func encode(_ data: Data) -> String {
            data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
                .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        }
        let unavailable = FleetError("Tesla sign-in is unavailable. Check the Fleet service or try Preview.")
        guard let ready = URL(string: origin + "/ready"),
            let (data, reply) = try? await session.data(for: URLRequest(url: ready, timeoutInterval: 8)),
            (reply as? HTTPURLResponse)?.statusCode == 200,
            let info = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            info["service"] as? String == "my-cars", info["version"] as? Int == 1,
            window?.isVisible == true
        else { throw unavailable }
        let verifier = encode(SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) })
        let challenge = encode(Data(SHA256.hash(data: Data(verifier.utf8))))
        guard let start = URL(string: origin + "/connect?region=\(region)&challenge=\(challenge)") else {
            throw CancellationError()
        }
        defer { auth = nil }
        let ticket: String = try await withCheckedThrowingContinuation { continuation in
            let login = ASWebAuthenticationSession(url: start, callbackURLScheme: "tesladive-fleet") {
                url, _ in
                guard let url, url.host == "oauth", url.path == "/complete",
                    let value = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(
                        where: { $0.name == "ticket" })?.value
                else {
                    continuation.resume(throwing: FleetError("Tesla sign-in was not completed."))
                    return
                }
                continuation.resume(returning: value)
            }
            auth = login
            login.presentationContextProvider = self
            login.prefersEphemeralWebBrowserSession = true
            if !login.start() { continuation.resume(throwing: FleetError("Unable to open Tesla sign-in.")) }
        }
        let result = try await post("session", ["ticket": ticket, "verifier": verifier])
        guard let value = result["key"] as? String, value.count == 43 else {
            throw FleetError("Invalid session")
        }
        try FleetKey.store(value)
        key = value
    }
    func disconnect() async throws {
        _ = try await post("disconnect", [:])
        try FleetKey.store(nil)
        key = nil
    }
    func post(_ route: String, _ body: [String: Any]) async throws -> [String: Any] {
        guard window?.isVisible == true, let url = URL(string: origin + "/" + route) else {
            throw CancellationError()
        }
        var req = URLRequest(url: url, timeoutInterval: 40)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if route != "session", let key { req.setValue("Bearer " + key, forHTTPHeaderField: "Authorization") }
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await session.data(for: req)
        guard window != nil, let http = response as? HTTPURLResponse,
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else {
            throw FleetError("Fleet service unavailable. Check vehicle status before retrying.")
        }
        if http.statusCode == 401 {
            try FleetKey.store(nil)
            key = nil
        }
        guard http.statusCode == 200 else { throw FleetError(json["error"] as? String ?? "Request failed.") }
        return json
    }
}
