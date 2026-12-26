import CryptoKit
import Foundation
import Security

/// Session credentials are scoped to each service and are never used for image or publisher requests.
@MainActor
final class NewsAPI: NSObject, URLSessionTaskDelegate {
    struct Receipt: Decodable { let ok: Bool }
    struct BlockList: Decodable { let users: [Publisher] }
    struct Session: Decodable { let token: String }
    struct PairCode: Decodable { let code, expiresAt: String }
    struct Recovery: Decodable { let key: String }
    struct Revision: Decodable {
        let revision: Int
        let libraryRevision: Int?
    }
    struct Event: Decodable {
        let type: String
        let revision: Int
        let kind, storyID: String?
        var libraryRevision: Int? = nil
    }
    private struct LinkedSession: Codable { let token, userID: String }
    struct Failure: Decodable { let error: String }
    #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
        static let local = PhonePreview.paired.endpoint
    #elseif (os(iOS) && !targetEnvironment(macCatalyst)) || ONAIR_STORE_AUDIT
        static let local = DistributionPolicy.origin
    #else
        static let local: String = {
            struct ServiceLocation: Decodable { let endpoint: String }
            if let url = Bundle.main.url(forResource: "newsman-service", withExtension: "json"),
                let data = try? Data(contentsOf: url),
                let info = try? JSONDecoder().decode(ServiceLocation.self, from: data),
                let endpoint = validated(info.endpoint), endpoint.scheme == "https"
            {
                return endpoint.absoluteString
            }
            return "http://127.0.0.1:8790"
        }()
    #endif
    let base: URL
    let consent = PublicationConsent()
    var readOnly = false
    private(set) var linkedID: String?
    var community: Bool {
        #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            let config = PhonePreview.paired
            return config.cloud && config.matches(base)
        #else
            return DistributionPolicy.isPublic && base == DistributionPolicy.server
        #endif
    }
    // Only a signed private build can designate the previous, paired service.
    static var previousOrigin: String? {
        #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            let config = PhonePreview.paired
            guard config.cloud, let value = config.legacyEndpoint, let url = validated(value),
                  url.scheme == "https", let host = url.host,
                  host.range(of: #"^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)[\d.]+$"#,
                             options: .regularExpression) != nil else { return nil }
            return value
        #else
            return nil
        #endif
    }
    var automaticCloud: Bool {
        CloudNews.shared != nil && base.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            == Self.local.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }
    static func routes(for base: URL) -> CommunityRouting? {
        #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            let preview = PhonePreview.paired
            guard preview.cloud else { return nil }
            return CommunityRouting(base: base, signedOrigin: preview.endpoint, ticket: preview.ticket)
        #else
            return nil
        #endif
    }
    private lazy var gateway = Self.routes(for: base)
    private var sessionID = UUID()
    private var token: String? {
        didSet {
            if oldValue != token {
                consent.bind(to: token)
                sessionID = UUID()
                for task in uploading.values { task.cancel() }
                uploading.removeAll()
                stagedVideos.removeAll()
            }
        }
    }
    private var uploading = [UUID: Task<String, Error>]()
    private lazy var privateSession: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        return URLSession(configuration: config)
    }()
    private(set) var stagedVideos = [UUID: String]()

    // Draft autosave and publication can request the same clip at once.
    // Share one upload within this session and keep the bytes out of the journal.
    func videoID(for clip: DraftVideo) async throws -> String {
        guard community, !readOnly, hasSession else { throw Notice("Reconnect to upload this video.") }
        if let remote = clip.videoID, StoryVideo.validID(remote) { return remote }
        if let saved = stagedVideos[clip.id] { return saved }
        if let active = uploading[clip.id] { return try await active.value }
        guard let data = clip.data, (1...DraftVideo.limit).contains(data.count) else {
            throw Notice("Select a video up to 12 MB.")
        }
        struct Uploaded: Decodable { let id, url: String }
        let generation = sessionID
        let task = Task<String, Error> {
            let response: Uploaded = try await call("videos", "POST", ["data": data.base64EncodedString()])
            guard generation == sessionID, StoryVideo.validID(response.id),
                  response.url == "/videos/" + response.id else { throw URLError(.badServerResponse) }
            stagedVideos[clip.id] = response.id
            return response.id
        }
        uploading[clip.id] = task
        defer { uploading.removeValue(forKey: clip.id) }
        return try await task.value
    }

    func privateVideo(_ id: String) async throws -> Data {
        guard community, !readOnly, StoryVideo.validID(id), let token else {
            throw Notice("Reconnect to play this video.")
        }
        let generation = sessionID
        let (data, response) = try await request("videos/" + id, "GET", nil, token)
        guard generation == sessionID, !readOnly, response.statusCode == 200,
              response.mimeType == "video/mp4", (1...DraftVideo.limit).contains(data.count) else {
            throw URLError(.badServerResponse)
        }
        return data
    }
    /// Public media are fetched without credentials. Only approved content
    /// paths on the configured service may supply page images or avatars.
    func publicMedia(_ url: URL, reload: Bool) async throws -> Data {
        let address = url.absoluteURL
        guard DistributionPolicy.isPublic, address.absoluteString == DistributionPolicy.origin + address.path,
              address.path.hasPrefix("/media/"),
              address.path.wholeMatch(of: #//media/safe-[a-f0-9]{64}/#) != nil ||
                StoryVideo.validID(String(address.path.dropFirst(7))) else { throw URLError(.badURL) }
        var request = URLRequest(url: address, cachePolicy: reload ? .reloadIgnoringLocalCacheData : .useProtocolCachePolicy,
                                 timeoutInterval: 12)
        request.httpShouldHandleCookies = false
        let (data, response) = try await URLSession.shared.data(for: request, delegate: self)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == address,
              (1...12_582_912).contains(data.count),
              !address.path.hasPrefix("/media/safe-") || PublisherPhoto.matches(data, path: address.path)
        else { throw URLError(.cannotDecodeContentData) }
        return data
    }
    var hasSession: Bool { token != nil }
    private var starting: Task<String, Error>?
    private var key: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.example.onair",
            kSecAttrAccount as String: base.absoluteString,
        ]
    }
    private var linkedKey: [String: Any] {
        var query = key
        query[kSecAttrAccount as String] = "linked@" + base.absoluteString
        return query
    }
    private func read(_ key: [String: Any]) throws -> Data? {
        var search = key
        search[kSecReturnData as String] = true
        var found: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &found)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = found as? Data else {
            throw Notice("Unlock this device to access your session.")
        }
        return data
    }
    private func add(_ data: Data, to key: [String: Any]) throws {
        var entry = key
        entry[kSecValueData as String] = data
        entry[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(entry as CFDictionary, nil) == errSecSuccess else {
            throw Notice("Unlock this device to save your session and try again.")
        }
    }

    private func restoreSession() throws {
        if community, let data = try read(linkedKey) {
            let linked = try JSONDecoder().decode(LinkedSession.self, from: data)
            token = linked.token
            linkedID = linked.userID
            return
        }
        if let data = try read(key) {
            token = String(data: data, encoding: .utf8)
            return
        }
        guard community, let old = Self.previousOrigin,
              !UserDefaults.standard.bool(forKey: "retired@" + base.absoluteString) else { return }
        // Copy, never move. A failed rollout can still use the earlier signed build.
        var legacyKey = key
        legacyKey[kSecAttrAccount as String] = old
        if let data = try read(legacyKey), let value = String(data: data, encoding: .utf8) {
            try add(data, to: key)
            token = value
        }
    }

    func linkDevice(code: String, recovery: Bool = false) async throws {
        guard community, linkedID == nil, !readOnly, token != nil else { throw Notice("Reconnect to link a device.") }
        let linked: LinkedSession = try await call(recovery ? "recovery/redeem" : "pair/redeem", "POST", [recovery ? "key" : "code": code])
        guard linked.token.range(of: #"^[A-Za-z0-9_-]{43}$"#, options: .regularExpression) != nil,
              UUID(uuidString: linked.userID) != nil else { throw Notice("Could not confirm this device.") }
        try add(JSONEncoder().encode(linked), to: linkedKey)
    }

    func returnToDevice() throws {
        guard community, linkedID != nil, try read(key) != nil,
              SecItemDelete(linkedKey as CFDictionary) == errSecSuccess else {
            throw Notice("Unlock this device and try again.")
        }
    }

    nonisolated static func link(_ input: String) -> URL? {
        guard let url = URL(string: input), let scheme = url.scheme?.lowercased(),
            ["https", "http"].contains(scheme), url.host != nil, url.user == nil, url.password == nil
        else { return nil }
        return url
    }

    static func validated(_ raw: String) -> URL? {
        if DistributionPolicy.isPublic { return raw == DistributionPolicy.origin ? DistributionPolicy.server : nil }
        guard let url = link(raw.trimmingCharacters(in: .whitespacesAndNewlines)),
            !CloudNews.isDatabaseHost(url.host),
            url.path.isEmpty || url.path == "/", url.query == nil, url.fragment == nil,
            url.scheme == "https" || ["127.0.0.1", "localhost", "[::1]"].contains(url.host)
        else { return nil }
        return url
    }

    #if targetEnvironment(macCatalyst) && LOCAL_PREVIEW
        // Ad hoc Mac builds lack a provisioned keychain access group.
        // Restrict the preview credential to this user's sandbox, without backups.
        private var previewFile: URL {
            let id = SHA256.hash(data: Data(base.absoluteString.utf8)).map { String(format: "%02x", $0) }.joined()
            return URL.applicationSupportDirectory.appendingPathComponent("com.example.onair/Sessions/" + id)
        }
        private func savePreviewSession(_ value: String) throws {
            let fm = FileManager.default
            var directory = previewFile.deletingLastPathComponent()
            try fm.createDirectory(
                at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            var flags = URLResourceValues()
            flags.isExcludedFromBackup = true
            try directory.setResourceValues(flags)
            try Data(value.utf8).write(to: previewFile, options: .atomic)
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: previewFile.path)
        }
    #endif

    init(base: URL) {
        self.base = DistributionPolicy.isPublic ? DistributionPolicy.server : base
        super.init()
        #if ONAIR_STORE_AUDIT
            // The standalone media audit must not consult a developer's keychain.
            return
        #elseif targetEnvironment(macCatalyst) && LOCAL_PREVIEW
            token = try? String(contentsOf: previewFile, encoding: .utf8)
        #else
            try? restoreSession()
        #endif
    }

    func signOut() {
        consent.set(false)
        token = nil
        #if targetEnvironment(macCatalyst) && LOCAL_PREVIEW
            try? FileManager.default.removeItem(at: previewFile)
        #else
            if community && linkedID == nil {
                UserDefaults.standard.set(true, forKey: "retired@" + base.absoluteString)
            }
            SecItemDelete((linkedID == nil ? key : linkedKey) as CFDictionary)
            linkedID = nil
        #endif
    }

    // The socket carries version hints only. Fetch content with normal reader authorization.
    func listen(_ receive: @escaping @MainActor (Event) -> Void) async throws {
        #if os(iOS) && !targetEnvironment(macCatalyst)
            guard community, !readOnly, let token else { throw URLError(.badURL) }
            let request: URLRequest
            let route = gateway?.order(.events).first
            if let gateway, let route {
                request = try gateway.events(route, token: token)
            } else {
                guard var address = URLComponents(url: base.appendingPathComponent("events"), resolvingAgainstBaseURL: false)
                else { throw URLError(.badURL) }
                address.scheme = "wss"
                guard let url = address.url else { throw URLError(.badURL) }
                var original = URLRequest(url: url, timeoutInterval: 15)
                original.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
                #if DEBUG && NEWSMAN_DEVICE && !targetEnvironment(simulator)
                    original.setValue(PhonePreview.paired.ticket, forHTTPHeaderField: "X-Newsman-Preview")
                #endif
                request = original
            }
            let config = URLSessionConfiguration.ephemeral
            config.httpShouldSetCookies = false
            config.httpCookieStorage = nil
            config.urlCredentialStorage = nil
            config.urlCache = nil
            let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
            let socket = session.webSocketTask(with: request)
            socket.maximumMessageSize = 8192
            socket.resume()
            let heartbeat = Task {
                while !Task.isCancelled {
                    do {
                        try await Task.sleep(for: .seconds(45))
                        let timeout = Task {
                            try await Task.sleep(for: .seconds(12))
                            socket.cancel(with: .goingAway, reason: nil)
                        }
                        socket.sendPing { error in
                            timeout.cancel()
                            if error != nil { socket.cancel(with: .goingAway, reason: nil) }
                        }
                    } catch {
                        socket.cancel(with: .goingAway, reason: nil)
                        break
                    }
                }
            }
            defer {
                heartbeat.cancel()
                session.invalidateAndCancel()
            }
            try await withTaskCancellationHandler {
                while !Task.isCancelled {
                    let payload: Data
                    let message: URLSessionWebSocketTask.Message
                    do {
                        message = try await socket.receive()
                    } catch {
                        let status = (socket.response as? HTTPURLResponse)?.statusCode
                        let connectionLost = status == 101 && socket.closeCode != URLSessionWebSocketTask.CloseCode(rawValue: 4001)
                        if let route, !Task.isCancelled, !readOnly, self.token == token,
                            (status.map { $0 >= 500 } ?? CommunityRouting.transient(error)) || connectionLost {
                            // The existing reconnect loop will open only one socket on the healthy route.
                            gateway?.outcome(route, .events, failed: true)
                        }
                        throw error
                    }
                    if let route { gateway?.outcome(route, .events, failed: false) }
                    switch message {
                    case .string(let text): payload = Data(text.utf8)
                    case .data(let data): payload = data
                    @unknown default: continue
                    }
                    guard !Task.isCancelled, !readOnly, token == self.token else { break }
                    let event = try JSONDecoder().decode(Event.self, from: payload)
                    #if DEBUG && NEWSMAN_DEVICE && !targetEnvironment(simulator)
                    if event.type == "hello", let route {
                        NodeInspection.record(route, event: "hello",
                            status: (socket.response as? HTTPURLResponse)?.statusCode ?? 0, bytes: payload.count)
                    }
                    #endif
                    if event.type == "hello" || event.type == "change" { receive(event) }
                }
            } onCancel: {
                socket.cancel(with: .goingAway, reason: nil)
            }
        #endif
    }

    func credentials() async throws -> String {
        if let token { return token }
        if let starting { return try await starting.value }
        #if !(targetEnvironment(macCatalyst) && LOCAL_PREVIEW)
            try restoreSession()
            if let token { return token }
        #endif
        let task = Task<String, Error> {
            let session: Session = try await send("session", "POST", [:], nil)
            #if targetEnvironment(macCatalyst) && LOCAL_PREVIEW
                try savePreviewSession(session.token)
            #else
                try add(Data(session.token.utf8), to: key)
            #endif
            token = session.token
            return session.token
        }
        starting = task
        defer { starting = nil }
        return try await task.value
    }

    nonisolated func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    func call<T: Decodable>(_ path: String, _ method: String = "GET", _ json: [String: Any]? = nil) async throws -> T
    {
        let feed = method == "GET" && path == "feed"
        guard !readOnly || feed else { throw Notice("Connect to your news service to use community features.") }
        let auth = try await credentials()
        do {
            let result: T = try await send(path, method, json, auth)
            guard !readOnly || feed else { throw CancellationError() }
            return result
        } catch APIError.expired
            where method == "GET" && path == "feed" && !community
        {
            // A transient 401 during cutover must not discard a migrated account.
            return try await send(path, method, json, credentials())
        }
    }

    enum FeedResponse {
        case current(CommunityValidator)
        case edition(Feed, CommunityValidator?)
    }

    func fetchFeed(previous: CommunityValidator?) async throws -> FeedResponse {
        let auth = try await credentials()
        let generation = sessionID
        let validator = previous.flatMap { !readOnly && $0.session == generation ? $0 : nil }
        let (data, response) = try await request("feed", "GET", nil, auth, validator: validator)
        guard token == auth, sessionID == generation else { throw CancellationError() }
        if let validator, validator.matches(response) { return .current(validator) }
        let feed = try JSONDecoder().decode(Feed.self, from: data)
        let next = CommunityValidator(tag: response.value(forHTTPHeaderField: "ETag"), account: feed.me.id,
                                      libraryRevision: feed.libraryRevision, session: generation)
        return .edition(feed, next)
    }

    private func send<T: Decodable>(_ path: String, _ method: String, _ json: [String: Any]?, _ auth: String?)
        async throws -> T
    {
        let (data, _) = try await request(path, method, json, auth)
        do { return try JSONDecoder().decode(T.self, from: data) } catch {
            #if DEBUG
                print("News decoding issue", String(describing: T.self))
            #endif
            throw Notice("Could not read this edition. Please refresh.")
        }
    }

    private func request(_ path: String, _ method: String, _ json: [String: Any]?, _ auth: String?,
                         validator: CommunityValidator? = nil) async throws -> (Data, HTTPURLResponse) {
        guard !CloudNews.isDatabaseHost(base.host), !readOnly || path == "session" || path == "feed" else {
            throw Notice("Connect to your news service to use community features.")
        }
        let quickCheck = (path == "feed" || path == "session") && automaticCloud
        let timeout: TimeInterval = path.hasPrefix("push/") ? 12 : (quickCheck ? 5 : (path == "session" ? 8 : (method == "GET" ? 30 : 60)))
        var req = URLRequest(
            url: base.appendingPathComponent(path), cachePolicy: .reloadIgnoringLocalCacheData,
            timeoutInterval: timeout)
        req.httpMethod = method
        try consent.authorize(&req, path: path)
        if DistributionPolicy.isPublic { req.httpShouldHandleCookies = false }
        let privateContent = path == "videos" || path.hasPrefix("videos/") || path == "editor/gemma"
        if privateContent {
            #if ONAIR_FIELD_TEST && DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                guard community, PlaybackCheck.allows(base) else { throw URLError(.badURL) }
            #else
                guard community, gateway != nil || (DistributionPolicy.isPublic && base == DistributionPolicy.server)
                else { throw URLError(.badURL) }
            #endif
            req.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            req.httpShouldHandleCookies = false
        }
        #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            if PhonePreview.paired.matches(req.url) {
                req.setValue(PhonePreview.paired.ticket, forHTTPHeaderField: "X-Newsman-Preview")
            }
        #endif
        if let auth { req.setValue("Bearer \(auth)", forHTTPHeaderField: "Authorization") }
        if let json {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: json)
        }
        let data: Data
        let response: HTTPURLResponse
        if let gateway {
            if let validator { req.setValue(validator.tag, forHTTPHeaderField: "If-None-Match") }
            (data, response) = try await gateway.run(req) { request in
                guard auth == nil || auth == self.token else { throw CancellationError() }
                return try await (privateContent ? self.privateSession : URLSession.shared).data(for: request, delegate: self)
            }
        } else {
            let (bytes, raw) = try await (privateContent ? privateSession : URLSession.shared).data(for: req, delegate: self)
            guard let http = raw as? HTTPURLResponse else { throw URLError(.badServerResponse) }
            (data, response) = (bytes, http)
        }
        let code = response.statusCode
        if code == 304, validator?.matches(response) == true { return (data, response) }
        if code == 401 && auth != nil && token == auth {
            if !community { signOut() }
            throw APIError.expired
        }
        if gateway != nil && ["feed", "session"].contains(path), (300..<500).contains(code) {
            throw CommunityRouting.Failure.denied
        }
        if code == 429 && path == "editor/gemma" { throw APIError.editorLimit }
        if code == 409 && path == "library" { throw APIError.missingPhoto }
        if code == 404 && method == "GET" && path.hasPrefix("stories/") { throw APIError.unavailable }
        guard (200...299).contains(code) else {
            throw Notice(
                (try? JSONDecoder().decode(Failure.self, from: data))?.error ?? "Service unavailable (\(code)).")
        }
        return (data, response)
    }
    enum APIError: LocalizedError {
        case unavailable, expired, missingPhoto, editorLimit
        var errorDescription: String? {
            switch self {
            case .editorLimit: "Cloud editing has reached its limit. Try again later or use Format and AI proofread."
            case .missingPhoto: "A draft photo needs to be uploaded again."
            case .expired: "Your session has expired. Refresh to reconnect."
            case .unavailable: "This story is unavailable."
            }
        }
    }
}

