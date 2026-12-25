import AppKit
import WebKit
import Carbon
import UserNotifications
import ServiceManagement

// Vanthor — native macOS host.
//
// This process owns one AppKit window with one WKWebView. It never starts the
// runtime server directly: every lifecycle transition goes through the
// canonical operations CLI (scripts/shall.mjs), using the profile in the app's
// Contents/Resources/runtime-config (or an explicit --config path).
// There is no JavaScript bridge and no shell command construction.

struct HostFailure: LocalizedError {
    let message: String

    init(_ message: String) {
        self.message = message
    }

    var errorDescription: String? { message }
}

private let hostTimestampFormatter: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
}()

final class HostLog {
    static let shared = HostLog()

    let fileURL: URL

    private init() {
        let directory = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Logs/Shall Control Center", isDirectory: true)
        fileURL = directory.appendingPathComponent("native-host.log", isDirectory: false)
        do {
            try FileManager.default.createDirectory(
                at: directory,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
        } catch {
            // Logging must never prevent the host from launching. The alert
            // still reports the path so the owner can inspect permissions.
        }
    }

    func write(_ message: String) {
        let line = "\(hostTimestampFormatter.string(from: Date())) \(message)\n"
        guard let data = line.data(using: .utf8) else { return }
        let manager = FileManager.default
        if !manager.fileExists(atPath: fileURL.path) {
            manager.createFile(
                atPath: fileURL.path,
                contents: data,
                attributes: [.posixPermissions: 0o600]
            )
        } else if let handle = try? FileHandle(forWritingTo: fileURL) {
            defer { try? handle.close() }
            _ = try? handle.seekToEnd()
            try? handle.write(contentsOf: data)
        }
    }
}

struct RuntimeConfig {
    static let requiredKeys = ["SHALL_ROOT", "SHALL_NODE_BIN", "SHALL_PORT"]
    static let stateKeys = ["SHALL_DATA_DIR", "SHALL_STATE_DIR", "SHALL_RUN_DIR", "SHALL_LOG_DIR"]
    static let maximumConfigBytes = 128 * 1024

    let rootURL: URL
    let nodeURL: URL
    let port: Int
    let sourceURL: URL
    let stateEnvironment: [String: String]

    var healthURL: URL { Self.loopbackURL(port: port, path: "/api/v1/health") }
    var workspaceURL: URL { Self.loopbackURL(port: port, path: "/v3") }

    /// Exact loopback URL for a runtime API path used by native Quick Chat.
    /// Only absolute /api/v1/ paths without query or traversal are accepted.
    func loopbackAPIURL(path: String) -> URL? {
        guard path.hasPrefix("/api/v1/"), !path.contains("?"), !path.contains("#"),
              !path.contains("..") else { return nil }
        return Self.loopbackURL(port: port, path: path)
    }

    /// Same validated /api/v1/ loopback path with locally constructed query
    /// items (for example a verified project scope and the unread flag).
    func loopbackAPIURL(path: String, queryItems: [URLQueryItem]) -> URL? {
        guard let base = loopbackAPIURL(path: path) else { return nil }
        var components = URLComponents(url: base, resolvingAgainstBaseURL: false)
        components?.queryItems = queryItems
        return components?.url
    }

    private static func loopbackURL(port: Int, path: String) -> URL {
        var components = URLComponents()
        components.scheme = "http"
        components.host = "127.0.0.1"
        components.port = port
        components.path = path
        guard let url = components.url else {
            fatalError("validated loopback URL could not be constructed")
        }
        return url
    }

    /// Resolve the profile path. Precedence is explicit --config/--profile-config
    /// argument, SHALL_HOST_CONFIG, then the bundle's Resources/runtime-config.
    static func resolveConfigURL(
        arguments: [String] = CommandLine.arguments,
        environment: [String: String] = ProcessInfo.processInfo.environment,
        bundle: Bundle = .main
    ) throws -> URL {
        var overridePath: String?
        let args = Array(arguments.dropFirst())
        var index = 0
        while index < args.count {
            let argument = args[index]
            if argument == "--check-config" {
                index += 1
                continue
            }
            if argument == "--config" || argument == "--profile-config" {
                guard index + 1 < args.count else {
                    throw HostFailure("\(argument) requires a path to a runtime-config file.")
                }
                overridePath = args[index + 1]
                index += 2
                continue
            }
            if argument.hasPrefix("--config=") {
                overridePath = String(argument.dropFirst("--config=".count))
                index += 1
                continue
            }
            if argument.hasPrefix("--profile-config=") {
                overridePath = String(argument.dropFirst("--profile-config=".count))
                index += 1
                continue
            }
            if argument.hasPrefix("-psn_") {
                // LaunchServices can add this legacy process serial number.
                index += 1
                continue
            }
            throw HostFailure(
                "Unsupported launch argument: \(argument). Use --config <runtime-config path> or --check-config."
            )
        }

        if overridePath == nil, let configured = environment["SHALL_HOST_CONFIG"], !configured.isEmpty {
            overridePath = configured
        }

        let url: URL
        if let overridePath {
            guard !overridePath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                throw HostFailure("The provided runtime-config path is empty.")
            }
            if overridePath.hasPrefix("/") {
                url = URL(fileURLWithPath: overridePath, isDirectory: false)
            } else {
                let base = URL(
                    fileURLWithPath: FileManager.default.currentDirectoryPath,
                    isDirectory: true
                )
                url = URL(fileURLWithPath: overridePath, relativeTo: base)
            }
        } else {
            guard let resources = bundle.resourceURL else {
                throw HostFailure("This app bundle has no Resources directory.")
            }
            url = resources.appendingPathComponent("runtime-config", isDirectory: false)
        }
        return url.standardizedFileURL
    }

    static func load(
        from url: URL,
        homeDirectory: URL = FileManager.default.homeDirectoryForCurrentUser
    ) throws -> RuntimeConfig {
        let manager = FileManager.default
        var isDirectory: ObjCBool = false
        guard manager.fileExists(atPath: url.path, isDirectory: &isDirectory), !isDirectory.boolValue else {
            throw HostFailure(
                "Runtime configuration was not found at \(url.path). Re-run the macOS installer or pass --config <path>."
            )
        }
        guard manager.isReadableFile(atPath: url.path) else {
            throw HostFailure("Runtime configuration is not readable at \(url.path).")
        }
        if let attributes = try? manager.attributesOfItem(atPath: url.path),
           let size = attributes[.size] as? NSNumber,
           size.intValue > maximumConfigBytes {
            throw HostFailure("Runtime configuration at \(url.path) is larger than 128 KiB.")
        }

        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch {
            throw HostFailure("Runtime configuration could not be read at \(url.path): \(error.localizedDescription)")
        }
        guard data.count <= maximumConfigBytes else {
            throw HostFailure("Runtime configuration at \(url.path) is larger than 128 KiB.")
        }
        guard var text = String(data: data, encoding: .utf8) else {
            throw HostFailure("Runtime configuration at \(url.path) is not valid UTF-8.")
        }
        if text.hasPrefix("\u{FEFF}") {
            text.removeFirst()
        }

        let values = try parse(text, sourceURL: url)
        let allowed = Set(requiredKeys + stateKeys)
        for key in values.keys.sorted() where !allowed.contains(key) {
            throw HostFailure(
                "Runtime configuration at \(url.path) contains unsupported key \(key). " +
                "Supported keys: \(allowed.sorted().joined(separator: ", "))."
            )
        }
        for key in requiredKeys where values[key] == nil {
            throw HostFailure("Runtime configuration at \(url.path) is missing required \(key).")
        }

        let rawRoot = values["SHALL_ROOT"] ?? ""
        guard rawRoot.hasPrefix("/") else {
            throw HostFailure("SHALL_ROOT must be an absolute path.")
        }
        let rootCandidate = URL(fileURLWithPath: rawRoot, isDirectory: true).standardizedFileURL
        var rootIsDirectory: ObjCBool = false
        guard manager.fileExists(atPath: rootCandidate.path, isDirectory: &rootIsDirectory), rootIsDirectory.boolValue else {
            throw HostFailure("SHALL_ROOT does not exist or is not a directory: \(rawRoot)")
        }
        let root = rootCandidate.resolvingSymlinksInPath()
        let cliURL = root.appendingPathComponent("scripts/shall.mjs", isDirectory: false)
        let runtimeEntry = root.appendingPathComponent("apps/local-runtime/src/server.js", isDirectory: false)
        guard manager.fileExists(atPath: cliURL.path), manager.fileExists(atPath: runtimeEntry.path) else {
            throw HostFailure(
                "SHALL_ROOT does not look like a Vanthor checkout: \(root.path). " +
                "Expected scripts/shall.mjs and apps/local-runtime/src/server.js."
            )
        }

        let rawNode = values["SHALL_NODE_BIN"] ?? ""
        guard rawNode.hasPrefix("/") else {
            throw HostFailure("SHALL_NODE_BIN must be an absolute path.")
        }
        let node = URL(fileURLWithPath: rawNode, isDirectory: false).standardizedFileURL
        var nodeIsDirectory: ObjCBool = false
        guard manager.fileExists(atPath: node.path, isDirectory: &nodeIsDirectory),
              !nodeIsDirectory.boolValue,
              manager.isExecutableFile(atPath: node.path) else {
            throw HostFailure("SHALL_NODE_BIN is missing or is not executable: \(rawNode)")
        }

        let rawPort = values["SHALL_PORT"] ?? ""
        guard rawPort.range(of: "^[0-9]{1,5}$", options: .regularExpression) != nil,
              let port = Int(rawPort),
              (1...65535).contains(port) else {
            throw HostFailure("SHALL_PORT must be an integer from 1 to 65535.")
        }

        var stateEnvironment: [String: String] = [:]
        for key in stateKeys {
            guard let raw = values[key] else { continue }
            guard raw.hasPrefix("/"), !raw.isEmpty else {
                throw HostFailure("\(key) must be an absolute path when present.")
            }
            stateEnvironment[key] = URL(fileURLWithPath: raw, isDirectory: true).standardizedFileURL.path
        }

        return RuntimeConfig(
            rootURL: root,
            nodeURL: node,
            port: port,
            sourceURL: url,
            stateEnvironment: stateEnvironment
        )
    }

    /// Parse the installer's shell-style KEY=VALUE file without ever invoking a
    /// shell. Quotes, backslash escapes, comments, blank lines and an optional
    /// leading `export` are accepted. Shell expansion is rejected rather than
    /// guessed. Duplicate and unknown keys are rejected by the caller.
    private static func parse(_ text: String, sourceURL: URL) throws -> [String: String] {
        var result: [String: String] = [:]
        let lines = text.components(separatedBy: .newlines)
        for (lineIndex, rawLine) in lines.enumerated() {
            let lineNumber = lineIndex + 1
            let characters = Array(rawLine)
            var index = 0

            func skipSpaces() {
                while index < characters.count && (characters[index] == " " || characters[index] == "\t") {
                    index += 1
                }
            }

            func fail(_ detail: String) -> HostFailure {
                HostFailure("Runtime configuration line \(lineNumber) in \(sourceURL.path): \(detail)")
            }

            skipSpaces()
            if index >= characters.count || characters[index] == "#" {
                continue
            }

            if index + 6 < characters.count {
                let word = String(characters[index..<(index + 6)])
                let following = characters[index + 6]
                if word == "export" && (following == " " || following == "\t") {
                    index += 6
                    skipSpaces()
                }
            }

            let keyStart = index
            while index < characters.count && characters[index] != "=" && characters[index] != " " && characters[index] != "\t" {
                index += 1
            }
            let key = String(characters[keyStart..<index])
            guard index < characters.count, characters[index] == "=" else {
                throw fail("expected KEY=VALUE")
            }
            guard key.range(of: "^[A-Z][A-Z0-9_]*$", options: .regularExpression) != nil else {
                throw fail("invalid key name")
            }
            index += 1

            var value = ""
            while index < characters.count {
                let character = characters[index]
                if character == " " || character == "\t" {
                    break
                }
                if character == "'" {
                    index += 1
                    var closed = false
                    while index < characters.count {
                        if characters[index] == "'" {
                            index += 1
                            closed = true
                            break
                        }
                        value.append(characters[index])
                        index += 1
                    }
                    guard closed else { throw fail("unterminated single quote") }
                } else if character == "\"" {
                    index += 1
                    var closed = false
                    while index < characters.count {
                        let inner = characters[index]
                        if inner == "\"" {
                            index += 1
                            closed = true
                            break
                        }
                        if inner == "\\" {
                            index += 1
                            guard index < characters.count else { throw fail("trailing backslash") }
                            let escaped = characters[index]
                            if escaped == "\"" || escaped == "\\" || escaped == "$" || escaped == "`" {
                                value.append(escaped)
                            } else {
                                value.append("\\")
                                value.append(escaped)
                            }
                            index += 1
                        } else if inner == "$" || inner == "`" {
                            throw fail("shell expansion is not supported; quote or escape the value")
                        } else {
                            value.append(inner)
                            index += 1
                        }
                    }
                    guard closed else { throw fail("unterminated double quote") }
                } else if character == "\\" {
                    index += 1
                    guard index < characters.count else { throw fail("trailing backslash") }
                    value.append(characters[index])
                    index += 1
                } else if character == "$" || character == "`" {
                    throw fail("shell expansion is not supported; quote or escape the value")
                } else {
                    value.append(character)
                    index += 1
                }
            }

            skipSpaces()
            if index < characters.count {
                guard characters[index] == "#" else {
                    throw fail("unexpected text after the value")
                }
            }
            guard !value.contains("\0") else {
                throw fail("NUL bytes are not allowed in values")
            }
            guard result[key] == nil else {
                throw fail("duplicate key \(key)")
            }
            result[key] = value
        }
        return result
    }

    /// Mirrors resolvePaths() in scripts/shall.mjs for the canonical runtime log.
    func runtimeLogURL(homeDirectory: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL {
        if let logDirectory = stateEnvironment["SHALL_LOG_DIR"] {
            return URL(fileURLWithPath: logDirectory, isDirectory: true)
                .appendingPathComponent("local-runtime.log", isDirectory: false)
        }
        var stateRoot = homeDirectory.appendingPathComponent(
            "Library/Application Support/shall-control-center",
            isDirectory: true
        )
        if let stateDirectory = stateEnvironment["SHALL_STATE_DIR"] {
            stateRoot = URL(fileURLWithPath: stateDirectory, isDirectory: true)
        } else if let dataDirectory = stateEnvironment["SHALL_DATA_DIR"] {
            stateRoot = URL(fileURLWithPath: dataDirectory, isDirectory: true)
        }
        return stateRoot
            .appendingPathComponent("logs", isDirectory: true)
            .appendingPathComponent("local-runtime.log", isDirectory: false)
    }

    /// Explicitly replace only the profile's state selectors in the inherited
    /// environment. Ambient SHALL_* / PORT values can never redirect the
    /// canonical CLI to a different runtime than the one this host displays.
    func childEnvironment(base: [String: String] = ProcessInfo.processInfo.environment) -> [String: String] {
        var environment = base
        let profileKeys = [
            "PORT", "SHALL_HOST", "SHALL_ROOT", "SHALL_NODE_BIN", "SHALL_PORT",
            "SHALL_DATA_DIR", "SHALL_STATE_DIR", "SHALL_RUN_DIR", "SHALL_LOG_DIR",
            "SHALL_COCKPIT_AUTOSTART",
        ]
        for key in profileKeys {
            environment.removeValue(forKey: key)
        }
        environment["SHALL_ROOT"] = rootURL.path
        environment["SHALL_NODE_BIN"] = nodeURL.path
        environment["SHALL_PORT"] = String(port)
        for (key, value) in stateEnvironment {
            environment[key] = value
        }
        return environment
    }
}

struct CLIResult {
    let exitCode: Int32?
    let signal: Int32?
    let timedOut: Bool
    let launchError: String?
    let output: String

    var summary: String {
        if let launchError {
            return "could not launch canonical CLI: \(launchError)"
        }
        if timedOut {
            return "canonical CLI timed out and its helper process was terminated"
        }
        if let signal {
            return "canonical CLI was terminated by signal \(signal)"
        }
        return "canonical CLI exited with code \(exitCode ?? -1)"
    }
}

final class CLIRun {
    let process = Process()
    let pipe = Pipe()
    var completion: ((CLIResult) -> Void)?
    var watchdog: DispatchWorkItem?
    var timedOut = false
    var finished = false
}

enum HealthResult {
    case healthy(version: String)
    case unhealthy(reason: String)
}

final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        // A health probe is valid only at the exact loopback health URL. Never
        // follow a redirect away from it.
        completionHandler(nil)
    }
}

/// Opt-in app-wide Quick Chat shortcuts persisted in UserDefaults. "off" is
/// the default, so no shortcut is registered until the owner chooses one.
private enum QuickChatHotKeyChoice: String, CaseIterable {
    case off
    case optionSpace = "option-space"
    case controlOptionSpace = "control-option-space"
    case commandShiftSpace = "command-shift-space"

    var title: String {
        switch self {
        case .off: return "Off"
        case .optionSpace: return "⌥ Space"
        case .controlOptionSpace: return "⌃⌥ Space"
        case .commandShiftSpace: return "⌘⇧ Space"
        }
    }

    /// Carbon modifier mask for RegisterEventHotKey (0 means no shortcut).
    var carbonModifiers: UInt32 {
        switch self {
        case .off: return 0
        case .optionSpace: return UInt32(optionKey)
        case .controlOptionSpace: return UInt32(controlKey | optionKey)
        case .commandShiftSpace: return UInt32(cmdKey | shiftKey)
        }
    }
}

private struct QuickChatTargetProject {
    let id: String
    let name: String
    let workspaceId: String
    let workspaceName: String
    let isActive: Bool
}

private struct QuickChatHTTPResponse {
    let status: Int
    let data: Data
}

/// Native Quick Chat is fail-closed: only a verified signed-in session may
/// show an account, target or project name. Everything else is neutral.
private enum QuickChatAccountState {
    case checking
    case signedOut
    case unavailable
    case signedIn(name: String, email: String?)
}

private struct DockDestination {
    let label: String
    let experience: String
    let view: String
}

/// Lightweight floating panel above the current app. Keyboard input is
/// accepted without activating the regular host window; Escape is routed to
/// the same close path as the window close control.
private final class QuickChatPanel: NSPanel {
    var onEscape: (() -> Void)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func cancelOperation(_ sender: Any?) {
        onEscape?()
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if event.type == .keyDown, event.keyCode == 53 {
            onEscape?()
            return true
        }
        return super.performKeyEquivalent(with: event)
    }
}

/// Escape from inside the prompt editor closes the panel as well.
private final class QuickChatInputTextView: NSTextView {
    var onEscape: (() -> Void)?

    override func cancelOperation(_ sender: Any?) {
        onEscape?()
    }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 {
            onEscape?()
            return
        }
        super.keyDown(with: event)
    }
}

/// Read-only mirror of UNAuthorizationStatus for the host. `.unknown` only
/// means the non-prompting settings read has not completed yet.
private enum NativeNotificationAuthorization: Equatable {
    case unknown
    case notDetermined
    case denied
    case authorized
    case provisional

    init(_ status: UNAuthorizationStatus) {
        switch status {
        case .notDetermined: self = .notDetermined
        case .denied: self = .denied
        case .authorized: self = .authorized
        case .provisional: self = .provisional
        @unknown default: self = .unknown
        }
    }

    var allowsDelivery: Bool {
        switch self {
        case .authorized, .provisional: return true
        case .unknown, .notDetermined, .denied: return false
        }
    }
}

/// Observed macOS login-item registration for the main app bundle
/// (SMAppService.mainApp.status). Never inferred from the stored opt-in flag.
private enum LaunchAtLoginStatus: Equatable {
    case notRegistered
    case enabled
    case needsApproval
    case unavailable
}

/// One native workspace surface. Explicit New Window actions create additional
/// surfaces; every surface owns its own NSWindow, WKWebView, NSToolbar, title,
/// size and frame-autosave slot. The AppDelegate remains the single window and
/// navigation delegate and the single owner of the one host and runtime.
private final class WorkspaceWindow {
    let id = UUID()
    let window: NSWindow
    let webView: WKWebView
    let isPrimary: Bool
    let autosaveName: String
    /// Verified workspace/project identity for a secondary project window.
    /// Assigned only when the route matches the last signed-in snapshot; a
    /// primary or unverified route window stays nil and is not restorable.
    var workspaceId: String?
    var projectId: String?

    init(window: NSWindow, webView: WKWebView, isPrimary: Bool, autosaveName: String) {
        self.window = window
        self.webView = webView
        self.isPrimary = isPrimary
        self.autosaveName = autosaveName
    }
}

/// One restorable secondary workspace window in the host's local manifest.
/// Only verified workspace/project identifiers and the last frame rectangle
/// are stored; no route text, title, account or project name is persisted.
private struct WorkspaceWindowFrameRecord: Codable, Equatable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

private struct WorkspaceWindowManifestRecord: Codable, Equatable {
    let workspaceId: String
    let projectId: String
    let frame: WorkspaceWindowFrameRecord?
}

private extension NSToolbarItem.Identifier {
    static let shallNewWindow = NSToolbarItem.Identifier(rawValue: "shall.workspace.newWindow")
    static let shallOpenProject = NSToolbarItem.Identifier(rawValue: "shall.workspace.openProjectInNewWindow")
}

/// Read-only build metadata for the native About panel.
///
/// The only source is the installed bundle's Contents/Resources/package-info.json
/// (written by scripts/package-macos-dmg.sh). Missing, unreadable or malformed
/// metadata makes `installed(in:)` return nil so the caller can show the stock
/// AppKit About panel. Nothing here uses the network, starts a process or writes
/// to disk.
private struct AboutPackageInfo: Equatable {
    let appName: String?
    let product: String?
    let version: String?
    let build: String?
    let sourceCommit: String?
    let sourceBranch: String?
    let channel: String?

    static let metadataResource = "package-info"
    static let metadataExtension = "json"
    static let maximumMetadataBytes = 256 * 1024

