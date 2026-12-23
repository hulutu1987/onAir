#if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
    import SwiftUI

    /// Opt-in developer capture of the public Home list on the physical phone.
    /// Only render the app's own window while the unmodified list is visible.
    @MainActor enum HomeInspection {
        static let enabled = ProcessInfo.processInfo.arguments.contains("-onair-home-audit")
        static let inspectingTopics = ProcessInfo.processInfo.arguments.contains("-onair-topics-audit")
        private static var painted = Set<String>()

        static func loaded(path: String) {
            if enabled { painted.insert(path) }
        }

        private static func capture() -> Data? {
            guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                    .first(where: { $0.activationState == .foregroundActive }),
                  let window = scene.windows.first(where: { $0.isKeyWindow }),
                  window.rootViewController?.presentedViewController == nil else { return nil }
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1.5
            format.opaque = true
            return UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }.pngData()
        }

        static func inspectWire(_ store: NewsStore, select: (String?) -> Void) async {
            let folder = URL.cachesDirectory.appendingPathComponent(inspectingTopics ? "onAir-Topics" : "onAir-Wire",
                                                                   isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                let start = Date()
                while store.online != true || store.updating || UIApplication.shared.applicationState != .active {
                    guard Date().timeIntervalSince(start) < 25 else { return }
                    try await Task.sleep(for: .milliseconds(160))
                }
                let before = store.wireFilter
                let session = store.syncKey
                defer { if store.syncKey == session { store.setWireFilter(before) } }
                var checks = [[String: String]]()
                let changes: [(String, String?)] = inspectingTopics ? [
                    ("all", nil), ("entertainment", "娱乐"), ("both", "动漫"), ("anime", "娱乐"), ("reset", "动漫")
                ] : [
                    ("all", nil), ("politics", "政治"), ("both", "金融"), ("finance", "政治"), ("reset", "金融")
                ]
                for (stage, topic) in changes {
                    guard store.syncKey == session else { return }
                    let previous = store.syncedAt
                    select(topic)
                    try await Task.sleep(for: .milliseconds(600))
                    let start = Date()
                    while store.updating || store.syncedAt == previous {
                        guard Date().timeIntervalSince(start) < 12 else { return }
                        try await Task.sleep(for: .milliseconds(150))
                    }
                    try await Task.sleep(for: .milliseconds(350))
                    guard store.tab == .live, store.path.isEmpty, !store.composing,
                          store.panel == nil, store.notice == nil, store.readingLink == nil,
                          store.browserLink == nil, store.syncKey == session, let image = capture() else { return }
                    let filtered = store.liveReports
                    let visibleTopics = Set(filtered.map { topicName($0.report.topic) })
                    checks.append(["stage": stage, "count": String(filtered.count),
                                   "selected": store.wireFilter.selected.map(topicName).sorted().joined(separator: ", "),
                                   "persisted": String(store.wireFilter == store.savedWireFilter),
                                   "reports": filtered.prefix(3).map(\.id).joined(separator: ", "),
                                   "topics": visibleTopics.sorted().joined(separator: ", "),
                                   "homeIDs": store.top.map(\.id).joined(separator: ", "),
                                   "homeSince": store.editionStatus?.homeSince ?? "",
                                   "syncedAt": store.syncedAt.map(NewsDate.full.string) ?? ""])
                    try image.write(to: folder.appendingPathComponent(stage + ".png"), options: [.atomic, .completeFileProtection])
                }
                try JSONEncoder().encode(checks).write(to: folder.appendingPathComponent("audit.json"),
                                                       options: [.atomic, .completeFileProtection])
            } catch { return }
        }

        static func run(_ store: NewsStore, proxy: ScrollViewProxy) async {
            guard enabled else { return }
            let start = Date()
            let folder = URL.cachesDirectory.appendingPathComponent("onAir-Home", isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                while store.syncedAt == nil || store.updating || UIApplication.shared.applicationState != .active {
                    guard Date().timeIntervalSince(start) < 25 else { return }
                    try await Task.sleep(for: .milliseconds(160))
                }
                let rows = store.top
                guard rows.count == 10, rows.allSatisfy({ $0.owner == nil && $0.id.hasPrefix("feed-") }) else { return }
                var checks = [[String: String]]()
                for (index, story) in rows.enumerated() {
                    let file = String(format: "rank-%02d", index + 1)
                    proxy.scrollTo(story.id, anchor: .top)
                    for _ in 0..<24 {
                        try await Task.sleep(for: .milliseconds(180))
                        if story.imageURL.map({ painted.contains($0) }) ?? true { break }
                    }
                    // Re-align after intrinsic image heights have resolved.
                    proxy.scrollTo(story.id, anchor: .top)
                    try await Task.sleep(for: .milliseconds(420))
                    guard store.tab == .home, store.path.isEmpty, !store.composing,
                          store.panel == nil, store.notice == nil, store.readingLink == nil,
                          store.browserLink == nil, store.top.map(\.id) == rows.map(\.id),
                          let image = capture() else { return }
                    try image.write(to: folder.appendingPathComponent(file + ".png"), options: [.atomic, .completeFileProtection])
                    checks.append(["id": story.id, "source": story.source, "rank": String(index + 1),
                                   "edition": store.editionStatus?.lastSuccessAt ?? "",
                                   "homeSince": store.editionStatus?.homeSince ?? "",
                                   "homeRefreshAfter": store.editionStatus?.homeRefreshAfter ?? "",
                                   "imageCredit": story.coverCredit ?? "", "imageSourceURL": story.imageSourceURL ?? "",
                                   "imagePublisher": story.imagePublisher ?? story.source,
                                   "photo": story.imageURL ?? "", "painted": String(story.imageURL.map { painted.contains($0) } ?? false)])
                }
                try JSONEncoder().encode(checks).write(to: folder.appendingPathComponent("audit.json"),
                                                       options: [.atomic, .completeFileProtection])
                if let first = rows.first { proxy.scrollTo(first.id, anchor: .top) }
            } catch { return }
        }
    }
#endif
