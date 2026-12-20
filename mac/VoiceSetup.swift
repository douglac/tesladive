// SPDX-License-Identifier: GPL-3.0-only
import AppKit
import CryptoKit

enum VoiceState: Equatable {
    case absent, downloading, verified, installing, restart, wrongOutput, available, ready

    static func resolve(loaded: Bool, installed: Bool, waiting: Bool, input: Bool, output: Bool) -> Self {
        if loaded {
            if output { return .wrongOutput }
            return input ? .ready : .available
        }
        if installed { return .restart }
        return waiting ? .installing : .absent
    }
}

private final class DirectDownload: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

// Only a completed verification produces an instance. No remote or user-supplied URL.
final class VoiceInstaller: Sendable {
    static let source = URL(string: "https://existential.audio/downloads/BlackHole2ch-0.7.1.pkg")!
    private static let digest = "57b540f27a3e29c37e310e01bee0fdfab76733087e47f997ef9dccf851400dcf"
    private static let size = 103021
    private let directory: URL
    var package: URL { directory.appendingPathComponent(Self.source.lastPathComponent) }

    enum Failure: Error { case invalidDownload, invalidSignature, gatekeeper }

    private init() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false,
                                                attributes: [.posixPermissions: 0o700])
    }

    deinit { try? FileManager.default.removeItem(at: directory) }

    static func accepts(_ response: URLResponse) -> Bool {
        guard let http = response as? HTTPURLResponse else { return false }
        return http.statusCode == 200 && http.url == source &&
            (http.expectedContentLength == -1 || http.expectedContentLength == size)
    }

    static func matches(_ data: Data) -> Bool {
        data.count == size && SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() == digest
    }

    static func fetch() async throws -> VoiceInstaller {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 15
        config.timeoutIntervalForResource = 45
        let session = URLSession(configuration: config, delegate: DirectDownload(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (bytes, response) = try await session.bytes(from: source)
        guard accepts(response) else { throw Failure.invalidDownload }
        var data = Data(capacity: size)
        for try await byte in bytes {
            guard data.count < size else { throw Failure.invalidDownload }
            data.append(byte)
        }
        try Task.checkCancellation()
        guard matches(data) else { throw Failure.invalidDownload }
        let installer = try VoiceInstaller()
        try data.write(to: installer.package, options: .withoutOverwriting)
        try FileManager.default.setAttributes([.posixPermissions: 0o400], ofItemAtPath: installer.package.path)
        try installer.assess()
        try Task.checkCancellation()
        return installer
    }

    // Runs off the UI thread. macOS Installer performs its own checks on opening.
    private func assess() throws {
        let signature = try report("/usr/sbin/pkgutil", ["--check-signature", package.path])
        guard Self.trustedSigner(signature) else { throw Failure.invalidSignature }
        try Task.checkCancellation()
        guard try report("/usr/sbin/spctl", ["--assess", "--type", "install", package.path]) != nil
        else { throw Failure.gatekeeper }
    }

    static func trustedSigner(_ report: String?) -> Bool {
        report?.components(separatedBy: .newlines).contains {
            $0.trimmingCharacters(in: .whitespaces) == "1. Developer ID Installer: Existential Audio Inc. (Q5C99V536K)"
        } == true
    }

    private func report(_ path: String, _ arguments: [String]) throws -> String? {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: path)
        task.arguments = arguments
        task.environment = ["LC_ALL": "C", "LANG": "C", "PATH": "/usr/bin:/bin:/usr/sbin"]
        let pipe = Pipe()
        task.standardOutput = pipe
        task.standardError = FileHandle.nullDevice
        try task.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        task.waitUntilExit()
        guard task.terminationReason == .exit, task.terminationStatus == 0 else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    @MainActor func open(state: VoiceState, allowed: Bool, launch: (URL) -> Void) -> Bool {
        guard allowed, state == .absent,
              let attributes = try? package.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]),
              attributes.isRegularFile == true, attributes.isSymbolicLink == false,
              attributes.fileSize == Self.size, let data = try? Data(contentsOf: package),
              Self.matches(data) else { return false }
        launch(package)
        return true
    }
}