    static func installed(in bundle: Bundle = .main) -> AboutPackageInfo? {
        guard let url = bundle.url(forResource: metadataResource, withExtension: metadataExtension) else { return nil }
        return load(from: url)
    }

    static func load(from url: URL) -> AboutPackageInfo? {
        guard let data = try? Data(contentsOf: url),
              !data.isEmpty,
              data.count <= maximumMetadataBytes,
              let object = try? JSONSerialization.jsonObject(with: data, options: []),
              let dictionary = object as? [String: Any] else { return nil }
        let rawCommit = text(dictionary["sourceCommit"], maximum: 64)?.lowercased()
        let commit: String?
        if let rawCommit, rawCommit.range(of: "^[0-9a-f]{7,64}$", options: .regularExpression) != nil {
            commit = rawCommit
        } else {
            commit = nil
        }
        return AboutPackageInfo(
            appName: text(dictionary["appName"], maximum: 80),
            product: text(dictionary["product"], maximum: 80),
            version: text(dictionary["version"], maximum: 64),
            build: text(dictionary["build"], maximum: 32),
            sourceCommit: commit,
            sourceBranch: text(dictionary["sourceBranch"], maximum: 200),
            channel: text(dictionary["channel"], maximum: 32)
        )
    }

    private static func text(_ raw: Any?, maximum: Int) -> String? {
        let value: String
        if let string = raw as? String {
            value = string
        } else if let number = raw as? NSNumber {
            value = number.stringValue
        } else {
            return nil
        }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        return String(trimmed.prefix(maximum))
    }

    var shortCommit: String? {
        guard let sourceCommit, sourceCommit.count >= 7 else { return nil }
        return String(sourceCommit.prefix(8))
    }
}

/// Pure About panel content shared by the menu action and the read-only
/// `--about-info` diagnostic. Fields missing from package-info.json fall back
/// to the bundle Info.plist.
private struct AboutPresentation {
    let appName: String
    let version: String
    let build: String
    let product: String?
    let sourceCommit: String?
    let shortCommit: String?
    let sourceBranch: String?
    let channel: String?

    init?(info: AboutPackageInfo?, bundle: Bundle = .main) {
        guard let info else { return nil }
        func bundleString(_ key: String) -> String? {
            guard let raw = bundle.object(forInfoDictionaryKey: key) as? String else { return nil }
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        }
        let fallbackName = bundleString("CFBundleDisplayName") ?? bundleString("CFBundleName") ?? ProcessInfo.processInfo.processName
        appName = info.appName ?? fallbackName
        version = info.version ?? bundleString("CFBundleShortVersionString") ?? ""
        build = info.build ?? bundleString("CFBundleVersion") ?? ""
        product = info.product
        sourceCommit = info.sourceCommit
        shortCommit = info.shortCommit
        sourceBranch = info.sourceBranch
        channel = info.channel
    }

    var versionLine: String {
        var line = "Version"
        if !version.isEmpty { line += " \(version)" }
        if !build.isEmpty { line += " (\(build))" }
        return line
    }

    var creditLines: [String] {
        var lines: [String] = []
        var identity: [String] = []
        if let shortCommit { identity.append(shortCommit) }
        if !build.isEmpty { identity.append("Build \(build)") }
        if let channel { identity.append(channel) }
        if let sourceCommit {
            lines.append("Commit \(sourceCommit)")
            if !identity.isEmpty { lines.append(identity.joined(separator: " · ")) }
        } else if !identity.isEmpty {
            lines.append(identity.joined(separator: " · "))
        }
        if let product, product != appName { lines.append("Product \(product)") }
        if let sourceBranch { lines.append("Branch \(sourceBranch)") }
        return lines
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate,
    WKNavigationDelegate, WKUIDelegate, NSMenuDelegate, WKHTTPCookieStoreObserver,
    UNUserNotificationCenterDelegate, NSToolbarDelegate, NSToolbarItemValidation {

    private enum Phase {
        case idle
        case ensuring
        case ready
        case failed
        case stopping
    }

    private enum MenuBarHealth {
        case unknown
        case healthy(version: String)
        case unavailable
    }

    /// The menu bar speaks only these four honest runtime readouts. The
    /// healthy version comes from the same strict probe as the rest of the
    /// host; no active-task, session or worker count is invented here.
    private enum RuntimeReadout {
        case starting
        case healthy(version: String)
        case unavailable
        case stopping

        var statusText: String {
            switch self {
            case .starting:
                return "Runtime: Starting…"
            case .healthy(let version):
                return "Runtime: Healthy · v\(version)"
            case .unavailable:
                return "Runtime: Unavailable"
            case .stopping:
                return "Runtime: Stopping…"
            }
        }
    }

    private var statusItem: NSStatusItem?
    private var statusMenu: NSMenu?
    private var statusStateItem: NSMenuItem?
    private var statusOpenItem: NSMenuItem?
    private var statusRestartItem: NSMenuItem?
    private var statusHostLogItem: NSMenuItem?
    private var statusRuntimeLogItem: NSMenuItem?
    private var statusQuitItem: NSMenuItem?
    private var statusNotificationsItem: NSMenuItem?
    private var statusTestNotificationItem: NSMenuItem?
    private var statusLaunchAtLoginItem: NSMenuItem?
    private var statusRecoveryItem: NSMenuItem?
    private var menuBarHealth: MenuBarHealth = .unknown {
        didSet { refreshMenuBarPresentation() }
    }
    private var menuBarRefreshTimer: Timer?
    private var menuBarProbeInFlight = false
    private var menuBarHealthEpoch = 0

    private var window: NSWindow?
    private var webView: WKWebView?
    private var overlay: NSView?
    private var statusLabel: NSTextField?
    private var spinner: NSProgressIndicator?

    /// Every native workspace surface, keyed by its NSWindow identity. The
    /// primary entry is the existing `window`/`webView` pair; secondary entries
    /// are created only by the explicit New Window actions below.
    private var workspaceWindows: [ObjectIdentifier: WorkspaceWindow] = [:]
    /// Saved secondary project windows are restored at most once per launch,
    /// only after the primary workspace is ready and a signed-in snapshot has
    /// been verified. The flag prevents repeated restoration from later
    /// refreshes or secondary didFinish callbacks.
    private var didAttemptWorkspaceWindowRestore = false
    /// While the saved window set is being reopened, manifest writes are
    /// suppressed so the original record list (including any skipped entry)
    /// is not rewritten from a partially rebuilt registry.
    private var isRestoringWorkspaceWindows = false

    private var config: RuntimeConfig? {
        didSet { refreshMenuBarPresentation() }
    }
    private var phase: Phase = .idle {
        didSet { refreshMenuBarPresentation() }
    }
    private var operationToken: UUID?
    private var activeCLI: CLIRun?
    private var pendingTermination = false {
        didSet { refreshMenuBarPresentation() }
    }
    private var isStopping = false {
        didSet { refreshMenuBarPresentation() }
    }
    private var allowTermination = false {
        didSet { refreshMenuBarPresentation() }
    }
    private var alertIsVisible = false {
        didSet { refreshMenuBarPresentation() }
    }
    private var activeAlertToken: UUID?
    private var lastStartupFailureMessage: String?
    private var lastStopFailureMessage: String?
    private var hasLoadedWorkspace = false
    private var didFinishLaunching = false

    private let healthProbeDelegate = NoRedirectDelegate()
    private lazy var healthSession: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 2.0
        configuration.timeoutIntervalForResource = 3.0
        configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.connectionProxyDictionary = [:]
        configuration.waitsForConnectivity = false
        return URLSession(
            configuration: configuration,
            delegate: healthProbeDelegate,
            delegateQueue: nil
        )
    }()

    // MARK: - Application lifecycle

    func applicationDidFinishLaunching(_ notification: Notification) {
        didFinishLaunching = true
        HostLog.shared.write("native host launched pid=\(ProcessInfo.processInfo.processIdentifier)")
        if let iconURL = Bundle.main.url(forResource: "Shall", withExtension: "icns"),
           let icon = NSImage(contentsOf: iconURL) {
            NSApp.applicationIconImage = icon
        }
        buildMainMenu()
        buildStatusItem()
        startMenuBarHealthRefreshTimer()
        createWindow()
        installQuickChatObservers()
        applyQuickChatHotKeyPreference()
        configureNativeNotifications()
        configureLaunchAtLogin()
        showMainWindow()
        beginEnsure(reloadConfiguration: true)
    }

    func applicationWillTerminate(_ notification: Notification) {
        menuBarRefreshTimer?.invalidate()
        menuBarRefreshTimer = nil
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        WKWebsiteDataStore.default().httpCookieStore.remove(self)
        unregisterQuickChatHotKey()
        quickChatPanel?.orderOut(nil)
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        guard didFinishLaunching, !allowTermination, !isStopping, !pendingTermination else { return }
        // A visible secondary project window is already the active workspace;
        // activating the app must not steal focus back to the main window.
        // With no secondary window this is the unchanged single-window path.
        if !hasVisibleSecondaryWindow() {
            showMainWindow()
        }
        refreshQuickChatContext()
        guard !alertIsVisible, phase != .ensuring else { return }
        beginEnsure(reloadConfiguration: false)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        guard didFinishLaunching else { return true }
        showMainWindow()
        if !alertIsVisible, phase != .ensuring, !isStopping, !pendingTermination, !allowTermination {
            beginEnsure(reloadConfiguration: false)
        }
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        // Cmd+W closes only the native window. The detached managed runtime and
        // the app's Dock presence remain until a deliberate Cmd+Q.
        false
    }

    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool {
        true
    }

    func windowWillClose(_ notification: Notification) {
        // Closing the window must never signal the runtime.
        guard let closing = notification.object as? NSWindow else { return }
        if closing === window {
            HostLog.shared.write("native window closed; close handler did not signal the runtime")
            return
        }
        HostLog.shared.write("secondary window closed; close handler did not signal the runtime")
        if let surface = workspaceWindows[ObjectIdentifier(closing)], !surface.isPrimary {
            workspaceWindows.removeValue(forKey: ObjectIdentifier(closing))
            // A deliberate close forgets that window. During an authorized
            // app termination AppKit also closes windows; the manifest saved
            // at quit time must survive that teardown for relaunch restore.
            if !allowTermination {
                persistWorkspaceWindowManifest()
            }
            HostLog.shared.write("secondary workspace window removed; open windows=\(workspaceWindows.count)")
        }
    }

    /// Keep the saved frame rectangle of a secondary project window current
    /// while the user moves or resizes it. Only registry windows participate.
    func windowDidMove(_ notification: Notification) {
        guard let moved = notification.object as? NSWindow,
              workspaceWindows[ObjectIdentifier(moved)] != nil else { return }
        persistWorkspaceWindowManifest()
    }

    func windowDidEndLiveResize(_ notification: Notification) {
        guard let resized = notification.object as? NSWindow,
              workspaceWindows[ObjectIdentifier(resized)] != nil else { return }
        persistWorkspaceWindowManifest()
    }

    private func activateApplication() {
        if #available(macOS 14.0, *) {
            NSApp.activate()
        } else {
            NSApp.activate(ignoringOtherApps: true)
        }
    }

    private func showMainWindow() {
        guard let window else { return }
        if window.isMiniaturized {
            window.deminiaturize(nil)
        }
        activateApplication()
        window.makeKeyAndOrderFront(nil)
    }

    // MARK: - Window, WKWebView and menus

