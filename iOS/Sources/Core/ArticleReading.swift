import Foundation

/// Only a collector-matched alternate report can be opened automatically.
/// Malformed optional metadata must not discard the rest of an edition.
struct ReadingSources: Codable {
    struct Report: Encodable {
        let source, title, url, publishedAt: String
    }
    let reports: [Report]

    init(from decoder: Decoder) {
        // Advance one row at a time. A malformed first candidate must not hide
        // an independent valid second report. Never expand the two-link limit.
        guard var rows = try? decoder.unkeyedContainer(), let count = rows.count, count <= 2 else {
            reports = []
            return
        }
        reports = (0..<count).compactMap { _ in
            guard let entry = try? rows.superDecoder(), let row = try? [String: String](from: entry) else { return nil }
            guard row.count == 4, let source = row["source"], let title = row["title"],
                  let url = row["url"], let publishedAt = row["publishedAt"] else { return nil }
            return Report(source: source, title: title, url: url, publishedAt: publishedAt)
        }
    }

    func encode(to encoder: Encoder) throws { try reports.encode(to: encoder) }
}

struct ReportAddress: Hashable, Sendable {
    let source, title, publishedAt: String
    let url: URL
    let domains: [String]
    var exactURLOnly = false

    /// BBC Sport sometimes serves the same report on its international site.
    /// Build a single, exact counterpart without changing the displayed link.
    private var internationalSportURL: URL? {
        let uk = "https://www.bbc.co.uk"
        guard source == "BBC Sport", PublisherPage.allows(url, domains: domains),
              url.absoluteString.hasPrefix(uk + "/sport/"), url.path(percentEncoded: true).count > "/sport/".count,
              url.fragment == nil,
              let target = URL(string: "https://www.bbc.com" + url.absoluteString.dropFirst(uk.count),
                               encodingInvalidCharacters: false),
              PublisherPage.allows(target, domains: ["www.bbc.com"])
        else { return nil }
        return target
    }

    func allowsDownload(_ destination: URL, redirectedFrom previous: URL? = nil) -> Bool {
        if exactURLOnly && destination.absoluteString != url.absoluteString { return false }
        if PublisherPage.allows(destination, domains: domains) { return true }
        return (previous == nil || previous?.absoluteString == url.absoluteString)
            && destination.absoluteString == internationalSportURL?.absoluteString
    }

    func connectionFallback(after error: Error, receivedHTTP: Bool) -> URL? {
        guard !receivedHTTP, let failure = error as? URLError,
              failure.failingURL == nil || failure.failingURL?.absoluteString == url.absoluteString,
              [.cannotFindHost, .dnsLookupFailed, .cannotConnectToHost, .networkConnectionLost,
               .timedOut, .secureConnectionFailed].contains(failure.code) else { return nil }
        return internationalSportURL
    }
}

/// Licensed text may accompany a public feed. A malformed optional attachment
/// must not prevent loading the rest of the edition.
struct PublishedText: Codable, Hashable {
    let paragraphs: [String]
    let byline, license, licenseURL: String

    private enum CodingKeys: CodingKey { case paragraphs, byline, license, licenseURL }
    init(from decoder: Decoder) throws {
        let values = try? decoder.container(keyedBy: CodingKeys.self)
        paragraphs = (try? values?.decode([String].self, forKey: .paragraphs)) ?? []
        byline = (try? values?.decode(String.self, forKey: .byline)) ?? ""
        license = (try? values?.decode(String.self, forKey: .license)) ?? ""
        licenseURL = (try? values?.decode(String.self, forKey: .licenseURL)) ?? ""
    }

    // Keep the publisher's precise license and destination paired. Never
    // advertise a broad grant based solely on the presence of RSS paragraphs.
    func terms(for story: Story) -> URL? {
        guard story.platform == nil, (1...140).contains(byline.count), (2...250).contains(paragraphs.count),
              paragraphs.allSatisfy({ !$0.isEmpty && !$0.contains("<") && !$0.contains(">") }) else { return nil }
        let expected: (name: String, url: String)
        switch story.source {
        case "NASA":
            expected = ("NASA Media Usage Guidelines", "https://www.nasa.gov/nasa-brand-center/images-and-media/")
        case "Agência Brasil":
            expected = ("Agência Brasil · Reprodução jornalística", "https://agenciabrasil.ebc.com.br/sobre")
        default:
            guard byline == story.source else { return nil }
            expected = ("CC0 1.0 Universal", "https://creativecommons.org/publicdomain/zero/1.0/")
        }
        guard license == expected.name, licenseURL == expected.url else { return nil }
        return URL(string: expected.url)
    }
}

