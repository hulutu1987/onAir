import Foundation
import NaturalLanguage

enum NewsFormat: String, Codable, CaseIterable, Identifiable {
    case short, medium, long
    var id: String { rawValue }
    var label: String {
        switch self {
        case .short: "Brief"
        case .medium: "Report"
        case .long: "Feature"
        }
    }
    var limit: Int {
        switch self {
        case .short: 300
        case .medium: 1_000
        case .long: 2_000
        }
    }
}
// Keep existing values and ordering for preferences, notifications and drafts.
let newsTopics = [
    "国际", "财经", "科技", "社会", "文化", "体育", "健康", "环境", "科学", "生活",
    "政治", "金融", "游戏", "加密币", "娱乐", "动漫",
]

// Only a missing preference means "all". Keep an explicit empty list or an
// older selection intact, including a reader who opted in to all previous topics.
func selectedNewsTopics(_ preference: [String]?) -> Set<String> {
    Set(preference ?? newsTopics).intersection(newsTopics)
}

struct Publisher: Codable, Identifiable {
    var id: String
    var name: String
    var avatarURL: String?
}

struct SourceReview: Codable {
    let status, sourceStatus, reason, safety: String
    let reviewedAt: String?
}
struct Correction: Codable {
    let verdict, sourceURL, note, date: String
}
struct Oversight: Codable {
    let country: String?
    let eligible: Bool
    let yes, no, weightedYes, weightedNo: Int
    let myVerdict: String?
    let corrected: Bool
    let correction: Correction?
}
struct SupervisorProfile: Codable {
    let status: String
    let country, dueAt, reason: String?
    let streak, required, capacity, occupied, weight: Int
    let canApply: Bool
}
struct CreatorPoints: Codable {
    let originals, shares, participation, review: Int
    let todayOriginals, todayShares: Int
    var quality: Int?
}

struct StoryRating: Codable, Equatable {
    let average: Double
    let count: Int
    let mine: Int?

    var valid: Bool {
        count == 0 ? average == 0 && mine == nil :
            count > 0 && (1...10).contains(average) && (mine.map { (1...10).contains($0) } ?? true)
    }
}

struct StoryVideo: Codable, Hashable {
    let kind, url, source: String

    var watchURL: URL? {
        guard kind == "youtube", let embed = publicURL else { return nil }
        return URL(string: "https://www.youtube.com/watch?v=" + embed.lastPathComponent)
    }

    static func validID(_ id: String) -> Bool {
        UUID(uuidString: id)?.uuidString.lowercased() == id && id.utf8.count == 36
    }

    var uploadID: String? {
        guard kind == "upload", url.hasPrefix("/videos/") else { return nil }
        let id = String(url.dropFirst(8))
        return Self.validID(id) ? id : nil
    }

