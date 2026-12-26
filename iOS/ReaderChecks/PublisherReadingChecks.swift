import Foundation

extension ReaderChecks {
    @MainActor static func checkPublisherReading() async throws {
        let sourceFile = URL(fileURLWithPath: "Resources/OnAirSources.json")
        let sites = try JSONDecoder().decode([String: [String]].self, from: Data(contentsOf: sourceFile))
        for header in [nil, "", "bingbot: noarchive", "Bingbot: noarchive, nosnippet",
                       "index, follow, crawler-name: noarchive", "max-snippet: 120, follow", "bingbot: nosnippet, *: all"] {
            precondition(!PublisherPage.restrictedByPublisher(header))
        }
        for header in ["noarchive", "noindex, bingbot: all", "* : noarchive", "onAir: nosnippet",
                       "bingbot: all, ONAIR: noarchive", "OnAir/1.0: noai", "max-snippet: 0",
                       "max-image-preview:large, nosnippet", "bingbot:noarchive\nnoindex"] {
            precondition(PublisherPage.restrictedByPublisher(header))
        }
        print("Passed publisher controls for global, wildcard, onAir, other crawler and parameterized directives.")
        for (html, encoding) in [
            ("<META CHARSET='GBK'>", "gb18030"),
            ("<meta http-equiv=\"Content-Type\" content=\"text/html; charset=gb2312\">", "gb18030"),
            ("<meta charset=Big5>", "big5"), ("<meta charset=shift_jis>", "shift_jis"),
            ("<meta charset=windows-1252>", "windows-1252"),
            ("<script>var charset='gbk'</script>", "utf-8"),
            ("<meta charset=utf-8><meta charset=gbk>", "utf-8")
        ] {
            precondition(PublisherPage.documentEncoding(Data(html.utf8), http: nil) == encoding)
        }
        precondition(PublisherPage.documentEncoding(Data("<meta charset=gbk>".utf8), http: "utf-8") == "utf-8")
        precondition(PublisherPage.documentEncoding(Data([0xef, 0xbb, 0xbf]), http: "gbk") == "utf-8")
        print("Passed HTML charset, HTTP label and byte order mark precedence.")
        let nasa = "https://science.nasa.gov/missions/reader-test/"
        func media(_ extra: [String: Any] = [:], url: String = "https://science.nasa.gov/missions/reader-test/") throws -> Story {
            let id = "feed-" + LibraryDraft.digest(Data(url.utf8)).prefix(24)
            let base: [String: Any] = ["kind": "media", "source": "NASA", "id": String(id), "url": url,
                                      "body": "Second publisher\nSeparate summary.", "publishedAt": NewsDate.full.string(from: Date().addingTimeInterval(-30))]
            return try story(base.merging(extra) { _, new in new })
        }
        let allowed = try media()
        let cloudOnly = try media(["kind": NSNull()])
        precondition(PublisherPage(cloudOnly, sites: sites)?.url.absoluteString == nasa)
        let reference = PublisherPage(allowed, sites: sites)!
        precondition(reference.url.absoluteString == nasa)
        let original = ReadingText(allowed)
        precondition(original.body.isEmpty && original.paragraphs.isEmpty && original.coverage.count == 1)
        precondition(original.coverage.first?.credit == "Second publisher")
        let creator = try self.original()
        precondition(PublisherPage(creator, sites: sites) == nil && ReadingText(creator).body == creator.body)
        for fields: [String: Any] in [
            ["id": "feed-" + String(repeating: "0", count: 24)], ["platform": "Bluesky"], ["source": "BBC News"],
            ["linkShared": true], ["author": ["id": "aaa", "name": "One"]], ["submittedBy": ["id": "abc", "name": "Me"]],
            ["kind": "repost", "forwardedBy": ["id": "user", "name": "Reader"]], ["originalID": "post-1"],
            ["review": ["safety": "denied", "sourceStatus": "matched", "reason": "", "status": "uncertain"]],
            ["review": ["safety": "passed", "sourceStatus": "unverified", "reason": "", "status": "uncertain"]]
        ] {
            let rejected = try media(fields)
            precondition(PublisherPage(rejected, sites: sites) == nil)
        }
        for bad in ["https://www.nasa.gov.test/report", "https://fake-nasa.gov/report", "https://nasa.gov:443/story",
                    "https://person@nasa.gov/story", "http://nasa.gov/story", "https://nasa.gov/", "https://bsky.app/report"] {
            let rejected = try media(url: bad)
            precondition(PublisherPage(rejected, sites: sites) == nil)
        }
        let sina = try media(["source": "Sina News", "platform": "Sina"], url: "https://news.sina.com.cn/read.html")
        precondition(PublisherPage(sina, sites: sites) != nil)
        let path = "/sport/football/articles/cmgrrwdljenno"
        let uk = "https://www.bbc.co.uk" + path, world = "https://www.bbc.com" + path
        let international = URL(string: world)!
        let sport = try media(["source": "BBC Sport"], url: uk)
        let sportPage = PublisherPage(sport, sites: sites)!
        let report = sportPage.primary
        precondition(sportPage.id == sport.id && report.url.absoluteString == uk && sport.originalLink == report.url)
        precondition(!PublisherPage.allows(international, domains: report.domains))
        precondition(report.allowsDownload(international, redirectedFrom: report.url))
        precondition(report.allowsDownload(international) && report.allowsDownload(report.url))
        let ukOther = URL(string: uk + "1")!
        precondition(report.allowsDownload(ukOther, redirectedFrom: report.url))
        precondition(!report.allowsDownload(international, redirectedFrom: ukOther))
        precondition(!reference.primary.allowsDownload(international))
        let directInternational = try media(["source": "BBC Sport"], url: world)
        precondition(PublisherPage(directInternational, sites: sites) == nil)
        for link in [world + "1", world + "/", world + "?", world + "?id=1", world + "#section",
                     "http://www.bbc.com" + path, "https://bbc.com" + path, "https://evil.www.bbc.com" + path,
                     "https://www.bbc.com.bad.example" + path, "https://www.bbc.com:443" + path,
                     "https://name@www.bbc.com" + path, "https://www.bbc.com/sport/../news/other"] {
            let target = URL(string: link)!
            precondition(!report.allowsDownload(target, redirectedFrom: report.url) && !report.allowsDownload(target))
        }
        let query = "?ref=a%20b&item=3"
        let queried = try media(["source": "BBC Sport"], url: uk + query)
        let tagged = PublisherPage(queried, sites: sites)!.primary
        let matching = URL(string: world + query)!
        precondition(tagged.allowsDownload(matching, redirectedFrom: tagged.url) && tagged.allowsDownload(matching))
        for suffix in ["", "?ref=a+b&item=3", "?ref=a%20b&item=4", query + "&new=1", query + "#"] {
            precondition(!tagged.allowsDownload(URL(string: world + suffix)!))
        }
        let handshake = URLError(.secureConnectionFailed)
        for link in [uk + "#fragment", uk + "?next=foo", uk.replacingOccurrences(of: "www.", with: "other."),
                     "https://www.bbc.co.uk/news/article", "https://www.bbc.co.uk/sport/"] {
            let candidate = ReportAddress(source: report.source, title: report.title, publishedAt: report.publishedAt,
                                          url: URL(string: link)!, domains: report.domains)
            precondition(!candidate.allowsDownload(URL(string: link.replacingOccurrences(of: ".co.uk", with: ".com"))!))
            precondition(candidate.connectionFallback(after: handshake, receivedHTTP: false) == nil)
        }
        print("Passed BBC Sport regional redirects, exact path and query, original identity and publisher boundaries.")
        for code: URLError.Code in [.cannotFindHost, .dnsLookupFailed, .cannotConnectToHost,
                                     .networkConnectionLost, .timedOut, .secureConnectionFailed] {
            let failure = URLError(code, userInfo: [NSURLErrorFailingURLErrorKey: report.url])
            precondition(report.connectionFallback(after: failure, receivedHTTP: false) == international)
            precondition(report.connectionFallback(after: failure, receivedHTTP: true) == nil)
            precondition(tagged.connectionFallback(after: failure, receivedHTTP: false) == nil)
            precondition(reference.primary.connectionFallback(after: failure, receivedHTTP: false) == nil)
        }
        precondition(tagged.connectionFallback(after: handshake, receivedHTTP: false) == matching)
        precondition(reference.primary.connectionFallback(after: handshake, receivedHTTP: false) == nil)
        for code: URLError.Code in [.cancelled, .badURL, .badServerResponse, .httpTooManyRedirects,
                                     .userAuthenticationRequired, .serverCertificateUntrusted, .cannotDecodeContentData] {
            precondition(report.connectionFallback(after: URLError(code), receivedHTTP: false) == nil)
        }
        print("Passed BBC Sport connection fallback only before HTTP, excluding cancellation and access errors.")
        let un = "https://news.un.org/feed/view/en/story/2026/12/1169074"
        let canonicalUN = "https://news.un.org/en/story/2026/12/1169074"
        let unRow = try media(["source": "UN News"], url: un)
        let canonicalRow = try media(["source": "UN News"], url: canonicalUN)
        precondition(PublisherPage(unRow, sites: sites)?.url.absoluteString == canonicalUN)
        precondition(PublisherPage(canonicalRow, sites: sites, hidden: [unRow.id]) == nil)
        precondition(PublisherPage(unRow, sites: sites, hidden: [canonicalRow.id]) == nil)
        let chineseUN = try media(["source":"UN News"], url:un.replacingOccurrences(of:"/en/", with:"/zh/"))
        precondition(PublisherPage(chineseUN, sites: sites)?.url.path == "/zh/story/2026/12/1169074")
        for link in [un + "?x=1", un + "#x", un + "/go", un.replacingOccurrences(of: "/12/", with: "/13/"),
                     un.replacingOccurrences(of: "/en/", with: "/forum/"), "https://news.un.org/feed/latest",
                     un.replacingOccurrences(of: "1169074", with: "0"), un.replacingOccurrences(of: "news.", with: "evil.")] {
            let rejected = try media(["source":"UN News"], url:link)
            precondition(PublisherPage(rejected, sites: sites) == nil)
        }
        let anime = "https://crunchyroll.com/news/latest/2026/12/1/example-article"
        let canonicalAnime = anime.replacingOccurrences(of: "https://", with: "https://www.")
        let animeRow = try media(["source":"Crunchyroll News"], url:anime)
        let canonicalAnimeRow = try media(["source":"Crunchyroll News"], url:canonicalAnime)
        precondition(PublisherPage(animeRow, sites: sites)?.url.absoluteString == canonicalAnime)
        precondition(PublisherPage(canonicalAnimeRow, sites: sites, hidden:[animeRow.id]) == nil)
        precondition(PublisherPage(animeRow, sites: sites, hidden:[canonicalAnimeRow.id]) == nil)
        let animeRedirect = try media(["source":"Crunchyroll News"], url:anime + "?next=example")
        precondition(PublisherPage(animeRedirect, sites: sites) == nil)
        print("Passed precise UN News and Crunchyroll article normalization and bidirectional hiding.")
        print("Passed HTTPS publisher allowlist, moderator, canonical ID, creator, repost and contributor boundaries.")
        for (name,host) in [("Reuters","www.reuters.com"),("AP","apnews.com"),("The Guardian","www.theguardian.com")] {
            let address = "https://\(host)/story"
            let actor = host.replacingOccurrences(of: "www.", with: "")
            let bsky = "https://bsky.app/profile/\(actor)/post/abc123"
            for (approved, source, link) in [(true,name,address), (false,name,address), (true,"Other",address),
                                              (true,name,"https://bsky.app/post")] {
                let related: [String: Any] = ["source":source,"title":"Reference","original":approved,"url":link]
                let row = try media(["source":name, "platform":"Bluesky", "handle":"@" + actor, "related":[related]], url:bsky)
                let page = PublisherPage(row, sites: sites)
                let accepted = approved && source == name && link == address
                precondition(accepted ? page?.url.absoluteString == address : page == nil)
                precondition(row.originalLink?.absoluteString == bsky)
            }
        }
        print("Passed original newsroom URL checks for Reuters, AP and The Guardian, preserving social post links.")

        let rights = "https://www.nasa.gov/nasa-brand-center/images-and-media/"
        let text = ["An independent paragraph.", "The next paragraph."]
        let payload: [String: Any] = ["byline":"Writer","license":"NASA Media Usage Guidelines","licenseURL":rights,
                                      "paragraphs":[allowed.title,allowed.brief]+text]
        let article = try media(["fullText":payload])
        let persisted = try JSONDecoder().decode(Story.self, from: JSONEncoder().encode(article))
        let copy = PublisherPage(persisted, sites: sites)?.licensed
        precondition(copy?.paragraphs == [allowed.brief] + text && copy?.repeatsLead == true)
        precondition(copy?.byline == "Writer" && copy?.licenseURL?.absoluteString == rights)
        let reading = ReadingText(article, article: copy)
        precondition(reading.sections.first == [allowed.title,allowed.brief]+text && reading.coverage == original.coverage)
        precondition(reading.translationBody == ([allowed.brief] + text).joined(separator: "\n\n"))
        precondition(ReadingText(creator).translationBody == creator.body)
        precondition(original.translationBody == allowed.brief + "\n\nSeparate summary.")
        let financial = ["Market +3%.", "Market -3%.", "12.5", "125", "US", "us", "Market +3%.",
                         allowed.title, allowed.brief, "Writer", allowed.source]
        let intact = ArticleBody(paragraphs: [allowed.source, "Writer", allowed.title, "Market   +3%."] + financial,
                                 byline: "Writer", headline: allowed.title, lead: "Market -2%.", source: allowed.source)!
        precondition(intact.paragraphs == financial && !intact.repeatsLead)
        for suffix in ["...", "…"] {
            let preview = "Markets have risen sharply"
            let exact = ArticleBody(paragraphs: [preview + " since Tuesday."], byline: "Editor", headline: "Markets",
                                    lead: preview + suffix)
            precondition(exact?.repeatsLead == true)
        }
        let changedSign = ArticleBody(paragraphs: ["The annual rate moved to -3%."], byline: "Editor",
                                      headline: "Outlook", lead: "The annual rate moved to +3%.")
        precondition(changedSign?.repeatsLead == false)
        print("Passed original quote order, punctuation, numeric signs, lead matching and full translation input.")
        let badLicense = payload.merging(["licenseURL":"https://unknown.invalid/terms"]) { _, new in new }
        let renamed = payload.merging(["license":"Public domain"]) { _, new in new }
        for malformed: Any in [badLicense, renamed, "invalid", ["byline":123]] {
            let row = try media(["fullText":malformed])
            precondition(PublisherPage(row, sites: sites)?.licensed == nil)
        }
        let brasil = try media(["source":"Agência Brasil", "kind":NSNull(), "fullText":[
            "license":"Agência Brasil · Reprodução jornalística", "licenseURL":"https://agenciabrasil.ebc.com.br/sobre",
            "byline":"Agência Brasil", "paragraphs":text]], url:"https://agenciabrasil.ebc.com.br/geral/noticia/2026-12/teste")
        precondition(PublisherPage(brasil, sites: sites)?.licensed?.paragraphs == text)
        print("Passed community and public rows with omitted kind, including attributed Agência Brasil license.")
        print("Passed licensed article round-trip, byline, license, lead deduplication, failed attachment and coverage checks.")

        let first = allowed.brief + " Additional description beyond the summary."
        let data = try JSONSerialization.data(withJSONObject:["status":"ok","byline":"Reporter","paragraphs":[first,first]+text])
        let local = reference.result(String(decoding: data, as: UTF8.self))
        guard case .ready(let detail) = local else { preconditionFailure() }
        let shown = ReadingText(allowed, article:detail)
        precondition(shown.lead.isEmpty && shown.paragraphs == [first]+text)
        let serialized = String(decoding: try JSONEncoder().encode(allowed), as:UTF8.self)
        precondition(!serialized.contains(first) && !serialized.contains("Reporter") && !serialized.contains("fullText"))
        guard case .restricted = reference.result(#"{"status":"restricted","paragraphs":["blocked"]}"#)
        else { preconditionFailure() }
        for invalid in ["invalid", #"{"status":"unavailable"}"#, #"{"status":"ok","paragraphs":[]}"#] {
            guard case .unavailable = reference.result(invalid) else { preconditionFailure() }
        }
        print("Passed device-only paragraph isolation, restricted pages, malformed output and repeated summary checks.")

        let stamp = allowed.publishedAt
        let guardianLink = "https://www.theguardian.com/football/2026/dec/23/league-report"
        func alternative(_ publisher: String, _ article: String, age: TimeInterval = 0,
                         primaryIsSport: Bool = true, hidden: Set<String> = []) throws -> ReportAddress? {
            let time = NewsDate.full.string(from: NewsDate.date(stamp)!.addingTimeInterval(-age))
            let reading = ["source":publisher, "title":"The same match", "url":article, "publishedAt":time]
            let row = try media(["source":primaryIsSport ? "BBC Sport" : "NASA", "publishedAt":stamp,
                                 "readingSources":[reading]], url:primaryIsSport ? uk : nasa)
            return PublisherPage(row, sites: sites, hidden: hidden)?.alternatives.first
        }
        let espn = "https://www.espn.com/soccer/story/_/id/1234567/league-report"
        let independent = "https://www.independent.co.uk/sport/football/league-report-b2345678.html"
        for (publisher, article) in [("The Guardian", guardianLink), ("ESPN", espn), ("The Independent", independent)] {
            let day = try alternative(publisher, article, age: 86400)
            let stale = try alternative(publisher, article, age: 86401)
            let other = try alternative(publisher, article, age: 43200, primaryIsSport: false)
            let tooOld = try alternative(publisher, article, age: 43201, primaryIsSport: false)
            precondition(day != nil && stale == nil && other != nil && tooOld == nil)
            let primary = try media(["source":publisher], url:article)
            precondition(PublisherPage(primary, sites: sites) == nil)
            let different = URL(string: article.replacingOccurrences(of:"league", with:"match"))!
            precondition(!day!.allowsDownload(different, redirectedFrom: day!.url))
            for topic in ["betting", "bet", "bets", "sportsbook", "fantasy", "odds", "live-updates",
                          "sponsored", "advertorial", "League"] {
                let unsafe = article.replacingOccurrences(of: "league", with: topic)
                let rejected = try alternative(publisher, unsafe)
                precondition(rejected == nil)
            }
            for invalid in [article + "?id=1", article + "#section", article + "/",
                            article.replacingOccurrences(of: "www.", with: "other.")] {
                let rejected = try alternative(publisher, invalid)
                precondition(rejected == nil)
            }
        }
        let invalidESPN = try alternative("ESPN", espn.replacingOccurrences(of: "1234567", with: "123"))
        let invalidIndependent = try alternative("The Independent", independent.replacingOccurrences(of: ".html", with: ""))
        precondition(invalidESPN == nil && invalidIndependent == nil)
        let unrelatedSport = try alternative("Sina News", "https://news.sina.com.cn/report", age: 43201)
        let guardianReport = try alternative("The Guardian", guardianLink)!
        let sportLink = guardianLink.replacingOccurrences(of: "/football/", with: "/sport/")
        let otherSport = try alternative("The Guardian", sportLink)
        let hiddenLink = "feed-" + LibraryDraft.digest(Data(guardianLink.utf8)).prefix(24)
        let hiddenSport = try alternative("The Guardian", guardianLink, hidden: [String(hiddenLink)])
        precondition(unrelatedSport == nil && otherSport != nil && hiddenSport == nil)
        precondition(guardianReport.allowsDownload(guardianReport.url))
        precondition(!guardianReport.allowsDownload(URL(string: sportLink)!, redirectedFrom: guardianReport.url))
        for bad in [guardianLink + "#fragment", guardianLink + "?query=1", guardianLink + "/", guardianLink + ".html",
                    guardianLink.replacingOccurrences(of:"www.", with:"media."),
                    guardianLink.replacingOccurrences(of:"/football/", with:"/world/"),
                    guardianLink.replacingOccurrences(of:"/dec/", with:"/zzz/"),
                    guardianLink.replacingOccurrences(of:"/23/", with:"/32/")] {
            let invalid = try alternative("The Guardian", bad)
            precondition(invalid == nil && !guardianReport.allowsDownload(URL(string: bad)!))
        }
        print("Passed BBC Sport time windows, exact sports links, restricted topics and primary Bluesky rules.")
        let bbc = ["source":"BBC News", "title":"Another account of this event",
                   "url":"https://www.bbc.com/news/articles/same-event", "publishedAt":stamp]
        let sinaReport = ["source":"Sina News", "title":"媒体关于同一事件的另一篇报道",
                          "url":"https://news.sina.com.cn/w/2026-12-22/doc-example.shtml", "publishedAt":stamp]
        let second = try media(["readingSources":[bbc, sinaReport]])
        let roundTrip = try JSONDecoder().decode(Story.self, from: JSONEncoder().encode(second))
        let candidates = PublisherPage(roundTrip, sites: sites)!
        precondition(candidates.alternatives.map(\.source) == ["BBC News", "Sina News"])
        let hiddenID = "feed-" + LibraryDraft.digest(Data(bbc["url"]!.utf8)).prefix(24)
        precondition(PublisherPage(roundTrip, sites: sites, hidden: [hiddenID])?.alternatives.map(\.source) == ["Sina News"])
        precondition(PublisherPage(roundTrip, sites: sites, hidden: [roundTrip.id]) == nil)
        let unrelated = try media(["related":[bbc]])
        precondition(PublisherPage(unrelated, sites: sites)!.alternatives.isEmpty)
        for fields in [
            ["source":"NASA","url":nasa], ["source":"Spoofed"], ["title":"  "], ["title":"<link>"],
            ["publishedAt":"unknown"], ["publishedAt":NewsDate.full.string(from: Date().addingTimeInterval(300))],
            ["publishedAt":NewsDate.full.string(from: Date().addingTimeInterval(-44_000))],
            ["url":"http://www.bbc.com/news/latest"], ["url":"https://www.bbc.com.test/news/fake"],
            ["url":"https://www.bbc.com/profile/account"], ["url":"https://www.bbc.com/%75sers/id"],
            ["url":"https://www.bbc.com/news%2Fprofile/user"], ["url":"https://www.bbc.com/news/latest?target=x"],
            ["url":"https://www.bbc.com/redirect/sub"], ["url":"https://members.bbc.com/news/private"],
            ["source":"The Guardian","url":"https://www.theguardian.com/abc"],
            ["platform":"Bluesky"], ["owner":"reader"], ["url":"https://name:token@www.bbc.com/news/latest"]
        ] {
            let bad = bbc.merging(fields) { _, new in new }
            let record = try media(["readingSources":[bad, sinaReport]])
            precondition(PublisherPage(record, sites: sites)!.alternatives.map(\.source) == ["Sina News"])
        }
        for invalid: Any in [[bbc, bbc, sinaReport], "not an array", [["url":42]], [false]] {
            let record = try media(["readingSources":invalid])
            precondition(PublisherPage(record, sites: sites)!.alternatives.isEmpty)
        }
        let duplicate = try media(["readingSources":[bbc, bbc]])
        precondition(PublisherPage(duplicate, sites: sites)!.alternatives.count == 1)
        let mixed = try media(["readingSources":[["url":42], bbc] as [Any]])
        precondition(PublisherPage(mixed, sites: sites)!.alternatives.map(\.source) == ["BBC News"])
        let alternateUN = try media(["readingSources":[["source":"UN News", "title":"United Nations report",
                                                       "url":canonicalUN, "publishedAt":stamp]]])
        precondition(PublisherPage(alternateUN, sites: sites)!.alternatives.count == 1)
        precondition(PublisherPage(alternateUN, sites: sites, hidden:[unRow.id])!.alternatives.isEmpty)
        let wrappedUN = try media(["readingSources":[["source":"UN News", "title":"United Nations report",
                                                     "url":un, "publishedAt":stamp]]])
        precondition(PublisherPage(wrappedUN, sites: sites)!.alternatives.first?.url.absoluteString == canonicalUN)
        precondition(PublisherPage(wrappedUN, sites: sites, hidden:[canonicalRow.id])!.alternatives.isEmpty)
        let flagged = try media(["readingSources":[bbc], "review":["sourceStatus":"matched","status":"flagged",
                                                                   "safety":"passed","reason":""]])
        precondition(PublisherPage(flagged, sites: sites) == nil)
        print("Passed same-event metadata validation, maximum two sources, publisher boundaries, time and cache checks.")

        let short = String(decoding: data, as: UTF8.self)
        guard case .ready = candidates.result(short),
              case .unavailable = candidates.result(short, for: candidates.alternatives[0]) else { preconditionFailure() }
        let front = try media(["ranking":["language":"en","home":true]])
        let global = PublisherPage(front, sites: sites)!
        guard case .unavailable = global.result(short) else { preconditionFailure() }
        let englishTop = try media(["englishRank":1, "readingSources":[bbc]])
        guard case .unavailable = PublisherPage(englishTop, sites:sites)!.result(short) else { preconditionFailure() }
        func output(_ paragraphs: [String]) throws -> String {
            let result: [String: Any] = ["status":"ok","byline":"Reporter","paragraphs":paragraphs]
            return String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self)
        }
        func lines(_ character: String, count: Int) -> [String] {
            (1...3).map { String($0) + String(repeating: character, count: count - 1) }
        }
        let english = lines("a", count: 217)
        let chinese = lines("中", count: 74)
        let json = try output(english)
        let secondJSON = try output(chinese)
        for invalid in [lines("中", count: 73), lines("a", count: 216), Array(repeating: english[0], count: 4)] {
            guard case .unavailable = global.result(try output(invalid)) else { preconditionFailure() }
        }
        print("Passed headline body checks for short pages, repeated paragraphs, Chinese and Latin thresholds.")
        var attempts = [String]()
        let fallback = await candidates.read { report in
            attempts.append(report.source)
            if report == candidates.primary { return candidates.result(short) }
            if report.source == "BBC News" { return .restricted }
            return candidates.result(short, for: report)
        }
        guard case .ready(let retained) = fallback else { preconditionFailure() }
        precondition(attempts == ["NASA","BBC News","Sina News"] && retained == detail && retained.alternate == nil)
        print("Passed ordinary story short primary restoration after restricted and incomplete alternatives.")
        attempts = []
        let outcome = await candidates.read { report in
            attempts.append(report.source)
            if report == candidates.primary { return .restricted }
            return candidates.result(json, for: report)
        }
        guard case .ready(let fromBBC) = outcome else { preconditionFailure() }
        precondition(attempts == ["NASA","BBC News"] && fromBBC.alternate == candidates.alternatives[0])
        let showing = ReadingText(second, article: fromBBC)
        precondition(showing.lead.isEmpty && showing.alternate?.url.absoluteString == bbc["url"])
        precondition(showing.alternate?.publishedAt == stamp && fromBBC.byline == "Reporter")
        precondition(showing.sections[0] == [second.title] && showing.sections[1] == [bbc["title"]!]+english)
        precondition(showing.coverage == original.coverage && fromBBC.license == nil && fromBBC.licenseURL == nil)
        let overlapping = try media(["body": "BBC News · Source date\nExcerpt.\n\nSecond publisher\nSeparate summary."])
        let filtered = ReadingText(overlapping, article: fromBBC)
        precondition(filtered.coverage == original.coverage)
        precondition(filtered.translationBody == ([bbc["title"]!] + english).joined(separator: "\n\n"))
        let longText = (0..<275).map { "Report paragraph \($0). " + String(repeating: "a", count: 100) + "." }
        guard case .ready(let longArticle) = global.result(try output(longText)) else { preconditionFailure() }
        let longRead = ReadingText(front, article: longArticle)
        precondition(longRead.paragraphs == longText && longRead.translationBody.hasSuffix(longText.last!))
        precondition(longRead.sections.first?.suffix(longText.count).elementsEqual(longText) == true)
        let longChinese = (1...90).map { String($0) + String(repeating: "新", count: 900) + "。" }
        guard case .ready(let complete) = global.result(try output(longChinese)) else { preconditionFailure() }
        precondition(complete.paragraphs == longChinese)
        let oversized = longChinese + longChinese.prefix(10)
        guard case .unavailable = global.result(try output(Array(oversized))) else { preconditionFailure() }
        print("Passed original and translation content through the last paragraph, CJK size limits and alternate credits.")
        let saved = String(decoding: try JSONEncoder().encode(second), as:UTF8.self)
        precondition(!saved.contains(english[0]) && !saved.contains("Reporter"))
        print("Passed primary restriction, first alternate, actual byline and URL, separate language and no body persistence.")
        attempts = []
        let third = await candidates.read { report in
            attempts.append(report.source)
            if report == candidates.primary { return candidates.result(short) }
            if report.source == "BBC News" { return .restricted }
            return candidates.result(secondJSON, for: report)
        }
        guard case .ready(let fromSina) = third else { preconditionFailure() }
        precondition(attempts == ["NASA", "BBC News", "Sina News"] && fromSina.alternate == candidates.alternatives[1])
        attempts = []
        let direct = await candidates.read { report in
            attempts.append(report.source)
            return candidates.result(json, for: report)
        }
        guard case .ready(let main) = direct else { preconditionFailure() }
        precondition(attempts == ["NASA"] && main.alternate == nil)
        let licensed = try media(["readingSources":[bbc],"fullText":payload])
        let cached = await PublisherPage(licensed, sites: sites)!.read { _ in preconditionFailure() }
        guard case .ready(let ready) = cached else { preconditionFailure() }
        precondition(ready == copy)
        let exhausted = await candidates.read { $0 == candidates.primary ? .restricted : .unavailable }
        guard case .restricted = exhausted else { preconditionFailure() }
        let cancelled = Task { @MainActor in
            await candidates.read { report in
                precondition(report == candidates.primary)
                withUnsafeCurrentTask { $0?.cancel() }
                return .restricted
            }
        }
        guard case .unavailable = await cancelled.value else { preconditionFailure() }
        print("Passed second alternate, primary precedence, licensed text, cancellation and exhausted source checks.")
    }
}
