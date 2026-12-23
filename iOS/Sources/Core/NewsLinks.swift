import Foundation

/// A shared story is addressed only by ID. Never embed the paired endpoint,
/// a session, a reader identifier or publisher-supplied text in a public link.
struct NewsLink: Hashable, Identifiable {
    static let host = "onair.example.invalid"
    let id: String
    let legacy: Bool

    private static func valid(_ id: String, legacy: Bool) -> Bool {
        guard id.utf8.count <= 64, id.utf8.allSatisfy({ byte in
            (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte) || byte == 45
        }) else { return false }
        if legacy {
            return ["feed-", "link-", "post-", "share-"].contains { id.hasPrefix($0) && id.count > $0.count }
        }
        if id.hasPrefix("feed-") {
            return id.utf8.count == 29 && id.dropFirst(5).allSatisfy { $0.isHexDigit && !$0.isUppercase }
        }
        guard let hyphen = id.firstIndex(of: "-"), ["link", "post", "share"].contains(String(id[..<hyphen])) else {
            return false
        }
        let suffix = String(id[id.index(after: hyphen)...])
        return UUID(uuidString: suffix)?.uuidString.lowercased() == suffix
    }

    init?(id: String, legacy: Bool = false) {
        guard Self.valid(id, legacy: legacy) else { return nil }
        self.id = id
        self.legacy = legacy
    }

    init?(_ url: URL) {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.user == nil, parts.password == nil, parts.port == nil,
              let scheme = parts.scheme?.lowercased(), let host = parts.host?.lowercased()
        else { return nil }
        let prefix: String
        switch (scheme, host) {
        case ("https", Self.host): prefix = "/s/"
        case ("onair", "story"), ("newsman", "story"), ("newsmaker", "story"): prefix = "/"
        default: return nil
        }
        // Messaging clients append tracking queries. Ignore them, never pass
        // them to the API, and reject extra or encoded path components.
        let path = parts.percentEncodedPath
        guard path.hasPrefix(prefix) else { return nil }
        self.init(id: String(path.dropFirst(prefix.count)), legacy: scheme == "newsman" || scheme == "newsmaker")
    }

    var publicURL: URL? { legacy ? nil : URL(string: "https://\(Self.host)/s/\(id)") }
    var browserURL: URL? { legacy ? nil : URL(string: "https://\(Self.host)/read/\(id)") }
    var localURL: URL? { legacy ? URL(string: "newsman://story/\(id)") : nil }
}

/// Only use services with a recipient picker for direct handoff. Other apps
/// can receive the URL through their iOS share extension or an explicit paste.
enum ShareDestination: String, CaseIterable, Identifiable {
    case wechat = "WeChat", weibo = "Weibo", whatsapp = "WhatsApp", x = "X"
    case rednote = "RedNote", telegram = "Telegram", line = "LINE"
    var id: String { rawValue }

    func composer(for link: URL) -> URL? {
        guard link.scheme == "https" else { return nil }
        let destination: String
        switch self {
        case .whatsapp: destination = "whatsapp://send?text="
        case .telegram: destination = "tg://msg_url?url="
        case .line: destination = "https://line.me/R/share?text="
        default: return nil
        }
        guard let encoded = link.absoluteString.addingPercentEncoding(withAllowedCharacters: .alphanumerics)
        else { return nil }
        return URL(string: destination + encoded)
    }

    var launchURL: URL? {
        switch self {
        case .wechat: URL(string: "weixin://")
        case .weibo: URL(string: "sinaweibo://")
        case .rednote: URL(string: "xhsdiscover://")
        case .x: URL(string: "twitter://")
        default: nil
        }
    }
}
