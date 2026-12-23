import Foundation

extension ReaderChecks {
    static func checkPostSources() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let timestamp = NewsDate.full.string(from: now)
        let article = "feed-98141545750262974977aa4d"
        let page = "https://www.bbc.co.uk/news/articles/c3y00rpvzy8yo"
        let cases = [
            ("X", "@sama", "Sam Altman · X", "https://x.com/sama/status/2143981510456246272", "feed-8a9272c7b146f7092c44dd7c"),
            ("Truth Social", "@realDonaldTrump", "Donald J. Trump · Truth Social",
             "https://truthsocial.com/@realDonaldTrump/posts/117964800000000000", "feed-2ecd1756f8f3c610b0865931")
        ]
        for (platform, handle, source, url, id) in cases {
            let ref = ["platform": platform, "handle": handle, "source": source, "url": url,
                       "publishedAt": timestamp, "title": "View the original post"]
            let story = try story(["id": article, "url": page, "related": [ref]])
            precondition(story.visibleSources.first?.url == url && story.matchesPlatform(platform))
            precondition(story.includesPost() && !story.isSocial && story.originalLink?.absoluteString == page)
            precondition(!story.matchesPlatform(platform == "X" ? "Truth Social" : "X"))
            let media = WireItem.fromMedia(story)!
            let row: [String: Any] = [
                "id": id, "url": url, "source": source, "publishedAt": timestamp,
                "title": "Personal post on " + platform, "summary": "Reported by the publisher.",
                "topic": "国际", "region": "全球", "voice": ["id": article, "ref": ref] as [String: Any]
            ]
            func decode(_ extra: [String: Any]) throws -> WireItem {
                let data = try JSONSerialization.data(withJSONObject: row.merging(extra) { _, next in next })
                return try JSONDecoder().decode(WireItem.self, from: data)
            }
            let item = try decode([:])
            let recovered = try JSONDecoder().decode([WireItem].self, from: JSONEncoder().encode([media, item]))
            let entries = LiveEdition(origin: "live", stories: [story], top: [article], wire: recovered, now: now).wire
            precondition(entries.count == 2 && entries.first { $0.id == id }?.url.absoluteString == url)
            precondition(recovered.first?.voice == nil && recovered.last?.voice?.id == article)
            precondition(recovered.last?.byline == source + " · " + handle)
            precondition(item.sharedEntry(for: id, now: now)?.url.absoluteString == url)
            precondition(item.isHidden(by: [article]) && item.isHidden(by: [id]) && !media.isHidden(by: [id]))
            precondition(WireEntry.timeline(recovered, fallback: [], now: now.addingTimeInterval(86_400)).isEmpty)
            let tagged = try decode(["priority": "breaking"])
            precondition(!tagged.important && !tagged.breaking)
            for change in [["handle": "@other"], ["url": url + "?ref=other"],
                           ["url": url.replacingOccurrences(of: ".com/", with: ".com.evil.test/")]] {
                let bad = ref.merging(change) { _, next in next }
                let report = try Self.story(["id": article, "url": page, "related": [bad]])
                precondition(!report.matchesPlatform(platform) && report.visibleSources.isEmpty)
                let post = try decode(["voice": ["id": article, "ref": bad] as [String: Any]])
                precondition(post.sharedEntry(for: id, now: now) == nil)
            }
            for change: [String: Any] in [["url": page], ["source": "News"], ["voice": [:]]] {
                let post = try decode(change)
                precondition(WireEntry.timeline([media, post], fallback: [], now: now).map(\.id) == [article])
            }
        }
        print("Passed X and Truth Social identity, publisher attribution, source filters, wire cache and link checks.")
    }
}