/// A current detail view's text only. This type deliberately cannot be encoded
/// into a story, bookmark, draft, cloud request, or share card.
struct ArticleBody: Hashable {
    let paragraphs: [String]
    let byline: String
    let license: String?
    let licenseURL: URL?
    let repeatsLead: Bool
    let alternate: ReportAddress?

    private static func collapseSpaces(_ value: String) -> String {
        value.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }

    init?(paragraphs: [String], byline: String, headline: String, lead: String, source: String = "",
          license: String? = nil, licenseURL: URL? = nil, alternate: ReportAddress? = nil) {
        // Match the extractor's UTF-16 budget including paragraph separators.
        // Counting UTF-8 bytes instead loses otherwise valid long CJK stories.
        guard (1...360).contains(paragraphs.count), byline.count <= 300,
              paragraphs.reduce(paragraphs.count - 1, { $0 + $1.utf16.count }) <= 90_000 else { return nil }
        let credit = Self.collapseSpaces(byline)
        let headers = [Self.collapseSpaces(headline), credit, Self.collapseSpaces(source)]
        var output = [String]()
        for raw in paragraphs {
            let line = Self.collapseSpaces(raw)
            guard line.utf16.count <= 8_192 else { return nil }
            // Punctuation, case and position matter in quotes and market figures.
            guard !line.isEmpty, line != output.last else { continue }
            if output.isEmpty && headers.contains(line) { continue }
            output.append(line)
        }
        guard !output.isEmpty else { return nil }
        // Suppress a duplicate preview, never the publisher's actual paragraph.
        let summary = Self.collapseSpaces(lead).lowercased()
            .replacingOccurrences(of: #"\s*(?:…|\.{3})$"#, with: "", options: .regularExpression)
        let opening = output.prefix(3).map { $0.lowercased() }
        repeatsLead = opening.contains(summary)
            || (summary.utf16.count >= 20 && opening.joined(separator: " ").hasPrefix(summary))
        self.paragraphs = output
        self.byline = credit
        self.license = license
        self.licenseURL = licenseURL
        self.alternate = alternate
    }
}

enum ArticleRead {
    case ready(ArticleBody)
    case restricted
    case unavailable
}

/// No URL from an arbitrary source, author, share, or unsolicited redirect can
/// become an automatic network request. The allowlist ships with the app.
struct PublisherPage: Hashable, Sendable {
    private static let approved: [String: [String]] = {
        guard let file = Bundle.main.url(forResource: "OnAirSources", withExtension: "json"),
              let data = try? Data(contentsOf: file),
              let sites = try? JSONDecoder().decode([String: [String]].self, from: data) else { return [:] }
        return sites
    }()
    private static let newsrooms = ["Reuters": "reuters.com", "AP": "apnews.com", "The Guardian": "theguardian.com"]

    let id, lead: String
    let primary: ReportAddress
    let alternatives: [ReportAddress]
    let requiresFullReport: Bool
    var url: URL { primary.url }
    var source: String { primary.source }
    let licensed: ArticleBody?

