#if ONAIR_FIELD_TEST && DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
import SwiftUI

// Separate developer-only test application with its own identifier, Keychain,
// container, signing configuration and test Worker. No production fallback.
struct PlaybackCheck: View {
    @State private var store = NewsStore()
    @State private var status = "Ready"
    @State private var started = false
    @State private var published: Story?
    @State private var observing = false
    @State private var reviewState = "Loading published report…"
    private var score: StoryRating? { store.myPosts.first(where: { $0.id == published?.id })?.rating }
    private static let title = "Inside the onAir creator points update"
    private static let text = "Test edition · Recorded on a Pixel 9a. The onAir profile now separates original reporting, reader ratings and sharing rewards. This screen recording shows the rules on the device. Published from an iPhone for a cross-device playback test."
    private static let expected = "c1e3b3f404937c3e3e06fc9ca7ca98fcb1e2dbe5bc64577169c0242f9ba619d7"

    static func allows(_ base: URL) -> Bool {
        Bundle.main.bundleIdentifier == "com.example.onair.playback" &&
            base.absoluteString.wholeMatch(of: #/https://onair-field-[a-f0-9]{12}\.[a-z0-9-]+\.workers\.dev/?/#) != nil &&
            PhonePreview.paired.matches(base) && PhonePreview.paired.legacyEndpoint == nil &&
            Bundle.main.url(forResource: "newsman-cloud", withExtension: "json") == nil
    }

    private var runningCheck: Bool {
        let arguments = ProcessInfo.processInfo.arguments
        return arguments.contains("-onair-test-profile") || arguments.contains("-onair-test-read")
            || arguments.contains("-onair-test-result")
            || (arguments.contains("-onair-test-submit") && arguments.contains("-fixture=" + Self.expected))
    }

    var body: some View {
        if runningCheck {
            checkView
        } else {
            review
        }
    }

    // A normal launch is a read-only viewer of the already published field report.
    // No test run, new profile, submission, rating, autoplay or debug log.
    private var review: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Image("mark").resizable().frame(width: 40, height: 40)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                    Text("onAir Test").font(.title.bold())
                    Spacer()
                    Label("Read only", systemImage: "lock").font(.caption)
                        .padding(8).background(.regularMaterial, in: Capsule())
                }
                if let item = published, let video = item.video {
                    Text(item.title).font(.title2.bold())
                    Text("onAir Test Reporter · " + NewsDate.stamp(item.publishedAt, detailed: true))
                        .font(.subheadline).foregroundStyle(.secondary)
                    InlineVideo(video: video, reportID: item.id)
                    Text(item.body).lineSpacing(4)
                    Divider()
                    Text("Creator points").font(.headline)
                    HStack(alignment: .firstTextBaseline) {
                        Text("\(store.me.points)").font(.largeTitle.bold()).foregroundStyle(Color.signal)
                        if let score = item.rating {
                            Text("\(score.average, specifier: "%.1f") / 10 · \(score.count) ratings")
                                .font(.subheadline)
                        }
                    }
                    Text("\(store.me.pointBreakdown?.originals ?? 0) original · \(store.me.pointBreakdown?.quality ?? 0) quality bonus")
                        .font(.subheadline).foregroundStyle(.secondary)
                } else {
                    Text(reviewState).font(.headline)
                }
                Text("Isolated test service · Pull down to refresh.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            .frame(maxWidth: 702, alignment: .leading)
            .padding(20)
        }
        .environment(store)
        .refreshable { await reviewReport() }
        .task { await reviewReport() }
    }

    private func reviewReport() async {
        guard Self.allows(store.api.base) else { return }
        do {
            let feed: Feed = try await store.api.call("feed")
            guard feed.me.verified, String(LibraryDraft.digest(Data(feed.me.id.utf8)).prefix(12)) == "a6534fa21135",
                  let row = feed.stories.first(where: { $0.owner?.id == feed.me.id && $0.title == Self.title &&
                      $0.isOriginal && $0.body == Self.text && $0.video?.uploadID != nil }) else {
                published = nil
                reviewState = "No published test report is available."
                return
            }
            store.me = feed.me
            published = row
        } catch {
            reviewState = "Cannot reach the test service. Pull down to retry."
        }
    }

    private var checkView: some View {
        VStack(spacing: 18) {
            Image("mark").resizable().frame(width: 80, height: 80).clipShape(RoundedRectangle(cornerRadius: 16))
            Text("onAir Test").font(.largeTitle.bold())
            Label("Isolated test service", systemImage: "lock.shield").foregroundStyle(.secondary)
            Text(status).font(.headline)
            if let published, let video = published.video {
                Text(published.title).font(.headline)
                InlineVideo(video: video, reportID: published.id)
                Text("\(store.me.points) points").font(.title.bold())
                if let score {
                    Text("\(score.average, specifier: "%.1f") average · \(score.count) ratings")
                }
            }
        }
        .padding()
        .environment(store)
        .task(id: observing) {
            if observing { await store.syncCommunity() }
        }
        .onChange(of: score) {
            guard observing, let score else { return }
            let summary: [String: Any] = [
                "time": NewsDate.full.string(from: Date()), "live": store.liveConnected,
                "count": score.count, "average": score.average, "points": store.me.points,
                "quality": store.me.pointBreakdown?.quality ?? 0,
                "originals": store.me.pointBreakdown?.originals ?? 0
            ]
            let file = URL.cachesDirectory.appendingPathComponent("onAir-field-rating.json")
            try? JSONSerialization.data(withJSONObject: summary).write(to: file, options: [.atomic, .completeFileProtection])
        }
        .task {
            guard !started, Self.allows(store.api.base) else { return }
            started = true
            do { try await run() }
            catch { record("Failed", ["step": status, "network": (error as? URLError)?.code.rawValue ?? 0]) }
        }
    }

    private func record(_ stage: String, _ fields: [String: Any] = [:]) {
        status = stage
        var report = fields
        report["stage"] = stage
        report["time"] = NewsDate.full.string(from: Date())
        if !store.me.id.isEmpty {
            report["accountDigest"] = String(LibraryDraft.digest(Data(store.me.id.utf8)).prefix(12))
            report["verified"] = store.me.verified
            report["points"] = store.me.points
        }
        let file = URL.cachesDirectory.appendingPathComponent("onAir-field-check.json")
        try? JSONSerialization.data(withJSONObject: report).write(to: file, options: [.atomic, .completeFileProtection])
    }

    private func run() async throws {
        let arguments = ProcessInfo.processInfo.arguments
        let submission = arguments.contains("-onair-test-submit") && arguments.contains("-fixture=" + Self.expected)
        let result = arguments.contains("-onair-test-result")
        guard arguments.contains("-onair-test-profile") || arguments.contains("-onair-test-read") || submission || result else { return }
        status = "Session"
        let me: Reader = try await store.api.call("me")
        store.me = me
        if arguments.contains("-onair-test-profile"), !me.verified, me.status != "pending" {
            status = "Profile"
            guard me.name == nil, me.contact == nil,
                  let file = Bundle.main.url(forResource: "test-eagle", withExtension: "png"),
                  let input = UIImage(contentsOfFile: file.path) else { throw URLError(.badURL) }
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            format.opaque = true
            let avatar = UIGraphicsImageRenderer(size: CGSize(width: 480, height: 480), format: format)
                .jpegData(withCompressionQuality: 0.9) { _ in
                    input.draw(in: CGRect(x: 0, y: 0, width: 480, height: 480))
                    UIColor.black.withAlphaComponent(0.85).setFill()
                    UIRectFillUsingBlendMode(CGRect(x: 0, y: 394, width: 480, height: 86), .normal)
                    ("onAir TEST" as NSString).draw(at: CGPoint(x: 110, y: 404), withAttributes: [
                        .font: UIFont.systemFont(ofSize: 50, weight: .heavy), .foregroundColor: UIColor.white
                    ])
                }
            try await store.submit(name: "onAir Test Reporter", contact: "reporter@example.invalid", avatar: avatar)
        }
        guard result || submission else {
            record("Profile checked", ["pending": store.me.status == "pending"])
            return
        }
        status = "Validate test author"
        guard me.verified, me.name == "onAir Test Reporter", me.contact == "reporter@example.invalid",
              String(LibraryDraft.digest(Data(me.id.utf8)).prefix(12)) == "a6534fa21135" else { throw URLError(.userAuthenticationRequired) }
        await store.reload()
        guard store.syncKey == me.id, store.online == true else { throw URLError(.notConnectedToInternet) }
        if submission { try await submit() } else { try await confirm() }
    }

    private func synced(_ library: LibrarySync) async throws {
        for _ in 0..<300 {
            if library.hasSnapshot, !library.pending, library.status == .synced { return }
            try await Task.sleep(for: .milliseconds(180))
        }
        throw URLError(.timedOut)
    }

    private func submit() async throws {
        status = "Check empty test workspace"
        guard !UserDefaults.standard.bool(forKey: Self.expected),
              let library = store.library, store.myPosts.isEmpty,
              let url = Bundle.main.url(forResource: "test-feature", withExtension: "mp4"),
              LibraryDraft.digest(try Data(contentsOf: url)) == Self.expected else { throw URLError(.badURL) }
        try await synced(library)
        var local = try await store.draftStorage.load()
        if local == nil {
            status = "Convert clip"
            let clip = try await VideoProcessor.prepare(url)
            let draft = ComposerDraft(text: Manuscript(title: Self.title, body: Self.text), topic: "科技", format: .short, video: clip)
            guard draft.validationMessage == nil else { throw URLError(.badServerResponse) }
            status = "Sync test draft"
            try await library.save(draft, base: library.draftVersion)
            try await synced(library)
            local = try await store.draftStorage.load()
        }
        status = "Verify stored test draft"
        let snapshot: LibrarySnapshot = try await store.api.call("library")
        guard let local, local.finalText == Manuscript(title: Self.title, body: Self.text),
              local.topic == "科技", local.format == .short, local.pictures.isEmpty, local.country.isEmpty,
              let clip = local.video, let id = clip.videoID, id == snapshot.draft?.videoID,
              LibraryDraft(local) == snapshot.draft else { throw URLError(.cannotDecodeContentData) }
        status = "Read private clip"
        let downloaded = try await store.api.privateVideo(id)
        let file = URL.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")
        try downloaded.write(to: file, options: [.atomic, .completeFileProtection])
        defer { try? FileManager.default.removeItem(at: file) }
        try await VideoProcessor.validate(VideoProcessor.localAsset(file), encoded: true)
        status = "Submit for review"
        try await store.publish(local.finalText.title, local.finalText.body, local.topic, local.format, local.pictures, local.country, clip)
        guard store.videoSubmitted else { throw URLError(.badServerResponse) }
        UserDefaults.standard.set(true, forKey: Self.expected)
        status = "Clear only the matching test draft"
        if try await store.draftStorage.load()?.video?.videoID == id {
            try await library.save(ComposerDraft(), base: library.draftVersion)
            try await synced(library)
        }
        await store.reload()
        record("Submitted", ["pending": store.myPosts.isEmpty, "draftSaved": true, "uploaded": downloaded.count,
                             "sync": !library.pending])
    }

    private func confirm() async throws {
        status = "Find published test report"
        guard let row = store.myPosts.first(where: { $0.title == Self.title && $0.isOriginal && $0.body == Self.text }),
              row.video?.uploadID != nil else { throw URLError(.resourceUnavailable) }
        let file = URL.cachesDirectory.appendingPathComponent("onAir-video-check.json")
        try? FileManager.default.removeItem(at: file)
        status = "Playing approved clip"
        published = row
        for _ in 0..<135 {
            try await Task.sleep(for: .milliseconds(250))
            if let data = try? Data(contentsOf: file),
               let info = try? JSONDecoder().decode([String: String].self, from: data),
               info["id"] == row.id, info["ready"] == "true" {
                store.me = try await store.api.call("me")
                record("Playback", ["approved": true, "seconds": info["played"] ?? "", "width": info["width"] ?? "",
                                    "height": info["height"] ?? "", "originals": store.me.pointBreakdown?.originals ?? 0,
                                    "quality": store.me.pointBreakdown?.quality ?? 0, "scoreCount": row.rating?.count ?? 0,
                                    "average": row.rating?.average ?? 0])
                observing = true
                return
            }
        }
        throw URLError(.timedOut)
    }
}
#endif
