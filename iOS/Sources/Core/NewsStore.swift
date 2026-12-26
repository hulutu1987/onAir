import Foundation
import Observation

enum TabID: String, CaseIterable {
    case home = "Home"
    case interests = "Interests"
    case live = "24h Live"
    case compose = "Write"
    case profile = "Profile"
}
enum Panel: String, Identifiable {
    case profile, preferences, service, ranking, blocks, link, settings, supervisor, devices
    #if DEBUG && NEWSMAN_DEVICE
        case notificationSettings
    #endif
    var id: String { rawValue }
}
enum Route: Hashable {
    case story(String), bulletin(String)
    case search, posts, saved
}

@MainActor @Observable
final class NewsStore {
    var tab = TabID.home
    var path = [Route]()
    var panel: Panel?
    var composing = false
    var afterComposer: Panel?
    var publishedID: String?
    var videoSubmitted = false
    var notice: Notice?
    @ObservationIgnored private var feedValidator: CommunityValidator?
    @ObservationIgnored private var feedLibraryRevision: Int?
    var me = Reader.guest { didSet { feedValidator = nil } }
    var platforms = [NetworkSource]()
    var online: Bool?
    var lastError = ""
    var updating = false
    var updated: Date?
    private(set) var editionOrigin: String?
    private(set) var editionStatus: EditionStatus?
    private(set) var syncedAt: Date?
    private(set) var cloudOnly = CloudNews.shared != nil && UserDefaults.standard.bool(forKey: "cloudOnly")
    private var cloudVersion: String?
    var readOnly: Bool { cloudOnly || cloudVersion != nil }
    var hasCloud: Bool { CloudNews.shared != nil }
    var connection: String {
        if online == nil { return "Connecting" }
        if online == false { return "Disconnected" }
        if readOnly { return cloudOnly ? "Cloud edition" : "Cloud fallback" }
        return "Connected"
    }
    var clock = Date()
    var interests: Set<String> {
        didSet {
            UserDefaults.standard.set(Array(interests), forKey: "topics")
            if interests != oldValue { library?.setTopics(interests) }
        }
    }
    private(set) var api: NewsAPI
    private(set) var draftStorage = DraftStorage.local
    private(set) var library: LibrarySync?
    private(set) var accountExpired = false
    private(set) var liveConnected = false
    private(set) var discussionVersion = 0
    private(set) var changedStoryID: String?
    @ObservationIgnored private var serverRevision: Int?
    @ObservationIgnored private var liveGeneration = 0
    @ObservationIgnored private var liveRefresh: Task<Void, Never>?
    @ObservationIgnored private var profileRefresh: Task<Void, Never>?
    var syncKey: String? {
        guard api.community, !readOnly, !me.id.isEmpty, !accountExpired else { return nil }
        return me.id
    }
    private(set) var news = [Story]() { didSet { feedValidator = nil } }
    // Filter only Interests and Search. Moderation exclusions, saved articles,
    // the two home editions and 24h Live have independent rules.
    private var localDismissals = [String]()
    private var dismissalKey: String { "dismissedMedia-" + libraryKey }
    var dismissedIDs: Set<String> { library?.dismissedIDs ?? Set(localDismissals) }
    func setDismissed(_ story: Story, hidden: Bool) {
        guard story.canDismiss else { return }
        if let library {
            library.setDismissed(story, hidden: hidden)
        } else {
            localDismissals.removeAll { $0 == story.id }
            if hidden { localDismissals.insert(story.id, at: 0) }
            localDismissals = Array(localDismissals.prefix(1000))
            UserDefaults.standard.set(localDismissals, forKey: dismissalKey)
        }
    }
    private(set) var wire = [WireEntry]()
    private(set) var wireFilter = WireFilter()
    var liveReports: [WireEntry] { wireFilter.visible(in: wire, at: clock) }
    var savedWireFilter: WireFilter {
        WireFilter(UserDefaults.standard.stringArray(forKey: "wireTopics-" + libraryKey) ?? [])
    }
    func setWireFilter(_ value: WireFilter) {
        guard wireFilter != value else { return }
        wireFilter = value
        let key = "wireTopics-" + libraryKey
        if value.selected.isEmpty { UserDefaults.standard.removeObject(forKey: key) }
        else { UserDefaults.standard.set(WireFilter.topics.filter(value.selected.contains), forKey: key) }
    }
    var wireTarget: String?
    private(set) var topIDs = [String]()
    private(set) var saved = [Story]()
    private var sharedStory: Story?
    private(set) var sharedBulletin: WireEntry?
    var readingLink: NewsLink?
    var browserLink: NewsLink?
    private var hasPublicLinks: Bool { api.community || api.automaticCloud || cloudOnly }
    private var busy = Set<String>()
    @ObservationIgnored private var prompted = Set<String>()
    private var revision = 0
    private var pendingRefresh = false
    var preferEnglish = UserDefaults.standard.object(forKey: "preferEnglish") as? Bool ?? true {
        didSet {
            UserDefaults.standard.set(preferEnglish, forKey: "preferEnglish")
            if preferEnglish != oldValue { library?.setSetting("preferEnglish", preferEnglish) }
        }
    }
    var top: [Story] {
        var english = preferEnglish
        #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            // Read both real lists on the test phone without changing the
            // signed-in reader's synced language preference.
            if HomeInspection.enabled, ProcessInfo.processInfo.arguments.contains("-onair-global-audit") {
                english = false
            }
        #endif
        return LiveEdition.home(stories: news, topIDs: topIDs, preferEnglish: english, now: clock)
    }