#if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
    // The older LAN origin pins its own certificate. Cloud traffic always uses system trust.
    struct PhonePreview: Decodable, Sendable {
        let endpoint: String
        let certificate: Data
        let ticket: String
        let legacyEndpoint: String?
        var cloud: Bool {
            certificate.isEmpty && URL(string: endpoint)?.host?.hasSuffix(".workers.dev") == true
        }
        static let paired: Self = {
            let url = Bundle.main.url(forResource: "newsman-device", withExtension: "json")!
            return try! JSONDecoder().decode(Self.self, from: Data(contentsOf: url))
        }()
        func matches(_ url: URL?) -> Bool {
            guard let url, let base = URL(string: endpoint) else { return false }
            return url.scheme == "https" && url.host == base.host && url.port == base.port
        }
    }

    extension NewsAPI {
        nonisolated func urlSession(
            _ session: URLSession, task: URLSessionTask,
            didReceive challenge: URLAuthenticationChallenge,
            completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
        ) {
            let peer = challenge.protectionSpace
            let preview = PhonePreview.paired
            guard !preview.certificate.isEmpty, preview.matches(task.originalRequest?.url),
                peer.authenticationMethod == NSURLAuthenticationMethodServerTrust else {
                completionHandler(.performDefaultHandling, nil)
                return
            }
            guard let target = URL(string: preview.endpoint), peer.host == target.host, peer.port == target.port,
                let trust = peer.serverTrust, let cert = SecCertificateCreateWithData(nil, preview.certificate as CFData),
                let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first,
                SecCertificateCopyData(leaf) as Data == preview.certificate,
                SecTrustSetAnchorCertificates(trust, [cert] as CFArray) == errSecSuccess,
                SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
                SecTrustEvaluateWithError(trust, nil) else {
                completionHandler(.cancelAuthenticationChallenge, nil)
                return
            }
            completionHandler(.useCredential, URLCredential(trust: trust))
        }

        func pairedMedia(_ url: URL, revalidate: Bool = false) async throws -> Data {
            guard PhonePreview.paired.matches(url), url.path.hasPrefix("/media/") else {
                throw URLError(.badURL)
            }
            var req = URLRequest(url: url, cachePolicy: revalidate ? .reloadIgnoringLocalCacheData : .useProtocolCachePolicy,
                                 timeoutInterval: 12)
            req.setValue(PhonePreview.paired.ticket, forHTTPHeaderField: "X-Newsman-Preview")
            if let gateway {
                let (data, response) = try await gateway.run(req) { request in
                    try await URLSession.shared.data(for: request, delegate: self)
                }
                guard response.statusCode == 200 else {
                    if [401, 403, 429].contains(response.statusCode) { throw CommunityRouting.Failure.denied }
                    throw URLError(.badServerResponse)
                }
                return data
            }
            let (data, response) = try await URLSession.shared.data(for: req, delegate: self)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
            if url.path.hasPrefix("/media/safe-"), !PublisherPhoto.matches(data, path: url.path) {
                URLCache.shared.removeCachedResponse(for: req)
                throw URLError(.cannotDecodeContentData)
            }
            return data
        }
    }
