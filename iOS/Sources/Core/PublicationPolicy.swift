import Foundation
import Observation

enum DistributionPolicy {
    #if (os(iOS) && !targetEnvironment(macCatalyst) && !(DEBUG && NEWSMAN_DEVICE)) || ONAIR_STORE_AUDIT
    static let isPublic = true
    #else
    static let isPublic = false
    #endif

    static let origin = "https://onair-api.example.invalid"
    static let server = URL(string: origin)!
    static let website = URL(string: "https://onair.example.invalid")!
    static let revision = "2026-12-23"

    static func brief(_ summary: String, source: String) -> String {
        guard isPublic else { return summary }
        if summary == "Published by " + source + "." { return "" }
        // Earlier store editions used topic and byline as the entire summary.
        let parts = summary.components(separatedBy: " · ")
        guard (2...3).contains(parts.count), parts[1] == source else { return summary }
        if parts.count == 2 { return "" }
        return parts[2].hasPrefix("Related reporting by ") ? parts[2] : summary
    }

    static func requiresConsent(_ path: String, method: String) -> Bool {
        guard method == "POST" || method == "PUT" else { return false }
        if ["profile", "stories", "links", "videos"].contains(path) { return true }
        return path.hasPrefix("stories/") && (path.hasSuffix("/comments") || path.hasSuffix("/repost"))
    }

    static func canExport(_ story: Story) -> Bool {
        // Readers may save a credited copy of a published, reviewed story.
        // Account ownership is still required to edit or delete it.
        !isPublic || story.reviewed(now: Date()) != nil
    }
}

/// Local permission is specific to this installation, signed-in session and
/// policy version. It is never transferred in a library or a pairing code.
@MainActor @Observable final class PublicationConsent {
    private var preference: String?
    private(set) var granted = !DistributionPolicy.isPublic
    var available: Bool { preference != nil }

    func bind(to token: String?) {
        guard DistributionPolicy.isPublic else { return }
        preference = token.map { "onair.contributions." + LibraryDraft.digest(Data($0.utf8)) }
        granted = preference.flatMap { UserDefaults.standard.string(forKey: $0) } == DistributionPolicy.revision
    }

    func set(_ accepted: Bool) {
        guard let preference else { return }
        if accepted { UserDefaults.standard.set(DistributionPolicy.revision, forKey: preference) }
        else { UserDefaults.standard.removeObject(forKey: preference) }
        granted = accepted
    }

    func authorize(_ request: inout URLRequest, path: String) throws {
        guard DistributionPolicy.isPublic else { return }
        guard let url = request.url, url.scheme == "https", url.host == DistributionPolicy.server.host,
              url.user == nil, url.password == nil, url.port == nil, url.fragment == nil, url.query == nil,
              url.path == "/" + path else { throw URLError(.badURL) }
        guard DistributionPolicy.requiresConsent(path, method: request.httpMethod ?? "GET") else { return }
        guard granted, available else {
            throw Notice("Review the community terms and AI safety checks in Profile → Privacy & consent before posting.")
        }
        request.setValue(DistributionPolicy.revision, forHTTPHeaderField: "X-OnAir-Consent")
    }
}