    var usesTrendRanking: Bool { top.first?.ranking?.version == 3 }

    func advanceClock() {
        clock = Date()
        // Continue expiring cached items even when offline or automatic refresh is paused.
        if news.contains(where: { !$0.current(at: clock) }) {
            news.removeAll { !$0.current(at: clock) }
        }
    }

    var lastFetch: Date? {
        if let time = editionStatus?.lastSuccessAt.flatMap(NewsDate.date) { return time }
        return editionOrigin == "live" ? updated : nil
    }
    var newestReport: Date? { top.compactMap { NewsDate.date($0.publishedAt) }.max() }
    var editionName: String {
        if top.isEmpty { return online == false ? "Offline" : "Today" }
        guard online == true else { return "Cached" }
        guard let lastFetch else { return "Edition" }
        guard abs(clock.timeIntervalSince(lastFetch)) < 900 else { return "Delayed" }
        guard editionOrigin == "live" else { return "Edition" }
        return usesTrendRanking ? "Trending" : "Latest"
    }
    var editionDescription: String {
        guard readOnly else { return freshnessNotice }
        let source = cloudOnly ? "Cloud edition" : "Cloud fallback"
        let detail = freshnessNotice
        return source + " · Read-only" + (detail.isEmpty ? "" : "\n" + detail)
    }
    private var freshnessNotice: String {
        if online != true {
            if online == nil && syncedAt == nil { return "" }
            if !hasCloud, news.isEmpty, api.base.scheme == "http" {
                return "No live feed connected. Set your server in Profile → News service."
            }
            let date = syncedAt.map { "Last synced " + NewsDate.string($0, "MMM d, HH:mm") }
            return date ?? "Connect to load the latest news."
        }
        if editionOrigin != "live" { return "Waiting for a live edition." }
        if let lastFetch, clock.timeIntervalSince(lastFetch) >= 900 {
            return "Updates delayed. The last successful feed check was at least 15 minutes ago."
        }
        if let lastFetch, lastFetch.timeIntervalSince(clock) >= 900 { return "Check the date and time on this device." }
        return ""
    }
    var networks: [NetworkSource] {
        let names = platforms.isEmpty ? ["Sina", "X", "Truth Social", "Weibo", "TikTok", "Douyin", "RedNote", "Bluesky"]
                                      : ["X", "Truth Social"]
        let existing = Set(platforms.map(\.platform))
        return platforms + names.filter { !existing.contains($0) }.map {
            NetworkSource(platform: $0, mode: "offline", configured: false)
        }
    }
    func sourceState(_ source: NetworkSource) -> String {
        let count = news.filter { $0.forwardedBy == nil && $0.matchesPlatform(source.platform) }.count
        if online != true { return count == 0 ? "Offline" : "\(count) saved" }
        if count > 0 { return count == 1 ? "1 item" : "\(count) items" }
        return source.configured ? "No recent posts" : "Links & imports"
    }