    static func allows(_ url: URL, domains: [String]) -> Bool {
        guard url.scheme == "https", url.user == nil, url.password == nil, url.port == nil,
              let host = url.host?.lowercased(), !host.hasSuffix("."), url.path.count > 1,
              url.absoluteString.utf8.count <= 4_096,
              url.absoluteString.range(of: #"(?i)[\s\\<>]|%25|%2f|%5c"#, options: .regularExpression) == nil,
              let path = url.path(percentEncoded: true).removingPercentEncoding?.lowercased(),
              !path.contains("//"), !path.contains("?"), !path.contains("#"),
              path.rangeOfCharacter(from: .controlCharacters) == nil,
              !path.split(separator: "/").contains(where: { excludedPaths.contains(String($0)) }),
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { return false }
        for item in parts.queryItems ?? [] {
            if excludedParameters.contains(item.name.lowercased()) { return false }
            if let value = item.value?.lowercased(),
               value.contains("http:") || value.contains("https:") || value.contains("//") || value.contains("\\") {
                return false
            }
        }
        return domains.contains { host == $0 || host.hasSuffix("." + $0) }
    }

    private static let excludedPaths: Set<String> = [
        ".", "..", "user", "users", "member", "members", "profile", "forum", "forums", "comment", "comments",
        "community", "post", "posts", "social", "login", "signin", "account", "redirect", "proxy", "share",
        "api", "feed", "go", "out",
    ]
    private static let excludedParameters: Set<String> = [
        "url", "next", "redirect", "dest", "target", "callback", "return", "token", "key",
    ]

    // Resolve only known publisher article wrappers. A canonical alternative
    // can be the same report hidden by its original RSS ID, so check both.
    private static func publisherURL(_ raw: String, source: String, hidden: Set<String>) -> URL? {
        let article, feed: String
        if source == "UN News",
           raw.wholeMatch(of: #/https:\/\/news\.un\.org\/(?:feed\/view\/)?(?:en|zh)\/story\/[0-9]{4}\/(?:0[1-9]|1[0-2])\/[1-9][0-9]{3,11}/#) != nil {
            article = raw.replacingOccurrences(of: "/feed/view/", with: "/")
            feed = article.replacingOccurrences(of: "news.un.org/", with: "news.un.org/feed/view/")
        } else if source == "Crunchyroll News",
                  raw.wholeMatch(of: #/https:\/\/(?:www\.)?crunchyroll\.com\/news\/[a-z0-9-]+\/[0-9]{4}\/[0-9]{1,2}\/[0-9]{1,2}\/[a-z0-9-]+/#) != nil {
            feed = raw.replacingOccurrences(of: "https://www.", with: "https://")
            article = feed.replacingOccurrences(of: "https://", with: "https://www.")
        } else {
            article = raw
            feed = raw
        }
        if !hidden.isEmpty && Set([article, feed]).contains(where: {
            hidden.contains("feed-" + LibraryDraft.digest(Data($0.utf8)).prefix(24))
        }) { return nil }
        return URL(string: article, encodingInvalidCharacters: false)
    }

    /// Keep these direct sports links in lockstep with readingArticle in
    /// Service/feeds/sources.mjs. They are never general-purpose feed sources.
    private static let sportsReports: Set<String> = ["The Independent", "ESPN", "The Guardian"]
    private static func sportsArticle(_ address: String, from source: String) -> Bool {
        guard address.range(of: #"(?i)\b(?:betting|bets?|sportsbook|fantasy|odds|live-updates|sponsored|advertorial)\b"#,
                            options: .regularExpression) == nil else { return false }
        switch source {
        case "The Independent":
            return address.wholeMatch(of: #/https:\/\/www\.independent\.co\.uk\/sport\/(?:[a-z0-9-]+\/)*[a-z0-9-]+-b[0-9]{6,10}\.html/#) != nil
        case "ESPN":
            return address.wholeMatch(of: #/https:\/\/www\.espn\.com\/[a-z-]+\/story\/_\/id\/[0-9]{6,12}\/[a-z0-9-]+/#) != nil
        case "The Guardian":
            return address.wholeMatch(of: #/https:\/\/www\.theguardian\.com\/(?:sport|football)\/20[0-9]{2}\/(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\/(?:0[1-9]|[12][0-9]|3[01])\/[a-z0-9-]+/#) != nil
        default: return false
        }
    }

    private static func alternatives(for story: Story, sites: [String: [String]], hidden: Set<String>) -> [ReportAddress] {
        guard let reports = story.readingSources?.reports, let origin = NewsDate.date(story.publishedAt)
        else { return [] }
        func publisher(_ name: String) -> String {
            ["BBC News", "BBC Sport"].contains(name) ? "BBC" : name
        }
        var used = Set([publisher(story.source)])
        return reports.compactMap { report in
            let sportsReport = sportsReports.contains(report.source)
            let extended = story.source == "BBC Sport" && sportsReport
            guard let domains = sites[report.source], newsrooms[report.source] == nil || sportsReport,
                  let published = NewsDate.date(report.publishedAt), published <= Date(),
                  abs(published.timeIntervalSince(origin)) <= (extended ? 24 : 12) * 3600,
                  report.title.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count >= 5,
                  report.title.utf16.count <= 180, report.title.rangeOfCharacter(from: .controlCharacters) == nil,
                  !report.title.contains("<"), !report.title.contains(">"),
                  report.url.utf8.count <= 2500,
                  !sportsReport || sportsArticle(report.url, from: report.source),
                  let url = publisherURL(report.url, source: report.source, hidden: hidden), allows(url, domains: domains),
                  url.path(percentEncoded: true).count >= 3, url.fragment == nil,
                  domains.contains(where: { url.host == $0 || url.host == "www." + $0 }),
                  used.insert(publisher(report.source)).inserted else { return nil }
            return ReportAddress(source: report.source, title: report.title, publishedAt: report.publishedAt,
                                 url: url, domains: domains, exactURLOnly: sportsReport)
        }
    }

    /// A named crawler's directives apply to that crawler through the next
    /// agent prefix. A numeric 'max-snippet: 0' is a rule, not an agent.
    static func restrictedByPublisher(_ header: String?) -> Bool {
        guard let header else { return false }
        let parameters = ["max-snippet", "max-image-preview", "max-video-preview", "unavailable_after"]
        let blocked = #"(?:^|\s)(?:noarchive|nosnippet|noindex|noai|notranslate|none|max-snippet\s*:\s*0)(?:\s|$)"#
        for line in header.lowercased().split(whereSeparator: { $0.isNewline }) {
            var applies = true
            for piece in line.split(separator: ",") {
                var rule = piece.trimmingCharacters(in: .whitespaces)
                if let colon = rule.firstIndex(of: ":") {
                    let name = rule[..<colon].trimmingCharacters(in: .whitespaces)
                    if !parameters.contains(name),
                       name.range(of: #"^[a-z0-9*/._-]+$"#, options: .regularExpression) != nil {
                        applies = name == "*" || name == "all" || name.hasPrefix("onair")
                        rule = String(rule[rule.index(after: colon)...])
                    }
                }
                if applies && rule.range(of: blocked, options: .regularExpression) != nil { return true }
            }
        }
        return false
    }

    /// WebKit receives the downloaded bytes with an explicit encoding. Follow
    /// the BOM and HTTP label first, then genuine charset declarations in HTML.
    static func documentEncoding(_ data: Data, http: String?) -> String {
        if data.starts(with: [0xef, 0xbb, 0xbf]) { return "utf-8" }
        if data.starts(with: [0xff, 0xfe]) { return "utf-16le" }
        if data.starts(with: [0xfe, 0xff]) { return "utf-16be" }
        let label: String
        if let value = http?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty {
            label = value.lowercased()
        } else {
            let header = String(decoding: data.prefix(4096), as: UTF8.self).lowercased()
            guard let charset = header.firstMatch(of: #/<meta\b[^>]*?[\s;]charset\s*=\s*["']?([a-z0-9._-]+)/#)
            else { return "utf-8" }
            label = String(charset.1)
        }
        switch label {
        case "gb2312", "gb_2312-80", "gbk", "x-gbk", "gb18030": return "gb18030"
        case "big5", "big5-hkscs", "cn-big5", "x-x-big5": return "big5"
        case "shift_jis", "shift-jis", "sjis", "windows-31j": return "shift_jis"
        case "iso-8859-1", "windows-1252": return "windows-1252"
        default: return http ?? "utf-8"
        }
    }

    init?(_ story: Story, sites: [String: [String]]? = nil, hidden: Set<String> = []) {
        // The authenticated community labels media explicitly. The public
        // edition omits kind, but retains the audited source and article ID.
        guard story.kind == nil || story.kind == "media",
              story.format == nil, story.owner == nil, story.submittedBy == nil,
              story.originalID == nil, story.linkShared != true, story.id.hasPrefix("feed-"), !hidden.contains(story.id),
              story.editorialCorrection?.verdict != "no", story.review?.sourceStatus == "matched",
              story.review?.status != "flagged", story.review?.safety == "passed", story.reviewed(now: Date()) != nil,
              let domains = (sites ?? Self.approved)[story.source], let origin = story.originalLink else { return nil }
        let article: URL
        if story.platform == "Bluesky", let actor = Self.newsrooms[story.source] {
            guard story.handle == "@" + actor,
                  origin.absoluteString.hasPrefix("https://bsky.app/profile/\(actor)/post/"),
                  origin.pathComponents.count == 5,
                  let reference = story.related.first(where: { $0.original == true && $0.source == story.source }),
                  let verified = URL(string: reference.url) else { return nil }
            article = verified
        } else {
            guard Self.newsrooms[story.source] == nil, !Self.sportsReports.contains(story.source),
                  story.platform == nil || (story.platform == "Sina" && story.source == "Sina News")
            else { return nil }
            guard let resolved = Self.publisherURL(origin.absoluteString, source: story.source, hidden: hidden)
            else { return nil }
            article = resolved
        }
        guard Self.allows(article, domains: domains) else { return nil }
        primary = ReportAddress(source: story.source, title: story.title, publishedAt: story.publishedAt,
                                url: article, domains: domains)
        alternatives = Self.alternatives(for: story, sites: sites ?? Self.approved, hidden: hidden)
        requiresFullReport = story.ranking?.home == true || story.englishRank != nil
        id = story.id
        lead = story.brief
        if let copy = story.fullText, let license = copy.terms(for: story) {
            licensed = ArticleBody(paragraphs: copy.paragraphs, byline: copy.byline, headline: story.title,
                                   lead: story.brief, source: story.source, license: copy.license, licenseURL: license)
        } else { licensed = nil }
    }

    // Match the cloud's article check on the text actually delivered in
    // this region. Preserve naturally shorter articles in the other feeds.
    private static func complete(_ paragraphs: [String]) -> Bool {
        let text = paragraphs.joined()
        let length = text.utf16.count
        guard length >= 220, !text.contains("\u{fffd}") else { return false }
        let chinese = text.ranges(of: #/\p{Script=Han}/#).count * 4 > length
        guard chinese || length >= 650 else { return false }
        return Set(paragraphs.filter { $0.utf16.count >= (chinese ? 24 : 48) }).count >= 3
    }

    /// Resolve the primary first, then at most two independent reports in
    /// collector order. Never share paragraphs or credentials across attempts.
    @MainActor func read(_ load: (ReportAddress) async -> ArticleRead) async -> ArticleRead {
        if let licensed { return .ready(licensed) }
        var primaryResult: ArticleRead = .unavailable
        for report in [primary] + alternatives {
            guard !Task.isCancelled else { return .unavailable }
            let result = await load(report)
            guard !Task.isCancelled else { return .unavailable }
            // A complete short item passed the extractor's access, safety
            // and end-of-article checks. Keep it if no longer report works.
            if case .ready(let body) = result,
               report != primary || alternatives.isEmpty || Self.complete(body.paragraphs) { return result }
            if report == primary { primaryResult = result }
        }
        return primaryResult
    }

    func result(_ json: String, for report: ReportAddress? = nil) -> ArticleRead {
        struct Output: Decodable {
            let status: String
            let paragraphs: [String]?
            let byline: String?
        }
        guard json.utf8.count <= 512_000,
              let read = try? JSONDecoder().decode(Output.self, from: Data(json.utf8)) else { return .unavailable }
        if read.status == "restricted" { return .restricted }
        let address = report ?? primary
        let original = address == primary
        guard read.status == "ok", let paragraphs = read.paragraphs,
              original || alternatives.contains(address),
              let article = ArticleBody(paragraphs: paragraphs, byline: read.byline ?? "", headline: address.title,
                                        lead: original ? lead : "", source: address.source,
                                        alternate: original ? nil : address),
              (original && !requiresFullReport) || Self.complete(article.paragraphs)
        else { return .unavailable }
        return .ready(article)
    }
}

/// Only the words of a story can change. Credits, dates, URLs and the stored
/// source text remain untouched, including in the other publishers' excerpts.
struct ReadingText: Hashable {
    struct Excerpt: Hashable {
        let credit: String?
        let text: String
    }

    let id: String
    let publisherLanguage: String?
    let headline, lead, body: String
    let alternate: ReportAddress?
    let paragraphs: [String]
    let coverage: [Excerpt]

    init(_ story: Story, article: ArticleBody? = nil) {
        id = story.id
        publisherLanguage = ReadingLanguage.publisherHint(story)
        headline = story.title
        alternate = article?.alternate
        lead = story.format == nil && alternate == nil && article?.repeatsLead != true ? story.brief : ""
        body = story.format == nil ? "" : story.body
        paragraphs = article?.paragraphs ?? []
        coverage =
            story.format == nil && !story.body.isEmpty
            ? story.body.components(separatedBy: "\n\n").compactMap { block in
                let parts = block.split(separator: "\n", maxSplits: 1)
                let credit = parts.count == 2 ? String(parts[0]) : nil
                if let source = article?.alternate?.source,
                   credit?.components(separatedBy: " · ").first == source { return nil }
                return Excerpt(credit: credit, text: String(parts.last ?? ""))
            } : []
    }

    /// The system translator should receive the same report the reader sees.
    /// Related summaries are a fallback only when there is no article.
    var translationBody: String {
        let title = alternate?.title
        var parts = [lead, body].filter { !$0.isEmpty }
        if let title, title != headline { parts.append(title) }
        parts += paragraphs.isEmpty ? coverage.map(\.text) : paragraphs
        return parts.joined(separator: "\n\n")
    }

    /// Detect the language of the headline together with its lead. Other
    /// publishers can have their own languages, even for the same event.
    var sections: [[String]] {
        let opening = [headline, lead, body].filter { !$0.isEmpty }
        let article = alternate.map { [opening, [$0.title] + paragraphs] } ?? [opening + paragraphs]
        return article + coverage.map { [$0.text] }
    }
}
