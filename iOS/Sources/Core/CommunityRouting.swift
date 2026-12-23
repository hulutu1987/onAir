import Foundation

/// Alternate transport addresses for one signed-in service. The account, session,
/// library and cache always keep the original logical service as their key.
@MainActor
final class CommunityRouting {
    enum Route: Hashable { case primary, global }
    enum Lane: Hashable { case community, media, events }
    enum Failure: LocalizedError {
        case denied
        var errorDescription: String? { "The service declined this request. Please try again later." }
    }
    let primary: URL
    let global: URL
    private let ticket: String
    private let clock: () -> TimeInterval
    private var cooldown = [Lane: [Route: TimeInterval]]()

    init?(base: URL, signedOrigin: String, ticket: String,
          clock: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) {
        #if os(iOS) && !targetEnvironment(macCatalyst) && !(DEBUG && NEWSMAN_DEVICE)
        // Store builds have one fixed public origin and never use preview routing.
        return nil
        #else
        let origin = signedOrigin.hasSuffix("/") ? String(signedOrigin.dropLast()) : signedOrigin
        let host = #"^https://onair-community\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev\z"#
        guard !ticket.isEmpty, origin.range(of: host, options: .regularExpression) != nil,
              base.absoluteString == origin || base.absoluteString == origin + "/",
              let source = URL(string: origin),
              let fallback = URL(string: origin.replacingOccurrences(
                of: "https://onair-community.", with: "https://onair-global."))
        else { return nil }
        primary = source
        global = fallback
        self.ticket = ticket
        self.clock = clock
        #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            if NodeInspection.secondary {
                // Exercise a real alternate connection without taking a server offline.
                outcome(.primary, .community, failed: true)
                outcome(.primary, .events, failed: true)
            }
        #endif
        #endif
    }

    func order(_ lane: Lane) -> [Route] {
        let first: Route = lane == .media ? .global : .primary
        let second: Route = first == .primary ? .global : .primary
        let now = clock()
        let until = cooldown[lane] ?? [:]
        if (until[first] ?? 0) > max(now, until[second] ?? 0) { return [second, first] }
        return [first, second]
    }

    func outcome(_ route: Route, _ lane: Lane, failed: Bool) {
        cooldown[lane, default: [:]][route] = failed ? clock() + 30 : nil
    }

    static func transient(_ error: Error) -> Bool {
        guard let code = (error as? URLError)?.code else { return false }
        return [.timedOut, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed,
                .networkConnectionLost, .notConnectedToInternet, .resourceUnavailable].contains(code)
    }

    private func address(_ route: Route) -> URL { route == .primary ? primary : global }

    func events(_ route: Route, token: String) throws -> URLRequest {
        guard var url = URLComponents(url: address(route).appendingPathComponent("events"),
                                      resolvingAgainstBaseURL: false) else { throw URLError(.badURL) }
        url.scheme = "wss"
        guard let target = url.url else { throw URLError(.badURL) }
        var request = URLRequest(url: target, timeoutInterval: 6)
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        #if !os(iOS) || targetEnvironment(macCatalyst) || (DEBUG && NEWSMAN_DEVICE)
        request.setValue(ticket, forHTTPHeaderField: "X-Newsman-Preview")
        #endif
        return request
    }

    /// Never copy an authenticated request into the regional public reader.
    func publicRequest(path: String) throws -> URLRequest {
        guard path == "edition.json" || path == "edition/updatedAt.json" ||
                path.range(of: #"^photos/safe-[a-f0-9]{64}\.json\z"#, options: .regularExpression) != nil
        else { throw URLError(.badURL) }
        var req = URLRequest(url: global.appendingPathComponent(path),
                             cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 4)
        #if !os(iOS) || targetEnvironment(macCatalyst) || (DEBUG && NEWSMAN_DEVICE)
        req.setValue(ticket, forHTTPHeaderField: "X-Newsman-Preview")
        #endif
        req.httpShouldHandleCookies = false
        return req
    }

    /// Only idempotent reads cross origins. A failed write affects the next
    /// route choice but may already have committed and must never be replayed.
    func run(_ request: URLRequest, send: (URLRequest) async throws -> (Data, URLResponse))
        async throws -> (Data, HTTPURLResponse)
    {
        guard let url = request.url, url.scheme == "https", url.host == primary.host, url.port == nil,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path != "/edition.json", !url.path.hasPrefix("/edition/"), !url.path.hasPrefix("/photos/"),
              var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { throw URLError(.badURL) }
        let read = request.httpMethod == "GET" && request.httpBody == nil && request.httpBodyStream == nil
        let cover = read && url.path.range(of: #"^/media/safe-[a-f0-9]{64}\z"#, options: .regularExpression) != nil
        let lane: Lane = cover ? .media : .community
        let routes = order(lane)
        for (index, route) in routes.enumerated() {
            try Task.checkCancellation()
            let retry = read && index == 0
            var req = request
            components.host = address(route).host
            guard let target = components.url else { throw URLError(.badURL) }
            req.url = target
            req.httpShouldHandleCookies = false
            #if !os(iOS) || targetEnvironment(macCatalyst) || (DEBUG && NEWSMAN_DEVICE)
            req.setValue(ticket, forHTTPHeaderField: "X-Newsman-Preview")
            #endif
            if retry { req.timeoutInterval = min(4, request.timeoutInterval) }
            if cover { req.setValue(nil, forHTTPHeaderField: "Authorization") }
            do {
                let (data, response) = try await send(req)
                try Task.checkCancellation()
                guard let http = response as? HTTPURLResponse, http.url == target else { throw URLError(.badServerResponse) }
                let brokenCover = cover && http.statusCode == 200 && !PublisherPhoto.matches(data, path: url.path)
                let failed = (500...599).contains(http.statusCode) || brokenCover
                outcome(route, lane, failed: failed)
                #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                    if read && url.path == "/feed" {
                        NodeInspection.record(route, event: "feed", status: http.statusCode, bytes: data.count,
                                              conditional: req.value(forHTTPHeaderField: "If-None-Match") != nil)
                    } else if cover && !brokenCover && http.statusCode == 200 {
                        NodeInspection.record(route, event: "cover", status: 200, bytes: data.count)
                    }
                #endif
                if brokenCover { URLCache.shared.removeCachedResponse(for: req) }
                if retry && failed { continue }
                if brokenCover { throw URLError(.cannotDecodeContentData) }
                return (data, http)
            } catch {
                try Task.checkCancellation()
                guard Self.transient(error) else { throw error }
                outcome(route, lane, failed: true)
                if !retry { throw error }
            }
        }
        throw URLError(.cannotConnectToHost)
    }
}