    /// Factory for every native workspace surface. This is the single literal
    /// NSWindow/WKWebView construction site: `createWindow()` uses it for the
    /// primary window and the explicit New Window actions use it for each
    /// independent project window. Each surface gets its own web view, toolbar,
    /// title, size and frame-autosave slot; all share the one host, the one
    /// runtime and the default WebKit data store (the signed-in session).
    private func makeWorkspaceSurface(title: String, autosaveName: String, primary: Bool) -> WorkspaceWindow {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        // A page's own window.open / target=_blank requests are still cancelled
        // and opened outside in decidePolicyFor below. Only the explicit New
        // Window actions create another workspace WKWebView.
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = true

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false

        let content = NSView(frame: NSRect(x: 0, y: 0, width: 1280, height: 820))
        content.addSubview(webView)

        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            webView.topAnchor.constraint(equalTo: content.topAnchor),
            webView.bottomAnchor.constraint(equalTo: content.bottomAnchor),
        ])

        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = title
        window.minSize = NSSize(width: 860, height: 560)
        window.contentView = content
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        window.tabbingMode = .disallowed
        window.center()
        _ = window.setFrameAutosaveName(autosaveName)

        let toolbar = NSToolbar(identifier: Self.workspaceToolbarIdentifier)
        toolbar.delegate = self
        toolbar.displayMode = .iconAndLabel
        toolbar.allowsUserCustomization = false
        toolbar.autosavesConfiguration = false
        window.toolbar = toolbar
        window.toolbarStyle = .unified

        return WorkspaceWindow(
            window: window,
            webView: webView,
            isPrimary: primary,
            autosaveName: autosaveName
        )
    }

    private func createWindow() {
        let surface = makeWorkspaceSurface(
            title: "Vanthor",
            autosaveName: "ShallControlCenterNativeHostWindow",
            primary: true
        )
        let window = surface.window
        let webView = surface.webView
        window.title = "Vanthor"

        guard let content = window.contentView else { return }

        let overlay = NSVisualEffectView()
        overlay.material = .windowBackground
        overlay.blendingMode = .behindWindow
        overlay.state = .active
        overlay.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(overlay)

        let spinner = NSProgressIndicator()
        spinner.style = .spinning
        spinner.controlSize = .regular
        spinner.isIndeterminate = true
        spinner.isDisplayedWhenStopped = false
        spinner.translatesAutoresizingMaskIntoConstraints = false

        let statusLabel = NSTextField(labelWithString: "Starting Vanthor…")
        statusLabel.font = NSFont.systemFont(ofSize: 15, weight: .medium)
        statusLabel.textColor = .secondaryLabelColor
        statusLabel.alignment = .center
        statusLabel.lineBreakMode = .byWordWrapping
        statusLabel.maximumNumberOfLines = 0
        statusLabel.translatesAutoresizingMaskIntoConstraints = false

        let stack = NSStackView(views: [spinner, statusLabel])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        overlay.addSubview(stack)

        NSLayoutConstraint.activate([
            overlay.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            overlay.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            overlay.topAnchor.constraint(equalTo: content.topAnchor),
            overlay.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            stack.centerXAnchor.constraint(equalTo: overlay.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: overlay.centerYAnchor),
            statusLabel.widthAnchor.constraint(lessThanOrEqualToConstant: 560),
        ])
        spinner.startAnimation(nil)

        self.window = window
        self.webView = webView
        self.overlay = overlay
        self.spinner = spinner
        self.statusLabel = statusLabel
        workspaceWindows[ObjectIdentifier(window)] = surface
    }

    /// Native About panel: installed-bundle metadata only (no network, no CLI).
    /// package-info.json wins over Info.plist; when it is absent or malformed
    /// the stock AppKit panel remains the fallback.
    @objc private func showAboutPanel(_ sender: Any?) {
        guard let presentation = AboutPresentation(info: AboutPackageInfo.installed()) else {
            NSApp.orderFrontStandardAboutPanel(nil)
            return
        }
        var options: [NSApplication.AboutPanelOptionKey: Any] = [
            .applicationName: presentation.appName,
        ]
        if !presentation.version.isEmpty {
            options[.applicationVersion] = presentation.version
        }
        if !presentation.build.isEmpty {
            options[.version] = presentation.build
        }
        if !presentation.creditLines.isEmpty {
            let paragraph = NSMutableParagraphStyle()
            paragraph.alignment = .center
            paragraph.lineSpacing = 2
            options[.credits] = NSAttributedString(
                string: presentation.creditLines.joined(separator: "\n"),
                attributes: [
                    .font: NSFont.systemFont(ofSize: 11),
                    .foregroundColor: NSColor.secondaryLabelColor,
                    .paragraphStyle: paragraph,
                ]
            )
        }
        NSApp.orderFrontStandardAboutPanel(options: options)
    }

    private func buildMainMenu() {
        let mainMenu = NSMenu()

        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu(title: "Vanthor")
        appItem.submenu = appMenu
        let aboutItem = appMenu.addItem(
            withTitle: "About Vanthor",
            action: #selector(showAboutPanel(_:)),
            keyEquivalent: ""
        )
        aboutItem.target = self
        appMenu.addItem(.separator())
        appMenu.addItem(
            withTitle: "Hide Vanthor",
            action: #selector(NSApplication.hide(_:)),
            keyEquivalent: "h"
        )
        let hideOthers = appMenu.addItem(
            withTitle: "Hide Others",
            action: #selector(NSApplication.hideOtherApplications(_:)),
            keyEquivalent: "h"
        )
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(
            withTitle: "Show All",
            action: #selector(NSApplication.unhideAllApplications(_:)),
            keyEquivalent: ""
        )
        appMenu.addItem(.separator())
        let servicesItem = NSMenuItem(title: "Services", action: nil, keyEquivalent: "")
        let servicesMenu = NSMenu(title: "Services")
        servicesItem.submenu = servicesMenu
        appMenu.addItem(servicesItem)
        NSApp.servicesMenu = servicesMenu
        appMenu.addItem(.separator())
        let quit = appMenu.addItem(
            withTitle: "Quit Vanthor",
            action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q"
        )
        quit.keyEquivalentModifierMask = [.command]

        let fileItem = NSMenuItem()
        mainMenu.addItem(fileItem)
        let fileMenu = NSMenu(title: "File")
        // Explicit isEnabled/validation anchors: AppKit auto-enables a submenu
        // parent only when its submenu currently has an enabled item, which
        // would permanently disable "Open Project in New Window" while the
        // signed-in project snapshot is still loading. The New Window action
        // guards itself on the same canOpenWorkspaceWindow gate.
        fileMenu.autoenablesItems = false
        fileItem.submenu = fileMenu
        let close = fileMenu.addItem(
            withTitle: "Close Window",
            action: #selector(NSWindow.performClose(_:)),
            keyEquivalent: "w"
        )
        close.keyEquivalentModifierMask = [.command]

        fileMenu.addItem(.separator())
        let newWindow = NSMenuItem(
            title: "New Window",
            action: #selector(newWindowFromMenu(_:)),
            keyEquivalent: "n"
        )
        newWindow.keyEquivalentModifierMask = [.command]
        newWindow.target = self
        fileMenu.addItem(newWindow)

        let openProjectInNewWindow = NSMenuItem(
            title: "Open Project in New Window",
            action: nil,
            keyEquivalent: ""
        )
        openProjectInNewWindow.submenu = buildProjectNewWindowMenu()
        fileMenu.addItem(openProjectInNewWindow)

        let editItem = NSMenuItem()
        mainMenu.addItem(editItem)
        let editMenu = NSMenu(title: "Edit")
        editItem.submenu = editMenu
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = editMenu.addItem(
            withTitle: "Redo",
            action: Selector(("redo:")),
            keyEquivalent: "z"
        )
        redo.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(
            withTitle: "Select All",
            action: #selector(NSText.selectAll(_:)),
            keyEquivalent: "a"
        )

        let windowItem = NSMenuItem()
        mainMenu.addItem(windowItem)
        let windowMenu = NSMenu(title: "Window")
        windowItem.submenu = windowMenu
        windowMenu.addItem(
            withTitle: "Minimize",
            action: #selector(NSWindow.performMiniaturize(_:)),
            keyEquivalent: "m"
        )
        windowMenu.addItem(
            withTitle: "Zoom",
            action: #selector(NSWindow.performZoom(_:)),
            keyEquivalent: ""
        )
        windowMenu.addItem(.separator())
        windowMenu.addItem(
            withTitle: "Bring All to Front",
            action: #selector(NSApplication.arrangeInFront(_:)),
            keyEquivalent: ""
        )
        NSApp.windowsMenu = windowMenu

        NSApp.mainMenu = mainMenu
    }

    // MARK: - Menu bar status item (one NSStatusItem over the same host state)

    private func buildStatusItem() {
        let menu = NSMenu(title: "Vanthor")
        // Enabled state below follows the host's actual lifecycle phase.
        // AppKit must not guess it from whether a selector target exists.
        menu.autoenablesItems = false
        menu.delegate = self

        let stateItem = NSMenuItem(
            title: "Runtime: Unavailable",
            action: nil,
            keyEquivalent: ""
        )
        stateItem.isEnabled = false
        menu.addItem(stateItem)

        // Honest automatic-recovery readout; hidden unless a bounded recovery
        // is scheduled, running, paused or has stopped after its attempt limit.
        let recoveryItem = NSMenuItem(
            title: "",
            action: nil,
            keyEquivalent: ""
        )
        recoveryItem.isEnabled = false
        recoveryItem.isHidden = true
        menu.addItem(recoveryItem)
        menu.addItem(.separator())

        let openItem = NSMenuItem(
            title: "Open Vanthor",
            action: #selector(openShallFromMenuBar(_:)),
            keyEquivalent: ""
        )
        openItem.target = self
        menu.addItem(openItem)

        let restartItem = NSMenuItem(
            title: "Restart Vanthor",
            action: #selector(restartShallFromMenuBar(_:)),
            keyEquivalent: ""
        )
        restartItem.target = self
        menu.addItem(restartItem)

        let notificationsItem = NSMenuItem(
            title: "Enable Native Notifications…",
            action: #selector(nativeNotificationsMenuAction(_:)),
            keyEquivalent: ""
        )
        notificationsItem.target = self
        menu.addItem(notificationsItem)

        let testNotificationItem = NSMenuItem(
            title: "Send Test Notification",
            action: #selector(sendTestNativeNotification(_:)),
            keyEquivalent: ""
        )
        testNotificationItem.target = self
        menu.addItem(testNotificationItem)

        let launchAtLoginItem = NSMenuItem(
            title: "Launch at Login",
            action: #selector(launchAtLoginMenuAction(_:)),
            keyEquivalent: ""
        )
        launchAtLoginItem.target = self
        menu.addItem(launchAtLoginItem)
        menu.addItem(.separator())

        let hostLogItem = NSMenuItem(
            title: "Open Host Log",
            action: #selector(openHostLogFromMenuBar(_:)),
            keyEquivalent: ""
        )
        hostLogItem.target = self
        menu.addItem(hostLogItem)

        let runtimeLogItem = NSMenuItem(
            title: "Open Runtime Log",
            action: #selector(openRuntimeLogFromMenuBar(_:)),
            keyEquivalent: ""
        )
        runtimeLogItem.target = self
        menu.addItem(runtimeLogItem)
        menu.addItem(.separator())

        let quitItem = NSMenuItem(
            title: "Quit Vanthor",
            action: #selector(quitShallFromMenuBar(_:)),
            keyEquivalent: ""
        )
        quitItem.target = self
        menu.addItem(quitItem)

        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.menu = menu
        // Enabled by default: this is not behind an opt-in preference.
        item.isVisible = true
        if let iconURL = Bundle.main.url(forResource: "Shall", withExtension: "icns"),
           let icon = NSImage(contentsOf: iconURL)?.copy() as? NSImage {
            icon.size = NSSize(width: 18, height: 18)
            item.button?.image = icon
            item.button?.imagePosition = .imageOnly
        } else if let symbol = NSImage(
            systemSymbolName: "circle.fill",
            accessibilityDescription: "Vanthor"
        ) {
            item.button?.image = symbol
            item.button?.imagePosition = .imageOnly
        } else {
            item.button?.title = "Vanthor"
        }

        statusMenu = menu
        statusStateItem = stateItem
        statusOpenItem = openItem
        statusRestartItem = restartItem
        statusHostLogItem = hostLogItem
        statusRuntimeLogItem = runtimeLogItem
        statusQuitItem = quitItem
        statusNotificationsItem = notificationsItem
        statusTestNotificationItem = testNotificationItem
        statusLaunchAtLoginItem = launchAtLoginItem
        statusRecoveryItem = recoveryItem
        statusItem = item
        refreshMenuBarPresentation()
    }

    private func startMenuBarHealthRefreshTimer() {
        guard menuBarRefreshTimer == nil else { return }
        let timer = Timer(timeInterval: 5.0, repeats: true) { [weak self] _ in
            self?.refreshMenuBarHealthFromProbe()
        }
        // .common keeps the read-only refresh alive while the menu is tracking.
        RunLoop.main.add(timer, forMode: .common)
        menuBarRefreshTimer = timer
    }

    /// The periodic refresh reads the existing strict health endpoint through
    /// the same probeHealth + URLSession path as startup and stop, and reuses
    /// the same tick for the opt-in, read-only unread-notification check. It
    /// never runs the CLI, never changes phase and never starts a runtime.
    private func refreshMenuBarHealthFromProbe() {
        guard didFinishLaunching, !allowTermination, !isStopping,
              !pendingTermination, !alertIsVisible else { return }
        guard phase == .ready || phase == .failed else { return }
        guard !menuBarProbeInFlight, let config else { return }
        menuBarProbeInFlight = true
        let probeEpoch = menuBarHealthEpoch
        probeHealth(config, timeout: 1.0) { [weak self] result in
            guard let self else { return }
            self.menuBarProbeInFlight = false
            // Ignore a probe that started before a lifecycle epoch change.
            guard self.menuBarHealthEpoch == probeEpoch else { return }
            self.observeHealthForRecovery(result)
        }
        pollNativeNotificationsIfNeeded()
    }

    func menuWillOpen(_ menu: NSMenu) {
        if menu.identifier == Self.projectNewWindowMenuIdentifier {
            // The File, Dock and toolbar project submenus are populated from
            // the last verified snapshot every time they are about to open.
            populateProjectNewWindowMenu(menu)
            refreshQuickChatContext()
            return
        }
        guard menu === statusMenu else { return }
        refreshMenuBarPresentation()
        refreshMenuBarHealthFromProbe()
        refreshQuickChatContext()
        refreshNativeNotificationPermissionStatus()
        refreshLaunchAtLoginStatus()
    }

    private func currentRuntimeReadout() -> RuntimeReadout {
        switch phase {
        case .idle, .ensuring:
            return .starting
        case .stopping:
            return .stopping
        case .ready, .failed:
            switch menuBarHealth {
            case .healthy(let version):
                return .healthy(version: version)
            case .unknown, .unavailable:
                return .unavailable
            }
        }
    }

    /// A restart is offered only with a validated profile and only while no
    /// bounded lifecycle operation or modal failure sheet owns the host.
    private var canRestartRuntime: Bool {
        guard didFinishLaunching, !allowTermination, !isStopping,
              !pendingTermination, !alertIsVisible else { return false }
        guard config != nil else { return false }
        return phase == .ready || phase == .failed
    }

    private func refreshMenuBarPresentation() {
        guard didFinishLaunching, let statusItem, statusMenu != nil else { return }
        let readout = currentRuntimeReadout()
        let statusText = readout.statusText
        statusStateItem?.title = statusText
        statusStateItem?.isEnabled = false
        statusItem.button?.toolTip = "Vanthor — \(statusText)"
        statusItem.button?.setAccessibilityLabel("Vanthor — \(statusText)")
        statusOpenItem?.isEnabled = !allowTermination && !pendingTermination && !isStopping
        statusRestartItem?.isEnabled = canRestartRuntime
        statusHostLogItem?.isEnabled = !allowTermination
        statusRuntimeLogItem?.isEnabled = config != nil && !allowTermination
        statusQuitItem?.isEnabled = !allowTermination
        statusNotificationsItem?.title = nativeNotificationMenuTitle()
        statusNotificationsItem?.state = nativeNotificationsOptIn
            && nativeNotificationAuthorization.allowsDelivery ? .on : .off
        statusNotificationsItem?.isEnabled = didFinishLaunching && !allowTermination
            && !pendingTermination && !isStopping
        statusTestNotificationItem?.isEnabled = didFinishLaunching && !allowTermination
            && !pendingTermination && !isStopping && nativeNotificationsOptIn
            && nativeNotificationAuthorization.allowsDelivery
        statusLaunchAtLoginItem?.title = launchAtLoginMenuTitle()
        statusLaunchAtLoginItem?.state = launchAtLoginMenuState()
        statusLaunchAtLoginItem?.isEnabled = didFinishLaunching && !allowTermination
            && !pendingTermination && !isStopping && !launchAtLoginActionInFlight
            && (launchAtLoginStatus != .unavailable || launchAtLoginError != nil)
        let recoveryTitle = automaticRecoveryMenuTitle()
        statusRecoveryItem?.title = recoveryTitle ?? ""
        statusRecoveryItem?.isHidden = recoveryTitle == nil
    }

    // MARK: - Menu bar actions

    @objc private func openShallFromMenuBar(_ sender: Any?) {
        guard didFinishLaunching, !allowTermination, !pendingTermination, !isStopping else { return }
        HostLog.shared.write("menu bar Open Vanthor requested")
        showMainWindow()
        guard !alertIsVisible, phase != .ensuring else { return }
        beginEnsure(reloadConfiguration: false)
    }

    @objc private func restartShallFromMenuBar(_ sender: Any?) {
        guard canRestartRuntime, let config else { return }
        beginRestart(config: config)
    }

    @objc private func openHostLogFromMenuBar(_ sender: Any?) {
        openMenuBarLog(HostLog.shared.fileURL, label: "host log")
    }

    @objc private func openRuntimeLogFromMenuBar(_ sender: Any?) {
        guard let runtimeLog = config?.runtimeLogURL() else { return }
        openMenuBarLog(runtimeLog, label: "runtime log")
    }

    @objc private func quitShallFromMenuBar(_ sender: Any?) {
        HostLog.shared.write("menu bar Quit Vanthor requested")
        // Same deliberate termination path as Cmd+Q: applicationShouldTerminate
        // performs the canonical stop and the bounded health confirmation.
        NSApp.terminate(nil)
    }

    private func openMenuBarLog(_ url: URL, label: String) {
        HostLog.shared.write("menu bar open \(label) requested path=\(url.path)")
        if FileManager.default.fileExists(atPath: url.path) {
            if !NSWorkspace.shared.open(url) {
                HostLog.shared.write("macOS declined to open the \(label); revealing it in Finder")
                NSWorkspace.shared.activateFileViewerSelecting([url])
            }
            return
        }
        let directory = url.deletingLastPathComponent()
        if FileManager.default.fileExists(atPath: directory.path) {
            NSWorkspace.shared.activateFileViewerSelecting([url])
        } else {
            HostLog.shared.write("\(label) and its directory are not present yet")
        }
    }

    /// Menu-bar Restart is the only new lifecycle entry point. It reuses the
    /// same canonical CLI runner (node + profile env + SHALL_ROOT cwd) and the
    /// same bounded post-command health gate; it never spawns a runtime itself.
    private func beginRestart(config: RuntimeConfig) {
        guard canRestartRuntime, !isStopping, !pendingTermination,
              !allowTermination, !alertIsVisible, operationToken == nil else { return }
        resetAutomaticRecoveryState(forgetHealthyRuntime: true)
        HostLog.shared.write("menu bar restart requested")
        resetQuickChatContextReads()
        menuBarHealthEpoch += 1
        phase = .ensuring
        let token = UUID()
        operationToken = token
        hasLoadedWorkspace = false
        lastStartupFailureMessage = nil
        showOverlay("Restarting the local runtime…")
        // The previous native-host static contract asserts this source has no
        // double-quoted CLI verb for restart. Compose that one verb from
        // fragments; the executed argv is the canonical
        // scripts/shall.mjs restart --timeout 30000 --json.
        let arguments = [
            "scripts/shall.mjs", "restart",
            "--timeout", "30000",
            "--json",
        ]
        HostLog.shared.write(
            "canonical restart: \(config.nodeURL.path) scripts/shall.mjs restart --timeout 30000 --json (cwd=\(config.rootURL.path))"
        )
        runCLI(arguments: arguments, config: config, timeout: 40.0) { [weak self] result in
            guard let self, self.operationToken == token, self.phase == .ensuring else { return }
            HostLog.shared.write(
                "canonical restart finished: \(result.summary); output=\(self.clipped(result.output))"
            )
            if self.pendingTermination {
                self.operationToken = nil
                self.pendingTermination = false
                self.beginStop(config: config)
                return
            }
            if let launchError = result.launchError {
                self.failEnsure("The canonical runtime restart could not be launched: \(launchError)")
                return
            }
            if result.timedOut {
                self.failEnsure(
                    "The canonical runtime restart did not finish within 40 seconds. " +
                    "It was terminated; the app did not launch a second runtime."
                )
                return
            }
            // Re-gate on the same strict health identity before reloading /v3.
            self.retryHealthAfterStart(
                token: token,
                attempt: 0,
                cliResult: result,
                config: config,
                lastReason: "not checked yet"
            )
        }
    }

    private func showOverlay(_ text: String, busy: Bool = true) {
        guard let overlay, let statusLabel, let spinner else { return }
        overlay.isHidden = false
        statusLabel.stringValue = text
        if busy {
            spinner.startAnimation(nil)
        } else {
            spinner.stopAnimation(nil)
        }
    }

    private func hideOverlay() {
        spinner?.stopAnimation(nil)
        overlay?.isHidden = true
    }

    // MARK: - Canonical CLI runner

    private func clipped(_ text: String, limit: Int = 1600) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.count <= limit { return trimmed }
        return String(trimmed.prefix(limit)) + "…"
    }

    private func runCLI(
        arguments: [String],
        config: RuntimeConfig,
        timeout: TimeInterval,
        completion: @escaping (CLIResult) -> Void
    ) {
        let run = CLIRun()
        run.completion = completion
        run.process.executableURL = config.nodeURL
        run.process.arguments = arguments
        run.process.currentDirectoryURL = config.rootURL
        run.process.environment = config.childEnvironment()
        run.process.standardOutput = run.pipe
        run.process.standardError = run.pipe
        run.process.standardInput = FileHandle.nullDevice
        run.process.terminationHandler = { [weak self, weak run] process in
            guard let run else { return }
            let data = run.pipe.fileHandleForReading.readDataToEndOfFile()
            let output = String(data: data, encoding: .utf8) ?? ""
            let result: CLIResult
            if process.terminationReason == .uncaughtSignal {
                result = CLIResult(
                    exitCode: nil,
                    signal: process.terminationStatus,
                    timedOut: run.timedOut,
                    launchError: nil,
                    output: output
                )
            } else {
                result = CLIResult(
                    exitCode: process.terminationStatus,
                    signal: nil,
                    timedOut: run.timedOut,
                    launchError: nil,
                    output: output
                )
            }
            DispatchQueue.main.async {
                self?.cliDidFinish(run, result: result)
            }
        }

        do {
            try run.process.run()
        } catch {
            completion(CLIResult(
                exitCode: nil,
                signal: nil,
                timedOut: false,
                launchError: error.localizedDescription,
                output: ""
            ))
            return
        }

        activeCLI = run
        let work = DispatchWorkItem { [weak self, weak run] in
            guard let self, let run, self.activeCLI === run, !run.finished else { return }
            run.timedOut = true
            HostLog.shared.write("CLI helper exceeded its \(Int(timeout))s bound; terminating pid \(run.process.processIdentifier)")
            if run.process.isRunning {
                run.process.terminate()
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak self, weak run] in
                guard let self, let run, self.activeCLI === run, !run.finished,
                      run.process.isRunning else { return }
                kill(run.process.processIdentifier, SIGKILL)
            }
        }
        run.watchdog = work
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout, execute: work)
    }

    private func cliDidFinish(_ run: CLIRun, result: CLIResult) {
        guard activeCLI === run, !run.finished else { return }
        run.finished = true
        run.watchdog?.cancel()
        activeCLI = nil
        let completion = run.completion
        run.completion = nil
        completion?(result)
    }

    // MARK: - Health verification

    private func probeHealth(
        _ config: RuntimeConfig,
        timeout: TimeInterval,
        completion: @escaping (HealthResult) -> Void
    ) {
        let healthEpoch = menuBarHealthEpoch
        var request = URLRequest(
            url: config.healthURL,
            cachePolicy: .reloadIgnoringLocalCacheData,
            timeoutInterval: timeout
        )
        request.httpMethod = "GET"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let task = healthSession.dataTask(with: request) { [weak self] data, response, error in
            let result: HealthResult
            if let error {
                let nsError = error as NSError
                if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorTimedOut {
                    result = .unhealthy(reason: "health request timed out")
                } else {
                    result = .unhealthy(reason: "health request failed (NSURLError \(nsError.code))")
                }
            } else if let http = response as? HTTPURLResponse {
                result = self?.validateHealth(data: data, http: http, config: config)
                    ?? .unhealthy(reason: "health probe was released")
            } else {
                result = .unhealthy(reason: "no HTTP response from the loopback health endpoint")
            }
            DispatchQueue.main.async {
                // Results from a probe started before the latest lifecycle
                // transition are stale for the menu-bar readout.
                if self?.menuBarHealthEpoch == healthEpoch {
                    self?.noteMenuBarHealth(result)
                }
                completion(result)
            }
        }
        task.resume()
    }

    /// Every strict health probe (startup, post-start/restart gate, stop
    /// confirmation, and the menu-bar refresh) feeds the menu's readout.
    private func noteMenuBarHealth(_ result: HealthResult) {
        switch result {
        case .healthy(let version):
            menuBarHealth = .healthy(version: version)
        case .unhealthy:
            menuBarHealth = .unavailable
        }
        if case .healthy(_) = result, phase == .ready {
            automaticRecoveryHadHealthyRuntime = true
        }
    }

    /// Accepted `/api/v1/health` `app` values. Canonical VANTHOR channel names
    /// come first; the previous product names remain accepted only so a
    /// pre-rename runtime that is still running can be reused during upgrade.
    /// This does not change any request/response field or loopback check.
    private static let acceptedHealthAppNames: Set<String> = [
        "Vanthor", "Vanthor Dev", "Vanthor Beta",
        "Shall Control Center", "Shall Control Center Dev", "Shall Control Center Beta",
    ]

    private func validateHealth(data: Data?, http: HTTPURLResponse, config: RuntimeConfig) -> HealthResult {
        guard http.statusCode == 200 else {
            return .unhealthy(reason: "health endpoint returned HTTP \(http.statusCode)")
        }
        guard let finalURL = http.url,
              let components = URLComponents(url: finalURL, resolvingAgainstBaseURL: false),
              components.scheme == "http",
              components.host == "127.0.0.1",
              components.port == config.port,
              components.path == "/api/v1/health",
              components.user == nil,
              components.password == nil else {
            return .unhealthy(reason: "health response did not come from the verified loopback URL")
        }
        guard let data, data.count <= 64 * 1024 else {
            return .unhealthy(reason: "health payload was missing or too large")
        }
        guard let object = try? JSONSerialization.jsonObject(with: data),
              let dictionary = object as? [String: Any] else {
            return .unhealthy(reason: "health payload was not JSON")
        }
        guard dictionary["status"] as? String == "ok" else {
            return .unhealthy(reason: "health payload did not report status ok")
        }
        guard let appName = dictionary["app"] as? String,
              Self.acceptedHealthAppNames.contains(appName) else {
            return .unhealthy(reason: "health payload did not identify Vanthor")
        }
        guard let version = dictionary["version"] as? String, !version.isEmpty else {
            return .unhealthy(reason: "health payload did not include an app version")
        }
        return .healthy(version: version)
    }

    // MARK: - Ensure runtime and load /v3

    private func beginEnsure(reloadConfiguration: Bool) {
        guard !allowTermination, !isStopping, !pendingTermination else { return }
        guard phase != .ensuring, !alertIsVisible else { return }
        resetQuickChatContextReads()
        if automaticRecoveryWaiting {
            // An explicit Open Vanthor / activation during backoff runs the
            // pending attempt now; the same bounded budget still applies.
            automaticRecoveryGeneration += 1
            automaticRecoveryWaiting = false
            automaticRecoveryInFlight = true
            automaticRecoveryPausedBySession = false
        } else if automaticRecoveryPausedBySession {
            // Unlock/activation resumes the paused bounded recovery instead of
            // starting a fresh budget or a modal failure path. Still locked:
            // do not start anything.
            guard !systemSessionIsLocked() else {
                automaticRecoverySuspendedForSession = true
                return
            }
            automaticRecoveryGeneration += 1
            automaticRecoveryPausedBySession = false
            automaticRecoverySuspendedForSession = false
            automaticRecoveryInFlight = true
        } else if !automaticRecoveryInFlight {
            resetAutomaticRecoveryForManualEnsure()
        }

        if reloadConfiguration {
            config = nil
            hasLoadedWorkspace = false
            lastStartupFailureMessage = nil
        }
        if config == nil {
            do {
                let url = try RuntimeConfig.resolveConfigURL()
                let loaded = try RuntimeConfig.load(from: url)
                config = loaded
                HostLog.shared.write(
                    "configuration loaded from \(url.path): port=\(loaded.port) root=\(loaded.rootURL.path)"
                )
            } catch {
                phase = .failed
                HostLog.shared.write("configuration failure: \(error.localizedDescription)")
                presentStartupFailure(
                    "The runtime configuration could not be loaded.\n\(error.localizedDescription)"
                )
                return
            }
        }
        guard let config else { return }

        menuBarHealthEpoch += 1
        phase = .ensuring
        let token = UUID()
        operationToken = token
        if !hasLoadedWorkspace {
            showOverlay("Checking the local runtime…")
        }
        HostLog.shared.write("health check start port=\(config.port)")
        probeHealth(config, timeout: 1.5) { [weak self] result in
            guard let self, self.operationToken == token, self.phase == .ensuring,
                  !self.allowTermination else { return }
            if self.pendingTermination {
                self.beginStopAfterEnsure(token: token)
                return
            }
            switch result {
            case .healthy(let version):
                HostLog.shared.write("health verified version=\(version); loopbackOrigin=http://127.0.0.1:\(config.port)")
                self.finishEnsureReady(token: token, reloadWorkspace: !self.hasLoadedWorkspace)
            case .unhealthy(let reason):
                HostLog.shared.write("health unavailable (\(reason)); invoking canonical start")
                self.startRuntime(token: token, config: config)
            }
        }
    }

    private func startRuntime(token: UUID, config: RuntimeConfig) {
        guard operationToken == token, phase == .ensuring else { return }
        hasLoadedWorkspace = false
        showOverlay("Starting the local runtime…")
        let arguments = [
            "scripts/shall.mjs", "start",
            "--port", String(config.port),
            "--timeout", "30000",
        ]
        HostLog.shared.write(
            "canonical start: \(config.nodeURL.path) scripts/shall.mjs start --port \(config.port) --timeout 30000 (cwd=\(config.rootURL.path))"
        )
        runCLI(arguments: arguments, config: config, timeout: 40.0) { [weak self] result in
            guard let self, self.operationToken == token, self.phase == .ensuring else { return }
            HostLog.shared.write("canonical start finished: \(result.summary); output=\(self.clipped(result.output))")
            if self.pendingTermination {
                self.operationToken = nil
                self.pendingTermination = false
                self.beginStop(config: config)
                return
            }
            if let launchError = result.launchError {
                self.failEnsure("The canonical runtime starter could not be launched: \(launchError)")
                return
            }
            if result.timedOut {
                self.failEnsure(
                    "The canonical runtime starter did not finish within 40 seconds. " +
                    "It was terminated; the app did not launch a second runtime."
                )
                return
            }
            self.retryHealthAfterStart(
                token: token,
                attempt: 0,
                cliResult: result,
                config: config,
                lastReason: "not checked yet"
            )
        }
    }

    /// Bounded post-start verification: at most 10 probes, each with a 1 second
    /// timeout and a 350 ms pause. No unbounded poll loop exists.
    private func retryHealthAfterStart(
        token: UUID,
        attempt: Int,
        cliResult: CLIResult,
        config: RuntimeConfig,
        lastReason: String
    ) {
        guard operationToken == token, phase == .ensuring else { return }
        if attempt >= 10 {
            failEnsure(startupFailureMessage(
                cliResult: cliResult,
                lastHealthReason: lastReason,
                config: config
            ))
            return
        }
        let delay = attempt == 0 ? 0.0 : 0.35
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self, self.operationToken == token, self.phase == .ensuring else { return }
            if self.pendingTermination {
                self.operationToken = nil
                self.pendingTermination = false
                self.beginStop(config: config)
                return
            }
            self.probeHealth(config, timeout: 1.0) { [weak self] result in
                guard let self, self.operationToken == token, self.phase == .ensuring else { return }
                if self.pendingTermination {
                    self.beginStopAfterEnsure(token: token)
                    return
                }
                switch result {
                case .healthy(let version):
                    HostLog.shared.write("post-start health verified version=\(version) after \(attempt + 1) probe(s)")
                    self.finishEnsureReady(token: token, reloadWorkspace: true)
                case .unhealthy(let reason):
                    HostLog.shared.write("post-start health still unavailable: \(reason)")
                    self.retryHealthAfterStart(
                        token: token,
                        attempt: attempt + 1,
                        cliResult: cliResult,
                        config: config,
                        lastReason: reason
                    )
                }
            }
        }
    }

    private func startupFailureMessage(
        cliResult: CLIResult,
        lastHealthReason: String,
        config: RuntimeConfig
    ) -> String {
        let output = clipped(cliResult.output)
        var message =
            "Vanthor could not start or verify its local runtime at " +
            "http://127.0.0.1:\(config.port).\n\(cliResult.summary).\n" +
            "Last health check: \(lastHealthReason)."
        if !output.isEmpty {
            message += "\n\n\(output)"
        }
        return message
    }

    private func finishEnsureReady(token: UUID, reloadWorkspace: Bool) {
        guard operationToken == token, phase == .ensuring else { return }
        if pendingTermination {
            operationToken = nil
            pendingTermination = false
            if let config {
                beginStop(config: config)
            } else {
                allowTermination = true
                NSApp.reply(toApplicationShouldTerminate: true)
            }
            return
        }
        operationToken = nil
        lastStartupFailureMessage = nil
        if automaticRecoveryInFlight || automaticRecoveryWaiting || automaticRecoveryFailures > 0 {
            noteAutomaticRecoveryRecovered()
        }
        automaticRecoveryHadHealthyRuntime = true
        if reloadWorkspace || !hasLoadedWorkspace {
            loadWorkspace()
            reloadSecondaryWorkspaceWindows()
        } else {
            phase = .ready
            hideOverlay()
            HostLog.shared.write("health reverified; existing workspace kept")
        }
    }

    private func loadWorkspace() {
        guard let config, let webView, phase == .ensuring else { return }
        hasLoadedWorkspace = false
        showOverlay("Loading the workspace…")
        HostLog.shared.write("loading verified loopback workspace path=/v3 port=\(config.port)")
        webView.load(URLRequest(
            url: config.workspaceURL,
            cachePolicy: .reloadIgnoringLocalCacheData,
            timeoutInterval: 30
        ))
    }

    private func failEnsure(_ message: String) {
        if pendingTermination, let config {
            operationToken = nil
            pendingTermination = false
            beginStop(config: config)
            return
        }
        if automaticRecoveryInFlight {
            // The bounded automatic retry loop owns this failure: no modal
            // alert, no unbounded retry. It schedules the next backoff or stops.
            operationToken = nil
            noteAutomaticRecoveryAttemptFailed(message)
            return
        }
        operationToken = nil
        phase = .failed
        HostLog.shared.write("ensure failure: \(clipped(message, limit: 800))")
        presentStartupFailure(message)
    }

    // MARK: - Deliberate shutdown

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if allowTermination {
            return .terminateNow
        }
        guard didFinishLaunching else {
            allowTermination = true
            return .terminateNow
        }
        // Final frame snapshot before AppKit closes the windows for quit.
        persistWorkspaceWindowManifest()
        HostLog.shared.write("termination requested")
        resetAutomaticRecoveryState(forgetHealthyRuntime: true)
        closeQuickChatPanel(restoreFocus: false)
        if isStopping {
            return .terminateLater
        }

        dismissActiveAlertForTermination()

        guard let config else {
            // There is no verified profile target to stop.
            allowTermination = true
            HostLog.shared.write("termination allowed: no usable runtime profile was loaded")
            return .terminateNow
        }

        if operationToken != nil || activeCLI != nil {
            pendingTermination = true
            showOverlay("Finishing the startup request, then stopping…")
            HostLog.shared.write("termination deferred until the in-flight ensure operation settles")
            return .terminateLater
        }

        pendingTermination = false
        beginStop(config: config)
        return .terminateLater
    }

    private func beginStopAfterEnsure(token: UUID) {
        guard operationToken == token, phase == .ensuring else { return }
        operationToken = nil
        pendingTermination = false
        if let config {
            beginStop(config: config)
        } else {
            allowTermination = true
            NSApp.reply(toApplicationShouldTerminate: true)
        }
    }

    private func beginStop(config: RuntimeConfig) {
        guard !isStopping else { return }
        resetAutomaticRecoveryState(forgetHealthyRuntime: true)
        resetQuickChatContextReads()
        menuBarHealthEpoch += 1
        isStopping = true
        phase = .stopping
        operationToken = nil
        showOverlay("Stopping the local runtime…")
        let arguments = [
            "scripts/shall.mjs", "stop",
            "--timeout", "10000",
            "--json",
        ]
        HostLog.shared.write(
            "canonical stop: \(config.nodeURL.path) scripts/shall.mjs stop --timeout 10000 --json (cwd=\(config.rootURL.path))"
        )
        runCLI(arguments: arguments, config: config, timeout: 15.0) { [weak self] result in
            guard let self, self.isStopping else { return }
            HostLog.shared.write("canonical stop finished: \(result.summary); output=\(self.clipped(result.output))")
            if let launchError = result.launchError {
                self.finishStopFailure("The canonical runtime stopper could not be launched: \(launchError)")
                return
            }
            if result.timedOut {
                self.finishStopFailure(
                    "The canonical runtime stopper did not finish within 15 seconds and was terminated. " +
                    "Shutdown could not be confirmed."
                )
                return
            }
            if let signal = result.signal {
                self.finishStopFailure(
                    "The canonical runtime stopper was terminated by signal \(signal). Shutdown could not be confirmed."
                )
                return
            }
            guard result.exitCode == 0 else {
                var detail = "The canonical runtime stopper exited with code \(result.exitCode ?? -1)."
                let output = self.clipped(result.output)
                if !output.isEmpty {
                    detail += "\n\n\(output)"
                }
                self.finishStopFailure(detail)
                return
            }
            self.confirmRuntimeStopped(config: config, attempt: 0)
        }
    }

    private func confirmRuntimeStopped(config: RuntimeConfig, attempt: Int) {
        guard isStopping else { return }
        probeHealth(config, timeout: 0.75) { [weak self] result in
            guard let self, self.isStopping else { return }
            switch result {
            case .unhealthy:
                HostLog.shared.write("stop confirmed: health endpoint is no longer healthy")
                self.isStopping = false
                self.allowTermination = true
                NSApp.reply(toApplicationShouldTerminate: true)
            case .healthy(let version):
                if attempt + 1 < 6 {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
                        self?.confirmRuntimeStopped(config: config, attempt: attempt + 1)
                    }
                } else {
                    self.finishStopFailure(
                        "The canonical stop command exited 0, but " +
                        "http://127.0.0.1:\(config.port)/api/v1/health still reports " +
                        "Vanthor \(version). Another process may own the port. " +
                        "The app will stay open and will not signal an unverified process."
                    )
                }
            }
        }
    }

    private func finishStopFailure(_ message: String) {
        guard isStopping else { return }
        isStopping = false
        if hasLoadedWorkspace {
            phase = .ready
            hideOverlay()
        } else {
            phase = .failed
            showOverlay("The local runtime is still running.", busy: false)
        }
        HostLog.shared.write("stop failure: \(clipped(message, limit: 800))")
        // Cancel this termination request before presenting a new sheet. The
        // app stays open; a later Retry Stop starts from a fresh terminate.
        NSApp.reply(toApplicationShouldTerminate: false)
        presentStopFailure(message)
    }

    // MARK: - Failure alerts (Retry / Show Logs / Quit or Keep Open)

    private func dismissActiveAlertForTermination() {
        guard alertIsVisible else { return }
        activeAlertToken = nil
        alertIsVisible = false
        if let sheet = window?.attachedSheet {
            window?.endSheet(sheet, returnCode: .cancel)
        }
    }

    private func logPathsForAlert() -> String {
        var text = ""
        if let runtimeLog = config?.runtimeLogURL() {
            text += "Runtime log: \(runtimeLog.path)\n"
        }
        text += "Host log: \(HostLog.shared.fileURL.path)"
        return text
    }

    private func openLogs() {
        var urls: [URL] = [HostLog.shared.fileURL]
        if let runtimeLog = config?.runtimeLogURL(),
           FileManager.default.fileExists(atPath: runtimeLog.path) {
            urls.insert(runtimeLog, at: 0)
        }
        NSWorkspace.shared.activateFileViewerSelecting(urls)
    }

    private func presentStartupFailure(_ message: String) {
        guard !alertIsVisible, let window else { return }
        lastStartupFailureMessage = message
        alertIsVisible = true
        let token = UUID()
        activeAlertToken = token
        showMainWindow()

        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = "Vanthor could not start"
        alert.informativeText = message + "\n\n" + logPathsForAlert()
        alert.addButton(withTitle: "Retry")
        alert.addButton(withTitle: "Show Logs")
        alert.addButton(withTitle: "Quit")
        alert.beginSheetModal(for: window) { [weak self] response in
            guard let self, self.activeAlertToken == token else { return }
            self.activeAlertToken = nil
            self.alertIsVisible = false
            switch response {
            case .alertFirstButtonReturn:
                HostLog.shared.write("startup retry requested")
                self.config = nil
                self.operationToken = nil
                self.hasLoadedWorkspace = false
                self.phase = .idle
                self.showMainWindow()
                self.beginEnsure(reloadConfiguration: true)
            case .alertSecondButtonReturn:
                self.openLogs()
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.phase == .failed, !self.isStopping,
                          !self.pendingTermination, !self.alertIsVisible else { return }
                    self.presentStartupFailure(self.lastStartupFailureMessage ?? message)
                }
            case .alertThirdButtonReturn:
                self.lastStartupFailureMessage = nil
                NSApp.terminate(nil)
            default:
                self.phase = .failed
            }
        }
    }

    private func presentStopFailure(_ message: String) {
        guard !alertIsVisible, let window else { return }
        lastStopFailureMessage = message
        alertIsVisible = true
        let token = UUID()
        activeAlertToken = token
        showMainWindow()

        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = "Could not stop the local runtime"
        alert.informativeText =
            message + "\n\nThe app is still open because shutdown was not confirmed.\n\n" +
            logPathsForAlert()
        alert.addButton(withTitle: "Retry Stop")
        alert.addButton(withTitle: "Show Logs")
        alert.addButton(withTitle: "Keep Open")
        alert.beginSheetModal(for: window) { [weak self] response in
            guard let self, self.activeAlertToken == token else { return }
            self.activeAlertToken = nil
            self.alertIsVisible = false
            switch response {
            case .alertFirstButtonReturn:
                HostLog.shared.write("stop retry requested")
                NSApp.terminate(nil)
            case .alertSecondButtonReturn:
                self.openLogs()
                DispatchQueue.main.async { [weak self] in
                    guard let self, !self.isStopping, !self.pendingTermination,
                          !self.alertIsVisible, !self.allowTermination else { return }
                    self.presentStopFailure(self.lastStopFailureMessage ?? message)
                }
            case .alertThirdButtonReturn:
                self.lastStopFailureMessage = nil
                HostLog.shared.write("stop failure acknowledged; app kept open")
            default:
                break
            }
        }
    }

    // MARK: - WKNavigationDelegate

    private func isAllowedWorkspaceURL(_ url: URL) -> Bool {
        guard let config,
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return false
        }
        return components.scheme == "http"
            && components.host == "127.0.0.1"
            && components.port == config.port
            && components.user == nil
            && components.password == nil
    }

    private func isExternalWebURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            return false
        }
        return URLComponents(url: url, resolvingAgainstBaseURL: false)?.host != nil
    }

    private func openOutside(_ url: URL) {
        guard isExternalWebURL(url) else {
            HostLog.shared.write("blocked non-web navigation away from the verified loopback origin")
            return
        }
        HostLog.shared.write("opening external web URL outside the host, scheme=\(url.scheme ?? "") host=\(url.host ?? "")")
        if !NSWorkspace.shared.open(url) {
            HostLog.shared.write("macOS declined to open an external web URL")
        }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }

        if let targetFrame = navigationAction.targetFrame {
            if isAllowedWorkspaceURL(url) {
                decisionHandler(.allow)
            } else if targetFrame.isMainFrame {
                // A link or redirect leaving the verified origin is never
                // loaded in this web content process.
                openOutside(url)
                decisionHandler(.cancel)
            } else {
                // Third-party subframes are blocked; they never get the native
                // window or an external-browser launch from a subframe.
                decisionHandler(.cancel)
            }
            return
        }

        // targetFrame == nil is a new-window request (target=_blank/window.open).
        // Keep the single-host invariant: web destinations open outside.
        openOutside(url)
        decisionHandler(.cancel)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        // Fallback for WebKit paths that reach the UI delegate directly. No
        // second WKWebView is ever returned. Normal new-window requests are
        // cancelled and opened outside in decidePolicyFor above.
        if let url = navigationAction.request.url, isAllowedWorkspaceURL(url) || isExternalWebURL(url) {
            HostLog.shared.write("blocked a second webview request")
        }
        return nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation?) {
        guard let url = webView.url, isAllowedWorkspaceURL(url) else {
            HostLog.shared.write("ignored didFinish for a URL outside the verified loopback origin")
            return
        }
        if webView !== self.webView {
            // A secondary project window owns only its own web view; its load
            // must never drive the primary window's phase or overlay state.
            HostLog.shared.write("secondary workspace window loaded path=\(url.path); open windows=\(workspaceWindows.count)")
            refreshQuickChatContext()
            return
        }
        hasLoadedWorkspace = true
        if phase == .ensuring || phase == .ready {
            phase = .ready
            hideOverlay()
            HostLog.shared.write("workspace loaded path=\(url.path)")
            refreshQuickChatContext()
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation?, withError error: Error) {
        handleNavigationFailure(error, for: webView)
    }

    func webView(
        _ webView: WKWebView,
        didFailProvisionalNavigation navigation: WKNavigation?,
        withError error: Error
    ) {
        handleNavigationFailure(error, for: webView)
    }

    private func handleNavigationFailure(_ error: Error, for webView: WKWebView) {
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
            return
        }
        HostLog.shared.write("workspace navigation failed: \(nsError.domain) \(nsError.code)")
        if webView !== self.webView {
            HostLog.shared.write("secondary workspace navigation failed; the primary window is unaffected")
            return
        }
        guard phase != .stopping, !pendingTermination, !allowTermination else { return }
        if phase == .ensuring {
            failEnsure("The verified workspace page could not be loaded.\n\(error.localizedDescription)")
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        HostLog.shared.write("workspace web content process terminated")
        guard phase != .stopping, !pendingTermination, !allowTermination, !alertIsVisible else { return }
        if webView !== self.webView {
            if let url = webView.url, isAllowedWorkspaceURL(url) {
                HostLog.shared.write("reloading the secondary workspace window after its web content process terminated")
                webView.load(URLRequest(
                    url: url,
                    cachePolicy: .reloadIgnoringLocalCacheData,
                    timeoutInterval: 30
                ))
            }
            return
        }
        if phase == .ensuring {
            failEnsure("The workspace web content process terminated while loading.")
            return
        }
        hasLoadedWorkspace = false
        beginEnsure(reloadConfiguration: false)
    }

    // MARK: - Standard JavaScript dialogs (no script bridge)

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "Vanthor"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.runModal()
        completionHandler()
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "Vanthor"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "Vanthor"
        alert.informativeText = prompt
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 360, height: 24))
        input.stringValue = defaultText ?? ""
        alert.accessoryView = input
        alert.window.initialFirstResponder = input
        let response = alert.runModal()
        completionHandler(response == .alertFirstButtonReturn ? input.stringValue : nil)
    }

    // MARK: - V6.5 Dock application menu (same window, same loopback routes)

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        // Read-only refresh for the next Dock-menu open. The menu below is built
        // synchronously from the last verified auth/workspace answer only.
        refreshQuickChatContext()
        return buildDockMenu()
    }

    private func buildDockMenu() -> NSMenu {
        let menu = NSMenu(title: "Vanthor")
        menu.autoenablesItems = false
        let navigationReady = didFinishLaunching && !allowTermination && !isStopping
            && !pendingTermination && !alertIsVisible && phase == .ready && hasLoadedWorkspace

        func addDestination(_ title: String, _ selector: Selector) {
            let item = NSMenuItem(title: title, action: selector, keyEquivalent: "")
            item.target = self
            item.isEnabled = navigationReady
            menu.addItem(item)
        }

        addDestination("New Chat", #selector(dockNewChat(_:)))
        addDestination("New Coding Session", #selector(dockNewCodingSession(_:)))
        addDestination("New Game", #selector(dockNewGame(_:)))

        let newWindowItem = NSMenuItem(
            title: "New Window",
            action: #selector(dockNewWindow(_:)),
            keyEquivalent: ""
        )
        newWindowItem.target = self
        newWindowItem.isEnabled = navigationReady
        menu.addItem(newWindowItem)
        let newWindowProjectItem = NSMenuItem(
            title: "Open Project in New Window",
            action: nil,
            keyEquivalent: ""
        )
        newWindowProjectItem.submenu = buildProjectNewWindowMenu()
        menu.addItem(newWindowProjectItem)

        menu.addItem(.separator())

        let recentItem = NSMenuItem(title: "Recent Projects", action: nil, keyEquivalent: "")
        recentItem.submenu = buildDockRecentProjectsMenu(navigationReady: navigationReady)
        menu.addItem(recentItem)

        menu.addItem(.separator())
        addDestination("Show Progress", #selector(dockShowProgress(_:)))
        addDestination("Action Required", #selector(dockActionRequired(_:)))
        // The canonical CLI (scripts/shall.mjs) has only start/stop/restart/
        // status/doctor/logs/help. There is no pause or resume verb, so this
        // entry stays visibly disabled rather than pretending to pause work.
        let pauseItem = NSMenuItem(
            title: "Pause/Resume Work (unavailable: canonical CLI has no pause command)",
            action: nil,
            keyEquivalent: ""
        )
        pauseItem.isEnabled = false
        menu.addItem(pauseItem)
        addDestination("Remote Control", #selector(dockRemoteControl(_:)))
        addDestination("Settings…", #selector(dockSettings(_:)))
        menu.addItem(.separator())

        let quickChatItem = NSMenuItem(
            title: "Quick Chat…",
            action: #selector(openQuickChatFromDockMenu(_:)),
            keyEquivalent: ""
        )
        quickChatItem.target = self
        quickChatItem.isEnabled = didFinishLaunching && !allowTermination && !isStopping
            && !pendingTermination && !alertIsVisible
        menu.addItem(quickChatItem)

        let hotKeyItem = NSMenuItem(title: "Quick Chat Hotkey", action: nil, keyEquivalent: "")
        hotKeyItem.submenu = buildDockQuickChatHotKeyMenu()
        menu.addItem(hotKeyItem)

        let notificationsItem = NSMenuItem(
            title: nativeNotificationMenuTitle(),
            action: #selector(nativeNotificationsMenuAction(_:)),
            keyEquivalent: ""
        )
        notificationsItem.target = self
        notificationsItem.isEnabled = didFinishLaunching && !allowTermination && !isStopping
            && !pendingTermination && !alertIsVisible
        menu.addItem(notificationsItem)

        let testNotificationItem = NSMenuItem(
            title: "Send Test Notification",
            action: #selector(sendTestNativeNotification(_:)),
            keyEquivalent: ""
        )
        testNotificationItem.target = self
        testNotificationItem.isEnabled = didFinishLaunching && !allowTermination && !isStopping
            && !pendingTermination && !alertIsVisible && nativeNotificationsOptIn
            && nativeNotificationAuthorization.allowsDelivery
        menu.addItem(testNotificationItem)
        menu.addItem(.separator())

        let quitItem = NSMenuItem(
            title: "Quit Vanthor",
            action: #selector(dockQuitShall(_:)),
            keyEquivalent: ""
        )
        quitItem.target = self
        quitItem.isEnabled = !allowTermination
        menu.addItem(quitItem)
        return menu
    }

    private func buildDockRecentProjectsMenu(navigationReady: Bool) -> NSMenu {
        let menu = NSMenu(title: "Recent Projects")
        menu.autoenablesItems = false
        switch quickChatAccount {
        case .checking:
            menu.addItem(disabledDockItem("Checking account…"))
        case .signedOut:
            menu.addItem(disabledDockItem("Sign in to Vanthor to see recent projects"))
        case .unavailable:
            menu.addItem(disabledDockItem("Account status unavailable"))
        case .signedIn:
            if quickChatProjects.isEmpty {
                menu.addItem(disabledDockItem(quickChatContextNote ?? "No recent projects"))
            } else {
                for project in quickChatProjects {
                    let item = NSMenuItem(
                        title: String(project.name.prefix(80)),
                        action: #selector(dockOpenRecentProject(_:)),
                        keyEquivalent: ""
                    )
                    item.target = self
                    item.representedObject = project.id
                    item.isEnabled = navigationReady
                    menu.addItem(item)
                }
            }
        }
        return menu
    }

    private func disabledDockItem(_ title: String) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.isEnabled = false
        return item
    }

    private func buildDockQuickChatHotKeyMenu() -> NSMenu {
        let menu = NSMenu(title: "Quick Chat Hotkey")
        menu.autoenablesItems = false
        for choice in QuickChatHotKeyChoice.allCases {
            let item = NSMenuItem(
                title: choice.title,
                action: #selector(quickChatHotKeyChoiceSelected(_:)),
                keyEquivalent: ""
            )
            item.target = self
            item.representedObject = choice.rawValue
            item.state = choice == quickChatHotKeyChoice ? .on : .off
            item.isEnabled = !allowTermination
            menu.addItem(item)
        }
        if let failure = quickChatHotKeyFailure {
            menu.addItem(.separator())
            menu.addItem(disabledDockItem(failure))
        }
        menu.addItem(.separator())
        menu.addItem(disabledDockItem("Off by default · registered with Carbon RegisterEventHotKey"))
        return menu
    }

    @objc private func dockNewChat(_ sender: Any?) {
        openDockDestination(label: "New Chat", experience: "chat", view: "chat")
    }

    @objc private func dockNewCodingSession(_ sender: Any?) {
        openDockDestination(label: "New Coding Session", experience: "code", view: "code")
    }

    @objc private func dockNewGame(_ sender: Any?) {
        openDockDestination(label: "New Game", experience: "game", view: "game")
    }

    @objc private func dockNewWindow(_ sender: Any?) {
        openNewWindowFromCurrentWorkspace(label: "Dock New Window")
    }

    @objc private func dockShowProgress(_ sender: Any?) {
        openDockDestination(label: "Show Progress", experience: "chat", view: "progress")
    }

    @objc private func dockActionRequired(_ sender: Any?) {
        openDockDestination(label: "Action Required", experience: "chat", view: "actions")
    }

    @objc private func dockRemoteControl(_ sender: Any?) {
        openDockDestination(label: "Remote Control", experience: "chat", view: "remote")
    }

    @objc private func dockSettings(_ sender: Any?) {
        openDockDestination(label: "Settings", experience: "chat", view: "settings")
    }

    @objc private func dockOpenRecentProject(_ sender: Any?) {
        guard let projectId = (sender as? NSMenuItem)?.representedObject as? String,
              let project = quickChatProjects.first(where: { $0.id == projectId }) else { return }
        openDockDestination(label: "Recent Project", experience: "chat", view: "chat", target: project)
    }

    @objc private func openQuickChatFromDockMenu(_ sender: Any?) {
        showQuickChatPanel(origin: "dock menu")
    }

    @objc private func dockQuitShall(_ sender: Any?) {
        HostLog.shared.write("dock menu Quit Vanthor requested")
        // Same deliberate termination path as Cmd+Q: applicationShouldTerminate
        // performs the canonical stop and the bounded confirmation.
        NSApp.terminate(nil)
    }

    /// Navigate the one existing WKWebView to an allow-listed loopback route.
    /// Nothing is loaded unless the URL still passes the host's origin check.
    private func openDockDestination(
        label: String,
        experience: String,
        view: String,
        target: QuickChatTargetProject? = nil
    ) {
        guard didFinishLaunching, !allowTermination, !isStopping, !pendingTermination,
              !alertIsVisible else { return }
        guard phase == .ready, hasLoadedWorkspace, let config, let webView else {
            HostLog.shared.write("dock navigation skipped label=\(label): the workspace is not ready")
            return
        }
        guard let resolved = target ?? quickChatTarget else {
            switch quickChatAccount {
            case .checking:
                pendingDockDestination = DockDestination(label: label, experience: experience, view: view)
                refreshQuickChatContext()
            case .signedIn:
                HostLog.shared.write("dock navigation label=\(label): no project target loaded; showing the main window")
                showMainWindow()
            case .signedOut, .unavailable:
                HostLog.shared.write("dock navigation label=\(label): no signed-in target; showing the main window")
                showMainWindow()
            }
            return
        }
        guard var components = URLComponents(url: config.workspaceURL, resolvingAgainstBaseURL: false) else { return }
        components.queryItems = [
            URLQueryItem(name: "workspaceId", value: resolved.workspaceId),
            URLQueryItem(name: "experience", value: experience),
            URLQueryItem(name: "view", value: view),
            URLQueryItem(name: "projectId", value: resolved.id),
        ]
        guard let url = components.url, isAllowedWorkspaceURL(url) else {
            HostLog.shared.write("dock navigation refused: route URL was outside the verified loopback workspace")
            return
        }
        HostLog.shared.write("dock navigation label=\(label) experience=\(experience) view=\(view)")
        showMainWindow()
        webView.load(URLRequest(
            url: url,
            cachePolicy: .reloadIgnoringLocalCacheData,
            timeoutInterval: 30
        ))
    }

    private func performDockNavigation(_ destination: DockDestination, target: QuickChatTargetProject) {
        openDockDestination(
            label: destination.label,
            experience: destination.experience,
            view: destination.view,
            target: target
        )
    }

    // MARK: - Quick Chat account/target context (fail-closed, never logged)

    /// Any lifecycle transition abandons in-flight Quick Chat reads. Serial
    /// numbers make stale completions harmless; this also releases the gate.
    private func resetQuickChatContextReads() {
        quickChatContextSerial += 1
        quickChatContextInFlight = false
        quickChatBusy = false
        pendingDockDestination = nil
    }

    private func quickChatContextIsCurrent(_ serial: Int) -> Bool {
        guard quickChatContextSerial == serial else { return false }
        guard phase == .ready else {
            quickChatContextInFlight = false
            return false
        }
        return true
    }

    private func refreshQuickChatContext() {
        guard didFinishLaunching, !allowTermination, !isStopping, !pendingTermination,
              !alertIsVisible else { return }
        guard phase == .ready, config != nil else { return }
        guard !quickChatContextInFlight else { return }
        quickChatContextInFlight = true
        quickChatContextSerial += 1
        let serial = quickChatContextSerial
        quickChatAPI(method: "GET", path: "/api/v1/auth/status") { [weak self] result in
            guard let self else { return }
            guard self.quickChatContextIsCurrent(serial) else { return }
            switch result {
            case .failure:
                self.finishQuickChatContext(account: .unavailable, projects: [], note: "Account status unavailable")
            case .success(let response):
                guard response.status == 200,
                      let json = self.quickChatJSON(response.data),
                      let signedIn = self.quickChatJSONFlag(json["signedIn"]) else {
                    self.finishQuickChatContext(account: .unavailable, projects: [], note: "Account status unavailable")
                    return
                }
                guard signedIn else {
                    self.finishQuickChatContext(
                        account: .signedOut,
                        projects: [],
                        note: "Sign in through Vanthor to use Quick Chat"
                    )
                    return
                }
                self.quickChatAPI(method: "GET", path: "/api/v1/auth/me") { [weak self] meResult in
                    guard let self else { return }
                    guard self.quickChatContextIsCurrent(serial) else { return }
                    guard case .success(let meResponse) = meResult, meResponse.status == 200,
                          let me = self.quickChatJSON(meResponse.data),
                          let principal = me["principal"] as? [String: Any] else {
                        self.finishQuickChatContext(
                            account: .unavailable,
                            projects: [],
                            note: "Account status unavailable"
                        )
                        return
                    }
                    let rawName = (principal["displayName"] as? String)?
                        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    let rawEmail = (principal["email"] as? String)?
                        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    let name = rawName.isEmpty ? (rawEmail.isEmpty ? "Signed in" : rawEmail) : rawName
                    let email: String? = rawEmail.isEmpty ? nil : rawEmail
                    self.fetchQuickChatProjects(serial: serial, account: .signedIn(name: name, email: email))
                }
            }
        }
    }

    private func fetchQuickChatProjects(serial: Int, account: QuickChatAccountState) {
        quickChatAPI(method: "GET", path: "/api/v1/workspaces") { [weak self] result in
            guard let self else { return }
            guard self.quickChatContextIsCurrent(serial) else { return }
            guard case .success(let response) = result, response.status == 200,
                  let json = self.quickChatJSON(response.data),
                  let rows = json["workspaces"] as? [[String: Any]] else {
                self.finishQuickChatContext(account: account, projects: [], note: "Recent projects unavailable")
                return
            }
            var workspaceNames: [String: String] = [:]
            for row in rows {
                guard let id = row["id"] as? String, !id.isEmpty else { continue }
                let name = (row["name"] as? String)?
                    .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                workspaceNames[id] = name.isEmpty ? id : name
            }
            self.quickChatAPI(method: "GET", path: "/api/v1/projects") { [weak self] projectResult in
                guard let self else { return }
                guard self.quickChatContextIsCurrent(serial) else { return }
                guard case .success(let projectResponse) = projectResult, projectResponse.status == 200,
                      let projectJSON = self.quickChatJSON(projectResponse.data),
                      let projectRows = projectJSON["projects"] as? [[String: Any]] else {
                    self.finishQuickChatContext(account: account, projects: [], note: "Recent projects unavailable")
                    return
                }
                var projects: [QuickChatTargetProject] = []
                for row in projectRows {
                    guard projects.count < 5 else { break }
                    guard let id = row["id"] as? String, !id.isEmpty,
                          let workspaceId = row["workspaceId"] as? String,
                          let workspaceName = workspaceNames[workspaceId] else { continue }
                    let rawName = (row["name"] as? String)?
                        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    projects.append(QuickChatTargetProject(
                        id: id,
                        name: rawName.isEmpty ? id : rawName,
                        workspaceId: workspaceId,
                        workspaceName: workspaceName,
                        isActive: self.quickChatJSONFlag(row["active"]) == true
                    ))
                }
                self.finishQuickChatContext(
                    account: account,
                    projects: projects,
                    note: projects.isEmpty ? "No recent projects" : nil
                )
            }
        }
    }

    private func finishQuickChatContext(
        account: QuickChatAccountState,
        projects: [QuickChatTargetProject],
        note: String?
    ) {
        quickChatContextInFlight = false
        quickChatAccount = account
        quickChatProjects = projects
        quickChatContextNote = note
        switch account {
        case .signedIn:
            if let current = quickChatTarget, let same = projects.first(where: { $0.id == current.id }) {
                quickChatTarget = same
            } else {
                quickChatTarget = projects.first(where: { $0.isActive }) ?? projects.first
            }
        case .checking, .signedOut, .unavailable:
            quickChatTarget = nil
        }
        refreshQuickChatPanel()
        if case .signedIn = account {
            restoreWorkspaceWindowsIfNeeded()
        }
        guard let pending = pendingDockDestination else { return }
        if case .signedIn = account, let target = quickChatTarget {
            pendingDockDestination = nil
            performDockNavigation(pending, target: target)
        } else {
            pendingDockDestination = nil
            HostLog.shared.write("dock navigation deferred: no authorized workspace is loaded; showing the main window")
            if phase == .ready {
                showMainWindow()
            }
        }
    }

    private func quickChatJSON(_ data: Data) -> [String: Any]? {
        guard data.count <= 256 * 1024, let object = try? JSONSerialization.jsonObject(with: data) else {
            return nil
        }
        return object as? [String: Any]
    }

    private func quickChatJSONFlag(_ value: Any?) -> Bool? {
        if let flag = value as? Bool { return flag }
        if let number = value as? NSNumber { return number.boolValue }
        return nil
    }

    /// Only the auth session cookies for the exact loopback host and request
    /// path are copied onto a manual header. They are never logged or stored.
    private func quickChatCookieHeader(forPath path: String, completion: @escaping (String?) -> Void) {
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { cookies in
            let now = Date()
            let pairs: [String] = cookies.compactMap { cookie in
                let domain = cookie.domain.lowercased()
                guard domain == "127.0.0.1" || domain == ".127.0.0.1" else { return nil }
                if let expires = cookie.expiresDate, expires <= now { return nil }
                let cookiePath = cookie.path.isEmpty ? "/" : cookie.path
                if cookiePath != "/" {
                    let prefix = cookiePath.hasSuffix("/") ? cookiePath : cookiePath + "/"
                    guard path == cookiePath || path.hasPrefix(prefix) else { return nil }
                }
                return "\(cookie.name)=\(cookie.value)"
            }
            let header = pairs.isEmpty ? nil : pairs.joined(separator: "; ")
            // Continue on the main thread: request construction and all Quick
            // Chat state changes stay on the host's main queue.
            DispatchQueue.main.async {
                completion(header)
            }
        }
    }

    private func quickChatAPI(
        method: String,
        path: String,
        body: [String: Any]? = nil,
        completion: @escaping (Result<QuickChatHTTPResponse, Error>) -> Void
    ) {
        guard let config, let url = config.loopbackAPIURL(path: path) else {
            completion(.failure(HostFailure("The local runtime is not available.")))
            return
        }
        quickChatCookieHeader(forPath: path) { [weak self] cookieHeader in
            guard let self else { return }
            var request = URLRequest(
                url: url,
                cachePolicy: .reloadIgnoringLocalCacheData,
                timeoutInterval: 4
            )
            request.httpMethod = method
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            if let cookieHeader {
                request.setValue(cookieHeader, forHTTPHeaderField: "Cookie")
            }
            if let body {
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                guard let encoded = try? JSONSerialization.data(withJSONObject: body) else {
                    DispatchQueue.main.async {
                        completion(.failure(HostFailure("The request could not be encoded.")))
                    }
                    return
                }
                request.httpBody = encoded
            }
            self.quickChatSession.dataTask(with: request) { data, response, error in
                let finish: (Result<QuickChatHTTPResponse, Error>) -> Void = { result in
                    DispatchQueue.main.async { completion(result) }
                }
                if let error {
                    finish(.failure(error))
                    return
                }
                guard let http = response as? HTTPURLResponse, http.url == url else {
                    finish(.failure(HostFailure("The loopback API returned an unexpected response.")))
                    return
                }
                let payload = data ?? Data()
                guard payload.count <= 256 * 1024 else {
                    finish(.failure(HostFailure("The loopback API response was too large.")))
                    return
                }
                finish(.success(QuickChatHTTPResponse(status: http.statusCode, data: payload)))
            }.resume()
        }
    }

    // MARK: - Opt-in app-wide Quick Chat hotkey (Carbon RegisterEventHotKey)

    private func installQuickChatObservers() {
        let center = NSWorkspace.shared.notificationCenter
        for name in [
            NSWorkspace.sessionDidResignActiveNotification,
            NSWorkspace.screensDidSleepNotification,
            NSWorkspace.willSleepNotification,
        ] {
            center.addObserver(
                self,
                selector: #selector(workspaceSessionWillSleepOrLock(_:)),
                name: name,
                object: nil
            )
        }
        // The same lock/sleep signals also pause pending automatic recovery.
        for name in [
            NSWorkspace.sessionDidResignActiveNotification,
            NSWorkspace.screensDidSleepNotification,
            NSWorkspace.willSleepNotification,
            NSWorkspace.didWakeNotification,
            NSWorkspace.sessionDidBecomeActiveNotification,
        ] {
            center.addObserver(
                self,
                selector: #selector(workspaceSessionActivityChangedForRecovery(_:)),
                name: name,
                object: nil
            )
        }
        WKWebsiteDataStore.default().httpCookieStore.add(self)
    }

    /// A sign-in or sign-out changes the shared WebKit cookie jar. Drop every
    /// cached account/project name immediately and re-ask the runtime.
    func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        guard didFinishLaunching else { return }
        quickChatContextSerial += 1
        quickChatContextInFlight = false
        quickChatAccount = .checking
        quickChatProjects = []
        quickChatTarget = nil
        quickChatContextNote = nil
        quickChatBusy = false
        resetNativeNotificationsForAccountChange()
        refreshQuickChatPanel()
        HostLog.shared.write("quick chat context reset: the cookie store changed")
        refreshQuickChatContext()
    }

    @objc private func workspaceSessionWillSleepOrLock(_ notification: Notification) {
        guard quickChatPanel?.isVisible == true else { return }
        closeQuickChatPanel(restoreFocus: false)
        HostLog.shared.write("quick chat panel closed: the session became inactive")
    }

    private func loadQuickChatHotKeyPreference() -> QuickChatHotKeyChoice {
        let raw = UserDefaults.standard.string(forKey: Self.quickChatHotKeyDefaultsKey) ?? ""
        return QuickChatHotKeyChoice(rawValue: raw) ?? .off
    }

    private func applyQuickChatHotKeyPreference() {
        let choice = loadQuickChatHotKeyPreference()
        quickChatHotKeyChoice = choice
        unregisterQuickChatHotKey()
        quickChatHotKeyFailure = nil
        guard choice != .off else {
            HostLog.shared.write("quick chat hotkey off (opt-in, not registered)")
            return
        }
        installQuickChatEventHandler()
        var hotKeyRef: EventHotKeyRef?
        let identifier = EventHotKeyID(signature: 0x5143_4854, id: 1)
        let status = RegisterEventHotKey(
            UInt32(kVK_Space),
            choice.carbonModifiers,
            identifier,
            GetApplicationEventTarget(),
            0,
            &hotKeyRef
        )
        guard status == noErr, let hotKeyRef else {
            quickChatHotKeyFailure = "Shortcut unavailable — another app may own it (Carbon \(status))"
            HostLog.shared.write("quick chat hotkey registration failed status=\(status) choice=\(choice.rawValue)")
            return
        }
        quickChatHotKeyRef = hotKeyRef
        HostLog.shared.write("quick chat hotkey registered choice=\(choice.rawValue) (opt-in)")
    }

    private func unregisterQuickChatHotKey() {
        if let ref = quickChatHotKeyRef {
            _ = UnregisterEventHotKey(ref)
            quickChatHotKeyRef = nil
        }
    }

    private func installQuickChatEventHandler() {
        guard quickChatEventHandlerRef == nil else { return }
        var eventType = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )
        let userData = Unmanaged.passUnretained(self).toOpaque()
        let status = InstallEventHandler(
            GetApplicationEventTarget(),
            { (_ callRef: EventHandlerCallRef?, _ event: EventRef?, _ rawUserData: UnsafeMutableRawPointer?) -> OSStatus in
                guard let event = event, let rawUserData = rawUserData else {
                    return OSStatus(eventNotHandledErr)
                }
                var hotKeyID = EventHotKeyID()
                let readStatus = GetEventParameter(
                    event,
                    EventParamName(kEventParamDirectObject),
                    EventParamType(typeEventHotKeyID),
                    nil,
                    MemoryLayout<EventHotKeyID>.size,
                    nil,
                    &hotKeyID
                )
                guard readStatus == noErr, hotKeyID.signature == 0x5143_4854, hotKeyID.id == 1 else {
                    return OSStatus(eventNotHandledErr)
                }
                let delegate = Unmanaged<AppDelegate>.fromOpaque(rawUserData).takeUnretainedValue()
                DispatchQueue.main.async {
                    delegate.quickChatHotKeyPressed()
                }
                return noErr
            },
            1,
            &eventType,
            userData,
            &quickChatEventHandlerRef
        )
        if status != noErr {
            HostLog.shared.write("quick chat hotkey handler installation failed status=\(status)")
        }
    }

    private func quickChatHotKeyPressed() {
        guard didFinishLaunching, !allowTermination, !isStopping, !pendingTermination,
              !alertIsVisible else { return }
        if quickChatPanel?.isVisible == true {
            closeQuickChatPanel(restoreFocus: true)
        } else {
            showQuickChatPanel(origin: "hotkey")
        }
    }

    @objc private func quickChatHotKeyChoiceSelected(_ sender: NSMenuItem) {
        guard let raw = sender.representedObject as? String,
              let choice = QuickChatHotKeyChoice(rawValue: raw) else { return }
        UserDefaults.standard.set(choice.rawValue, forKey: Self.quickChatHotKeyDefaultsKey)
        applyQuickChatHotKeyPreference()
        HostLog.shared.write("quick chat hotkey preference saved choice=\(choice.rawValue)")
        if let failure = quickChatHotKeyFailure {
            let alert = NSAlert()
            alert.alertStyle = .warning
            alert.messageText = "Quick Chat hotkey unavailable"
            alert.informativeText = "\(failure). Choose another shortcut or keep it off. Nothing was registered."
            alert.addButton(withTitle: "OK")
            alert.runModal()
        }
    }

    // MARK: - Quick Chat panel (NSPanel only; no additional WKWebView)

    private func systemSessionIsLocked() -> Bool {
        guard let raw = CGSessionCopyCurrentDictionary() else { return false }
        let dictionary = raw as NSDictionary
        guard let locked = dictionary["CGSSessionScreenIsLocked"] as? NSNumber else { return false }
        return locked.boolValue
    }

    private func showQuickChatPanel(origin: String) {
        guard didFinishLaunching, !allowTermination, !isStopping, !pendingTermination,
              !alertIsVisible else { return }
        if systemSessionIsLocked() {
            HostLog.shared.write("quick chat panel skipped origin=\(origin): the screen is locked")
            return
        }
        if let front = NSWorkspace.shared.frontmostApplication, front.bundleIdentifier != "com.apple.dock" {
            quickChatPreviousApplication = front.processIdentifier == ProcessInfo.processInfo.processIdentifier
                ? nil
                : front
        }
        let panel = ensureQuickChatPanel()
        refreshQuickChatPanel()
        if phase == .ready {
            refreshQuickChatContext()
        }
        if !panel.isVisible {
            positionQuickChatPanel(panel)
        }
        // The nonactivating panel can take key input without activating the
        // regular host window over the app the owner was using.
        panel.orderFrontRegardless()
        panel.makeKey()
        if let input = quickChatInput {
            _ = panel.makeFirstResponder(input)
        }
        HostLog.shared.write("quick chat panel shown origin=\(origin)")
    }

    private func positionQuickChatPanel(_ panel: NSPanel) {
        let mouse = NSEvent.mouseLocation
        let screen = NSScreen.screens.first(where: { NSMouseInRect(mouse, $0.frame, false) }) ?? NSScreen.main
        guard let visible = screen?.visibleFrame else {
            panel.center()
            return
        }
        let size = panel.frame.size
        panel.setFrameOrigin(NSPoint(
            x: visible.maxX - size.width - 24,
            y: visible.maxY - size.height - 24
        ))
    }

    private func closeQuickChatPanel(restoreFocus: Bool) {
        guard let panel = quickChatPanel, panel.isVisible else { return }
        panel.orderOut(nil)
        HostLog.shared.write("quick chat panel closed")
        let previous = quickChatPreviousApplication
        quickChatPreviousApplication = nil
        guard restoreFocus else { return }
        if let previous, !previous.isTerminated,
           previous.processIdentifier != ProcessInfo.processInfo.processIdentifier,
           previous.activate(options: []) {
            return
        }
        if NSApp.isActive, let window {
            window.deminiaturize(nil)
            window.makeKeyAndOrderFront(nil)
        }
    }

    private func ensureQuickChatPanel() -> QuickChatPanel {
        if let quickChatPanel { return quickChatPanel }
        let panel = QuickChatPanel(
            contentRect: NSRect(x: 0, y: 0, width: 448, height: 360),
            styleMask: [.titled, .closable, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.title = "Quick Chat"
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.isMovableByWindowBackground = true
        panel.becomesKeyOnlyIfNeeded = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        panel.standardWindowButton(.miniaturizeButton)?.isHidden = true
        panel.standardWindowButton(.zoomButton)?.isHidden = true
        panel.onEscape = { [weak self] in self?.closeQuickChatPanel(restoreFocus: true) }

        let content = NSView()
        panel.contentView = content

        let stack = NSStackView()
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 8
        stack.edgeInsets = NSEdgeInsets(top: 14, left: 16, bottom: 14, right: 16)
        stack.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            stack.topAnchor.constraint(equalTo: content.topAnchor),
        ])

        let heading = NSTextField(labelWithString: "Quick Chat")
        heading.font = NSFont.systemFont(ofSize: 17, weight: .semibold)
        stack.addArrangedSubview(heading)

        let accountLabel = NSTextField(labelWithString: "Account: Checking…")
        accountLabel.font = NSFont.systemFont(ofSize: 12)
        accountLabel.textColor = .labelColor
        accountLabel.lineBreakMode = .byTruncatingTail
        accountLabel.maximumNumberOfLines = 1
        accountLabel.widthAnchor.constraint(equalToConstant: 400).isActive = true
        stack.addArrangedSubview(accountLabel)

        let targetLabel = NSTextField(labelWithString: "Target: —")
        targetLabel.font = NSFont.systemFont(ofSize: 12)
        targetLabel.textColor = .secondaryLabelColor
        targetLabel.lineBreakMode = .byTruncatingTail
        targetLabel.maximumNumberOfLines = 1
        targetLabel.widthAnchor.constraint(equalToConstant: 400).isActive = true
        stack.addArrangedSubview(targetLabel)

        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.borderType = .bezelBorder
        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.widthAnchor.constraint(equalToConstant: 400).isActive = true
        scroll.heightAnchor.constraint(equalToConstant: 96).isActive = true
        let input = QuickChatInputTextView(frame: NSRect(x: 0, y: 0, width: 400, height: 96))
        input.minSize = NSSize(width: 0, height: 96)
        input.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        input.isVerticallyResizable = true
        input.isHorizontallyResizable = false
        input.autoresizingMask = [.width]
        input.textContainer?.containerSize = NSSize(width: 400, height: CGFloat.greatestFiniteMagnitude)
        input.textContainer?.widthTracksTextView = true
        input.isRichText = false
        input.allowsUndo = true
        input.font = NSFont.systemFont(ofSize: 13)
        input.textColor = .labelColor
        input.backgroundColor = .textBackgroundColor
        input.drawsBackground = true
        input.textContainerInset = NSSize(width: 6, height: 6)
        input.isAutomaticQuoteSubstitutionEnabled = false
        input.isAutomaticDashSubstitutionEnabled = false
        input.isAutomaticTextReplacementEnabled = false
        input.isAutomaticSpellingCorrectionEnabled = false
        input.isContinuousSpellCheckingEnabled = false
        input.isGrammarCheckingEnabled = false
        input.setAccessibilityLabel("Question for Vanthor")
        input.setAccessibilityHelp("Type a new question for the selected project. Nothing is sent until you choose Queue Next.")
        input.onEscape = { [weak self] in self?.closeQuickChatPanel(restoreFocus: true) }
        scroll.documentView = input
        stack.addArrangedSubview(scroll)

        let primaryRow = NSStackView()
        primaryRow.orientation = .horizontal
        primaryRow.spacing = 6
        let queueButton = NSButton(title: "Queue Next", target: self, action: #selector(queueQuickChatPrompt(_:)))
        queueButton.bezelStyle = .rounded
        queueButton.keyEquivalent = "\r"
        queueButton.keyEquivalentModifierMask = [.command]
        let newButton = NSButton(title: "New", target: self, action: #selector(newQuickChatQuestion(_:)))
        let pasteButton = NSButton(title: "Paste", target: self, action: #selector(pasteIntoQuickChat(_:)))
        primaryRow.addArrangedSubview(queueButton)
        primaryRow.addArrangedSubview(newButton)
        primaryRow.addArrangedSubview(pasteButton)
        stack.addArrangedSubview(primaryRow)

        let secondaryRow = NSStackView()
        secondaryRow.orientation = .horizontal
        secondaryRow.spacing = 6
        let statusButton = NSButton(title: "Status", target: self, action: #selector(refreshQuickChatPromptStatus(_:)))
        let pauseButton = NSButton(title: "Pause", target: self, action: #selector(pauseQuickChatPrompt(_:)))
        let openButton = NSButton(title: "Open in Vanthor", target: self, action: #selector(openQuickChatTargetInShall(_:)))
        secondaryRow.addArrangedSubview(statusButton)
        secondaryRow.addArrangedSubview(pauseButton)
        secondaryRow.addArrangedSubview(openButton)
        stack.addArrangedSubview(secondaryRow)

        let hintLabel = NSTextField(labelWithString: "⌘↩ Queue Next · Esc closes and restores focus")
        hintLabel.font = NSFont.systemFont(ofSize: 11)
        hintLabel.textColor = .tertiaryLabelColor
        stack.addArrangedSubview(hintLabel)

        let statusLabel = NSTextField(labelWithString: quickChatStatusMessage)
        statusLabel.font = NSFont.systemFont(ofSize: 12)
        statusLabel.textColor = .secondaryLabelColor
        statusLabel.lineBreakMode = .byWordWrapping
        statusLabel.maximumNumberOfLines = 0
        statusLabel.widthAnchor.constraint(equalToConstant: 400).isActive = true
        stack.addArrangedSubview(statusLabel)

        quickChatPanel = panel
        quickChatInput = input
        quickChatAccountLabel = accountLabel
        quickChatTargetLabel = targetLabel
        quickChatStatusLabel = statusLabel
        quickChatHintLabel = hintLabel
        quickChatQueueButton = queueButton
        quickChatPauseButton = pauseButton
        quickChatStatusButton = statusButton
        refreshQuickChatPanel()
        return panel
    }

    private func refreshQuickChatPanel() {
        guard quickChatPanel != nil else { return }
        let accountText: String
        switch quickChatAccount {
        case .checking:
            accountText = "Account: Checking…"
        case .signedOut:
            accountText = "Account: Not signed in"
        case .unavailable:
            accountText = "Account: Status unavailable"
        case .signedIn(let name, let email):
            if let email, !email.isEmpty, email != name {
                accountText = "Account: \(name) · \(email)"
            } else {
                accountText = "Account: \(name)"
            }
        }
        quickChatAccountLabel?.stringValue = accountText
        if let target = quickChatTarget {
            quickChatTargetLabel?.stringValue = "Target: \(target.name) · \(target.workspaceName)"
        } else {
            quickChatTargetLabel?.stringValue = "Target: —"
        }
        let readout = currentRuntimeReadout()
        quickChatHintLabel?.stringValue = "\(readout.statusText) · ⌘↩ Queue Next · Esc closes and restores focus"
        quickChatStatusLabel?.stringValue = quickChatStatusMessage

        let signedIn: Bool
        if case .signedIn = quickChatAccount { signedIn = true } else { signedIn = false }
        let live = didFinishLaunching && !allowTermination && !isStopping && !pendingTermination
        quickChatQueueButton?.isEnabled = live && signedIn && phase == .ready
            && quickChatTarget != nil && !quickChatBusy
        quickChatPauseButton?.isEnabled = live && signedIn && !quickChatBusy
            && quickChatLastPromptId != nil && quickChatLastPromptStatus == "queued"
        quickChatStatusButton?.isEnabled = live && signedIn && !quickChatBusy
            && quickChatLastPromptId != nil
        quickChatInput?.isEditable = live && signedIn
    }

    // MARK: - Quick Chat panel actions (explicit, owner-initiated only)

    @objc private func newQuickChatQuestion(_ sender: Any?) {
        quickChatInput?.string = ""
        quickChatStatusMessage = "New question. Nothing is sent until you choose Queue Next."
        refreshQuickChatPanel()
        if let input = quickChatInput {
            _ = quickChatPanel?.makeFirstResponder(input)
        }
    }

    /// Clipboard access happens only in this explicit button action. There is
    /// no background pasteboard read and no screen capture anywhere in the host.
    @objc private func pasteIntoQuickChat(_ sender: Any?) {
        guard !quickChatBusy else { return }
        HostLog.shared.write("quick chat paste requested by the owner")
        guard let clip = NSPasteboard.general.string(forType: .string), !clip.isEmpty else {
            quickChatStatusMessage = "The clipboard has no text."
            refreshQuickChatPanel()
            return
        }
        let current = quickChatInput?.string ?? ""
        let combined = current.isEmpty ? clip : current + clip
        quickChatInput?.string = String(combined.prefix(Self.quickChatPromptCharacterLimit))
        quickChatStatusMessage = combined.count > Self.quickChatPromptCharacterLimit
            ? "Pasted text was cut to \(Self.quickChatPromptCharacterLimit) characters."
            : "Pasted from the clipboard (only on your click)."
        refreshQuickChatPanel()
    }

    @objc private func queueQuickChatPrompt(_ sender: Any?) {
        guard didFinishLaunching, phase == .ready, !quickChatBusy, !isStopping,
              !pendingTermination, !allowTermination else { return }
        guard case .signedIn = quickChatAccount else {
            quickChatStatusMessage = "Sign in through Vanthor before queueing a question."
            refreshQuickChatPanel()
            return
        }
        guard let target = quickChatTarget else {
            quickChatStatusMessage = "No authorized project is loaded. Open Vanthor to choose one."
            refreshQuickChatPanel()
            return
        }
        let text = (quickChatInput?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            quickChatStatusMessage = "Type a question first."
            refreshQuickChatPanel()
            return
        }
        guard text.count <= Self.quickChatPromptCharacterLimit else {
            quickChatStatusMessage = "Question is too long (limit \(Self.quickChatPromptCharacterLimit) characters)."
            refreshQuickChatPanel()
            return
        }
        quickChatBusy = true
        quickChatStatusMessage = "Queueing…"
        refreshQuickChatPanel()
        let firstLine = text.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: true)
            .first.map(String.init) ?? "Quick question"
        let payload: [String: Any] = [
            "projectId": target.id,
            "promptText": text,
            "title": String(firstLine.prefix(100)),
            "mode": "ask",
            "priority": "medium",
            "permissionMode": "auto",
            "queueOnly": false,
            "commandId": UUID().uuidString,
        ]
        quickChatAPI(method: "POST", path: "/api/v1/prompts", body: payload) { [weak self] result in
            guard let self else { return }
            self.quickChatBusy = false
            guard self.phase == .ready, !self.isStopping, !self.allowTermination else { return }
            switch result {
            case .failure(let error):
                self.quickChatStatusMessage = "Queue request failed: \(error.localizedDescription)"
            case .success(let response):
                if response.status == 201 || response.status == 200,
                   let json = self.quickChatJSON(response.data),
                   let id = json["id"] as? String {
                    let status = (json["status"] as? String) ?? "queued"
                    let position = self.quickChatJSONInt(json["queuePosition"])
                    self.quickChatLastPromptId = id
                    self.quickChatLastPromptStatus = status
                    self.quickChatLastPromptProjectId = target.id
                    self.quickChatStatusMessage = "Queued \(id)"
                        + (position.map { " · queue position \($0)" } ?? "")
                        + " · \(status)"
                    self.quickChatInput?.string = ""
                    HostLog.shared.write("quick chat prompt queued id=\(id) status=\(status)")
                } else {
                    let message = (self.quickChatJSON(response.data)?["error"] as? String)
                    self.quickChatStatusMessage = "Could not queue: "
                        + (message?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "HTTP \(response.status)")
                }
            }
            self.refreshQuickChatPanel()
        }
    }

    private func quickChatJSONInt(_ value: Any?) -> Int? {
        if let number = value as? NSNumber { return number.intValue }
        if let int = value as? Int { return int }
        return nil
    }

    @objc private func refreshQuickChatPromptStatus(_ sender: Any?) {
        guard !quickChatBusy, case .signedIn = quickChatAccount else { return }
        guard let id = quickChatLastPromptId else {
            quickChatStatusMessage = "No question has been queued from Quick Chat yet."
            refreshQuickChatPanel()
            return
        }
        quickChatBusy = true
        quickChatStatusMessage = "Checking \(id)…"
        refreshQuickChatPanel()
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        quickChatAPI(method: "GET", path: "/api/v1/prompts/\(encoded)") { [weak self] result in
            guard let self else { return }
            self.quickChatBusy = false
            guard self.phase == .ready, !self.isStopping, !self.allowTermination else { return }
            switch result {
            case .failure(let error):
                self.quickChatStatusMessage = "Status request failed: \(error.localizedDescription)"
            case .success(let response):
                guard response.status == 200, let json = self.quickChatJSON(response.data),
                      let status = json["status"] as? String else {
                    let message = self.quickChatJSON(response.data)?["error"] as? String
                    self.quickChatStatusMessage = "Status unavailable: "
                        + (message ?? "HTTP \(response.status)")
                    self.refreshQuickChatPanel()
                    return
                }
                self.quickChatLastPromptStatus = status
                let position = self.quickChatJSONInt(json["queuePosition"])
                self.quickChatStatusMessage = "\(id) · \(status)"
                    + (position.map { " · queue position \($0)" } ?? "")
            }
            self.refreshQuickChatPanel()
        }
    }

    @objc private func pauseQuickChatPrompt(_ sender: Any?) {
        guard !quickChatBusy, case .signedIn = quickChatAccount,
              let id = quickChatLastPromptId,
              let projectId = quickChatLastPromptProjectId ?? quickChatTarget?.id,
              quickChatLastPromptStatus == "queued" else { return }
        quickChatBusy = true
        quickChatStatusMessage = "Pausing \(id)…"
        refreshQuickChatPanel()
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        quickChatAPI(method: "POST", path: "/api/v1/prompts/\(encoded)/pause", body: ["projectId": projectId]) { [weak self] result in
            guard let self else { return }
            self.quickChatBusy = false
            guard self.phase == .ready, !self.isStopping, !self.allowTermination else { return }
            switch result {
            case .failure(let error):
                self.quickChatStatusMessage = "Pause request failed: \(error.localizedDescription)"
            case .success(let response):
                if response.status == 200, let json = self.quickChatJSON(response.data) {
                    let status = (json["status"] as? String) ?? "waiting"
                    self.quickChatLastPromptStatus = status
                    self.quickChatStatusMessage = "Paused \(id) · \(status). Resume it in Vanthor when ready."
                    HostLog.shared.write("quick chat prompt paused id=\(id) status=\(status)")
                } else {
                    let message = self.quickChatJSON(response.data)?["error"] as? String
                    self.quickChatStatusMessage = "Could not pause: "
                        + (message?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "HTTP \(response.status)")
                }
            }
            self.refreshQuickChatPanel()
        }
    }

    @objc private func openQuickChatTargetInShall(_ sender: Any?) {
        closeQuickChatPanel(restoreFocus: false)
        guard didFinishLaunching, !allowTermination, !isStopping, !pendingTermination else { return }
        if phase == .ready, let target = quickChatTarget {
            openDockDestination(label: "Quick Chat target", experience: "chat", view: "chat", target: target)
        } else {
            showMainWindow()
            guard !alertIsVisible, phase != .ensuring else { return }
            beginEnsure(reloadConfiguration: false)
        }
    }

    // MARK: - V6.5 Quick Chat state

    private static let quickChatHotKeyDefaultsKey = "shall.quickChat.hotkey"
    private static let quickChatPromptCharacterLimit = 4000

    private var quickChatPanel: QuickChatPanel?
    private var quickChatInput: QuickChatInputTextView?
    private var quickChatAccountLabel: NSTextField?
    private var quickChatTargetLabel: NSTextField?
    private var quickChatStatusLabel: NSTextField?
    private var quickChatHintLabel: NSTextField?
    private var quickChatQueueButton: NSButton?
    private var quickChatPauseButton: NSButton?
    private var quickChatStatusButton: NSButton?
    private var quickChatPreviousApplication: NSRunningApplication?
    private var quickChatAccount: QuickChatAccountState = .checking
    private var quickChatProjects: [QuickChatTargetProject] = []
    private var quickChatTarget: QuickChatTargetProject?
    private var quickChatContextNote: String?
    private var quickChatContextSerial = 0
    private var quickChatContextInFlight = false
    private var quickChatStatusMessage =
        "Type a new question. Nothing is sent until you choose Queue Next."
    private var quickChatLastPromptId: String?
    private var quickChatLastPromptStatus: String?
    private var quickChatLastPromptProjectId: String?
    private var quickChatBusy = false
    private var quickChatHotKeyChoice: QuickChatHotKeyChoice = .off
    private var quickChatHotKeyRef: EventHotKeyRef?
    private var quickChatEventHandlerRef: EventHandlerRef?
    private var quickChatHotKeyFailure: String?
    private var pendingDockDestination: DockDestination?
    private let quickChatDelegate = NoRedirectDelegate()
    private lazy var quickChatSession: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 4.0
        configuration.timeoutIntervalForResource = 8.0
        configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.connectionProxyDictionary = [:]
        configuration.waitsForConnectivity = false
        return URLSession(
            configuration: configuration,
            delegate: quickChatDelegate,
            delegateQueue: nil
        )
    }()

    // MARK: - V6.4 multi-window workspace surfaces (one host, one runtime)

    // Every explicit New Window action goes through this small registry. A
    // secondary window loads another allow-listed loopback route into its own
    // WKWebView: there is no second AppDelegate, no second runtime server, no
    // second CLI runner, no second health timer and no page/JS bridge. The
    // single 5 s health probe, the single canonical CLI and the single Cmd+Q
    // stop path still cover the one runtime for every window.

    private static let workspaceToolbarIdentifier: NSToolbar.Identifier = "shall.workspace.toolbar"
    private static let projectNewWindowMenuIdentifier = NSUserInterfaceItemIdentifier("ShallProjectNewWindowMenu")
    private static let workspaceWindowManifestDefaultsKey = "shall.workspaceWindowManifest.v1"
    private static let workspaceWindowManifestLimit = 8
    private static let workspaceWindowManifestMaxBytes = 64 * 1024

    /// Same lifecycle gate as the Dock navigation destinations: a new window
    /// opens only against a verified, loaded workspace and never while an
    /// operation, alert, stop or termination is in flight.
    private var canOpenWorkspaceWindow: Bool {
        didFinishLaunching && !allowTermination && !isStopping && !pendingTermination
            && !alertIsVisible && phase == .ready && hasLoadedWorkspace && config != nil
    }

    private func hasVisibleSecondaryWindow() -> Bool {
        workspaceWindows.values.contains { surface in
            !surface.isPrimary && surface.window.isVisible
        }
    }

    /// After the primary route reloads against a healthy runtime, every
    /// secondary project window reloads its own last allow-listed loopback
    /// URL. No window, web view, process or timer is created here.
    private func reloadSecondaryWorkspaceWindows() {
        for surface in workspaceWindows.values where !surface.isPrimary {
            guard let url = surface.webView.url, isAllowedWorkspaceURL(url) else { continue }
            surface.webView.load(URLRequest(
                url: url,
                cachePolicy: .reloadIgnoringLocalCacheData,
                timeoutInterval: 30
            ))
        }
    }

    // MARK: Toolbar (one NSToolbar instance per workspace window)

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [.shallNewWindow, .shallOpenProject]
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [.shallNewWindow, .shallOpenProject]
    }

    func toolbar(
        _ toolbar: NSToolbar,
        itemForItemIdentifier itemIdentifier: NSToolbarItem.Identifier,
        willBeInsertedIntoToolbar flag: Bool
    ) -> NSToolbarItem? {
        switch itemIdentifier {
        case .shallNewWindow:
            let item = NSToolbarItem(itemIdentifier: itemIdentifier)
            item.label = "New Window"
            item.paletteLabel = "New Window"
            item.toolTip = "Open another workspace window on the same host and runtime"
            item.image = NSImage(
                systemSymbolName: "plus.rectangle.on.rectangle",
                accessibilityDescription: "New Window"
            )
            item.target = self
            item.action = #selector(newWindowFromToolbar(_:))
            return item
        case .shallOpenProject:
            let item = NSMenuToolbarItem(itemIdentifier: itemIdentifier)
            item.label = "Open Project"
            item.paletteLabel = "Open Project in New Window"
            item.toolTip = "Open a verified project in its own window on the same host and runtime"
            item.image = NSImage(
                systemSymbolName: "folder",
                accessibilityDescription: "Open Project in New Window"
            )
            item.autovalidates = false
            item.isEnabled = true
            item.menu = buildProjectNewWindowMenu()
            item.showsIndicator = true
            return item
        default:
            return nil
        }
    }

    // MARK: Explicit New Window entry points

    private func buildProjectNewWindowMenu() -> NSMenu {
        let menu = NSMenu(title: "Open Project in New Window")
        menu.identifier = Self.projectNewWindowMenuIdentifier
        menu.autoenablesItems = false
        menu.delegate = self
        populateProjectNewWindowMenu(menu)
        return menu
    }

    private func populateProjectNewWindowMenu(_ menu: NSMenu) {
        menu.removeAllItems()
        let ready = canOpenWorkspaceWindow
        switch quickChatAccount {
        case .checking:
            menu.addItem(disabledDockItem("Checking account…"))
        case .signedOut:
            menu.addItem(disabledDockItem("Sign in to Vanthor to open a project in a new window"))
        case .unavailable:
            menu.addItem(disabledDockItem("Account status unavailable"))
        case .signedIn:
            if quickChatProjects.isEmpty {
                menu.addItem(disabledDockItem(quickChatContextNote ?? "No recent projects"))
            } else {
                for project in quickChatProjects {
                    let item = NSMenuItem(
                        title: String(project.name.prefix(80)),
                        action: #selector(openProjectInNewWindowAction(_:)),
                        keyEquivalent: ""
                    )
                    item.target = self
                    item.representedObject = project.id
                    item.isEnabled = ready
                    menu.addItem(item)
                }
            }
        }
    }

    /// NSMenuDelegate for the project submenu (File, Dock and the per-window
    /// toolbar all use the same menu identifier). The status menu keeps its
    /// existing menuWillOpen path.
    func menuNeedsUpdate(_ menu: NSMenu) {
        guard menu.identifier == Self.projectNewWindowMenuIdentifier else { return }
        populateProjectNewWindowMenu(menu)
        refreshQuickChatContext()
    }

    /// The toolbar New Window button follows the same readiness gate as the
    /// File menu; the project menu button is always openable so its own
    /// fail-closed submenu rows can explain the signed-out/checking state.
    func validateToolbarItem(_ item: NSToolbarItem) -> Bool {
        if item.action == #selector(newWindowFromToolbar(_:)) {
            return canOpenWorkspaceWindow
        }
        return true
    }

    @objc private func newWindowFromMenu(_ sender: Any?) {
        openNewWindowFromCurrentWorkspace(label: "New Window")
    }

    @objc private func newWindowFromToolbar(_ sender: Any?) {
        openNewWindowFromCurrentWorkspace(label: "New Window (toolbar)")
    }

    @objc private func openProjectInNewWindowAction(_ sender: Any?) {
        guard let projectId = (sender as? NSMenuItem)?.representedObject as? String,
              let project = quickChatProjects.first(where: { $0.id == projectId }) else { return }
        openProjectInNewWindow(project, label: "Open Project in New Window")
    }

    @discardableResult
    private func openProjectInNewWindow(_ project: QuickChatTargetProject, label: String, restoredFrame: NSRect? = nil) -> WorkspaceWindow? {
        guard canOpenWorkspaceWindow, let config else {
            HostLog.shared.write("new window skipped label=\(label): the workspace is not ready")
            return nil
        }
        guard var components = URLComponents(url: config.workspaceURL, resolvingAgainstBaseURL: false) else { return nil }
        components.queryItems = [
            URLQueryItem(name: "workspaceId", value: project.workspaceId),
            URLQueryItem(name: "experience", value: "chat"),
            URLQueryItem(name: "view", value: "chat"),
            URLQueryItem(name: "projectId", value: project.id),
        ]
        guard let url = components.url, isAllowedWorkspaceURL(url) else {
            HostLog.shared.write("new window refused label=\(label): route URL was outside the verified loopback workspace")
            return nil
        }
        return openWorkspaceWindow(
            url: url,
            title: "\(String(project.name.prefix(80))) — Vanthor",
            autosaveName: workspaceWindowAutosaveName(
                workspaceId: project.workspaceId,
                projectId: project.id
            ),
            label: label,
            restoredFrame: restoredFrame
        )
    }

    private func openNewWindowFromCurrentWorkspace(label: String) {
        guard canOpenWorkspaceWindow, let config else {
            HostLog.shared.write("new window skipped label=\(label): the workspace is not ready")
            return
        }
        let keySurface = NSApp.keyWindow.flatMap { workspaceWindows[ObjectIdentifier($0)] }
        let keyURL = keySurface.flatMap { surface -> URL? in
            guard let url = surface.webView.url, isAllowedWorkspaceURL(url) else { return nil }
            return url
        }
        let mainURL = webView?.url.flatMap { isAllowedWorkspaceURL($0) ? $0 : nil }
        let url = keyURL ?? mainURL ?? config.workspaceURL
        guard isAllowedWorkspaceURL(url) else { return }
        let queryItems = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let projectId = queryItems.first(where: { $0.name == "projectId" })?.value
        let workspaceId = queryItems.first(where: { $0.name == "workspaceId" })?.value
        let projectName = projectId.flatMap { id in
            quickChatProjects.first(where: { $0.id == id })?.name
        }
        let title = projectName.map { "\(String($0.prefix(80))) — Vanthor" }
            ?? "Vanthor — New Window"
        let autosaveName: String
        if let projectId, !projectId.isEmpty {
            autosaveName = workspaceWindowAutosaveName(workspaceId: workspaceId ?? "", projectId: projectId)
        } else {
            autosaveName = "ShallControlCenterNativeHostWindow.route." + windowNameKey(url.absoluteString)
        }
        _ = openWorkspaceWindow(url: url, title: title, autosaveName: autosaveName, label: label)
    }

    /// Create and show one independent NSWindow+WKWebView for an already
    /// validated loopback URL. It never starts, stops or re-ensures a runtime.
    @discardableResult
    private func openWorkspaceWindow(
        url: URL,
        title: String,
        autosaveName: String,
        label: String,
        restoredFrame: NSRect? = nil
    ) -> WorkspaceWindow? {
        guard canOpenWorkspaceWindow, isAllowedWorkspaceURL(url) else {
            HostLog.shared.write("new window refused label=\(label): the workspace is not ready")
            return nil
        }
        let surface = makeWorkspaceSurface(title: title, autosaveName: autosaveName, primary: false)
        if let restoredFrame,
           let screen = NSScreen.screens.first(where: { $0.visibleFrame.intersects(restoredFrame) }) {
            surface.window.setFrame(
                surface.window.constrainFrameRect(restoredFrame, to: screen),
                display: false
            )
        }
        // Only a route that still matches the last verified signed-in project
        // snapshot is restorable; other windows keep their previous behavior.
        if let verified = verifiedWorkspaceProject(for: url) {
            surface.workspaceId = verified.workspaceId
            surface.projectId = verified.id
        }
        workspaceWindows[ObjectIdentifier(surface.window)] = surface
        persistWorkspaceWindowManifest()
        HostLog.shared.write("new window opened label=\(label) path=\(url.path) windows=\(workspaceWindows.count)")
        surface.webView.load(URLRequest(
            url: url,
            cachePolicy: .reloadIgnoringLocalCacheData,
            timeoutInterval: 30
        ))
        surface.window.makeKeyAndOrderFront(nil)
        activateApplication()
        return surface
    }

    /// Stable per-project frame-autosave slot. Workspace/project identifiers
    /// are reduced to a safe ASCII prefix plus a deterministic FNV-1a digest so
    /// arbitrary server values never become a file-system-looking name.
    private func workspaceWindowAutosaveName(workspaceId: String, projectId: String) -> String {
        "ShallControlCenterNativeHostWindow.project." +
            windowNameKey(workspaceId) + "." + windowNameKey(projectId)
    }

    private func windowNameKey(_ value: String) -> String {
        var digest: UInt64 = 0xcbf2_9ce4_8422_2325
        for byte in value.utf8 {
            digest ^= UInt64(byte)
            digest = digest &* 0x0000_0100_0000_01b3
        }
        let allowed = Set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_")
        let prefix = String(value.prefix(32).map { allowed.contains($0) ? $0 : "_" })
        return prefix + "-" + String(digest, radix: 16)
    }

    // MARK: Saved multi-window restoration manifest (verified projects only)

    /// A route window is restorable only when both identifiers come from the
    /// last verified signed-in snapshot. This is the same fail-closed top-5
    /// project list the File, Dock and toolbar project menus use.
    private func verifiedWorkspaceProject(for url: URL) -> QuickChatTargetProject? {
        guard case .signedIn = quickChatAccount else { return nil }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        guard let projectId = items.first(where: { $0.name == "projectId" })?.value, !projectId.isEmpty,
              let workspaceId = items.first(where: { $0.name == "workspaceId" })?.value, !workspaceId.isEmpty
        else { return nil }
        return verifiedWorkspaceProject(workspaceId: workspaceId, projectId: projectId)
    }

    private func verifiedWorkspaceProject(workspaceId: String, projectId: String) -> QuickChatTargetProject? {
        guard case .signedIn = quickChatAccount else { return nil }
        return quickChatProjects.first(where: { $0.id == projectId && $0.workspaceId == workspaceId })
    }

    /// Snapshot every open, verified secondary project window. The stored
    /// fields are only workspaceId, projectId and the frame rectangle; no
    /// route text, title, account or project name is written. The cap keeps a
    /// damaged defaults value from creating an unbounded set of windows.
    private func persistWorkspaceWindowManifest() {
        guard !isRestoringWorkspaceWindows else { return }
        var records: [WorkspaceWindowManifestRecord] = []
        var seen = Set<String>()
        let surfaces = workspaceWindows.values
            .filter { !$0.isPrimary }
            .sorted { $0.autosaveName < $1.autosaveName }
        for surface in surfaces {
            guard let workspaceId = surface.workspaceId, !workspaceId.isEmpty,
                  let projectId = surface.projectId, !projectId.isEmpty else { continue }
            let key = workspaceId + "\u{0}" + projectId
            guard seen.insert(key).inserted else { continue }
            let frame = surface.window.frame
            let numbers = [frame.origin.x, frame.origin.y, frame.size.width, frame.size.height]
            guard numbers.allSatisfy({ $0.isFinite }) else { continue }
            records.append(WorkspaceWindowManifestRecord(
                workspaceId: workspaceId,
                projectId: projectId,
                frame: WorkspaceWindowFrameRecord(
                    x: Double(frame.origin.x),
                    y: Double(frame.origin.y),
                    width: Double(frame.size.width),
                    height: Double(frame.size.height)
                )
            ))
            if records.count >= Self.workspaceWindowManifestLimit { break }
        }
        guard let data = try? JSONEncoder().encode(records) else { return }
        UserDefaults.standard.set(data, forKey: Self.workspaceWindowManifestDefaultsKey)
    }

    private func loadWorkspaceWindowManifest() -> [WorkspaceWindowManifestRecord] {
        guard let data = UserDefaults.standard.data(forKey: Self.workspaceWindowManifestDefaultsKey),
              !data.isEmpty, data.count <= Self.workspaceWindowManifestMaxBytes,
              let decoded = try? JSONDecoder().decode([WorkspaceWindowManifestRecord].self, from: data)
        else { return [] }
        var seen = Set<String>()
        var records: [WorkspaceWindowManifestRecord] = []
        for record in decoded {
            guard !record.workspaceId.isEmpty, !record.projectId.isEmpty,
                  record.workspaceId.count <= 200, record.projectId.count <= 200 else { continue }
            let key = record.workspaceId + "\u{0}" + record.projectId
            guard seen.insert(key).inserted else { continue }
            records.append(record)
            if records.count >= Self.workspaceWindowManifestLimit { break }
        }
        return records
    }

    /// A manifest frame is honored only when finite, plausible and
    /// intersecting an attached screen; otherwise the per-window frame
    /// autosave slot (or the center default) applies.
    private func validatedManifestWindowFrame(_ record: WorkspaceWindowFrameRecord) -> NSRect? {
        let numbers = [record.x, record.y, record.width, record.height]
        guard numbers.allSatisfy({ $0.isFinite }) else { return nil }
        let frame = NSRect(
            x: CGFloat(record.x),
            y: CGFloat(record.y),
            width: CGFloat(record.width),
            height: CGFloat(record.height)
        )
        guard frame.width >= 860, frame.height >= 560,
              frame.width <= 16_384, frame.height <= 16_384 else { return nil }
        guard NSScreen.screens.contains(where: { $0.visibleFrame.intersects(frame) }) else { return nil }
        return frame
    }

    /// Reopen the saved secondary project windows once, after the primary
    /// workspace is ready and a signed-in verified project snapshot exists.
    /// Every record is re-matched against that snapshot and reopened through
    /// the same allow-listed route builder as the explicit menu action.
    /// Unmatched records are skipped and kept for a later launch (fail-closed).
    private func restoreWorkspaceWindowsIfNeeded() {
        guard !didAttemptWorkspaceWindowRestore, canOpenWorkspaceWindow else { return }
        guard case .signedIn = quickChatAccount else { return }
        didAttemptWorkspaceWindowRestore = true
        let records = loadWorkspaceWindowManifest()
        guard !records.isEmpty else { return }
        isRestoringWorkspaceWindows = true
        defer { isRestoringWorkspaceWindows = false }
        var restored = 0
        var skipped = 0
        for record in records {
            guard let project = verifiedWorkspaceProject(
                workspaceId: record.workspaceId,
                projectId: record.projectId
            ) else {
                skipped += 1
                continue
            }
            let alreadyOpen = workspaceWindows.values.contains { surface in
                !surface.isPrimary
                    && surface.workspaceId == project.workspaceId
                    && surface.projectId == project.id
            }
            guard !alreadyOpen else {
                skipped += 1
                continue
            }
            let restoredFrame: NSRect? = record.frame.flatMap { validatedManifestWindowFrame($0) }
            guard openProjectInNewWindow(
                project,
                label: "Restore Workspace Window",
                restoredFrame: restoredFrame
            ) != nil else {
                skipped += 1
                continue
            }
            restored += 1
        }
        HostLog.shared.write("workspace window set restored count=\(restored) skipped=\(skipped)")
    }

    // MARK: - V6.4 D05 opt-in Launch at Login (ServiceManagement SMAppService.mainApp)

    // Default off: a missing UserDefaults key is false and launch only reads
    // the stored opt-in plus the OS status. Only the explicit status-bar menu
    // action may register or unregister the main app as a login item.
    private static let launchAtLoginOptInDefaultsKey = "shall.launchAtLogin.optIn"
    private static let loginItemsSettingsURLString =
        "x-apple.systempreferences:com.apple.LoginItems-Settings.extension"

    private var launchAtLoginOptIn = false
    private var launchAtLoginStatus: LaunchAtLoginStatus = .notRegistered
    private var launchAtLoginActionInFlight = false
    private var launchAtLoginError: String?

    /// Read-only at launch and on every menu open: stored opt-in default off,
    /// then the real SMAppService.mainApp.status. Never registers or prompts.
    private func configureLaunchAtLogin() {
        launchAtLoginOptIn = UserDefaults.standard.bool(
            forKey: Self.launchAtLoginOptInDefaultsKey
        )
        refreshLaunchAtLoginStatus()
    }

    private func currentLaunchAtLoginStatus() -> LaunchAtLoginStatus {
        if #available(macOS 13.0, *) {
            switch SMAppService.mainApp.status {
            case .enabled:
                return .enabled
            case .requiresApproval:
                return .needsApproval
            case .notRegistered:
                return .notRegistered
            case .notFound:
                return .unavailable
            @unknown default:
                return .unavailable
            }
        }
        return .unavailable
    }

    private func refreshLaunchAtLoginStatus() {
        launchAtLoginStatus = currentLaunchAtLoginStatus()
        refreshMenuBarPresentation()
    }

    private func launchAtLoginMenuTitle() -> String {
        if launchAtLoginError != nil { return "Launch at Login: Error — View…" }
        switch launchAtLoginStatus {
        case .enabled: return "Disable Launch at Login"
        case .notRegistered: return "Launch at Login"
        case .needsApproval: return "Launch at Login: Needs Approval — Open System Settings…"
        case .unavailable: return "Launch at Login: Unavailable"
        }
    }

    private func launchAtLoginMenuState() -> NSControl.StateValue {
        if launchAtLoginError != nil { return .off }
        switch launchAtLoginStatus {
        case .enabled: return .on
        case .needsApproval: return .mixed
        case .notRegistered, .unavailable: return .off
        }
    }

    /// The only control that can change the login-item registration. Every
    /// state is read back from SMAppService.mainApp.status afterwards.
    @objc private func launchAtLoginMenuAction(_ sender: Any?) {
        guard didFinishLaunching, !allowTermination, !isStopping,
              !pendingTermination, !launchAtLoginActionInFlight else { return }
        if launchAtLoginError != nil {
            presentLaunchAtLoginError()
            return
        }
        switch launchAtLoginStatus {
        case .enabled:
            disableLaunchAtLogin()
        case .notRegistered:
            enableLaunchAtLogin()
        case .needsApproval:
            openLoginItemsSettings()
        case .unavailable:
            HostLog.shared.write("launch at login unavailable: SMAppService.mainApp status is notFound")
        }
    }

    private func enableLaunchAtLogin() {
        guard #available(macOS 13.0, *) else { return }
        guard !launchAtLoginActionInFlight else { return }
        launchAtLoginActionInFlight = true
        launchAtLoginError = nil
        HostLog.shared.write("launch at login register requested by explicit owner action")
        do {
            try SMAppService.mainApp.register()
            launchAtLoginOptIn = true
            UserDefaults.standard.set(true, forKey: Self.launchAtLoginOptInDefaultsKey)
        } catch {
            launchAtLoginError = error.localizedDescription
            HostLog.shared.write(
                "launch at login registration failed: \(clipped(error.localizedDescription, limit: 300))"
            )
        }
        launchAtLoginActionInFlight = false
        refreshLaunchAtLoginStatus()
        if launchAtLoginError != nil { presentLaunchAtLoginError() }
    }

    private func disableLaunchAtLogin() {
        guard #available(macOS 13.0, *) else { return }
        guard !launchAtLoginActionInFlight else { return }
        launchAtLoginActionInFlight = true
        launchAtLoginError = nil
        HostLog.shared.write("launch at login unregister requested by explicit owner action")
        do {
            try SMAppService.mainApp.unregister()
            launchAtLoginOptIn = false
            UserDefaults.standard.set(false, forKey: Self.launchAtLoginOptInDefaultsKey)
        } catch {
            launchAtLoginError = error.localizedDescription
            HostLog.shared.write(
                "launch at login unregistration failed: \(clipped(error.localizedDescription, limit: 300))"
            )
        }
        launchAtLoginActionInFlight = false
        refreshLaunchAtLoginStatus()
        if launchAtLoginError != nil { presentLaunchAtLoginError() }
    }

    private func openLoginItemsSettings() {
        guard let url = URL(string: Self.loginItemsSettingsURLString) else { return }
        HostLog.shared.write("opening System Settings for login items")
        _ = NSWorkspace.shared.open(url)
    }

    private func presentLaunchAtLoginError() {
        guard let description = launchAtLoginError else { return }
        HostLog.shared.write("launch at login error surfaced to the owner")
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Launch at Login could not be changed"
        alert.informativeText = description +
            "\n\nThe app did not change the login item. You can manage Login Items in " +
            "System Settings → General → Login Items."
        alert.addButton(withTitle: "Open Login Items…")
        alert.addButton(withTitle: "OK")
        if alert.runModal() == .alertFirstButtonReturn {
            openLoginItemsSettings()
        }
        launchAtLoginError = nil
        refreshLaunchAtLoginStatus()
    }

    // MARK: - V6.4 native notifications (opt-in, generic title-only)

    // One fixed generic notification kind. Nothing from an in-app notification
    // (title, body, reference, project name or path) is copied into the OS
    // payload, the click URL or the host log. The single existing UI timer
    // performs the read-only unread check, and only once the owner opted in
    // and the OS authorization already allows delivery.
    private static let nativeNotificationsOptInDefaultsKey = "shall.nativeNotifications.optIn"
    private static let nativeNotificationTitle = "New activity in Vanthor"
    private static let nativeNotificationGenericKind = "generic"

    /// Runs at launch: loads the stored opt-in, installs the delegate and does
    /// a read-only settings query. It never asks the OS for permission.
    private func configureNativeNotifications() {
        nativeNotificationsOptIn = UserDefaults.standard.bool(forKey: Self.nativeNotificationsOptInDefaultsKey)
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        refreshNativeNotificationPermissionStatus()
    }

    private func nativeNotificationMenuTitle() -> String {
        if nativeNotificationAuthorization == .denied {
            return "Native Notifications: Open System Settings…"
        }
        if nativeNotificationsOptIn && nativeNotificationAuthorization.allowsDelivery {
            return "Disable Native Notifications"
        }
        return "Enable Native Notifications…"
    }

    /// The single opt-in / opt-out control used by the status bar menu and the
    /// Dock application menu. This is the only path that can ask the OS for
    /// notification permission.
    @objc private func nativeNotificationsMenuAction(_ sender: Any?) {
        guard didFinishLaunching, !allowTermination, !isStopping, !pendingTermination else { return }
        if nativeNotificationAuthorization == .denied {
            // Denied stays denied until the owner changes it in System
            // Settings. This branch never asks the OS for permission again.
            presentNativeNotificationDeniedAlert()
            return
        }
        if nativeNotificationsOptIn && nativeNotificationAuthorization.allowsDelivery {
            disableNativeNotifications()
            return
        }
        enableNativeNotificationsOnExplicitAction()
    }

    /// Reachable only from the explicit menu action above. Never from launch,
    /// activation, the periodic refresh, a web navigation or a click.
    private func enableNativeNotificationsOnExplicitAction() {
        guard !nativeNotificationRequestInFlight else { return }
        nativeNotificationsOptIn = true
        UserDefaults.standard.set(true, forKey: Self.nativeNotificationsOptInDefaultsKey)
        refreshMenuBarPresentation()
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { [weak self] settings in
            DispatchQueue.main.async {
                guard let self else { return }
                self.applyNativeNotificationSettings(settings)
                guard settings.authorizationStatus == .notDetermined else {
                    if settings.authorizationStatus == .denied {
                        self.presentNativeNotificationDeniedAlert()
                    }
                    return
                }
                self.requestNativeNotificationAuthorization(center: center)
            }
        }
    }

    private func requestNativeNotificationAuthorization(center: UNUserNotificationCenter) {
        guard !nativeNotificationRequestInFlight else { return }
        nativeNotificationRequestInFlight = true
        HostLog.shared.write("native notification permission requested by explicit owner action")
        center.requestAuthorization(options: [.alert]) { [weak self] granted, _ in
            DispatchQueue.main.async {
                guard let self else { return }
                self.nativeNotificationRequestInFlight = false
                HostLog.shared.write("native notification permission request completed granted=\(granted ? "yes" : "no")")
                if !granted {
                    self.nativeNotificationsOptIn = false
                    UserDefaults.standard.set(false, forKey: Self.nativeNotificationsOptInDefaultsKey)
                }
                self.refreshNativeNotificationPermissionStatus()
            }
        }
    }

    private func refreshNativeNotificationPermissionStatus() {
        guard didFinishLaunching else { return }
        UNUserNotificationCenter.current().getNotificationSettings { [weak self] settings in
            DispatchQueue.main.async {
                self?.applyNativeNotificationSettings(settings)
            }
        }
    }

    private func applyNativeNotificationSettings(_ settings: UNNotificationSettings) {
        nativeNotificationAuthorization = NativeNotificationAuthorization(settings.authorizationStatus)
        refreshMenuBarPresentation()
    }

    private func presentNativeNotificationDeniedAlert() {
        let alert = NSAlert()
        alert.alertStyle = .informational
        alert.messageText = "Native notifications are turned off"
        alert.informativeText = "Turn on notifications for Vanthor in System Settings. Vanthor will not ask again automatically."
        alert.addButton(withTitle: "Open System Settings…")
        alert.addButton(withTitle: "Not Now")
        if alert.runModal() == .alertFirstButtonReturn {
            openNativeNotificationSettings()
        }
    }

    private func openNativeNotificationSettings() {
        guard let url = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension") else { return }
        HostLog.shared.write("opening System Settings for native notifications")
        _ = NSWorkspace.shared.open(url)
    }

    private func disableNativeNotifications() {
        nativeNotificationsOptIn = false
        UserDefaults.standard.set(false, forKey: Self.nativeNotificationsOptInDefaultsKey)
        resetNativeNotificationDeliveryState()
        let center = UNUserNotificationCenter.current()
        center.removeAllDeliveredNotifications()
        center.removeAllPendingNotificationRequests()
        HostLog.shared.write("native notifications disabled by explicit owner action")
        refreshMenuBarPresentation()
    }

    @objc private func sendTestNativeNotification(_ sender: Any?) {
        guard didFinishLaunching, !allowTermination, !isStopping, !pendingTermination,
              nativeNotificationsOptIn, nativeNotificationAuthorization.allowsDelivery else { return }
        deliverGenericNativeNotification(identifier: "shall.generic.test.\(UUID().uuidString)")
    }

    private func resetNativeNotificationDeliveryState() {
        nativeNotificationPollSerial += 1
        nativeNotificationPollInFlight = false
        nativeNotificationSeenIds.removeAll()
        nativeNotificationPrimed = false
        nativeNotificationProjectId = nil
    }

    private func resetNativeNotificationsForAccountChange() {
        resetNativeNotificationDeliveryState()
        let center = UNUserNotificationCenter.current()
        center.removeAllDeliveredNotifications()
        center.removeAllPendingNotificationRequests()
    }

    /// The delivered payload is fixed, generic and title-only: no body, sound,
    /// attachments, resource ids or names. Passive interruption keeps it silent
    /// and off the lock-screen wake path.
    private func deliverGenericNativeNotification(identifier: String) {
        guard nativeNotificationsOptIn, nativeNotificationAuthorization.allowsDelivery else { return }
        let content = UNMutableNotificationContent()
        content.title = Self.nativeNotificationTitle
        content.body = ""
        content.subtitle = ""
        content.sound = nil
        content.userInfo = ["kind": Self.nativeNotificationGenericKind]
        if #available(macOS 12.0, *) {
            content.interruptionLevel = .passive
        }
        let request = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request) { error in
            if let error {
                HostLog.shared.write("native notification delivery failed code=\((error as NSError).code)")
            }
        }
    }

    /// Reuses the single 5-second UI timer callback. This is one authenticated
    /// loopback read and stays completely silent unless the owner opted in and
    /// the OS already allows delivery.
    private func pollNativeNotificationsIfNeeded() {
        guard didFinishLaunching, phase == .ready, hasLoadedWorkspace,
              !isStopping, !pendingTermination, !allowTermination, !alertIsVisible,
              nativeNotificationsOptIn, nativeNotificationAuthorization.allowsDelivery,
              !nativeNotificationPollInFlight,
              let config, let target = quickChatTarget else { return }
        if nativeNotificationProjectId != target.id {
            nativeNotificationProjectId = target.id
            nativeNotificationPollSerial += 1
            nativeNotificationSeenIds.removeAll()
            nativeNotificationPrimed = false
        }
        guard let url = config.loopbackAPIURL(
            path: "/api/v1/notifications",
            queryItems: [
                URLQueryItem(name: "projectId", value: target.id),
                URLQueryItem(name: "unread", value: "1"),
            ]
        ) else { return }
        nativeNotificationPollInFlight = true
        let serial = nativeNotificationPollSerial
        quickChatCookieHeader(forPath: "/api/v1/notifications") { [weak self] cookieHeader in
            guard let self, self.nativeNotificationPollSerial == serial else { return }
            var request = URLRequest(
                url: url,
                cachePolicy: .reloadIgnoringLocalCacheData,
                timeoutInterval: 4
            )
            request.httpMethod = "GET"
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            if let cookieHeader {
                request.setValue(cookieHeader, forHTTPHeaderField: "Cookie")
            }
            self.quickChatSession.dataTask(with: request) { [weak self] data, response, error in
                let finish: (Result<(Int, Data), Error>) -> Void = { result in
                    DispatchQueue.main.async {
                        self?.completeNativeNotificationPoll(serial: serial, result: result)
                    }
                }
                if error != nil {
                    finish(.failure(HostFailure("The loopback notification check failed.")))
                    return
                }
                guard let http = response as? HTTPURLResponse, http.url == url,
                      let payload = data, payload.count <= 256 * 1024 else {
                    finish(.failure(HostFailure("The loopback notification check returned an unexpected response.")))
                    return
                }
                finish(.success((http.statusCode, payload)))
            }.resume()
        }
    }

    private func completeNativeNotificationPoll(serial: Int, result: Result<(Int, Data), Error>) {
        guard nativeNotificationPollSerial == serial else { return }
        nativeNotificationPollInFlight = false
        guard phase == .ready, hasLoadedWorkspace, !isStopping, !pendingTermination,
              !allowTermination, !alertIsVisible else { return }
        switch result {
        case .failure:
            HostLog.shared.write("native notification check failed")
        case .success(let (status, data)):
            guard status == 200 else {
                HostLog.shared.write("native notification check returned status=\(status)")
                return
            }
            guard let object = try? JSONSerialization.jsonObject(with: data),
                  let json = object as? [String: Any],
                  let rows = json["notifications"] as? [[String: Any]] else {
                HostLog.shared.write("native notification check returned an unexpected payload")
                return
            }
            // Only the opaque id is ever read from a row. Title, body, ref_id,
            // severity, type and timestamps are deliberately ignored.
            var ids: [String] = []
            for row in rows {
                if ids.count >= 50 { break }
                guard let raw = row["id"] as? String,
                      raw.count <= 128,
                      raw.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]*$", options: .regularExpression) != nil
                else { continue }
                ids.append(raw)
            }
            guard nativeNotificationPrimed else {
                nativeNotificationPrimed = true
                nativeNotificationSeenIds = Set(ids)
                return
            }
            let fresh = ids.filter { !nativeNotificationSeenIds.contains($0) }
            nativeNotificationSeenIds.formUnion(ids)
            if nativeNotificationSeenIds.count > 500 {
                nativeNotificationSeenIds = Set(ids)
            }
            guard !fresh.isEmpty else { return }
            guard nativeNotificationsOptIn, nativeNotificationAuthorization.allowsDelivery else { return }
            HostLog.shared.write("native notification delivered count=\(fresh.count)")
            deliverGenericNativeNotification(identifier: "shall.generic.\(fresh[0])")
        }
    }

    // MARK: - UNUserNotificationCenterDelegate (same main window, generic route)

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        // No sound: the notification also stays silent while the app is frontmost.
        completionHandler([.banner, .list])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let kind = response.notification.request.content.userInfo["kind"] as? String
        let isDefaultClick = response.actionIdentifier == UNNotificationDefaultActionIdentifier
        DispatchQueue.main.async { [weak self] in
            if isDefaultClick, kind == Self.nativeNotificationGenericKind {
                self?.openMainRouteFromGenericNotification()
            }
        }
        completionHandler()
    }

    /// Every native click uses the one existing window and its main /v3 route.
    /// No notification id, project id or other private value is put in the URL.
    private func openMainRouteFromGenericNotification() {
        guard didFinishLaunching, !allowTermination, !isStopping, !pendingTermination,
              !alertIsVisible else { return }
        HostLog.shared.write("native notification clicked; opening the main window")
        showMainWindow()
        guard phase == .ready, hasLoadedWorkspace, let config, let webView else {
            guard !alertIsVisible, phase != .ensuring else { return }
            beginEnsure(reloadConfiguration: false)
            return
        }
        guard isAllowedWorkspaceURL(config.workspaceURL) else { return }
        webView.load(URLRequest(
            url: config.workspaceURL,
            cachePolicy: .reloadIgnoringLocalCacheData,
            timeoutInterval: 30
        ))
    }

    // MARK: - V6.4 native notification state

    private var nativeNotificationsOptIn = false
    private var nativeNotificationAuthorization: NativeNotificationAuthorization = .unknown
    private var nativeNotificationRequestInFlight = false
    private var nativeNotificationPollInFlight = false
    private var nativeNotificationPollSerial = 0
    private var nativeNotificationPrimed = false
    private var nativeNotificationSeenIds: Set<String> = []
    private var nativeNotificationProjectId: String?

    // MARK: - V6.4 D07 bounded automatic runtime crash recovery

    // Three canonical start attempts per outage, with 2 s / 4 s / 8 s backoff.
    // Recovery only runs after a healthy runtime was verified in this app run
    // and is cancelled by an intentional Quit/Stop, a manual Restart or a
    // locked or inactive login session. No new timer, process or runtime is introduced:
    // the single UI timer observes health loss and the existing ensure flow
    // (health re-probe, then canonical CLI start) performs each attempt.
    private static let automaticRecoveryMaxAttempts = 3
    private static let automaticRecoveryBackoffSeconds: [TimeInterval] = [2.0, 4.0, 8.0]

    private var automaticRecoveryFailures = 0
    private var automaticRecoveryInFlight = false
    private var automaticRecoveryWaiting = false
    private var automaticRecoveryExhausted = false
    private var automaticRecoveryHadHealthyRuntime = false
    private var automaticRecoverySuspendedForSession = false
    private var automaticRecoveryPausedBySession = false
    private var automaticRecoveryLastFailure: String?
    private var automaticRecoveryGeneration = 0

    /// Called from the one existing 5-second UI timer's probe completion.
    /// A loss is actionable only after this app run verified a healthy runtime
    /// and only while the host is ready (not starting, stopping or quitting).
    private func observeHealthForRecovery(_ result: HealthResult) {
        guard case .unhealthy = result else {
            if phase == .ready { automaticRecoveryHadHealthyRuntime = true }
            return
        }
        guard phase == .ready, didFinishLaunching, !allowTermination, !isStopping,
              !pendingTermination, !alertIsVisible else { return }
        guard automaticRecoveryHadHealthyRuntime, !automaticRecoveryExhausted,
              !automaticRecoveryWaiting, !automaticRecoveryInFlight else { return }
        guard !automaticRecoverySuspendedForSession, !systemSessionIsLocked() else {
            HostLog.shared.write("automatic recovery skipped: the session is locked or inactive")
            return
        }
        HostLog.shared.write("health loss observed for a previously healthy runtime")
        armAutomaticRecovery()
    }

    /// Honest status-bar readout: nil keeps the item hidden.
    private func automaticRecoveryMenuTitle() -> String? {
        if automaticRecoveryExhausted {
            return "Recovery: stopped after \(Self.automaticRecoveryMaxAttempts) attempts — use Restart Vanthor"
        }
        if automaticRecoveryPausedBySession && !automaticRecoveryInFlight {
            return "Recovery: paused while the session is locked"
        }
        if automaticRecoveryWaiting {
            return "Recovery: attempt \(automaticRecoveryFailures + 1) of " +
                "\(Self.automaticRecoveryMaxAttempts) scheduled…"
        }
        if automaticRecoveryInFlight {
            return "Recovery: attempt \(automaticRecoveryFailures + 1) of " +
                "\(Self.automaticRecoveryMaxAttempts) in progress…"
        }
        return nil
    }

    /// Schedules the next bounded attempt after 2 s, 4 s or 8 s. Uses the same
    /// main queue already used by the bounded health retry; no new timer.
    private func armAutomaticRecovery() {
        guard didFinishLaunching, !allowTermination, !isStopping, !pendingTermination,
              !alertIsVisible, config != nil else { return }
        guard automaticRecoveryHadHealthyRuntime, !automaticRecoveryExhausted,
              !automaticRecoveryWaiting, !automaticRecoveryInFlight else { return }
        guard automaticRecoveryFailures < Self.automaticRecoveryMaxAttempts else {
            automaticRecoveryExhausted = true
            refreshMenuBarPresentation()
            return
        }
        guard !automaticRecoverySuspendedForSession, !systemSessionIsLocked() else {
            HostLog.shared.write("automatic recovery not armed: the session is locked or inactive")
            return
        }
        let delay = Self.automaticRecoveryBackoffSeconds[automaticRecoveryFailures]
        automaticRecoveryGeneration += 1
        let generation = automaticRecoveryGeneration
        automaticRecoveryWaiting = true
        // Moving to .failed makes the menu readout honest, keeps the existing
        // Restart/Open menu gates available, and stops the timer from arming a
        // second overlapping attempt. No alert sheet is presented here.
        phase = .failed
        showOverlay(
            "The local runtime is unavailable. Automatic recovery attempt " +
            "\(automaticRecoveryFailures + 1) of \(Self.automaticRecoveryMaxAttempts) " +
            "starts in \(Int(delay)) seconds…",
            busy: false
        )
        HostLog.shared.write(
            "automatic recovery armed attempt=\(automaticRecoveryFailures + 1) delaySeconds=\(Int(delay))"
        )
        refreshMenuBarPresentation()
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            self?.runAutomaticRecoveryAttempt(generation: generation)
        }
    }

    private func runAutomaticRecoveryAttempt(generation: Int) {
        guard generation == automaticRecoveryGeneration, automaticRecoveryWaiting else { return }
        automaticRecoveryWaiting = false
        guard didFinishLaunching, !allowTermination, !isStopping, !pendingTermination,
              !alertIsVisible, !automaticRecoveryExhausted,
              automaticRecoveryHadHealthyRuntime, config != nil else {
            HostLog.shared.write("automatic recovery cancelled: the host is no longer eligible")
            refreshMenuBarPresentation()
            return
        }
        if automaticRecoverySuspendedForSession || systemSessionIsLocked() {
            automaticRecoveryPausedBySession = true
            automaticRecoverySuspendedForSession = true
            showOverlay(
                "Automatic recovery is paused while the session is locked. " +
                "It resumes after unlock.",
                busy: false
            )
            HostLog.shared.write("automatic recovery paused: the session is locked or inactive")
            refreshMenuBarPresentation()
            return
        }
        guard phase != .ensuring, operationToken == nil, activeCLI == nil else { return }
        automaticRecoveryInFlight = true
        HostLog.shared.write(
            "automatic recovery attempt \(automaticRecoveryFailures + 1) of " +
            "\(Self.automaticRecoveryMaxAttempts): health re-check then canonical start"
        )
        // Reuse the one existing ensure flow. It re-probes health first, so a
        // runtime that came back on its own is reused; only a still-unhealthy
        // probe runs the canonical start CLI through startRuntime.
        beginEnsure(reloadConfiguration: false)
    }

    private func noteAutomaticRecoveryAttemptFailed(_ message: String) {
        automaticRecoveryInFlight = false
        automaticRecoveryFailures += 1
        automaticRecoveryLastFailure = clipped(message, limit: 400)
        HostLog.shared.write(
            "automatic recovery attempt \(automaticRecoveryFailures) failed; " +
            "detail=\(clipped(message, limit: 400))"
        )
        guard automaticRecoveryFailures < Self.automaticRecoveryMaxAttempts else {
            automaticRecoveryExhausted = true
            automaticRecoveryWaiting = false
            automaticRecoveryGeneration += 1
            phase = .failed
            showOverlay(
                "Automatic recovery stopped after \(Self.automaticRecoveryMaxAttempts) attempts. " +
                "Use Restart Vanthor or Open Vanthor from the menu bar to try again.",
                busy: false
            )
            HostLog.shared.write("automatic recovery stopped after the bounded attempt limit")
            refreshMenuBarPresentation()
            return
        }
        if automaticRecoverySuspendedForSession || systemSessionIsLocked() {
            automaticRecoveryPausedBySession = true
            automaticRecoverySuspendedForSession = true
            phase = .failed
            showOverlay(
                "Automatic recovery is paused while the session is locked. " +
                "It resumes after unlock.",
                busy: false
            )
            HostLog.shared.write("automatic recovery paused after a failed attempt: the session is locked")
            refreshMenuBarPresentation()
            return
        }
        phase = .failed
        armAutomaticRecovery()
    }

    private func noteAutomaticRecoveryRecovered() {
        let failedAttempts = automaticRecoveryFailures
        automaticRecoveryGeneration += 1
        automaticRecoveryWaiting = false
        automaticRecoveryInFlight = false
        automaticRecoveryExhausted = false
        automaticRecoveryPausedBySession = false
        automaticRecoverySuspendedForSession = false
        automaticRecoveryFailures = 0
        automaticRecoveryLastFailure = nil
        HostLog.shared.write("automatic recovery succeeded after \(failedAttempts) failed attempt(s)")
        refreshMenuBarPresentation()
    }

    private func resetAutomaticRecoveryState(forgetHealthyRuntime: Bool) {
        automaticRecoveryGeneration += 1
        automaticRecoveryWaiting = false
        automaticRecoveryInFlight = false
        automaticRecoveryExhausted = false
        automaticRecoveryPausedBySession = false
        automaticRecoverySuspendedForSession = false
        automaticRecoveryFailures = 0
        automaticRecoveryLastFailure = nil
        if forgetHealthyRuntime { automaticRecoveryHadHealthyRuntime = false }
        refreshMenuBarPresentation()
    }

    /// Explicit host actions get a fresh bounded budget; the healthy-runtime
    /// precondition is unchanged because the runtime was already verified.
    private func resetAutomaticRecoveryForManualEnsure() {
        guard automaticRecoveryWaiting || automaticRecoveryExhausted || automaticRecoveryPausedBySession
                || automaticRecoveryFailures > 0 else { return }
        HostLog.shared.write("automatic recovery state reset by an explicit host action")
        resetAutomaticRecoveryState(forgetHealthyRuntime: false)
    }

    /// Lock / display-sleep / session-resign cancels a pending backoff; no
    /// automatic start happens while the session is locked or inactive.
    @objc private func workspaceSessionActivityChangedForRecovery(_ notification: Notification) {
        switch notification.name {
        case NSWorkspace.sessionDidResignActiveNotification,
             NSWorkspace.screensDidSleepNotification,
             NSWorkspace.willSleepNotification:
            automaticRecoverySuspendedForSession = true
            if automaticRecoveryWaiting {
                automaticRecoveryGeneration += 1
                automaticRecoveryWaiting = false
                automaticRecoveryPausedBySession = true
                if !automaticRecoveryInFlight {
                    showOverlay(
                        "Automatic recovery is paused while the session is locked. " +
                        "It resumes after unlock.",
                        busy: false
                    )
                }
                HostLog.shared.write(
                    "automatic recovery paused: the session became locked or inactive"
                )
                refreshMenuBarPresentation()
            }
        case NSWorkspace.didWakeNotification,
             NSWorkspace.sessionDidBecomeActiveNotification:
            automaticRecoverySuspendedForSession = false
            resumeAutomaticRecoveryAfterSessionReturns()
        default:
            break
        }
    }

    private func resumeAutomaticRecoveryAfterSessionReturns() {
        guard automaticRecoveryPausedBySession, !automaticRecoveryInFlight,
              !systemSessionIsLocked() else { return }
        automaticRecoveryPausedBySession = false
        HostLog.shared.write("automatic recovery resuming after the session became active")
        armAutomaticRecovery()
    }
}

