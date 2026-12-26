import Foundation

@main
struct ReaderChecks {
    private static let now = Date(timeIntervalSince1970: 1_800_000_000)

    @MainActor
    static func main() async throws {
        precondition(TabID.allCases.map(\.rawValue) == ["Home", "Interests", "24h Live", "Write", "Profile"])
        let decoder = JSONDecoder()
        let hello = try decoder.decode(NewsAPI.Event.self, from: Data(#"{"type":"hello","revision":8}"#.utf8))
        precondition(hello.type == "hello" && hello.revision == 8 && hello.storyID == nil)
        let changed = try decoder.decode(NewsAPI.Event.self, from: Data(
            #"{"type":"change","revision":9,"kind":"comments","storyID":"feed-test"}"#.utf8))
        precondition(changed.kind == "comments" && changed.storyID == "feed-test" && changed.revision == 9)
        let pairing = try decoder.decode(NewsAPI.PairCode.self, from: Data(
            #"{"code":"0001234567","expiresAt":"2026-12-22T06:00:00.000Z"}"#.utf8))
        precondition(pairing.code == "0001234567" && NewsDate.date(pairing.expiresAt) != nil)
        for value in ["http://example.org", "https://user:pass@example.org", "https://example.org/?ticket=abc",
                      "https://example.org/comment", "https://project-default-rtdb.firebaseio.com"] {
            precondition(NewsAPI.validated(value) == nil)
        }
        print("Passed community event decoding, code preservation and service boundaries.")
        let store = NewsStore()
        let media = try story(["kind": "media", "url": "https://example.org/news"])
        let personal = try original()
        store.online = true
        precondition(!store.shouldPrompt(media))
        precondition(store.shouldPrompt(personal) && !store.shouldPrompt(personal))
        precondition(store.canEvaluate(personal))
        let differentReader: [String: Any] = ["id": "reader", "name": "Reader"]
        let repost = try original(["id": "share-3", "kind": "repost", "originalID": personal.id, "forwardedBy": differentReader])
        precondition(!store.shouldPrompt(repost))
        if let link = store.permalink(repost), link.scheme == "newsman" {
            precondition(link.lastPathComponent == repost.id)
        }
        for extra in [
            ["kind": "media"], ["kind": "repost"], ["forwardedBy": differentReader],
            ["submittedBy": differentReader], ["originalID": "post-1"], ["linkShared": true],
            ["url": "https://example.org/post"], ["author": ["id": store.me.id, "name": "Me"]]
        ] as [[String: Any]] {
            let item = try original(extra)
            precondition(!store.canEvaluate(item) && !store.shouldPrompt(item))
        }
        let evaluated = try original(["id": "post-voted", "vote": "yes"])
        precondition(store.canEvaluate(evaluated) && !store.shouldPrompt(evaluated))
        let corrected = try original(["correction": ["verdict": "no", "sourceURL": "https://example.org/c",
                                                    "note": "Correction", "date": NewsDate.full.string(from: now)]])
        precondition(!store.canEvaluate(corrected) && corrected.editorialCorrection?.verdict == "no")
        let old = try original(["kind": NSNull()])
        precondition(old.isOriginal)
        store.online = false
        precondition(!store.canEvaluate(personal))
        print("Passed navigation, legacy bookmarks, eligibility, correction and prompt checks.")

        let fallback = WireEntry.timeline(nil, fallback: [personal, media], now: now)
        precondition(fallback.map(\.id) == [media.id])
        precondition(WireEntry.timeline([], fallback: [media], now: now).isEmpty)
        let reports = [
            item("future", -1), item("expired", 86400), item("valid", 86399), item("current", 0),
            item("current", 100), item("duplicate-url", 200, url: "https://example.org/current"),
            item("duplicate-headline", 300, title: "News story for CURRENT!"),
            item("language", 301, language: "pt"), item("characters", 302, title: "快讯：更新公告"),
            item("unsafe", 400, url: "file:///tmp/news"), item("video", 500, title: "Watch: Today’s news"),
            item("podcast", 501, url: "https://example.org/podcasts/weekly")
        ]
        let roundTrip = try JSONDecoder().decode([WireItem].self, from: JSONEncoder().encode(reports))
        precondition(WireEntry.timeline(roundTrip, fallback: [media], now: now).map(\.id) == ["current", "valid"])
        print("Passed 24-hour window, ordering, deduplication, language, text-only and fallback checks.")

        var urgent = item("breaking", 15)
        var important = item("important", 12)
        important.priority = "important"
        urgent.priority = "breaking"
        let colored = try decoder.decode([WireItem].self, from: JSONEncoder().encode([urgent, important, item("normal", 2)]))
        let ordered = WireEntry.timeline(colored, fallback: [], now: now)
        precondition(ordered.map(\.id) == ["normal", "important", "breaking"])
        precondition(!ordered[0].report.important && ordered[1].report.important && !ordered[1].report.breaking)
        precondition(ordered[2].report.important && ordered[2].report.breaking)
        precondition(ordered[2].breaking(at: ordered[2].date.addingTimeInterval(5_399)))
        precondition(!ordered[2].breaking(at: ordered[2].date.addingTimeInterval(5_400)))
        print("Passed optional urgency, timeline order, 90-minute expiry and priority cache round trip.")

        let libraryEvent = try decoder.decode(NewsAPI.Event.self, from: Data(
            #"{"type":"change","revision":1,"kind":"library","libraryRevision":12}"#.utf8))
        precondition(libraryEvent.libraryRevision == 12 && libraryEvent.kind == "library")
        let snapshot = try decoder.decode(LibrarySnapshot.self, from: Data(
            #"{"revision":12,"topics":[],"settings":{"autoRefresh":false},"bookmarks":[],"draftVersion":9,"draft":null,"history":[]}"#.utf8))
        precondition(snapshot.topics == [] && snapshot.draft == nil && snapshot.draftVersion == 9)
        precondition(snapshot.settings["autoRefresh"] == false && snapshot.settings["cacheNews"] == nil)
        let bytes = Data("abc".utf8)
        let photo = DraftPicture(data: bytes, caption: "Field")
        let draft = ComposerDraft(text: Manuscript(title: " Report ", body: "  Text\n "), topic: "国际",
                                  format: .long, country: "US", pictures: [photo], autoFormat: false)
        let encoded = try JSONEncoder().encode(LibraryDraft(draft))
        let roundTripDraft = try decoder.decode(LibraryDraft.self, from: encoded)
        precondition(roundTripDraft == LibraryDraft(draft) && roundTripDraft.body == "  Text\n ")
        precondition(roundTripDraft.pictures.first?.hash == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        precondition(!String(decoding: encoded, as: UTF8.self).contains(photo.id.uuidString))
        precondition(LibraryDraft(ComposerDraft()) == nil)
        let oversized = ComposerDraft(text: Manuscript(title: " Report ", body: String(repeating: "🌐", count: 32_001)))
        precondition(LibraryDraft(oversized)?.fitsCloud == false)
        print("Passed cloud snapshot, explicit clear, draft metadata, UTF-16 bounds and photo digest checks.")
        try await checkRouting()
        try await checkPublisherReading()
        try checkHighlights()
        try checkPersonalization()
        try checkNotifications()
        try checkLiveEdition()
        try checkPostSources()
        try checkMedia()
        try checkArticleLanguageAndPhotos()
        checkTerminology()
        checkWireFilters()
        try checkTopics()
        try checkRanking()
        checkSharing()

        // Optional local cache readback. Report counts only.
        for file in CommandLine.arguments.dropFirst() {
            struct Cache: Decodable {
                let wire: [WireItem]?
                let news: [Story]
                let syncedAt: Date
                let top: [String]
                let editionOrigin: String?
            }
            let data = try Data(contentsOf: URL(fileURLWithPath: file))
            let cache: Cache
            if let feed = try? JSONDecoder().decode(Feed.self, from: data) {
                cache = Cache(wire: feed.wire, news: feed.stories, syncedAt: NewsDate.date(feed.updatedAt)!,
                              top: feed.top.map(\.id), editionOrigin: feed.editionOrigin)
            } else {
                cache = try JSONDecoder().decode(Cache.self, from: data)
            }
            let edition = LiveEdition(origin: cache.editionOrigin, stories: cache.news, top: cache.top,
                                      wire: cache.wire, now: cache.syncedAt)
            let paths = edition.stories.filter { $0.owner == nil }.compactMap(\.imageURL)
            precondition(paths.count == Set(paths).count)
            precondition(edition.stories.allSatisfy { $0.imageCredit?.lowercased().hasPrefix("file photo") != true })
            print("Live edition retained \(edition.stories.count) of \(cache.news.count) stories and \(edition.topIDs.count) home IDs, with \(paths.count) distinct covers.")
            for english in [true, false] {
                let home = LiveEdition.home(stories: edition.stories, topIDs: edition.topIDs,
                                            preferEnglish: english, now: cache.syncedAt)
                let ranks = home.compactMap(\.englishRank)
                if english {
                    precondition(ranks == ranks.sorted())
                } else {
                    precondition(home.map(\.id) == edition.topIDs.filter { id in home.contains { $0.id == id } })
                }
                let type = english ? "English" : "Global"
                print("\(type) Top 10 retained \(home.count) ranks, \(home.compactMap(\.imageURL).count) covers, \(home.filter { $0.ranking?.version == 3 }.count) trend rankings.")
            }
            let rows = edition.wire
            precondition(!rows.isEmpty && Set(rows.map(\.id)).count == rows.count)
            precondition(zip(rows, rows.dropFirst()).allSatisfy { $0.date >= $1.date })
            precondition(rows.allSatisfy { $0.date <= cache.syncedAt && cache.syncedAt.timeIntervalSince($0.date) < 86400 })
            print("Confirmed \(rows.count) visible updates from \(cache.wire?.count ?? 0) wire items and \(cache.news.count) stories.")
        }
    }

    static func checkSharing() {
        let media = "feed-98141545750262974977aa4d"
        let uuid = "22222222-3333-4567-8abc-123456abcdef"
        let domain = "onair.example.invalid"
        for id in [media, "post-" + uuid, "link-" + uuid, "share-" + uuid] {
            let target = NewsLink(id: id)!
            precondition(target.publicURL?.absoluteString == "https://\(domain)/s/\(id)")
            precondition(NewsLink(target.publicURL!) == target)
            precondition(NewsLink(URL(string: "onair://story/" + id)!) == target)
            precondition(NewsLink(URL(string: "https://\(domain)/s/\(id)?tracking=1#social")!) == target)
            precondition(target.browserURL?.absoluteString == "https://\(domain)/read/\(id)")
            precondition(NewsLink(target.browserURL!) == nil)
        }
        for name in ["newsman", "newsmaker"] {
            let link = NewsLink(URL(string: name + "://story/share-3")!)!
            precondition(link.legacy && link.publicURL == nil && link.id == "share-3")
        }
        for raw in ["https://\(domain).bad/s/\(media)", "https://\(domain)@bad.com/s/\(media)",
                    "https://bad.com@\(domain)/s/\(media)", "https://\(domain):9000/s/\(media)",
                    "http://\(domain)/s/\(media)", "onair://article/" + media, "onair://story/%2F" + media,
                    "onair://story/" + media + "/comments", "onair://story/feed-1", "onair://story/share-short",
                    "https://\(domain)/s/post-\(uuid)%0a", "https://\(domain)/s//\(media)",
                    "newsman://story/../" + media, "onair://story/" + String(repeating: "x", count: 256)] {
            precondition(NewsLink(URL(string: raw)!) == nil)
        }
        let input = URL(string: "https://\(domain)/s/\(media)?a=1&b=2+c#story")!
        precondition(ShareDestination.allCases.count == 7)
        for target in ShareDestination.allCases {
            if let url = target.composer(for: input) {
                let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)!
                precondition(parts.queryItems?.count == 1 && parts.queryItems?.first?.value == input.absoluteString)
                precondition([.whatsapp, .telegram, .line].contains(target))
                precondition(target.launchURL == nil)
            } else {
                precondition([.wechat, .weibo, .x, .rednote].contains(target))
                precondition(target.launchURL != nil)
            }
            precondition(target.composer(for: URL(string: "newsman://story/share-3")!) == nil)
        }
        let page = "https://www.bbc.co.uk/news/articles/c3y00rpvzy8yo"
        precondition(item(media, 604799, url: page).sharedEntry(for: media, now: now)?.id == media)
        precondition(item(media, 604800, url: page).sharedEntry(for: media, now: now) == nil)
        precondition(item(media, -1, url: page).sharedEntry(for: media, now: now) == nil)
        precondition(item(media, 0, url: page).sharedEntry(for: "other", now: now) == nil)
        precondition(item(media, 0, url: page + "/other").sharedEntry(for: media, now: now) == nil)
        print("Passed onAir public and legacy links, browser fallback, seven handoffs, encoding and archived bulletin checks.")
    }

    static func checkTopics() throws {
        let legacy = ["国际", "财经", "科技", "社会", "文化", "体育", "健康", "环境", "科学", "生活"]
        let prior = legacy + ["政治", "金融", "游戏", "加密币"]
        let extra = ["娱乐", "动漫"]
        precondition(newsTopics == prior + extra && Set(newsTopics).count == 16)
        precondition((prior + extra).suffix(6).map(topicName) == [
            "Politics", "Finance", "Gaming", "Crypto", "Entertainment", "Anime & Manga"
        ])
        precondition(topicName("财经") == "Business")
        precondition(selectedNewsTopics(nil) == Set(newsTopics))
        precondition(selectedNewsTopics([]).isEmpty)
        precondition(selectedNewsTopics(legacy) == Set(legacy))
        precondition(selectedNewsTopics(prior) == Set(prior))
        precondition(selectedNewsTopics(["文化", "游戏"]) == ["文化", "游戏"])
        precondition(selectedNewsTopics(["娱乐", "动漫"]) == ["娱乐", "动漫"])
        precondition(selectedNewsTopics(["科技", "金融", "未知"]) == ["科技", "金融"])
        let settings = WirePushPreferences()
        precondition(settings.valid && settings.topics == newsTopics)
        var existing = settings
        for topic in (prior + extra).dropFirst(legacy.count) {
            existing.topics = extra.contains(topic) ? prior : legacy
            precondition(existing.valid)
            let draft = ComposerDraft(text: Manuscript(title: "A report", body: "Body"), topic: topic)
            precondition(draft.validationMessage == nil && LibraryDraft(draft)?.fitsCloud == true)
            let snapshot = LibrarySnapshot(revision: 1, topics: [topic], push: settings, settings: [:],
                                           bookmarks: [], draftVersion: 1, draft: LibraryDraft(draft), history: [])
            let restored = try JSONDecoder().decode(LibrarySnapshot.self, from: JSONEncoder().encode(snapshot))
            precondition(restored.topics == [topic] && restored.draft?.topic == topic && restored.push == settings)
            let payload = ["kind": "wire", "priority": "important", "topic": topic, "account": "reader",
                           "id": "feed-0123456789abcdef01234567",
                           "expiresAt": NewsDate.full.string(from: now.addingTimeInterval(60))]
            let notice = WireNotice(payload)!
            precondition(notice.canPresent(to: "reader", preferences: settings, interests: [topic], now: now))
            precondition(!notice.canPresent(to: "reader", preferences: existing, interests: [topic], now: now))
            precondition(!notice.canPresent(to: "reader", preferences: settings, interests: [], now: now))
        }
        print("Passed 16 topics, prior 10- and 14-topic preferences, draft and interest round trips, and topic-specific alerts.")
    }

    @MainActor
    static func checkPersonalization() throws {
        let key = RankingInputs.key
        precondition(key == "personalizedNews" && !LibrarySync.deviceSettingKeys.contains(key))
        let old = try JSONDecoder().decode(LibrarySnapshot.self, from: Data(
            #"{"revision":12,"settings":{},"bookmarks":[],"draftVersion":0,"history":[]}"#.utf8))
        precondition(RankingInputs(old).enabled && old.settings[key] == nil && old.supportsPersonalizedNews == nil)
        precondition(!RankingInputs.enabled(old.settings, inFlight: false))
        precondition(RankingInputs.enabled(old.settings, pending: true, inFlight: false))
        func snapshot(_ settings: [String: Bool], topics: [String]? = nil, saved: [Story] = []) -> LibrarySnapshot {
            LibrarySnapshot(revision: 13, topics: topics, push: WirePushPreferences(), settings: settings,
                            supportsPersonalizedNews: true, bookmarks: saved, draftVersion: 1, draft: nil, history: [])
        }
        let disabled = try JSONDecoder().decode(LibrarySnapshot.self, from: JSONEncoder().encode(snapshot([key: false])))
        let optOut = RankingInputs(disabled), enabled = RankingInputs(old)
        precondition(disabled.supportsPersonalizedNews == true && !optOut.enabled && optOut != enabled)
        precondition(RankingInputs(snapshot([key: true, "autoRefresh": false], topics: newsTopics)) == enabled)
        let save = try original(), another = try original(["id": "post-3"])
        precondition(RankingInputs(snapshot([:], saved: [save])) != enabled)
        precondition(RankingInputs(snapshot([:], saved: [save, another])) != RankingInputs(snapshot([:], saved: [another, save])))
        precondition(RankingInputs(snapshot([:], topics: [])) != enabled)
        precondition(RankingInputs(snapshot([key: false], topics: [], saved: [save])) == optOut)
        print("Passed account personalization defaults, explicit opt-out, edits during sync and ranking changes.")
        precondition(old.supportsDismissals == nil && old.dismissedIDs == nil && old.gemmaEditorEnabled == nil)
        let id = "feed-0123456789abcdef01234567"
        let first = try story(["kind": "media", "id": id])
        let second = try story(["kind": "media", "id": "feed-111111111111111111111111"])
        let legacy = try story(["id": id])
        precondition(legacy.canDismiss)
        let invalid = try story(["kind": "media", "id": "feed-1"])
        let repost = try original(["id": id, "kind": "repost"])
        precondition(first.canDismiss && !save.canDismiss && !invalid.canDismiss && !repost.canDismiss)
        var edits = StoryDismissals()
        edits.set(save, hidden: true)
        edits.set(invalid, hidden: true)
        precondition(edits.next == nil)
        edits.set(first, hidden: true)
        let sent = edits.next!
        let payload = sent.payload(device: "device")
        precondition(payload["dismiss"] as? String == id && payload["restore"] == nil && payload.count == 3)
        edits.set(first, hidden: false)
        edits.set(second, hidden: true)
        let stored = try JSONEncoder().encode(edits)
        var offline = try JSONDecoder().decode(StoryDismissals.self, from: stored)
        precondition(offline.ids == [second.id] && offline.next?.operationID == sent.operationID)
        offline.accept([id], revision: 14, replyTo: sent)
        let undo = offline.next!
        precondition(offline.ids == [second.id] && undo.payload(device: "device")["restore"] as? String == id)
        offline.accept([], revision: 15, replyTo: undo)
        offline.accept([second.id], revision: 16, replyTo: offline.next!)
        offline.accept([id], revision: 14)
        precondition(offline.ids == [second.id] && offline.next == nil)
        offline.accept([], revision: 17)
        precondition(offline.ids.isEmpty)
        var compact = StoryDismissals()
        compact.set(first, hidden: true)
        let firstEdit = compact.next!
        compact.set(second, hidden: true)
        compact.set(second, hidden: false)
        compact.accept([id], revision: 18, replyTo: firstEdit)
        precondition(compact.next == nil && compact.ids == [id])
        var learned = snapshot([:])
        learned.dismissedIDs = [id]
        learned.supportsDismissals = true
        learned.gemmaEditorEnabled = true
        let decoded = try JSONDecoder().decode(LibrarySnapshot.self, from: JSONEncoder().encode(learned))
        precondition(decoded.gemmaEditorEnabled == true && decoded.supportsDismissals == true && decoded.dismissedIDs == [id])
        precondition(RankingInputs(learned) != enabled)
        var optedOut = disabled
        optedOut.dismissedIDs = [id]
        precondition(RankingInputs(optedOut) == optOut)
        print("Passed media eligibility, offline swipe & undo, delayed feed, account updates and personalization opt-out.")
    }

    static func checkRanking() throws {
        func row(_ id: String, age: Double, rank: Int?, version: Int = 3, markets: Int, sources: Int) throws -> Story {
            var fields: [String: Any] = [
                "id": id, "publishedAt": NewsDate.full.string(from: now.addingTimeInterval(-age)),
                "ranking": ["version": version, "searchMarkets": markets, "recentSources": sources],
            ]
            if let rank { fields["englishRank"] = rank }
            return try story(fields)
        }
        let global = try row("newest", age: 0, rank: nil, markets: 0, sources: 1)
        let first = try row("first", age: 900, rank: 1, markets: 3, sources: 4)
        let next = try row("next", age: 45, rank: 3, markets: 0, sources: 2)
        let expired = try row("expired", age: 86400, rank: 2, markets: 1, sources: 1)
        let older = try row("older", age: 0, rank: nil, version: 2, markets: 4, sources: 2)
        let rows = [global, next, expired, first]
        let topIDs = [next.id, expired.id, global.id, first.id]
        let english = LiveEdition.home(stories: rows, topIDs: topIDs, preferEnglish: true, now: now)
        let world = LiveEdition.home(stories: rows, topIDs: topIDs, preferEnglish: false, now: now)
        precondition(english.map(\.id) == [first.id, next.id, global.id])
        precondition(world.map(\.id) == [next.id, global.id, first.id])
        for preferEnglish in [true, false] {
            let reranked = LiveEdition.home(stories: rows.reversed(), topIDs: topIDs, preferEnglish: preferEnglish, now: now)
            precondition(reranked.map(\.id) == (preferEnglish ? english : world).map(\.id))
        }
        precondition(first.ranking?.trendLabel == "Search · 3 markets")
        precondition(expired.ranking?.trendLabel == "Search · 1 market")
        precondition(next.ranking?.trendLabel == "2 sources")
        precondition(older.ranking?.trendLabel == nil && global.ranking?.trendLabel == nil)
        let roundTrip = try JSONDecoder().decode(Story.self, from: JSONEncoder().encode(first))
        precondition(roundTrip.ranking?.trendLabel == first.ranking?.trendLabel)
        print("Passed cloud ranking order, expired rank replacement, search matches and backward-compatible evidence labels.")
    }

    static func checkArticleLanguageAndPhotos() throws {
        let id = "feed-98141545750262974977aa4d"
        let article = try story(["id": id, "url": "https://www.bbc.co.uk/news/articles/c3y00rpvzy8yo"])
        let hint = ReadingLanguage.publisherHint(article)
        precondition(hint == "en")
        let user = try original()
        precondition(ReadingLanguage.publisherHint(user) == nil)
        let wrongHint = try story(["id": id, "review": ["status": "uncertain", "safety": "passed",
                                                           "sourceStatus": "unverified", "reason": ""]])
        precondition(ReadingLanguage.publisherHint(wrongHint) == nil)
        let phrase = "OpenAI and Anthropic end year with dizzying number of model rollouts"
        precondition(ReadingLanguage.source(for: phrase, hint: hint, detected: .dutch)?.languageCode == .english)
        precondition(ReadingLanguage.source(for: phrase, hint: hint, detected: nil)?.languageCode == .english)
        precondition(ReadingLanguage.source(for: "今日发布经济统计", hint: "en", detected: .simplifiedChinese)?
            .languageCode?.identifier == "zh")
        precondition(ReadingLanguage.source(for: "…", hint: nil, detected: nil) == nil)
        precondition(ReadingLanguage.target("zh-Hans-CN").script?.identifier == "Hans")
        precondition(ReadingLanguage.target("zh-Hant-TW").script?.identifier == "Hant")
        precondition(ReadingLanguage.target("zh-HK").script?.identifier == "Hant")
        precondition(ReadingLanguage.target("en-GB").languageCode == .english)
        precondition(ReadingLanguage.target("fr-FR").languageCode?.identifier == "fr")
        print("Passed publisher hints, conflicting language detection, author text and device-language variants.")

        // Check binding to the media key before handing the bytes to UIKit.
        let key = "/media/safe-0c784f29e7dc64d8d9b0e03497b89ea01cdd9ebb778d8bf20213c592eb1805cd"
        let prefix = Data([255, 216, 255, 1, 2, 3, 4])
        precondition(PublisherPhoto.matches(prefix, path: key))
        precondition(!PublisherPhoto.matches(prefix + Data([5]), path: key))
        precondition(!PublisherPhoto.matches(Data(), path: key))
        precondition(!PublisherPhoto.matches(prefix, path: String(key.dropLast()) + "e"))
        print("Passed publisher image digest and wrong-key rejection checks.")
    }

    static func checkTerminology() {
        let zh = ReadingLanguage.target("zh-CN")
        let terms = NewsTerminology(from: .init(identifier: "en-US"), to: zh)
        let house = terms.input("House votes to approve bill")
        let fuel = terms.input("France to review extending emergency fuel stock release in January")
        precondition(house == "House of Representatives votes to approve bill")
        precondition(terms.output("房屋投票批准法案", for: house) == "众议院投票批准法案")
        precondition(fuel.contains("release of emergency fuel reserves"))
        precondition(terms.output("法国释放燃料股票", for: fuel) == "法国释放燃料储备")
        precondition(terms.output("法国审查延长紧急燃料储备释放", for: fuel) == "法国评估是否延长释放应急燃料储备的期限")
        precondition(terms.output("交易假期：市场将在10个工作日关闭", for: "Trading holidays: Markets to be shut on 10 weekdays")
                     == "休市日：市场将在10个工作日休市")
        precondition(terms.output("交易假日日历", for: "Trading holiday calendar") == "休市日历")
        precondition(terms.output("商店关闭", for: "Shop closed") == "商店关闭")
        precondition(terms.input("Modem speed 9600bps") == "Modem speed 9600bps")
        let rate = terms.input("Riksbank eyes rate hike of 25bps, minutes show")
        precondition(rate == "Riksbank eyes interest rate increase of 25 basis points, meeting minutes show")
        precondition(terms.output("会议分钟显示加息25个基础点", for: rate) == "会议纪要显示加息25个基点")
        precondition(terms.output("债券产量上升", for: "Bond yields rise") == "债券收益率上升")
        precondition(terms.input("Fed cuts rates") == "Federal Reserve cuts rates")
        precondition(terms.output("美国联邦储备委员会", for: "Federal Reserve") == "美联储")
        let traditional = NewsTerminology(from: .init(identifier: "en"), to: ReadingLanguage.target("zh-HK"))
        precondition(traditional.output("房屋投票", for: house) == "眾議院投票")
        precondition(traditional.output("燃料股票", for: fuel) == "燃料儲備")
        for text in ["White House approves plan", "House prices rise", "US House sales", "US House fire",
                     "Rent rate hikes", "Fed up with delays", "Oil stocks rally on supply concerns",
                     "House of Commons votes", "Upper House votes on bill", "New York Stock Exchange"] {
            precondition(terms.input(text) == text)
        }
        precondition(terms.output("房屋投票", for: "House prices") == "房屋投票")
        for pair in [("en", "fr"), ("fr", "zh-Hans"), ("en", "ja")] {
            let skip = NewsTerminology(from: .init(identifier: pair.0), to: .init(identifier: pair.1))
            precondition(skip.input("House votes") == "House votes")
            precondition(skip.output("房屋投票", for: house) == "房屋投票")
        }
        print("Passed English to Chinese political and finance terminology, script, ambiguity and other-language checks.")
    }

    static func checkWireFilters() {
        let all = WireFilter()
        precondition(Set(WireFilter.topics) == Set(newsTopics))
        let one = all.toggling("政治"), two = one.toggling("金融")
        precondition(one.selected == ["政治"] && two.selected == ["政治", "金融"])
        precondition(WireFilter(["政治", "金融", "未知"]) == two && WireFilter(["未知"]) == all)
        precondition(WireFilter(newsTopics) == all && two.toggling(nil) == all)
        precondition(two.toggling("金融") == one && one.toggling("政治") == all)
        let entries = WireEntry.timeline([item("first", 15, topic: "金融"), item("last", 86399, topic: "政治"),
                                          item("unselected", 1)], fallback: [], now: now)
        precondition(all.visible(in: entries, at: now).count == 3)
        precondition(one.visible(in: entries, at: now).map(\.id) == ["last"])
        precondition(two.visible(in: entries, at: now).map(\.id) == ["first", "last"])
        precondition(two.visible(in: entries, at: now.addingTimeInterval(1)).map(\.id) == ["first"])
        let newEntries = WireEntry.timeline([item("stage", 1, topic: "娱乐"), item("book", 3, topic: "动漫"),
                                             item("expo", 2, topic: "文化"), item("game", 4, topic: "游戏")],
                                            fallback: [], now: now)
        let entertainment = all.toggling("娱乐")
        let both = entertainment.toggling("动漫")
        precondition(entertainment.visible(in: newEntries, at: now).map(\.id) == ["stage"])
        precondition(both.visible(in: newEntries, at: now).map(\.id) == ["stage", "book"])
        precondition(both.toggling("娱乐").visible(in: newEntries, at: now).map(\.id) == ["book"])
        precondition(WireFilter(["文化", "游戏"]).visible(in: newEntries, at: now).map(\.id) == ["expo", "game"])
        precondition(WireFilter(Array(newsTopics.prefix(14))).selected.count == 14)
        print("Passed independent Entertainment and Anime & Manga filters, separate from Culture and Gaming.")
        print("Passed independent Live topic choices, multi-select order, All reset, unknown topics and rolling expiry.")
    }

    static func checkLiveEdition() throws {
        let id = "feed-98141545750262974977aa4d"
        let url = "https://www.bbc.co.uk/news/articles/c3y00rpvzy8yo"
        let path = "/media/safe-" + String(repeating: "a", count: 64)
        func article(_ changes: [String: Any] = [:]) throws -> Story {
            let fields: [String: Any] = ["id": id, "url": url, "kind": "media", "imageURL": path,
                                        "imageCredit": "Newsroom", "imageSourceURL": url]
            return try story(fields.merging(changes) { _, new in new })
        }
        let first = try article()
        let alternate = "https://www.reuters.com/world/article"
        let credit = "Reuters"
        let reference = ["url": alternate, "source": credit, "title": "Same event",
                         "publishedAt": NewsDate.full.string(from: now)]
        let fields: [String: Any] = ["imagePublisher": credit, "imageSourceURL": alternate,
                                     "related": [reference]]
        let borrowed = try article(fields)
        precondition(borrowed.reviewed(now: now)?.coverCredit == "Reuters · Newsroom")
        precondition(borrowed.reviewed(now: now)?.imageSourceURL == alternate && borrowed.url == url)
        let saved = try JSONDecoder().decode(Story.self, from: JSONEncoder().encode(borrowed))
        precondition(saved.reviewed(now: now)?.imageURL == path)
        for invalid: [String: Any] in [
            ["related": []], ["imagePublisher": "Other"], ["imagePublisher": NSNull()],
            ["imageSourceURL": alternate + "?other"], ["related": [reference.filter { $0.key != "publishedAt" }]],
            ["related": [reference.merging(["publishedAt": "invalid"]) { _, new in new }]],
            ["related": [reference.merging(["publishedAt": NewsDate.full.string(from: now.addingTimeInterval(60))]) { _, new in new }]]
        ] {
            let bad = try article(fields.merging(invalid) { _, new in new }).reviewed(now: now)
            precondition(bad != nil && bad?.imageURL == nil && bad?.imagePublisher == nil)
        }
        print("Passed alternate publisher credit, exact URL, dated reference, cache round trip and mismatch rejection.")
        let other = try article(["id": "feed-c216a966558d0dd8f6c52fde", "url": url + "?x=2",
                                 "imageSourceURL": url + "?x=2"])
        let invalid = try [
            article(["id": "feed-demo"]), article(["url": url + "?x=1"]),
            article(["id": "feed-77fa57355e8cba250bf9a420", "url": "https://www.example.com/news/a"]),
            article(["id": "feed-b1242c1b2d660910ad264286", "url": "https://sample.test/news"]),
            article(["publishedAt": NewsDate.full.string(from: now.addingTimeInterval(1))]),
            article(["review": NSNull()])
        ]
        precondition(invalid.allSatisfy { $0.reviewed(now: now) == nil })
        let untrusted = try [
            article(["imageCredit": "File photo · Location / Commons · CC0"]),
            article(["imageCredit": " "]), article(["imageSourceURL": url + "?other"]),
            article(["imageURL": "/media/safe-short"]), article(["imageURL": "https://www.bbc.co.uk/image.jpg"])
        ]
        for row in untrusted {
            let valid = row.reviewed(now: now)!
            precondition(valid.imageURL == nil && valid.imageSourceURL == nil && valid.imageCredit == nil)
        }
        let upload = "/media/" + UUID().uuidString.lowercased()
        let personal = try original(["imageURL": upload, "pictures": [["url": upload, "caption": "Portrait"]]])
        precondition(personal.reviewed(now: now)?.imageURL == upload)
        let rows = [other, first, first, personal] + invalid
        let wire = [item("sample", 0, url: url), item(id, 3, url: url)]
        let live = LiveEdition(origin: "live", stories: rows, top: [id, id, personal.id], wire: wire, now: now)
        precondition(live.topIDs == [id] && live.stories.map(\.id) == [other.id, id, personal.id])
        precondition(live.wire.map(\.id) == [id])
        precondition(live.stories.map(\.imageURL) == [nil, path, upload])
        precondition(Story.coverIDs(in: [first, other, personal]) == [first.id, personal.id])
        for origin in ["archive", "bundle", "demo", nil] {
            let offline = LiveEdition(origin: origin, stories: rows, top: [id], wire: wire, now: now)
            precondition(offline.topIDs.isEmpty && offline.wire.isEmpty && offline.stories.map(\.id) == [personal.id])
        }
        let tomorrow = now.addingTimeInterval(86_400)
        precondition(!first.current(at: tomorrow, home: true) && first.current(at: tomorrow))
        precondition(!first.current(at: now.addingTimeInterval(7 * 86_400)))
        precondition(first.reviewed(now: now.addingTimeInterval(8 * 86_400)) != nil)
        print("Passed live-only feeds, source IDs, image provenance, duplicate suppression, author photos, cache expiry and saved stories.")
    }

    static func checkNotifications() throws {
        let decoder = JSONDecoder()
        let old = try decoder.decode(LibrarySnapshot.self, from: Data(
            #"{"revision":1,"settings":{},"bookmarks":[],"draftVersion":0,"history":[]}"#.utf8))
        precondition(old.push == nil)
        let snapshot = try decoder.decode(LibrarySnapshot.self, from: Data(
            #"{"revision":2,"settings":{},"bookmarks":[],"draftVersion":0,"history":[],"push":{"breaking":true,"important":true,"topics":["科技"],"quiet":true,"start":1320,"end":420}}"#.utf8))
        var prefs = snapshot.push!
        let roundTrip = try decoder.decode(WirePushPreferences.self, from: JSONEncoder().encode(prefs))
        precondition(roundTrip == prefs && prefs.valid)
        precondition(!prefs.muted(at: 1319) && prefs.muted(at: 1320) && prefs.muted(at: 0))
        precondition(prefs.muted(at: 419) && !prefs.muted(at: 420))
        let t = Date(timeIntervalSince1970: 21 * 3600)
        let here = TimeZone(secondsFromGMT: 0)!
        let there = TimeZone(secondsFromGMT: 3600)!
        precondition(prefs.allows(priority: "breaking", topic: "国际", interests: [], now: t, zone: here))
        precondition(!prefs.allows(priority: "breaking", topic: "国际", interests: [], now: t, zone: there))
        precondition(!prefs.allows(priority: "important", topic: "科技", interests: ["科技"], now: t, zone: there))
        precondition(prefs.allows(priority: "test", topic: "", interests: [], now: t, zone: there))
        precondition(prefs.allows(priority: "important", topic: "科技", interests: ["科技"], now: t, zone: here))
        precondition(!prefs.allows(priority: "important", topic: "国际", interests: ["国际"], now: t, zone: here))
        precondition(!prefs.allows(priority: "important", topic: "科技", interests: [], now: t, zone: here))
        precondition(!prefs.allows(priority: "normal", topic: "科技", interests: ["科技"], now: t, zone: here))
        prefs.start = prefs.end
        precondition(!prefs.valid)
        prefs.start = 120
        precondition(prefs.muted(at: 121) && !prefs.muted(at: 420) && !prefs.muted(at: 119))
        prefs.quiet = false
        prefs.breaking = false
        prefs.important = false
        precondition(!prefs.allows(priority: "breaking", topic: "科技", interests: ["科技"], now: t))
        precondition(!prefs.allows(priority: "important", topic: "科技", interests: ["科技"], now: t))
        let id = "feed-0123456789abcdef01234567"
        var payload = ["kind": "wire", "priority": "important", "topic": "科技", "account": "reader",
                       "id": id, "expiresAt": NewsDate.full.string(from: now.addingTimeInterval(60))]
        let notice = WireNotice(payload)!
        prefs.important = true
        precondition(notice.id == id && notice.canPresent(to: "reader", preferences: prefs, interests: ["科技"], now: now))
        precondition(!notice.canPresent(to: "other", preferences: prefs, interests: ["科技"], now: now))
        precondition(!notice.canPresent(to: "reader", preferences: prefs, interests: ["科技"], now: now.addingTimeInterval(61)))
        payload["recommendAlert"] = "false"
        precondition(WireNotice(payload) == nil)
        payload["priority"] = "breaking"
        precondition(WireNotice(payload) != nil)
        payload["id"] = "https://example.org"
        precondition(WireNotice(payload) == nil)
        payload["priority"] = "test"
        precondition(WireNotice(payload)?.id == nil)
        print("Passed push preference migration, category filtering, quiet hours, time zones and validated taps.")

        var alert = item(id, 120)
        alert.priority = "important"
        var diff = ForegroundWireDiff()
        func incoming(_ item: WireItem?) -> [WireEntry] {
            diff.update(WireEntry.timeline(item.map { [$0] } ?? [], fallback: [], now: now), now: now)
        }
        precondition(incoming(alert).isEmpty)
        alert.priority = "breaking"
        precondition(incoming(alert).count == 1)
        precondition(incoming(alert).isEmpty)
        alert.priority = "important"
        precondition(incoming(alert).isEmpty)
        diff = ForegroundWireDiff()
        precondition(incoming(nil).isEmpty && incoming(alert).count == 1)
        diff.markDelivered(alert.id)
        alert.priority = "breaking"
        precondition(incoming(alert).isEmpty)
        diff = ForegroundWireDiff()
        var muted = item("excluded-important", 20)
        muted.priority = "important"
        muted.recommendAlert = false
        let decoded = try decoder.decode(WireItem.self, from: JSONEncoder().encode(muted))
        precondition(decoded.important && decoded.recommendAlert == false)
        precondition(WireEntry.timeline([decoded], fallback: [], now: now).count == 1)
        precondition(incoming(nil).isEmpty && incoming(decoded).isEmpty)
        muted.recommendAlert = true
        precondition(incoming(muted).isEmpty)
        muted.recommendAlert = false
        muted.priority = "breaking"
        precondition(incoming(muted).count == 1)
        print("Passed local important alert filtering, timeline preservation, no replay and breaking escalation.")
        var delayed = item("late", 900)
        delayed.priority = "important"
        precondition(incoming(delayed).isEmpty)
        delayed.priority = "breaking"
        precondition(incoming(delayed).count == 1)
        print("Passed first-edition suppression, deduplication, freshness, escalation and stale-alert suppression.")
    }

    static func original(_ extra: [String: Any] = [:]) throws -> Story {
        let values: [String: Any] = ["kind": "original", "id": "post-2", "format": "short",
                                     "author": ["id": "author", "name": "Author"]]
        return try story(values.merging(extra) { _, new in new })
    }

    static func story(_ extra: [String: Any]) throws -> Story {
        let values: [String: Any] = [
            "id": "feed-1", "title": "News report for the evening", "summary": "The latest news from the city.",
            "source": "News", "topic": "国际", "region": "全球", "publishedAt": NewsDate.full.string(from: now),
            "related": [], "body": "", "ranking": ["language": "en"],
            "review": ["safety": "passed", "sourceStatus": "matched", "reason": "", "status": "uncertain"]
        ]
        let data = try JSONSerialization.data(withJSONObject: values.merging(extra) { _, new in new })
        return try JSONDecoder().decode(Story.self, from: data)
    }

    static func item(_ id: String, _ age: Double, title: String? = nil, url: String? = nil, language: String? = nil,
                     topic: String = "国际") -> WireItem {
        WireItem(id: id, title: title ?? "News story for " + id, summary: "The latest news from the city.",
                 topic: topic, region: "全球", source: "News", url: url ?? "https://example.org/" + id,
                 publishedAt: NewsDate.full.string(from: now.addingTimeInterval(-age)),
                 platform: nil, handle: nil, language: language)
    }
}
