import CryptoKit
import Foundation

/// Apply the same rules to a network response and to a previous reader's disk cache.
/// Only publishers in a live collection can enter Home or the text bulletin stream.
struct LiveEdition {
    let stories: [Story]
    let topIDs: [String]
    let wire: [WireEntry]

    /// The server ranks both lists. If an English story expires or is removed,
    /// preserve the remaining ranks and fill vacancies in global rank order.
    static func home(stories: [Story], topIDs: [String], preferEnglish: Bool, now: Date) -> [Story] {
        let candidates = stories.filter { item in
            (item.englishRank != nil || topIDs.contains(item.id)) && item.current(at: now, home: true)
                && item.editorialCorrection?.verdict != "no"
        }
        let global = topIDs.compactMap { id in candidates.first { $0.id == id } }
        guard preferEnglish else { return Array(global.prefix(10)) }
        let english = candidates.filter { (1...10).contains($0.englishRank ?? 0) }
            .sorted { ($0.englishRank ?? 11) < ($1.englishRank ?? 11) }
        let selected = Set(english.map(\.id))
        return Array((english + global.filter { !selected.contains($0.id) }).prefix(10))
    }

    init(origin: String?, stories incoming: [Story], top: [String], wire: [WireItem]?, now: Date) {
        let live = origin == "live"
        var ids = Set<String>()
        let clean = incoming.compactMap { row -> Story? in
            guard live || row.owner != nil, let item = row.reviewed(now: now),
                  item.current(at: now), ids.insert(item.id).inserted else { return nil }
            return item
        }
        // Assign each approved image to one article, giving home-page stories
        // priority. The same article may still have an attributed repost.
        let selected = Set(top)
        var owners = [String: String]()
        for item in clean where item.owner == nil && (item.englishRank != nil || selected.contains(item.id)) {
            if let path = item.imageURL, owners[path] == nil { owners[path] = item.canonical }
        }
        stories = clean.map { story in
            var item = story
            if item.canonical.hasPrefix("feed-"), let path = item.imageURL {
                if let first = owners[path], first != item.canonical { item.removeCover() }
                else { owners[path] = item.canonical }
            }
            return item
        }
        let media = Set(stories.lazy.filter { $0.owner == nil }.map(\.id))
        var seen = Set<String>()
        topIDs = Array(top.filter { media.contains($0) && seen.insert($0).inserted }.prefix(10))
        self.wire = live ? WireEntry.timeline(
            wire?.filter { isArticle(id: $0.id, url: $0.url) }, fallback: stories, now: now
        ) : []
    }
}

private func publicSource(_ address: String) -> Bool {
    guard let link = NewsAPI.link(address), link.scheme == "https", link.port == nil,
          let host = link.host?.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".")),
          host.contains("."), !host.contains(":"), !host.allSatisfy({ $0.isNumber || $0 == "." })
    else { return false }
    return !["test", "example", "invalid", "localhost", "local", "example.com", "example.org", "example.net"]
        .contains { host == $0 || host.hasSuffix("." + $0) }
}

private func isArticle(id: String, url: String) -> Bool {
    guard id.hasPrefix("feed-"), id.utf8.count == 29, publicSource(url) else { return false }
    // Match the collector's articleID(url). This rejects old fixture IDs and
    // stale records whose URL was replaced without re-collecting the article.
    let digest = SHA256.hash(data: Data(url.utf8))
    return id.dropFirst(5) == digest.prefix(12).map { String(format: "%02x", $0) }.joined()
}

extension WireItem {
    // A shared bulletin may outlast 24h Live. Never reinsert it into the wire.
    func sharedEntry(for requestedID: String, now: Date) -> WireEntry? {
        guard id == requestedID, validSource, isArticle(id: id, url: url), let link = URL(string: url),
              let time = NewsDate.date(publishedAt), (0..<604800).contains(now.timeIntervalSince(time)),
              !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, isEnglishText else { return nil }
        return WireEntry(report: self, date: time, url: link)
    }
}

enum PublisherPhoto {
    /// The approved media path is content-addressed. Verify the exact
    /// bytes before storing or displaying them, including after a retry.
    static func matches(_ bytes: Data, path: String) -> Bool {
        guard path.utf8.count == 76, bytes.count <= 260_000, bytes.starts(with: [0xff, 0xd8, 0xff]) else {
            return false
        }
        return path == "/media/safe-" + SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
}

extension Story {
    fileprivate mutating func removeCover() {
        imageURL = nil
        imageCredit = nil
        imageSourceURL = nil
        imagePublisher = nil
    }

    /// The collector can borrow a photo only from a dated, attributed
    /// report in the same event. A standalone external credit is insufficient.
    private func approvedPhotoSource(at now: Date) -> Bool {
        guard let page = imageSourceURL else { return false }
        if page == url { return true }
        guard publicSource(page), let publisher = imagePublisher, publisher != source,
              !publisher.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        return related.contains { reference in
            !reference.isPost && reference.url == page && reference.source == publisher
                && !reference.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && reference.publishedAt.flatMap(NewsDate.date).map { $0 <= now } == true
        }
    }

    /// Bookmarks and linked stories use the same checks, without feed-age limits.
    func reviewed(now: Date = .distantFuture) -> Story? {
        guard review?.safety == "passed", let published = NewsDate.date(publishedAt), published <= now,
              !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        var item = self
        if item.rating?.valid != true { item.rating = nil }
        if let video = item.video {
            let allowed = author != nil && canonical.hasPrefix("post-")
                ? video.uploadID != nil
                : canonical.hasPrefix("feed-") && review?.sourceStatus == "matched" && video.source == source && video.publicURL != nil
            if !allowed || video.source.isEmpty || video.source.count > 150 { item.video = nil }
        }
        if author != nil, canonical.hasPrefix("post-") {
            // Keep only the author's own first reviewed upload as the cover.
            guard let imageURL, imageURL == pictures?.first?.url, imageURL.hasPrefix("/media/"),
                  UUID(uuidString: String(imageURL.dropFirst(7))) != nil else {
                item.removeCover()
                return item
            }
            return item
        }
        if linkShared == true, submittedBy != nil, let url, publicSource(url) {
            item.removeCover()
            return item
        }
        guard let url, isArticle(id: canonical, url: url) else { return nil }
        guard let imageURL, imageURL.utf8.count == 76,
              imageURL.range(of: #"^/media/safe-[0-9a-f]{64}$"#, options: .regularExpression) != nil,
              approvedPhotoSource(at: now),
              let credit = imageCredit?.trimmingCharacters(in: .whitespacesAndNewlines), !credit.isEmpty,
              !credit.lowercased().hasPrefix("file photo") else {
            item.removeCover()
            return item
        }
        return item
    }

    func current(at now: Date, home: Bool = false) -> Bool {
        if owner != nil { return !home }
        guard let date = NewsDate.date(publishedAt) else { return false }
        let limit: TimeInterval = home || platform != nil ? 86_400 : 7 * 86_400
        return (0..<limit).contains(now.timeIntervalSince(date))
    }

    /// Reposts and saved stories can share an original. In a list, show its
    /// image only once without removing the other bylines or their links.
    static func coverIDs(in stories: [Story]) -> Set<String> {
        var seen = Set<String>()
        return Set(stories.compactMap { item in
            guard let image = item.imageURL, seen.insert(image).inserted else { return nil }
            return item.id
        })
    }
}