    var publicURL: URL? {
        guard url.utf8.count < 512, url.hasPrefix("https://"), !url.contains("\\"),
              let target = URL(string: url), target.absoluteString == url,
              target.user == nil, target.password == nil, target.port == nil,
              target.query == nil, target.fragment == nil else { return nil }
        switch kind {
        case "youtube" where ["NASA", "GameSpot", "PC Gamer", "AnimeTV"].contains(source):
            guard url.wholeMatch(of: #/https://www\.youtube-nocookie\.com/embed/[A-Za-z0-9_-]{11}/#) != nil else { return nil }
        case "mp4" where ["Africanews", "Euronews"].contains(source):
            guard url.wholeMatch(of: #/https://video\.euronews\.com/mp4/(?:[A-Za-z0-9_-]+/){1,10}[A-Za-z0-9_-]+\.mp4/#) != nil else { return nil }
        case "hls" where source == "CGTN":
            guard url.wholeMatch(of: #/https://video(?:us)?\.cgtn\.com/news/(?:[A-Za-z0-9_-]+/){2,9}[A-Za-z0-9_-]+\.m3u8/#) != nil else { return nil }
        default: return nil
        }
        return target
    }
}

struct Reader: Codable {
    var id: String
    var name: String?
    var avatarURL: String?
    var contact: String?
    var status: String
    var points: Int
    var pointBreakdown: CreatorPoints?
    var supervisor: SupervisorProfile?
    var verified: Bool { status == "verified" }
    var verification: String {
        switch status {
        case "verified": "Verified creator"
        case "pending": "Verification pending"
        case "rejected": "Resubmit verification"
        default: "Verify your profile"
        }
    }
    static let guest = Reader(id: "", status: "guest", points: 0)
}

struct Reference: Codable {
    let source, url, title: String
    let publishedAt, platform, handle: String?
    var original: Bool?

    var isPost: Bool { platform == "X" || platform == "Truth Social" }

    // A personal post only links to the exact account and status attributed by
    // the edition. Never treat it as another publication or a reading source.
    var validPost: Bool {
        guard let platform, let handle, original == nil,
              publishedAt.flatMap(NewsDate.date) != nil, !title.isEmpty,
              source.hasSuffix(" · " + platform), let number = url.split(separator: "/").last,
              number.allSatisfy({ $0.isASCII && $0.isNumber }), number.first != "0" else { return false }
        switch platform {
        case "X":
            return handle.wholeMatch(of: #/@[a-z0-9_]{1,15}/#) != nil && number.count == 19
                && url == "https://x.com/\(handle.dropFirst())/status/\(number)"
        case "Truth Social":
            return handle == "@realDonaldTrump" && number.count == 18
                && url == "https://truthsocial.com/\(handle)/posts/\(number)"
        default: return false
        }
    }
}

struct Story: Codable, Identifiable {
    struct Picture: Codable { let url, caption: String }
    let id, title, summary, body, topic, region, publishedAt, source: String
    let kind, language: String?
    let url: String?
    var imageURL, imageCredit, imageSourceURL, imagePublisher: String?
    // Only the publisher-licensed service field can be part of a saved story.
    var fullText: PublishedText?
    var readingSources: ReadingSources?
    var video: StoryVideo?
    var rating: StoryRating?
    var coverCredit: String? {
        guard let imageCredit else { return nil }
        guard imageSourceURL != url, let imagePublisher,
              !imageCredit.localizedCaseInsensitiveContains(imagePublisher) else { return imageCredit }
        return imagePublisher + " · " + imageCredit
    }
    let related: [Reference]
    let author, forwardedBy, submittedBy: Publisher?
    let originalID: String?
    var review: SourceReview?
    var oversight: Oversight?
    var correction: Correction?
    var editorialCorrection: Correction? { correction ?? oversight?.correction }
    struct Ranking: Codable {
        let language: String?
        let version, recentSources, searchMarkets: Int?
        let networkMomentum, readerInterest, home: Bool?

        var trendLabel: String? {
            guard version == 3 else { return nil }
            if let count = searchMarkets, count > 0 {
                return count == 1 ? "Search · 1 market" : "Search · \(count) markets"
            }
            if let count = recentSources, count > 1 { return "\(count) sources" }
            return nil
        }
    }
    var ranking: Ranking?
    let englishRank: Int?
    let platform, handle, repostedAt: String?
    let linkShared: Bool?
    let format: NewsFormat?
    let pictures: [Picture]?
    var yes, no: Int?
    var vote: String?
    var hasReposted: Bool?
    var canonical: String { originalID ?? id }
    var canDismiss: Bool {
        (kind == "media" || kind == nil) && owner == nil && submittedBy == nil && originalID == nil
            && linkShared != true
            && id.range(of: #"^feed-[a-f0-9]{24}\z"#, options: .regularExpression) != nil
    }
    var owner: Publisher? { forwardedBy ?? author }
    func ownReport(_ reader: String) -> Bool {
        author?.id == reader || submittedBy?.id == reader
    }
    var isOriginal: Bool {
        // Older bookmarks predate the kind field. Only a creator post without a
        // parent, external URL or forwarding metadata can be an original.
        (kind == "original" || (kind == nil && id.hasPrefix("post-") && format != nil))
            && author != nil && forwardedBy == nil && submittedBy == nil && originalID == nil
            && linkShared != true && url == nil
    }
    var originalLink: URL? { url.flatMap(NewsAPI.link) }
    var byline: String {
        if let author { return author.name }
        if let platform, platform != "Sina" {
            let origin = (handle?.isEmpty == false ? handle : nil) ?? source
            return platform == origin ? platform : platformName(platform) + " · " + origin
        }
        return source
    }
    var label: String { forwardedBy != nil ? "Repost" : format?.label ?? topicName(topic) }
    var brief: String {
        if summary == title { return "" }
        if canonical.hasPrefix("feed-") {
            return DistributionPolicy.brief(summary, source: source)
        }
        return summary
    }
    var time: String { NewsDate.stamp(publishedAt) }
    var isSocial: Bool { platform != nil && platform != "Sina" }
    var visibleSources: [Reference] { related.filter { !$0.isPost || $0.validPost } }

    // A publisher report can also be found via a selected social source.
    // Its byline, cover, reading route and classification stay with the publisher.
    func includesPost(on network: String? = nil) -> Bool {
        guard platform == nil, author == nil, submittedBy == nil, canonical.hasPrefix("feed-"),
              review?.sourceStatus == "matched", review?.safety == "passed" else { return false }
        return related.contains { $0.isPost && (network == nil || $0.platform == network) && $0.validPost }
    }

    func matchesPlatform(_ network: String) -> Bool {
        platform == network || ((network == "X" || network == "Truth Social") && includesPost(on: network))
    }
    var openLabel: String { isSocial ? "Open post on " + platformName(platform ?? "") : "Read original · " + source }
}

enum NewsDate {
    static let full: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    static let plain = ISO8601DateFormatter()
    static func date(_ raw: String) -> Date? { full.date(from: raw) ?? plain.date(from: raw) }
    static func string(_ date: Date, _ pattern: String) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = pattern
        return f.string(from: date)
    }
    static func stamp(_ raw: String, detailed: Bool = false, now: Date = Date()) -> String {
        guard let date = date(raw) else { return "Date unavailable" }
        if detailed { return string(date, "MMM d, yyyy · HH:mm z") }
        let stamp = string(date, "MMM d, yyyy · HH:mm")
        let minutes = Int(now.timeIntervalSince(date) / 60)
        guard minutes >= 0 && minutes < 1440 else { return stamp }
        let ago = minutes == 0 ? "Just now" : (minutes < 60 ? "\(minutes)m ago" : "\(minutes / 60)h ago")
        return stamp + "  ·  " + ago
    }
}

struct NetworkSource: Codable, Identifiable {
    let platform, mode: String
    let configured: Bool
    var id: String { platform }
}

func platformName(_ raw: String) -> String {
    ["Sina": "Sina News", "Weibo": "Weibo", "RedNote": "RedNote (Xiaohongshu)"][raw] ?? raw
}

struct EditionStatus: Codable {
    struct Source: Codable { let name: String; let count: Int }
    let lastAttemptAt, lastSuccessAt, lastFailureAt: String?
    let homeSince, homeRefreshAfter: String?
    let feedCount, feedTotal, sourceCount, storyCount, coverCount: Int?
    let sources: [Source]?
}

struct Feed: Codable {
    var hiddenMediaIDs: [String]? = nil
    var dismissedIDs: [String]? = nil
    var supportsDismissals: Bool? = nil
    var libraryRevision: Int? = nil
    let revision: Int?
    let editionOrigin: String?
    let editionStatus: EditionStatus?
    let platforms: [NetworkSource]?
    let top, stories: [Story]
    let wire: [WireItem]?
    let me: Reader
    let updatedAt: String
}

struct WireItem: Codable {
    let id, title, summary, topic, region, source, url, publishedAt: String
    let platform, handle, language: String?

    struct Voice: Codable {
        let id: String
        let ref: Reference?

        // Isolate a malformed citation to its own bulletin.
        init(from decoder: Decoder) throws {
            let row = try? decoder.container(keyedBy: CodingKeys.self)
            id = (try? row?.decode(String.self, forKey: .id)) ?? ""
            ref = try? row?.decode(Reference.self, forKey: .ref)
        }
    }
    var voice: Voice? = nil
    var priority: String? = nil
    var recommendAlert: Bool? = nil
    var breaking: Bool { voice == nil && priority == "breaking" }
    var brief: String {
        summary == title ? "" : DistributionPolicy.brief(summary, source: source)
    }
    var important: Bool { voice == nil && (breaking || priority == "important") }
    func isHidden(by ids: Set<String>) -> Bool {
        ids.contains(id) || voice.map { ids.contains($0.id) } == true
    }
    var validSource: Bool {
        guard let voice else { return true }
        guard let ref = voice.ref else { return false }
        return voice.id != id && voice.id.wholeMatch(of: #/feed-[a-f0-9]{24}/#) != nil &&
            ref.validPost && url == ref.url && source == ref.source && publishedAt == ref.publishedAt
    }

    static func fromMedia(_ story: Story) -> WireItem? {
        guard story.kind == nil || story.kind == "media", story.review?.safety == "passed",
            story.review?.sourceStatus == "matched", story.platform == nil,
            story.owner == nil, story.submittedBy == nil, story.originalID == nil, story.linkShared != true,
            story.editorialCorrection == nil, let url = story.url
        else { return nil }
        let language = story.language ?? story.ranking?.language
        if language == nil && NLLanguageRecognizer.dominantLanguage(for: story.title + " " + story.summary) != .english {
            return nil
        }
        return WireItem(
            id: story.id, title: story.title, summary: story.summary, topic: story.topic, region: story.region,
            source: story.source, url: url, publishedAt: story.publishedAt, platform: nil,
            handle: nil, language: language)
    }

    var byline: String {
        if let handle = voice?.ref?.handle { return source + " · " + handle }
        guard let platform, platform != "Sina" else { return source }
        let name = platformName(platform)
        let account = handle.flatMap { $0.isEmpty ? nil : $0 } ?? source
        return name == account ? name : name + " · " + account
    }

    // New editions have already screened the wire. Also validate cached
    // editions, where some publishers supplied no explicit language tag.
    var isEnglishText: Bool {
        if let language {
            guard language.lowercased().split(separator: "-").first == "en" else { return false }
        }
        guard title.range(of: #"[A-Za-z]{3}"#, options: .regularExpression) != nil,
            title.range(of: #"(?i)^(watch|listen|video|podcast|in pictures|photos|highlights)\s*[:|–-]|\b(in pictures|photo gallery|podcast)\b"#,
                        options: .regularExpression) == nil,
            url.range(of: #"(?i)/(video|videos|av|podcasts?|gallery|audio|sounds)/"#, options: .regularExpression) == nil
        else { return false }
        let text = title + " " + summary
        // Use Unicode Script, matching the wire service. The script extensions
        // of an otherwise neutral middle dot also include several Asian scripts.
        return text.range(of: #"[\p{sc=Han}\p{sc=Hiragana}\p{sc=Hangul}]|<[^>]+>"#, options: .regularExpression) == nil
    }
}

/// A reading filter for 24h Live only. The empty set means "All", including
/// categories introduced by a future version of the service.
struct WireFilter: Equatable {
    static let topics: [String] = {
        let first = ["国际", "政治", "金融", "财经"]
        return first + newsTopics.filter { !first.contains($0) }
    }()
    private(set) var selected: Set<String>

    init(_ saved: [String] = []) {
        selected = Set(saved).intersection(newsTopics)
        if selected.count == newsTopics.count { selected.removeAll() }
    }

    func toggling(_ topic: String?) -> Self {
        guard let topic else { return Self() }
        return Self(Array(selected.symmetricDifference([topic])))
    }

    func matches(_ entry: WireEntry) -> Bool {
        selected.isEmpty || selected.contains(entry.report.topic)
    }

    func visible(in entries: [WireEntry], at now: Date) -> [WireEntry] {
        entries.filter { matches($0) && (0..<86_400).contains(now.timeIntervalSince($0.date)) }
    }
}

struct WireEntry: Identifiable {
    let report: WireItem
    let date: Date
    let url: URL
    var id: String { report.id }
    func breaking(at now: Date) -> Bool { report.breaking && now.timeIntervalSince(date) < 90 * 60 }

    static func timeline(_ wire: [WireItem]?, fallback stories: [Story], now: Date) -> [WireEntry] {
        // An explicit empty wire is authoritative. Fall back only for old services.
        let items = wire ?? stories.compactMap(WireItem.fromMedia)
        var entries = [WireEntry]()
        for item in items {
            guard let time = NewsDate.date(item.publishedAt), time <= now, now.timeIntervalSince(time) < 86400,
                !item.id.isEmpty, !item.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                !item.source.isEmpty, item.validSource, let link = NewsAPI.link(item.url), link.scheme == "https", item.isEnglishText
            else { continue }
            entries.append(WireEntry(report: item, date: time, url: link))
        }
        entries.sort { $0.date != $1.date ? $0.date > $1.date : $0.id < $1.id }
        var ids = Set<String>(), links = Set<URL>(), titles = Set<String>()
        return entries.filter { entry in
            let headline = entry.report.title.lowercased().filter { $0.isLetter || $0.isNumber }
            guard !ids.contains(entry.id), !links.contains(entry.url), !titles.contains(headline) else { return false }
            ids.insert(entry.id)
            links.insert(entry.url)
            titles.insert(headline)
            return true
        }
    }
}

struct Notice: LocalizedError, Identifiable {
    let id = UUID()
    let message: String
    var errorDescription: String? { message }
    init(_ message: String) { self.message = message }
}

// Keep stable category keys in saved drafts and on the wire.
func topicName(_ raw: String) -> String {
    [
        "国际": "World", "财经": "Business", "科技": "Tech", "社会": "Society", "文化": "Culture", "体育": "Sports",
        "健康": "Health", "环境": "Climate", "科学": "Science", "生活": "Lifestyle",
        "政治": "Politics", "金融": "Finance", "游戏": "Gaming", "加密币": "Crypto",
        "娱乐": "Entertainment", "动漫": "Anime & Manga",
    ][raw] ?? raw
}
func regionName(_ raw: String) -> String {
    [
        "全球": "Global", "非洲": "Africa", "亚洲": "Asia", "欧洲": "Europe", "中东": "Middle East", "北美洲": "North America",
        "南美洲": "South America", "大洋洲": "Oceania", "本地": "Local",
    ][raw] ?? raw
}