#if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
    /// Device-only opt-in. No account, article, validator, address or credential is logged.
    @MainActor enum NodeInspection {
        static let enabled = ProcessInfo.processInfo.arguments.contains("-onair-nodes-audit")
        static let secondary = enabled && ProcessInfo.processInfo.arguments.contains("-onair-secondary-audit")
        private static var events = [[String: String]]()

        static func record(_ route: CommunityRouting.Route, event: String, status: Int, bytes: Int, conditional: Bool = false) {
            guard enabled, events.count < 64 else { return }
            events.append(["time": NewsDate.full.string(from: Date()), "route": route == .global ? "global" : "primary",
                           "primaryCooldown": String(secondary), "event": event, "status": String(status),
                           "bytes": String(bytes), "conditional": String(conditional)])
            let file = URL.cachesDirectory.appendingPathComponent("onAir-Nodes.json")
            try? JSONEncoder().encode(events).write(to: file, options: [.atomic, .completeFileProtection])
        }
    }
#endif

/// This validator is never restored from disk. It represents the exact live
/// response installed in the reader for the current authentication generation.
struct CommunityValidator {
    let tag: String
    let account: String
    let libraryRevision: Int?
    let session: UUID

    init?(tag: String?, account: String, libraryRevision: Int?, session: UUID) {
        guard !account.isEmpty, let tag,
              tag.range(of: #"^W/"feed-[a-f0-9]{64}"\z"#, options: .regularExpression) != nil else { return nil }
        self.tag = tag
        self.account = account
        self.libraryRevision = libraryRevision
        self.session = session
    }

    func matches(_ response: HTTPURLResponse) -> Bool {
        let echoed = response.value(forHTTPHeaderField: "ETag")
        return response.statusCode == 304 && (echoed == nil || echoed == tag)
    }
}