    var myPosts: [Story] { news.filter { $0.owner?.id == me.id } }
    var status: String {
        if let date = editionStatus?.homeSince.flatMap(NewsDate.date), !topIDs.isEmpty, online == true {
            return "Edition " + NewsDate.string(date, Calendar.current.isDateInToday(date) ? "HH:mm" : "MMM d, HH:mm")
        }
        let time =
            updated.map { NewsDate.string($0, Calendar.current.isDateInToday($0) ? "HH:mm" : "MMM d, HH:mm") } ?? ""
        if updating || online == nil { return "Syncing" }
        if online == false { return "Offline" }
        if time.isEmpty { return "Refresh" }
        return editionOrigin == "live" ? "Updated " + time : "Refresh"
    }
    var server: String { api.base.absoluteString }
    private var accountScope: String? {
        if let linked = api.linkedID { return linked }
        return api.community ? UserDefaults.standard.string(forKey: "readerScope-" + server) : nil
    }
    @ObservationIgnored private var boundScope: String?
    private var saveKey: String { "bookmarks-" + server + (boundScope.map { "#" + $0 } ?? "") }
    private var libraryKey: String { LibraryDraft.digest(Data(saveKey.utf8)) }
    var highlightAccount: String {
        // The primary and each linked reader already have separate library folders.
        api.community ? libraryKey : libraryKey + "#" + me.id
    }
    // Only IDs are stored. A public fallback has no account context and must
    // not reintroduce a report that disappeared from this reader's edition.
    private var hiddenMediaKey: String { "hiddenMedia-" + libraryKey }
    private var hiddenMedia: Set<String> {
        Set(UserDefaults.standard.dictionary(forKey: hiddenMediaKey)?.keys.map { $0 } ?? [])
    }
    func publisherPage(for story: Story) -> PublisherPage? {
        PublisherPage(story, hidden: api.community ? hiddenMedia : [])
    }
    private func rememberHidden(_ ids: [String]) {
        guard api.community else { return }
        let previous = UserDefaults.standard.dictionary(forKey: hiddenMediaKey) as? [String: TimeInterval] ?? [:]
        let day = floor(Date().timeIntervalSince1970 / 86400)
        var update = previous.filter { day - $0.value <= 7 }
        for id in ids where id.range(of: #"^feed-[a-f0-9]{24}\z"#, options: .regularExpression) != nil {
            update[id] = day
        }
        if previous != update { UserDefaults.standard.set(update, forKey: hiddenMediaKey) }
    }
    private var caching: Bool { UserDefaults.standard.object(forKey: "cacheNews") as? Bool ?? true }
    var cacheBytes: Int {
        let fileSize = (try? cache.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        return fileSize + URLCache.shared.currentDiskUsage + URLCache.shared.currentMemoryUsage
    }
    func configureCache(enabled: Bool? = nil, limit: Int? = nil) {
        let on = enabled ?? caching
        let mb =
            limit
            ?? (UserDefaults.standard.integer(forKey: "cacheMB") == 0
                ? 64 : UserDefaults.standard.integer(forKey: "cacheMB"))
        URLCache.shared.diskCapacity = on ? mb * 1024 * 1024 : 0
        URLCache.shared.memoryCapacity = on ? min(mb, 16) * 1024 * 1024 : 0
        if !on { clearCache() }
    }
    func clearCache() {
        CloudNews.shared?.clearPhotos()
        URLCache.shared.removeAllCachedResponses()
        try? FileManager.default.removeItem(at: cache)
    }
    private var cache: URL { URL.cachesDirectory.appendingPathComponent("com.example.onair-media.json") }
    private func persistEdition(wireItems: [WireItem]?, afterRemoval: Bool = false) {
        guard caching, editionOrigin == "live" else { return }
        let record = Cache(
            server: server, news: news.filter { $0.owner == nil }.map { story in
                var item = story
                if let rating = story.rating {
                    item.rating = StoryRating(average: rating.average, count: rating.count, mine: nil)
                }
                return item
            }, wire: wireItems, top: topIDs, updated: updated,
            editionOrigin: editionOrigin, editionStatus: editionStatus, syncedAt: syncedAt,
            cloudVersion: cloudVersion, platforms: platforms, libraryScope: api.community ? libraryKey : nil)
        do {
            try JSONEncoder().encode(record).write(
                to: cache, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch {
            // Never restore an earlier edition after a report removed an item.
            if afterRemoval { try? FileManager.default.removeItem(at: cache) }
        }
    }
    private struct Cache: Codable {
        let server: String
        let news: [Story]
        let wire: [WireItem]?
        let top: [String]
        let updated: Date?
        let editionOrigin: String?
        let editionStatus: EditionStatus?
        let syncedAt: Date?
        let cloudVersion: String?
        let platforms: [NetworkSource]?
        // A cached story order may now reflect someone's interests.
        let libraryScope: String?
    }

    init() {
        let preferences = UserDefaults.standard
        var address = preferences.string(forKey: "service") ?? NewsAPI.local
        if let previous = NewsAPI.previousOrigin {
            if address.trimmingCharacters(in: CharacterSet(charactersIn: "/")) == previous {
                preferences.removeObject(forKey: "service")
                address = NewsAPI.local
            }
            let migration = "bookmarksMigrated-" + NewsAPI.local
            if !preferences.bool(forKey: migration) {
                let newKey = "bookmarks-" + NewsAPI.local
                if preferences.data(forKey: newKey) == nil, let old = preferences.data(forKey: "bookmarks-" + previous) {
                    preferences.set(old, forKey: newKey)
                }
                preferences.set(true, forKey: migration)
            }
        }
        api = NewsAPI(base: NewsAPI.validated(address) ?? URL(string: NewsAPI.local)!)
        interests = selectedNewsTopics(UserDefaults.standard.stringArray(forKey: "topics"))
        if api.community || NewsAPI.previousOrigin != nil { LibrarySync.preserveLegacyPreferences() }
        configureCache()
        restore()
    }

    private func restore() {
        let decoder = JSONDecoder()
        wireTarget = nil
        sharedBulletin = nil
        browserLink = nil
        me = .guest
        liveRefresh?.cancel()
        liveRefresh = nil
        profileRefresh?.cancel()
        profileRefresh = nil
        liveConnected = false
        serverRevision = nil
        feedLibraryRevision = nil
        accountExpired = false
        library?.stop()
        library = nil
        // Do not let old account routes or async profile updates leak across switches.
        prompted.removeAll()
        boundScope = accountScope
        localDismissals = UserDefaults.standard.stringArray(forKey: dismissalKey) ?? []
        wireFilter = savedWireFilter
        if let id = boundScope, UUID(uuidString: id) != nil {
            draftStorage = DraftStorage(folder: URL.applicationSupportDirectory
                .appendingPathComponent("com.example.onair/LinkedDrafts/" + id, isDirectory: true))
        } else if !api.community, NewsAPI.previousOrigin != nil {
            draftStorage = DraftStorage(folder: URL.applicationSupportDirectory
                .appendingPathComponent("com.example.onair/CustomDrafts/" + libraryKey, isDirectory: true))
        } else {
            draftStorage = .local
        }
        sharedStory = nil
        platforms = []
        online = nil
        lastError = ""
        clock = Date()
        editionOrigin = nil
        editionStatus = nil
        syncedAt = nil
        cloudVersion = nil
        saved = []
        if let data = UserDefaults.standard.data(forKey: saveKey),
           let bookmarks = try? decoder.decode([Story].self, from: data) {
            saved = bookmarks.compactMap { $0.reviewed() }
            if saved.count != bookmarks.count || saved.map(\.imageURL) != bookmarks.map(\.imageURL) {
                persistSaved()
            }
        }
        if api.community {
            library = LibrarySync(store: self, scope: libraryKey, migrate: accountScope == nil)
            library?.restore()
        }
        news = []
        topIDs = []
        wire = []
        updated = nil
        if caching, let data = try? Data(contentsOf: cache), let record = try? decoder.decode(Cache.self, from: data),
            record.libraryScope == nil || record.libraryScope == libraryKey,
            record.server == server, record.cloudVersion == nil ? !cloudOnly : (cloudOnly || api.automaticCloud)
        {
            if record.editionOrigin == "live" {
                let hidden = api.community ? hiddenMedia : []
                let restored = LiveEdition(origin: record.editionOrigin,
                    stories: record.news.filter { $0.owner == nil && !hidden.contains($0.id) },
                    top: record.top, wire: record.wire?.filter { !$0.isHidden(by: hidden) }, now: clock)
                news = restored.stories
                wire = restored.wire
                topIDs = restored.topIDs
                updated = record.updated
                editionOrigin = record.editionOrigin
                editionStatus = record.editionStatus
                syncedAt = record.syncedAt
                cloudVersion = news.isEmpty ? nil : record.cloudVersion
                platforms = record.platforms ?? []
                let removed = Set(record.news.compactMap(\.imageURL)).subtracting(news.compactMap(\.imageURL))
                for path in removed where path.hasPrefix("/media/safe-") {
                    if let url = URL(string: path, relativeTo: api.base)?.absoluteURL {
                        URLCache.shared.removeCachedResponse(for: URLRequest(url: url))
                    }
                }
                if record.news.count != news.count || record.news.map(\.imageURL) != news.map(\.imageURL)
                    || record.wire?.count != wire.count || record.top != topIDs {
                    persistEdition(wireItems: wire.map(\.report), afterRemoval: true)
                }
            } else {
                try? FileManager.default.removeItem(at: cache)
            }
        }
        api.readOnly = readOnly
    }

    func cloudPhoto(_ url: URL) async throws -> Data {
        // Only cover keys published by the cloud feed can be requested.
        guard (cloudVersion != nil || api.automaticCloud), let cloud = CloudNews.shared,
            news.contains(where: { $0.owner == nil && $0.imageURL == url.path })
        else { throw URLError(.badURL) }
        return try await cloud.photo(path: url.path, cache: caching)
    }

    func story(_ id: String) -> Story? {
        news.first { $0.id == id } ?? saved.first { $0.id == id } ?? (sharedStory?.id == id ? sharedStory : nil)
    }

    func permalink(_ story: Story) -> URL? {
        if hasPublicLinks { return NewsLink(id: story.id)?.publicURL }
        if story.editorialCorrection == nil, let source = story.originalLink { return source }
        #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            if PhonePreview.paired.matches(api.base) { return NewsLink(id: story.id, legacy: true)?.localURL }
        #endif
        if api.base.scheme == "https", NewsLink(id: story.canonical, legacy: true) != nil {
            return api.base.appendingPathComponent("read").appendingPathComponent(story.canonical)
        }
        return NewsLink(id: story.id, legacy: true)?.localURL
    }

    func permalink(_ entry: WireEntry) -> URL? {
        hasPublicLinks ? NewsLink(id: entry.id)?.publicURL : entry.url
    }

    func receiveLink(_ url: URL) {
        guard let link = NewsLink(url) else { return }
        browserLink = nil
        readingLink = link
    }

    /// The root view cancels this task for a different link or when writing a draft.
    func followLink(_ link: NewsLink) async {
        let id = link.id
        let client = api
        func active() -> Bool { !Task.isCancelled && client === api && readingLink == link && !composing }
        func showCurrent() -> Bool {
            if let item = news.first(where: { $0.id == id }) {
                // Preserve a matched publisher story if a background refresh
                // displaces it from the top stories during navigation.
                if item.owner == nil { sharedStory = item }
                path = [.story(id)]
                return true
            }
            if wire.contains(where: { $0.id == id && Date().timeIntervalSince($0.date) < 86400 }) {
                select(.live)
                wireTarget = id
                return true
            }
            return false
        }
        guard active() else { return }
        defer { if active() { readingLink = nil } }
        panel = nil
        // A custom installation must not look up public IDs on a private server.
        guard link.legacy || hasPublicLinks else { browserLink = link; return }
        if showCurrent() { return }
        if readOnly, !updating { await reload() }
        guard active() else { return }
        if showCurrent() { return }
        if !readOnly {
            let result: Story? = try? await client.call("stories/" + id)
            guard active() else { return }
            if let result, result.id == id, let checked = result.reviewed(now: Date()) {
                sharedStory = checked
                if let i = saved.firstIndex(where: { $0.id == id }) {
                    saved[i] = checked
                    persistSaved()
                }
                path = [.story(id)]
                return
            }
            if showCurrent() { return }
            if id.hasPrefix("feed-"), client.community, !readOnly {
                let report: WireItem? = try? await client.call("wire/" + id)
                guard active() else { return }
                if showCurrent() { return }
                if let entry = report?.sharedEntry(for: id, now: Date()), !entry.report.isHidden(by: hiddenMedia) {
                    sharedBulletin = entry
                    path = [.bulletin(id)]
                    return
                }
            }
        }
        if showCurrent() { return }
        if readOnly, saved.contains(where: { $0.id == id && $0.owner == nil }) {
            path = [.story(id)]
        } else if link.browserURL != nil {
            browserLink = link
        } else {
            notice = Notice("This story is unavailable on the current service.")
        }
    }

    func open(_ story: Story) { path.append(.story(story.id)) }
    func select(_ tab: TabID) {
        if tab == .compose {
            composing = true
            return
        }
        path.removeAll()
        self.tab = tab
    }
    func requestVerification() { panel = .profile }
    func isSaved(_ story: Story) -> Bool { saved.contains { $0.id == story.id } }
    private func persistSaved() {
        UserDefaults.standard.set(try? JSONEncoder().encode(saved), forKey: saveKey)
    }
    func installLibrary(bookmarks: [Story], topics: [String], settings: [String: Bool]) {
        saved = bookmarks.compactMap { $0.reviewed() }
        persistSaved()
        let selected = selectedNewsTopics(topics)
        if interests != selected { interests = selected }
        preferEnglish = settings["preferEnglish"] ?? true
        for key in LibrarySync.deviceSettingKeys where key != "preferEnglish" {
            let value = settings[key] ?? true
            if UserDefaults.standard.object(forKey: key) as? Bool != value {
                UserDefaults.standard.set(value, forKey: key)
            }
        }
    }

    func toggleSave(_ story: Story) {
        let adding = !isSaved(story)
        if adding { saved.insert(story, at: 0) } else { saved.removeAll { $0.id == story.id } }
        library?.bookmark(story, adding: adding)
        persistSaved()
    }

    func setCloudOnly(_ enabled: Bool) async {
        guard hasCloud, enabled != cloudOnly else { return }
        await changeService(api.base, cloudOnly: enabled)
    }

    func changeService(_ url: URL, cloudOnly: Bool = false) async {
        guard !DistributionPolicy.isPublic || (url == DistributionPolicy.server && !cloudOnly) else { return }
        #if canImport(UIKit)
            await WireNotifications.shared.disconnect(from: api)
        #endif
        revision += 1
        api.readOnly = true
        self.cloudOnly = cloudOnly && hasCloud
        UserDefaults.standard.set(self.cloudOnly, forKey: "cloudOnly")
        api = NewsAPI(base: url)
        if url.absoluteString == NewsAPI.local {
            UserDefaults.standard.removeObject(forKey: "service")
        } else {
            UserDefaults.standard.set(url.absoluteString, forKey: "service")
        }
        restore()
        updating = false
        await reload()
    }

    func linkDevice(_ code: String, recovery: Bool = false) async throws {
        let client = api
        try await client.linkDevice(code: code, recovery: recovery)
        guard client === api else { return }
        path.removeAll()
        await changeService(client.base)
    }

    func returnToDevice() async throws {
        try api.returnToDevice()
        path.removeAll()
        await changeService(api.base)
    }

    func resetExpiredSession() async throws {
        guard api.community, accountExpired else { return }
        if api.linkedID != nil {
            try await returnToDevice()
        } else {
            // A replacement session must never inherit another reader’s offline changes.
            UserDefaults.standard.set(UUID().uuidString, forKey: "readerScope-" + server)
            api.signOut()
            path.removeAll()
            await changeService(api.base)
        }
    }

    func reload() async {
        guard !updating else {
            pendingRefresh = true
            return
        }
        pendingRefresh = false
        updating = true
        let client = api
        let start = revision
        defer {
            if client === api {
                updating = false
                if pendingRefresh { Task { await self.reload() } }
            }
        }
        do {
            let feed: Feed
            let version: String?
            var nextValidator: CommunityValidator?
            if DistributionPolicy.isPublic {
                let validator = !news.isEmpty && feedValidator?.account == me.id ? feedValidator : nil
                let response = try await client.fetchFeed(previous: validator)
                guard client === api, revision == start, !Task.isCancelled else { return }
                switch response {
                case .current(let prior):
                    guard feedValidator?.tag == prior.tag, me.id == prior.account else { pendingRefresh = true; return }
                    accountExpired = false
                    online = true
                    lastError = ""
                    advanceClock()
                    syncedAt = clock
                    library?.refresh(prior.libraryRevision)
                    return
                case .edition(let value, let validator):
                    guard let time = NewsDate.date(value.updatedAt),
                          time >= (updated ?? .distantPast), time <= Date().addingTimeInterval(30)
                    else { throw URLError(.cannotParseResponse) }
                    feed = value
                    nextValidator = validator
                    accountExpired = false
                    version = nil
                }
            } else if let cloud = CloudNews.shared, cloudOnly || client.automaticCloud {
                var localFeed: Feed?
                if !cloudOnly {
                    do {
                        if client.community {
                            let validator = !readOnly && !news.isEmpty && feedValidator?.account == me.id
                                ? feedValidator : nil
                            let response = try await client.fetchFeed(previous: validator)
                            guard client === api, revision == start, !Task.isCancelled else { return }
                            switch response {
                            case .current(let prior):
                                guard feedValidator?.tag == prior.tag, me.id == prior.account, !readOnly else {
                                    pendingRefresh = true
                                    return
                                }
                                accountExpired = false
                                online = true
                                lastError = ""
                                advanceClock()
                                syncedAt = clock
                                library?.refresh(prior.libraryRevision)
                                return
                            case .edition(let value, let validator):
                                guard let time = NewsDate.date(value.updatedAt),
                                      time >= (updated ?? .distantPast), time <= Date().addingTimeInterval(30)
                                else { throw URLError(.cannotParseResponse) }
                                localFeed = value
                                nextValidator = validator
                            }
                        } else {
                            localFeed = try await client.call("feed")
                        }
                        if client === api { accountExpired = false }
                    } catch NewsAPI.APIError.expired {
                        guard client === api, revision == start else { return }
                        accountExpired = true
                        feedValidator = nil
                        if client.community { throw NewsAPI.APIError.expired }
                    } catch CommunityRouting.Failure.denied {
                        guard client === api, revision == start else { return }
                        feedValidator = nil
                        throw CommunityRouting.Failure.denied
                    } catch {
                        try Task.checkCancellation()
                        guard client === api, revision == start else { return }
                    }
                }
                if let localFeed {
                    feed = localFeed
                    version = nil
                } else {
                    let remote = try await cloud.refresh(previous: cloudVersion, minimum: updated)
                    guard client === api, revision == start, !Task.isCancelled else { return }
                    guard let remote else {
                        online = true
                        lastError = ""
                        advanceClock()
                        syncedAt = clock
                        return
                    }
                    feed = remote.feed
                    version = remote.version
                }
            } else {
                feed = try await client.call("feed")
                version = nil
            }
            guard client === api, revision == start, !Task.isCancelled else { return }
            if version == nil, client.community {
                if let linked = client.linkedID, linked != feed.me.id {
                    accountExpired = true
                    throw NewsAPI.APIError.expired
                }
                if boundScope != accountScope {
                    // A keychain read may succeed only after the first unlock.
                    // Bind the revealed session to its own files before syncing.
                    composing = false
                    path.removeAll()
                    restore()
                }
                if client.linkedID == nil, library?.belongsTo(feed.me.id) == false {
                    // Keychain state can change independently of app data. Keep
                    // the old reader’s files isolated from any new primary session.
                    composing = false
                    path.removeAll()
                    UserDefaults.standard.set(feed.me.id, forKey: "readerScope-" + server)
                    restore()
                }
            }
            cloudVersion = version
            serverRevision = feed.revision
            feedLibraryRevision = feed.libraryRevision
            client.readOnly = readOnly
            online = true
            lastError = ""
            clock = Date()
            if !readOnly, let suppressed = feed.hiddenMediaIDs { rememberHidden(suppressed) }
            let hidden = readOnly && client.community ? hiddenMedia : []
            let fresh = LiveEdition(origin: feed.editionOrigin, stories: feed.stories.filter { !hidden.contains($0.id) },
                                    top: feed.top.map(\.id), wire: feed.wire?.filter { !$0.isHidden(by: hidden) }, now: clock)
            news = fresh.stories
            platforms = feed.platforms ?? []
            me = readOnly ? .guest : feed.me
            updated = NewsDate.date(feed.updatedAt)
            editionOrigin = feed.editionOrigin
            editionStatus = feed.editionStatus
            syncedAt = clock
            wire = fresh.wire
            topIDs = fresh.topIDs
            if !readOnly, !news.isEmpty, editionOrigin == "live" { feedValidator = nextValidator }
            persistEdition(wireItems: wire.map(\.report))
            // Cloud editions deliberately omit personal posts, votes and drafts.
            // Never interpret that omission as account activity or deletion.
            guard !readOnly else { return }
            library?.applyDismissals(from: feed)
            library?.refresh(feed.libraryRevision)
            saved = saved.compactMap { savedPost in
                news.first { $0.id == savedPost.id } ?? (library != nil || savedPost.owner == nil ? savedPost : nil)
            }
            persistSaved()
        } catch {
            guard client === api, !Task.isCancelled else { return }
            if case NewsAPI.APIError.expired = error { accountExpired = true; feedValidator = nil }
            online = false
            lastError = error.localizedDescription
        }
    }

    // WebSocket events invalidate the reader's own view. Never trust other readers' payloads.
    func syncCommunity() async {
        guard let account = syncKey else { return }
        let client = api
        liveGeneration += 1
        let generation = liveGeneration
        var retry = 1
        var lastCheck = Date.distantPast
        defer { if generation == liveGeneration { liveConnected = false } }
        while !Task.isCancelled, syncKey == account, api === client, liveGeneration == generation {
            do {
                try await client.listen { [weak self] event in
                    guard let self, self.liveGeneration == generation, self.api === client,
                          self.syncKey == account else { return }
                    self.liveConnected = true
                    self.receive(event)
                    retry = 1
                }
            } catch {}
            guard !Task.isCancelled, client === api, syncKey == account, generation == liveGeneration else { return }
            liveConnected = false
            if Date().timeIntervalSince(lastCheck) >= 8 {
                lastCheck = Date()
                do {
                    let changed: NewsAPI.Revision = try await client.call("revision")
                    guard !Task.isCancelled, client === api, generation == liveGeneration else { return }
                    library?.refresh(changed.libraryRevision)
                    if changed.revision != serverRevision {
                        receive(NewsAPI.Event(type: "change", revision: changed.revision, kind: nil, storyID: nil))
                    }
                } catch NewsAPI.APIError.expired {
                    if client === api, !Task.isCancelled { await reload() }
                } catch {}
            }
            do { try await Task.sleep(for: .seconds(retry)) } catch { return }
            retry = min(16, retry * 2)
        }
    }

    private func receive(_ event: NewsAPI.Event) {
        let hello = event.type == "hello"
        if hello || event.kind == "library" || event.libraryRevision != nil {
            library?.refresh(hello ? nil : event.libraryRevision)
        }
        if event.kind == "library" { return }
        let gap = serverRevision.map { event.revision != $0 && event.revision != $0 + 1 } ?? true
        let needsCatchUp = event.revision != serverRevision || online != true
        serverRevision = event.revision
        let commentsOnly = !hello && !gap && event.kind == "comments" && online == true
        changedStoryID = commentsOnly ? event.storyID : nil
        discussionVersion += 1
        guard !hello || needsCatchUp else { return }
        let client = api
        if commentsOnly {
            // Comments may also change the creator's participation rewards.
            guard me.verified else { return }
            profileRefresh?.cancel()
            profileRefresh = Task { [weak self] in
                guard let self else { return }
                defer { if !Task.isCancelled, client === self.api { self.profileRefresh = nil } }
                do {
                    try await Task.sleep(for: .milliseconds(120))
                    let stamp = self.revision
                    let profile: Reader = try await client.call("me")
                    guard !Task.isCancelled, client === self.api, profile.id == self.me.id,
                          stamp == self.revision else { return }
                    self.me = profile
                } catch {}
            }
            return
        }
        scheduleFeedReload()
    }

    // Both library writes and changes from another device arrive here after
    // acceptance. Ignore a snapshot already reflected in the current feed.
    func refreshRankedFeed(after libraryRevision: Int) {
        guard syncKey != nil, (feedLibraryRevision ?? -1) < libraryRevision else { return }
        revision += 1 // Discard an older request even if it finishes before the debounce.
        scheduleFeedReload()
    }

    private func scheduleFeedReload() {
        guard liveRefresh == nil else { return }
        let client = api
        liveRefresh = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
            guard let self, client === self.api else { return }
            self.liveRefresh = nil
            await self.reload()
        }
    }

    func loadArchived(_ id: String) async {
        guard online == true, !readOnly, !news.contains(where: { $0.id == id }) else { return }
        let client = api
        do {
            let fresh: Story = try await client.call("stories/\(id)")
            guard client === api, !readOnly else { return }
            guard fresh.id == id, let checked = fresh.reviewed(now: Date()) else { return }
            if sharedStory?.id == id { sharedStory = checked }
            if let i = saved.firstIndex(where: { $0.id == id }) { saved[i] = checked }
        } catch NewsAPI.APIError.unavailable {
            guard client === api, !readOnly else { return }
            if sharedStory?.id == id { sharedStory = nil }
            saved.removeAll { $0.id == id }
        } catch { return }
        persistSaved()
    }

    func run(_ work: () async throws -> Void) async {
        do { try await work() } catch { if !Task.isCancelled { notice = Notice(error.localizedDescription) } }
    }

    private func apply(_ result: Story) {
        revision += 1
        func update(_ s: Story) -> Story {
            guard s.canonical == result.canonical else { return s }
            var changed = s
            if s.isOriginal && result.isOriginal {
                changed.yes = result.yes
                changed.no = result.no
                changed.oversight = result.oversight
                changed.vote = result.vote
            }
            changed.correction = result.editorialCorrection
            changed.hasReposted = result.hasReposted
            return changed
        }
        if let sharedStory { self.sharedStory = update(sharedStory) }
        news = news.map(update)
        saved = saved.map(update)
        persistSaved()
    }

    func canEvaluate(_ story: Story) -> Bool {
        story.isOriginal && story.author?.id != me.id && story.editorialCorrection == nil
            && !readOnly && online == true && story.review?.safety == "passed"
    }

    func canRate(_ story: Story) -> Bool {
        !me.id.isEmpty && online == true && !readOnly && !accountExpired &&
            story.review?.safety == "passed" && story.editorialCorrection?.verdict != "no" && !story.ownReport(me.id)
    }

    func rate(_ story: Story, score: Int) async throws {
        guard canRate(story), (1...10).contains(score), story.rating?.mine != score else { return }
        let client = api, reader = me.id
        let result: StoryRating = try await client.call("stories/\(story.id)/rating", "POST", ["score": score])
        guard client === api, me.id == reader, !readOnly else { throw CancellationError() }
        guard result.valid, result.mine == score else { throw URLError(.badServerResponse) }
        revision += 1
        func update(_ row: Story) -> Story {
            guard row.canonical == story.canonical else { return row }
            var updated = row
            updated.rating = result
            return updated
        }
        if let sharedStory { self.sharedStory = update(sharedStory) }
        news = news.map(update)
        saved = saved.map(update)
        persistSaved()
    }

    func shouldPrompt(_ story: Story) -> Bool {
        canEvaluate(story) && story.vote == nil && story.oversight?.myVerdict == nil
            && prompted.insert(story.id).inserted
    }

    func vote(_ story: Story, _ value: String) async {
        guard canEvaluate(story), busy.insert(story.canonical).inserted else { return }
        defer { busy.remove(story.canonical) }
        await run {
            let fresh: Story = try await api.call("stories/\(story.id)/vote", "POST", ["vote": value])
            apply(fresh)
        }
    }

    func verdict(_ story: Story, _ vote: String) async {
        guard canEvaluate(story), story.oversight?.eligible == true,
            busy.insert(story.canonical).inserted else { return }
        defer { busy.remove(story.canonical) }
        await run {
            let fresh: Story = try await api.call("stories/\(story.id)/verdict", "POST", ["vote": vote])
            apply(fresh)
            await reload()
        }
    }
    func repost(_ story: Story) async {
        guard me.verified else {
            requestVerification()
            return
        }
        guard busy.insert(story.canonical).inserted else { return }
        defer { busy.remove(story.canonical) }
        await run {
            let post: Story = try await api.call("stories/\(story.id)/repost", "POST", [:])
            apply(post)
            if self.story(post.id) == nil { news.insert(post, at: 0) }
            await reload()
        }
    }

    func shareLink(url: String, handle: String, date: Date, topic: String, title: String, summary: String)
        async throws
    {
        let result: Story = try await api.call(
            "links", "POST",
            [
                "url": url, "handle": handle, "publishedAt": NewsDate.full.string(from: date), "topic": topic,
                "title": title, "summary": summary,
            ])
        revision += 1
        if story(result.id) == nil { news.insert(result, at: 0) }
        await reload()
        select(.interests)
        open(result)
    }

    func publish(
        _ title: String, _ body: String, _ topic: String, _ format: NewsFormat, _ pictures: [DraftPicture],
        _ country: String, _ video: DraftVideo?
    )
        async throws
    {
        guard me.verified else { throw Notice("Verify your profile before publishing.") }
        let images = pictures.map { ["data": $0.data.base64EncodedString(), "caption": $0.caption] }
        var payload: [String: Any] = [
            "title": title, "body": body, "topic": topic,
            "format": format.rawValue, "pictures": images, "country": country,
        ]
        let client = api, reader = me.id
        if let video {
            struct Submission: Decodable { let id: String; let pendingVideo: Bool }
            payload["videoID"] = try await client.videoID(for: video)
            guard client === api, me.id == reader, me.verified else { throw CancellationError() }
            let reply: Submission = try await client.call("stories", "POST", payload)
            guard client === api, me.id == reader else { throw CancellationError() }
            guard reply.pendingVideo && !reply.id.isEmpty else { throw URLError(.badServerResponse) }
            videoSubmitted = true
            return
        }
        let result: Story = try await client.call("stories", "POST", payload)
        guard client === api, me.id == reader else { throw CancellationError() }
        revision += 1
        news.insert(result, at: 0)
        publishedID = result.id
        await reload()
    }

    func submit(name: String, contact: String, avatar: Data) async throws {
        me = try await api.call(
            "profile", "PUT",
            [
                "name": name, "contact": contact,
                "avatar": avatar.base64EncodedString(), "declaration": true,
            ])
        revision += 1
    }

    func moderate(path: String, method: String, body: [String: Any] = [:], removed: Story? = nil) async throws {
        let _: NewsAPI.Receipt = try await api.call(path, method, body)
        revision += 1
        if let removed {
            if path.hasSuffix("/report") { rememberHidden([removed.id]) }
            saved.removeAll { $0.id == removed.id || $0.originalID == removed.id }
            if sharedStory?.id == removed.id { sharedStory = nil }
            news.removeAll { $0.id == removed.id || $0.originalID == removed.id }
            topIDs.removeAll { $0 == removed.id }
            wire.removeAll { $0.id == removed.id || $0.report.voice?.id == removed.id }
            persistEdition(wireItems: wire.map(\.report), afterRemoval: true)
            persistSaved()
        }
        await reload()
    }

    func deleteAccount() async throws {
        let _: NewsAPI.Receipt = try await api.call("account", "DELETE", [:])
        revision += 1
        HighlightArchive.erase(account: highlightAccount)
        UserDefaults.standard.removeObject(forKey: saveKey)
        UserDefaults.standard.removeObject(forKey: hiddenMediaKey)
        try? FileManager.default.removeItem(at: cache)
        if let library {
            await library.erase()
            if api.linkedID == nil {
                UserDefaults.standard.set(UUID().uuidString, forKey: "readerScope-" + server)
            }
        } else { try? await draftStorage.save(ComposerDraft()) }
        api.signOut()
        await changeService(api.base)
    }
}
