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
        let flagged = try media(["readingSources":[bbc], "review":["sourceStatus":"matched","status":"flagged",
                                                                   "safety":"passed","reason":""]])
        precondition(PublisherPage(flagged, sites: sites) == nil)
        print("Passed same-event metadata validation, maximum two sources, publisher boundaries, time and cache checks.")

        let short = String(decoding: data, as: UTF8.self)
        guard case .unavailable = candidates.result(short) else { preconditionFailure() }
        let front = try media(["ranking":["language":"en","home":true]])
        let global = PublisherPage(front, sites: sites)!
        guard case .unavailable = global.result(short) else { preconditionFailure() }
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
