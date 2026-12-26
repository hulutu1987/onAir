import CryptoKit
import Foundation
import Observation

/// Only references travel in the library. A local video UUID stays in the
/// outbox until a verified author obtains a private upload ID.
struct LibraryDraft: Codable, Equatable {
    struct Picture: Codable, Equatable {
        let hash, caption: String
    }

    let title, body, topic: String
    let format: NewsFormat
    let country: String
    let autoFormat: Bool
    let pictures: [Picture]
    var videoID: String?
    var localVideo: UUID?

    var fitsCloud: Bool {
        title.utf16.count <= 4_096 && body.utf16.count <= 64_000 && newsTopics.contains(topic)
            && (country.isEmpty || country.range(of: #"^[A-Z]{2}$"#, options: .regularExpression) != nil)
            && pictures.count <= ComposerDraft.maximumPictures && pictures.allSatisfy { $0.caption.utf16.count <= 4_096 }
    }

    static func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    init?(_ draft: ComposerDraft) {
        guard !draft.isEmpty else { return nil }
        title = draft.text.title
        body = draft.text.body
        topic = draft.topic
        format = draft.format
        country = draft.country
        autoFormat = draft.autoFormat
        pictures = draft.pictures.map { Picture(hash: Self.digest($0.data), caption: $0.caption) }
        videoID = draft.video?.videoID
        localVideo = videoID == nil ? draft.video?.id : nil
    }
}

struct DraftBackup: Codable, Identifiable {
    let version: Int
    let updatedAt: String
    let draft: LibraryDraft
    var id: Int { version }
}

struct LibrarySnapshot: Codable {
    let revision: Int
    let topics: [String]?
    let push: WirePushPreferences?
    let settings: [String: Bool]
    var supportsPersonalizedNews: Bool? = nil
    var supportsDismissals: Bool? = nil
    var dismissedIDs: [String]? = nil
    var gemmaEditorEnabled: Bool? = nil
    let bookmarks: [Story]
    let draftVersion: Int
    let draft: LibraryDraft?
    let history: [DraftBackup]
}

/// Compare only confirmed inputs. Draft edits, quiet hours and other reading
/// preferences must not cause another feed download.
struct RankingInputs: Equatable {
    static let key = "personalizedNews"
    let enabled: Bool
    private let topics: Set<String>
    private let dismissed: Set<String>
    private let bookmarks: [String] // A re-save can move an older story into the recent window.

    static func enabled(_ settings: [String: Bool], pending: Bool? = nil, inFlight: Bool? = nil) -> Bool {
        pending ?? inFlight ?? settings[key] ?? true
    }

    init(_ snapshot: LibrarySnapshot) {
        enabled = Self.enabled(snapshot.settings)
        topics = enabled ? selectedNewsTopics(snapshot.topics) : []
        dismissed = enabled ? Set(snapshot.dismissedIDs ?? []) : []
        bookmarks = enabled ? snapshot.bookmarks.map(\.id) : []
    }
}

/// A delayed feed or a lost POST response must never undo a more recent swipe.
/// Persist just IDs in the account's journal. Keep operations separate from
/// migration and drafts, so an older server can still sync the rest of the library.
struct StoryDismissals: Codable {
    struct Edit: Codable {
        let operationID: String
        let storyID: String
        let hidden: Bool

        func payload(device: String) -> [String: Any] {
            ["deviceID": device, "operationID": operationID, hidden ? "dismiss" : "restore": storyID]
        }
    }
    private var confirmed = Set<String>()
    private var revision = -1
    private var edits = [Edit]()
    var next: Edit? { edits.first }
    var ids: Set<String> {
        edits.reduce(into: confirmed) { result, edit in
            if edit.hidden { result.insert(edit.storyID) } else { result.remove(edit.storyID) }
        }
    }

    mutating func set(_ story: Story, hidden: Bool) {
        guard story.canDismiss, ids.contains(story.id) != hidden else { return }
        // The first operation could already be in flight. Coalesce subsequent
        // offline changes to this story without altering the retried request.
        if let index = edits.lastIndex(where: { $0.storyID == story.id }), index > 0 {
            edits.remove(at: index)
            if ids.contains(story.id) == hidden { return }
        }
        edits.append(Edit(operationID: UUID().uuidString, storyID: story.id, hidden: hidden))
    }

    mutating func accept(_ ids: [String], revision: Int, replyTo sent: Edit? = nil) {
        if let sent, next?.operationID == sent.operationID { edits.removeFirst() }
        guard revision >= self.revision else { return }
        self.revision = revision
        confirmed = Set(ids)
    }
}

private struct DraftWrite: Codable {
    var base: Int
    var value: LibraryDraft?
    var migrate = false
}

/// An in-flight operation is immutable, even if its response is lost. New edits
/// accumulate in another batch, so acknowledging one request never clears them.
private struct LibraryChanges: Codable {
    var operationID = UUID().uuidString
    var migrate = false
    var topics: [String]?
    var push: WirePushPreferences?
    var settings = [String: Bool]()
    var add = [Story]()
    var remove = [String]()
    var draft: DraftWrite?

    var metadata: Bool { topics != nil || push != nil || !settings.isEmpty || !add.isEmpty || !remove.isEmpty }
    var empty: Bool { !metadata && draft == nil }
    var sendable: Bool { metadata || (draft != nil && draft?.value?.fitsCloud != false) }

    mutating func bookmark(_ story: Story, added: Bool) {
        add.removeAll { $0.id == story.id }
        remove.removeAll { $0 == story.id }
        if added { add.insert(story, at: 0) }
        else { remove.append(story.id) }
    }

    func overlay(_ saved: [Story]) -> [Story] {
        let replaced = Set(remove + add.map(\.id))
        return add + saved.filter { !replaced.contains($0.id) }
    }

    func payload(device: String) throws -> [String: Any] {
        var json: [String: Any] = ["operationID": operationID, "deviceID": device]
        if migrate { json["migrate"] = true }
        if let topics { json["topics"] = topics }
        if let push { json["push"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(push)) }
        if !settings.isEmpty { json["settings"] = settings }
        if !add.isEmpty { json["add"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(add)) }
        if !remove.isEmpty { json["remove"] = remove }
        if let draft {
            if draft.migrate { json["migrate"] = true }
            json["baseDraftVersion"] = draft.base
            if let value = draft.value {
                guard value.localVideo == nil else { throw URLError(.fileDoesNotExist) }
                json["draft"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
            } else { json["draft"] = NSNull() }
        }
        return json
    }
}

private struct LibraryJournal: Codable {
    var account: String?
    var revision: Int?
    var topics: [String]?
    var push: WirePushPreferences?
    var settings: [String: Bool]
    var draftVersion = 0
    var draft: LibraryDraft?
    var history = [DraftBackup]()
    var initial: LibraryChanges?
    var intent: DraftWrite?
    var pending = LibraryChanges()
    var flight: LibraryChanges?
    var dismissals: StoryDismissals?

    var dirty: Bool { !pending.empty || flight != nil || initial != nil }
    var sendable: Bool { pending.sendable || flight != nil || initial != nil }

    func overlay(_ saved: [Story]) -> [Story] {
        let sent = flight?.overlay(saved) ?? saved
        return pending.overlay(initial?.overlay(sent) ?? sent)
    }

    var knownPhotos: Set<String> {
        Set((history.map(\.draft) + [draft].compactMap { $0 }).flatMap { $0.pictures.map(\.hash) })
    }
}

@MainActor @Observable
final class LibrarySync {
    enum Status: String {
        case local = "Saved on device", syncing = "Syncing…", synced = "Synced", failed = "Retry"
    }
    // Only these device preferences predate account sync. Personalization
    // lives in the account journal and is sent only after an explicit edit.
    static let deviceSettingKeys = ["preferEnglish", "autoRefresh", "autoTranslate", "showComments", "enableVoice", "showShareTools"]

    private weak var store: NewsStore?
    private let api: NewsAPI
    private let storage: DraftStorage
    private let file: URL
    private let deviceID: String
    private var journal: LibraryJournal
    private(set) var supportsPersonalizedNews = false
    private var supportsDismissals = false
    private(set) var gemmaEditorEnabled = false
    private var confirmedRanking: RankingInputs?
    private var queuedDismissal: StoryDismissals.Edit? { supportsDismissals ? journal.dismissals?.next : nil }
    var dismissedIDs: Set<String> { journal.dismissals?.ids ?? [] }
    private var ready = false
    private var active = true
    private var saving = 0
    private var editGeneration = 0
    private var needsRead = false
    private var stagedPhotos = Set<String>()
    @ObservationIgnored private var worker: Task<Void, Never>?
    @ObservationIgnored private var retry: Task<Void, Never>?
    private var delay = 2
    private(set) var status = Status.local
    private(set) var applying = false
    private(set) var remoteChange = 0
    var draftVersion: Int { journal.draftVersion }
    var push: WirePushPreferences {
        journal.pending.push ?? journal.flight?.push ?? journal.push ?? WirePushPreferences()
    }
    var personalizedNews: Bool {
        get {
            RankingInputs.enabled(journal.settings, pending: journal.pending.settings[RankingInputs.key],
                                  inFlight: journal.flight?.settings[RankingInputs.key])
        }
        set {
            guard active, !applying, supportsPersonalizedNews, newValue != personalizedNews else { return }
            journal.pending.settings[RankingInputs.key] = newValue
            edited()
        }
    }
    var personalizationPending: Bool {
        journal.pending.settings[RankingInputs.key] != nil || journal.flight?.settings[RankingInputs.key] != nil
    }
    var pushPending: Bool { journal.pending.push != nil || journal.flight?.push != nil }
    var hasSnapshot: Bool { journal.revision != nil }
    var history: [DraftBackup] { journal.history }
    var pending: Bool { journal.dirty || saving > 0 || queuedDismissal != nil }
    var draftTooLarge: Bool { journal.pending.draft?.value?.fitsCloud == false }
    var videoNeedsVerification: Bool {
        journal.pending.draft?.value?.localVideo != nil && (store?.me.verified != true || !api.consent.granted)
    }
    private var canSend: Bool {
        journal.sendable && (!videoNeedsVerification || journal.pending.metadata || journal.flight != nil || journal.initial != nil)
    }
    func belongsTo(_ id: String) -> Bool { journal.account == nil || journal.account == id }
    var hasPendingDraft: Bool { journal.pending.draft != nil || journal.flight?.draft != nil || saving > 0 }

    // An upgrade can open directly on a linked account. Snapshot the original
    // global preferences once, before installing any linked account defaults.
    static func preserveLegacyPreferences() {
        let defaults = UserDefaults.standard
        guard !defaults.bool(forKey: "newsmanCapturedPreferences") else { return }
        if let topics = defaults.stringArray(forKey: "topics") {
            defaults.set(topics, forKey: "newsmanPreviousTopics")
        }
        let settings = deviceSettingKeys.reduce(into: [String: Bool]()) { result, key in
            if let value = defaults.object(forKey: key) as? Bool { result[key] = value }
        }
        defaults.set(settings, forKey: "newsmanPreviousSettings")
        defaults.set(true, forKey: "newsmanCapturedPreferences")
    }

    init(store: NewsStore, scope: String, migrate: Bool) {
        self.store = store
        self.api = store.api
        self.storage = store.draftStorage
        let directory = URL.applicationSupportDirectory.appendingPathComponent("com.example.onair/Library/" + scope, isDirectory: true)
        file = directory.appendingPathComponent("sync.json")
        let defaults = UserDefaults.standard
        deviceID = defaults.string(forKey: "newsmanDeviceID") ?? UUID().uuidString
        defaults.set(deviceID, forKey: "newsmanDeviceID")
        let settings = migrate ? (defaults.dictionary(forKey: "newsmanPreviousSettings") as? [String: Bool] ?? [:]) : [:]
        let topics = migrate ? defaults.stringArray(forKey: "newsmanPreviousTopics") : nil
        journal = LibraryJournal(topics: topics, settings: settings)
        do {
            if FileManager.default.fileExists(atPath: file.path) {
                journal = try JSONDecoder().decode(LibraryJournal.self, from: Data(contentsOf: file))
            }
            try persist()
            if migrate {
                defaults.removeObject(forKey: "newsmanPreviousTopics")
                defaults.removeObject(forKey: "newsmanPreviousSettings")
            }
        } catch {
            // Never replace an unreadable outbox with a fresh set of defaults.
            active = false
            status = .failed
        }
    }

    func restore() {
        guard let store else { return }
        install(journal.overlay(store.saved))
    }

    private func install(_ bookmarks: [Story]) {
        applying = true
        defer { applying = false }
        let topics = journal.pending.topics ?? journal.initial?.topics ?? journal.flight?.topics ?? journal.topics ?? newsTopics
        var settings = journal.settings
        if let flight = journal.flight { settings.merge(flight.settings) { _, new in new } }
        if let initial = journal.initial { settings.merge(initial.settings) { _, new in new } }
        settings.merge(journal.pending.settings) { _, new in new }
        store?.installLibrary(bookmarks: bookmarks, topics: topics, settings: settings)
    }

    private func persist() throws {
        var directory = file.deletingLastPathComponent()
        if !FileManager.default.fileExists(atPath: directory.path) {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            var options = URLResourceValues()
            options.isExcludedFromBackup = true
            try directory.setResourceValues(options)
        }
        try JSONEncoder().encode(journal).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func stop() {
        active = false
        worker?.cancel()
        retry?.cancel()
    }

    func erase() async {
        stop()
        try? await storage.save(ComposerDraft())
        try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
    }

    func setTopics(_ values: Set<String>) {
        guard !applying else { return }
        journal.pending.topics = newsTopics.filter(values.contains)
        edited()
    }

    func setSetting(_ key: String, _ value: Bool) {
        guard !applying, Self.deviceSettingKeys.contains(key) else { return }
        journal.pending.settings[key] = value
        edited()
    }

    func setPush(_ value: WirePushPreferences) {
        guard active, value.valid, value != push else { return }
        journal.pending.push = value
        edited()
    }

    func bookmark(_ story: Story, adding: Bool) {
        journal.pending.bookmark(story, added: adding)
        edited()
    }

    func setDismissed(_ story: Story, hidden: Bool) {
        guard active else { return }
        if journal.dismissals == nil { journal.dismissals = StoryDismissals() }
        journal.dismissals?.set(story, hidden: hidden)
        edited()
    }

    func applyDismissals(from feed: Feed) {
        guard active, belongsTo(feed.me.id), let revision = feed.libraryRevision,
              let ids = feed.dismissedIDs, revision >= (journal.revision ?? -1) else { return }
        if feed.supportsDismissals == true && !supportsDismissals { needsRead = true }
        guard revision != journal.revision || journal.dismissals == nil else { return }
        if journal.dismissals == nil { journal.dismissals = StoryDismissals() }
        journal.dismissals?.accept(ids, revision: revision)
        do { try persist() } catch { status = .failed }
    }

    private func edited() {
        guard active else { return }
        do { try persist() } catch { status = .failed; return }
        schedule()
    }

    /// The editor passes the version it was showing, not a remote revision
    /// received during typing or while a photo editor was covering the page.
    func save(_ draft: ComposerDraft, base: Int) async throws {
        guard active else { throw CancellationError() }
        editGeneration += 1
        let generation = editGeneration
        saving += 1
        defer { saving -= 1 }
        let write = DraftWrite(base: journal.pending.draft?.base ?? base, value: LibraryDraft(draft))
        // A process kill can split two atomic renames. Record the intent first
        // and resolve it against the JPEG index on the next launch.
        journal.intent = write
        try persist()
        do { try await storage.save(draft) }
        catch {
            if generation == editGeneration { journal.intent = nil; try? persist() }
            throw error
        }
        guard active, generation == editGeneration else { return }
        journal.pending.draft = write
        journal.intent = nil
        try persist()
        schedule()
    }

    private var canRun: Bool {
        guard active, let store, store.api === api, let account = store.syncKey else { return false }
        return journal.account == nil || journal.account == account
    }

    func refresh(_ revision: Int? = nil) {
        guard canRun else { status = .local; return }
        if !ready || revision == nil || revision != journal.revision { needsRead = true }
        schedule()
    }

    private func schedule() {
        guard canRun else { status = .local; return }
        guard worker == nil, !ready || needsRead || pending else { return }
        retry?.cancel()
        status = .syncing
        worker = Task { [weak self] in await self?.synchronize() }
    }

    private func check() throws {
        guard canRun, !Task.isCancelled else { throw CancellationError() }
    }

    private func synchronize() async {
        defer { worker = nil }
        do {
            try check()
            journal.account = store?.syncKey
            try persist()
            while needsRead || !ready || canSend || queuedDismissal != nil {
                try check()
                if needsRead || !ready {
                    needsRead = false
                    let snapshot: LibrarySnapshot = try await api.call("library")
                    try check()
                    if !ready { try await bootstrap(snapshot) }
                    try await accept(snapshot)
                    ready = true
                }
                if journal.flight == nil, !journal.pending.metadata, let edit = queuedDismissal {
                    try check()
                    let reply: LibrarySnapshot = try await api.call("library", "POST", edit.payload(device: deviceID))
                    try check()
                    try await accept(reply, dismissal: edit)
                    continue
                }
                if journal.flight == nil, canSend { try await prepareBatch() }
                if let batch = journal.flight {
                    try check()
                    let result: LibrarySnapshot
                    do {
                        result = try await send(batch)
                    } catch NewsAPI.APIError.missingPhoto {
                        // A 409 explicitly confirms that this draft-only write
                        // did not commit. A newer local draft supersedes it.
                        if journal.pending.draft != nil, batch.draft != nil, !batch.metadata {
                            journal.flight = nil
                            try persist()
                            continue
                        }
                        try await upload(batch.draft?.value, skipping: [])
                        result = try await send(batch)
                    }
                    try check()
                    try await accept(result, replyTo: batch)
                }
            }
            delay = 2
            status = draftTooLarge || videoNeedsVerification ? .local : .synced
        } catch {
            guard canRun, !Task.isCancelled else { status = .local; return }
            status = .failed
            needsRead = true
            let seconds = delay
            delay = min(delay * 2, 60)
            retry = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
                self?.schedule()
            }
        }
    }

    private func send(_ batch: LibraryChanges) async throws -> LibrarySnapshot {
        try check()
        return try await api.call("library", "POST", batch.payload(device: deviceID))
    }

    /// Pull before migrating. Empty devices contribute nothing. Explicit local
    /// edits made offline are already in the outbox and take precedence.
    private func bootstrap(_ snapshot: LibrarySnapshot) async throws {
        let generation = editGeneration
        let local = try await storage.load()
        try check()
        if journal.revision == nil {
            // Never mix migration with explicit edits. A concurrent first sync
            // may already have populated these fields after our initial GET.
            var initial = LibraryChanges(migrate: true)
            if snapshot.topics == nil, journal.pending.topics == nil {
                initial.topics = journal.topics.map { $0.filter(newsTopics.contains) }
            }
            for (key, value) in journal.settings where Self.deviceSettingKeys.contains(key)
                && snapshot.settings[key] == nil && journal.pending.settings[key] == nil {
                initial.settings[key] = value
            }
            let recorded = Set((snapshot.bookmarks + journal.pending.add).map(\.id) + journal.pending.remove)
            initial.add = store?.saved.filter { !recorded.contains($0.id) } ?? []
            journal.initial = initial.empty ? nil : initial
        }
        guard generation == editGeneration, saving == 0 else { return }
        let manifest = local.flatMap(LibraryDraft.init)
        if let intent = journal.intent {
            if intent.value == manifest { journal.pending.draft = intent }
            journal.intent = nil
        }
        guard journal.pending.draft == nil, journal.flight?.draft == nil else { return }
        if journal.revision == nil {
            guard let manifest, snapshot.draft != manifest else { return }
            journal.pending.draft = DraftWrite(base: 0, value: manifest, migrate: true)
        } else if manifest != journal.draft, manifest != nil, manifest != snapshot.draft {
            // A process may be terminated between writing the draft index and outbox.
            journal.pending.draft = DraftWrite(base: journal.draftVersion, value: manifest)
        }
    }

    private func prepareBatch() async throws {
        var batch = journal.initial ?? journal.pending
        var remaining = LibraryChanges(migrate: batch.migrate)
        // Keep ordinary reads and bookmarks independent from large JPEG uploads.
        if batch.metadata {
            remaining.draft = batch.draft
            batch.draft = nil
            var count = 0, bytes = 0
            // Send older saves first. Each subsequent batch is prepended by the server.
            for story in batch.add.reversed().prefix(20) {
                bytes += try JSONEncoder().encode(story).count
                if bytes > 1_200_000 { break }
                count += 1
            }
            guard batch.add.isEmpty || count > 0 else { throw URLError(.dataLengthExceedsMaximum) }
            remaining.add = Array(batch.add.dropLast(count))
            batch.add = Array(batch.add.suffix(count))
            remaining.remove = Array(batch.remove.dropFirst(100))
            batch.remove = Array(batch.remove.prefix(100))
        } else {
            let generation = editGeneration
            try await upload(batch.draft?.value, skipping: journal.knownPhotos.union(stagedPhotos))
            if let id = batch.draft?.value?.localVideo {
                guard let video = try await storage.load()?.video, video.id == id else { throw URLError(.fileDoesNotExist) }
                try check()
                let remote = try await api.videoID(for: video)
                try check()
                batch.draft?.value?.localVideo = nil
                batch.draft?.value?.videoID = remote
            }
            try check()
            guard generation == editGeneration, saving == 0 else {
                try await Task.sleep(for: .milliseconds(50))
                return
            }
            // Retain independent edits made while uploading.
            remaining = journal.pending
            remaining.draft = nil
            // Give the next mutation a fresh id for idempotent retries.
            remaining.operationID = UUID().uuidString
        }
        if batch.migrate { journal.initial = remaining.empty ? nil : remaining }
        else { journal.pending = remaining }
        journal.flight = batch
        try persist()
    }

    private func accept(_ snapshot: LibrarySnapshot, replyTo batch: LibraryChanges? = nil,
                        dismissal: StoryDismissals.Edit? = nil) async throws {
        if let sent = batch?.draft?.value?.videoID, snapshot.draft?.videoID != sent,
           !snapshot.history.contains(where: { $0.draft.videoID == sent }) {
            throw Notice("Your video is still on this device. Retry sync.")
        }
        let generation = editGeneration
        let allowDraft = saving == 0 && journal.pending.draft == nil && (batch != nil || journal.flight?.draft == nil)
        var replaced = false
        if allowDraft && (!ready || snapshot.draft != journal.draft || batch?.draft != nil) {
            let local = try await storage.load() ?? ComposerDraft()
            if LibraryDraft(local) != snapshot.draft {
                let value = try await materialize(snapshot.draft, using: local)
                try check()
                if generation == editGeneration && saving == 0 && journal.pending.draft == nil {
                    try await storage.save(value)
                    replaced = true
                }
            }
        }
        try check()
        if let batch {
            journal.flight = nil
            if batch.draft != nil { stagedPhotos.removeAll() }
            if let sent = batch.draft, sent.value == snapshot.draft, journal.pending.draft?.base == sent.base {
                journal.pending.draft?.base = snapshot.draftVersion
            }
        }
        supportsDismissals = snapshot.supportsDismissals == true && snapshot.dismissedIDs != nil
        gemmaEditorEnabled = snapshot.gemmaEditorEnabled == true
        if supportsDismissals, let ids = snapshot.dismissedIDs {
            if journal.dismissals == nil { journal.dismissals = StoryDismissals() }
            journal.dismissals?.accept(ids, revision: snapshot.revision, replyTo: dismissal)
        }
        journal.revision = snapshot.revision
        journal.settings = snapshot.settings
        journal.topics = snapshot.topics
        journal.push = snapshot.push
        journal.draft = snapshot.draft
        journal.draftVersion = snapshot.draftVersion
        journal.history = snapshot.history
        try persist()
        install(journal.overlay(snapshot.bookmarks))
        supportsPersonalizedNews = snapshot.supportsPersonalizedNews == true
        let ranking = RankingInputs(snapshot)
        if supportsPersonalizedNews, ranking != confirmedRanking {
            confirmedRanking = ranking
            store?.refreshRankedFeed(after: snapshot.revision)
        }
        if replaced && generation == editGeneration { remoteChange += 1 }
    }

    private func upload(_ draft: LibraryDraft?, skipping known: Set<String>) async throws {
        guard let draft, draft.pictures.contains(where: { !known.contains($0.hash) }) else { return }
        var uploaded = known
        let local = try await storage.load()
        guard LibraryDraft(local ?? ComposerDraft()) == draft, let local else { throw URLError(.fileDoesNotExist) }
        for (image, reference) in zip(local.pictures, draft.pictures) where uploaded.insert(reference.hash).inserted {
            try check()
            let _: NewsAPI.Receipt = try await api.call("library/photos/" + reference.hash, "PUT", ["data": image.data.base64EncodedString()])
            stagedPhotos.insert(reference.hash)
        }
    }

    func recover(_ backup: DraftBackup) async throws -> ComposerDraft {
        try check()
        return try await materialize(backup.draft, using: storage.load() ?? ComposerDraft())
    }

    private func materialize(_ draft: LibraryDraft?, using local: ComposerDraft) async throws -> ComposerDraft {
        struct Photo: Decodable { let data: Data }
        guard let draft else { return ComposerDraft() }
        guard draft.pictures.count <= ComposerDraft.maximumPictures else { throw URLError(.badServerResponse) }
        var images = [String: Data]()
        for image in local.pictures { images[LibraryDraft.digest(image.data)] = image.data }
        var pictures = [DraftPicture]()
        for reference in draft.pictures {
            let hash = reference.hash
            guard hash.range(of: #"^[a-f0-9]{64}$"#, options: .regularExpression) != nil else { throw URLError(.badURL) }
            if images[hash] == nil {
                try check()
                let response: Photo = try await api.call("library/photos/" + hash)
                guard response.data.count <= 4 * 1024 * 1024, LibraryDraft.digest(response.data) == hash else {
                    throw URLError(.cannotDecodeContentData)
                }
                images[hash] = response.data
            }
            guard let bytes = images[hash] else { throw URLError(.badServerResponse) }
            pictures.append(DraftPicture(data: bytes, caption: reference.caption))
        }
        var video: DraftVideo?
        if let id = draft.videoID {
            guard StoryVideo.validID(id) else { throw URLError(.badURL) }
            if let clip = local.video, (clip.videoID ?? api.stagedVideos[clip.id]) == id {
                video = DraftVideo(id: clip.id, data: clip.data, videoID: id)
            } else {
                video = DraftVideo(videoID: id)
            }
        }
        return ComposerDraft(text: Manuscript(title: draft.title, body: draft.body), topic: draft.topic, format: draft.format,
                             country: draft.country, pictures: pictures, autoFormat: draft.autoFormat, video: video)
    }
}