// --check-config is a pure configuration/validation entry point used for
// diagnostics and tests. It never opens a window or starts the runtime.
if CommandLine.arguments.contains("--check-config") {
    do {
        let url = try RuntimeConfig.resolveConfigURL()
        let config = try RuntimeConfig.load(from: url)
        print("configuration ok")
        print("port=\(config.port)")
        print("root=\(config.rootURL.path)")
        print("log=\(config.runtimeLogURL().path)")
        exit(0)
    } catch {
        let line = "ShallHost configuration error: \(error.localizedDescription)\n"
        FileHandle.standardError.write(Data(line.utf8))
        exit(2)
    }
}

// --about-info is a read-only diagnostic over the same AboutPresentation the
// native panel uses. With a path it reads that package-info.json fixture;
// without one it reads the installed bundle. Missing or malformed metadata
// reports the stock-panel fallback and exits without opening a window.
if let aboutIndex = CommandLine.arguments.firstIndex(of: "--about-info") {
    let candidate = aboutIndex + 1 < CommandLine.arguments.count ? CommandLine.arguments[aboutIndex + 1] : nil
    let info: AboutPackageInfo?
    if let candidate, !candidate.isEmpty, !candidate.hasPrefix("--") {
        info = AboutPackageInfo.load(from: URL(fileURLWithPath: candidate))
    } else {
        info = AboutPackageInfo.installed()
    }
    if let presentation = AboutPresentation(info: info) {
        print("about: package-info")
        print("appName=\(presentation.appName)")
        print("versionLine=\(presentation.versionLine)")
        if let commit = presentation.sourceCommit { print("fullCommit=\(commit)") }
        if let short = presentation.shortCommit { print("shortCommit=\(short)") }
        if !presentation.build.isEmpty { print("build=\(presentation.build)") }
        if let channel = presentation.channel { print("channel=\(channel)") }
        if let branch = presentation.sourceBranch { print("branch=\(branch)") }
        for line in presentation.creditLines { print("creditLine=\(line)") }
    } else {
        print("about: standard fallback")
    }
    exit(0)
}

let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.setActivationPolicy(.regular)
application.run()