#endif

/// The optional public edition has no account, session, pairing or upload API.
@MainActor
final class CloudNews: NSObject, URLSessionTaskDelegate {
    private struct Location: Decodable { let endpoint: String }
    struct Edition: Decodable {
        let updatedAt, payload: String
        let digest: String?
    }
    private lazy var mirror = NewsAPI.validated(NewsAPI.local).flatMap { NewsAPI.routes(for: $0) }
    private let endpoint: URL
    private let session: URLSession
    private let covers = NSCache<NSString, NSData>()

    static let shared: CloudNews? = {
        guard !DistributionPolicy.isPublic else { return nil }
        guard let file = Bundle.main.url(forResource: "newsman-cloud", withExtension: "json"),
            let data = try? Data(contentsOf: file),
            let location = try? JSONDecoder().decode(Location.self, from: data),
            let endpoint = validated(location.endpoint)
        else { return nil }
        return CloudNews(endpoint: endpoint)
    }()

    nonisolated static func isDatabaseHost(_ host: String?) -> Bool {
        guard let host = host?.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".")) else { return false }
        return host.hasSuffix(".firebaseio.com") || host.hasSuffix(".firebasedatabase.app")
    }

    nonisolated static func validated(_ value: String) -> URL? {
        guard let url = NewsAPI.link(value), url.scheme == "https", isDatabaseHost(url.host),
            url.port == nil, url.query == nil, url.fragment == nil,
            url.path(percentEncoded: true).range(of: #"^/v1/[A-Za-z0-9_-]+/?$"#, options: .regularExpression) != nil
        else { return nil }
        return url
    }

    private init(endpoint: URL) {
        self.endpoint = endpoint
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 12
        config.timeoutIntervalForResource = 25
        session = URLSession(configuration: config)
        covers.totalCostLimit = 6 * 1024 * 1024
        covers.countLimit = 50
        super.init()
    }

    nonisolated func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    private func get<T: Decodable>(_ path: String, via mirror: CommunityRouting?) async throws -> T {
        try Task.checkCancellation()
        let request = try mirror?.publicRequest(path: path) ?? URLRequest(url: endpoint.appendingPathComponent(path))
        let (data, response) = try await session.data(for: request, delegate: self)
        guard let http = response as? HTTPURLResponse, http.url == request.url else { throw URLError(.badServerResponse) }
        if [401, 403, 429].contains(http.statusCode) { throw CommunityRouting.Failure.denied }
        guard http.statusCode == 200, data.count <= 8 * 1024 * 1024 else { throw URLError(.badServerResponse) }
        return try JSONDecoder().decode(T.self, from: data)
    }

    private typealias Publication = (feed: Feed, version: String)

    private func read(previous: String?, minimum: Date?, via mirror: CommunityRouting?) async throws -> Publication? {
        if let previous {
            let current: String = try await get("edition/updatedAt.json", via: mirror)
            if previous == current { return nil }
        }
        let edition: Edition = try await get("edition.json", via: mirror)
        return (try Self.validate(edition, minimum: minimum, requireDigest: mirror != nil), edition.updatedAt)
    }

    static func validate(_ edition: Edition, minimum: Date?, requireDigest: Bool) throws -> Feed {
        let bytes = Data(edition.payload.utf8)
        if requireDigest || edition.digest != nil {
            let computed = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
            guard edition.digest == computed else { throw URLError(.cannotDecodeContentData) }
        }
        let feed = try JSONDecoder().decode(Feed.self, from: bytes)
        guard feed.editionOrigin == "live", feed.updatedAt == edition.updatedAt,
              let date = NewsDate.date(feed.updatedAt), date >= (minimum ?? .distantPast),
              date <= Date().addingTimeInterval(30), feed.me.id.isEmpty, feed.me.status == "guest",
              feed.dismissedIDs?.isEmpty != false,
              !feed.stories.isEmpty, feed.stories.allSatisfy({
                  $0.owner == nil && $0.submittedBy == nil && $0.review?.safety == "passed"
              }) else { throw URLError(.cannotParseResponse) }
        return feed
    }

    func refresh(previous: String?, minimum: Date?) async throws -> (feed: Feed, version: String)? {
        var older: Publication?
        if let mirror {
            do {
                let candidate = try await read(previous: previous, minimum: minimum, via: mirror)
                let stamp = (candidate?.version ?? previous).flatMap(NewsDate.date)
                if let stamp, Date().timeIntervalSince(stamp) < 300 { return candidate }
                older = candidate
            } catch CommunityRouting.Failure.denied {
                throw CommunityRouting.Failure.denied
            } catch { try Task.checkCancellation() }
        }
        do {
            let floor = older.flatMap { NewsDate.date($0.version) } ?? minimum
            return try await read(previous: older == nil ? previous : nil, minimum: floor, via: nil)
        } catch CommunityRouting.Failure.denied {
            throw CommunityRouting.Failure.denied
        } catch {
            try Task.checkCancellation()
            if let older { return older }
            throw Notice("The cloud edition is unavailable. Try refreshing in a moment.")
        }
    }

    func clearPhotos() { covers.removeAllObjects() }

    func photo(path: String, cache: Bool) async throws -> Data {
        guard path.range(of: #"^/media/safe-[a-f0-9]{64}\z"#, options: .regularExpression) != nil else {
            throw URLError(.badURL)
        }
        let id = String(path.dropFirst("/media/".count))
        if cache, let data = covers.object(forKey: id as NSString) { return data as Data }
        func load(_ node: CommunityRouting?) async throws -> Data {
            let data: Data = try await get("photos/" + id + ".json", via: node)
            try Task.checkCancellation()
            guard PublisherPhoto.matches(data, path: path) else { throw URLError(.cannotDecodeContentData) }
            if cache { covers.setObject(data as NSData, forKey: id as NSString, cost: data.count) }
            return data
        }
        if let mirror {
            do { return try await load(mirror) }
            catch CommunityRouting.Failure.denied { throw CommunityRouting.Failure.denied }
            catch { try Task.checkCancellation() }
        }
        return try await load(nil)
    }
}
