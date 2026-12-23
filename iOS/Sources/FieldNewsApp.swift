import SwiftUI

@main
struct FieldNewsApp: App {
    #if ONAIR_FIELD_TEST && DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
    var body: some Scene {
        WindowGroup { PlaybackCheck() }
    }
    #else
    @UIApplicationDelegateAdaptor(NewsPushDelegate.self) private var notificationDelegate
    @State private var store = NewsStore()
    @AppStorage("autoRefresh") private var autoRefresh = true
    @Environment(\.scenePhase) private var scene

    var body: some Scene {
        WindowGroup {
            NewsRoot()
                .environment(store)
                .environment(WireNotifications.shared)
                .environment(\.locale, Locale(identifier: "en_US"))
                .tint(Color.signal)
                .preferredColorScheme(.light)
                .onOpenURL { store.receiveLink($0) }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    if let url = activity.webpageURL { store.receiveLink(url) }
                }
                .task(id: scene) {
                    guard scene == .active else { return }
                    await store.reload()
                    #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                        if NodeInspection.enabled, let account = store.syncKey {
                            do { try await Task.sleep(for: .seconds(2)) } catch { return }
                            if store.syncKey == account { await store.reload() }
                        }
                    #endif
                }
                .task(id: scene) {
                    guard scene == .active else { return }
                    while !Task.isCancelled {
                        store.advanceClock()
                        do { try await Task.sleep(for: .seconds(30)) } catch { break }
                    }
                }
                .task(id: "\(scene)-\(autoRefresh)") {
                    guard scene == .active else { return }
                    while !Task.isCancelled {
                        let reconnect = store.api.community && !store.cloudOnly && store.syncKey == nil && !store.accountExpired
                        do { try await Task.sleep(for: .seconds(reconnect ? 15 : (store.online == true ? 60 : 30))) }
                        catch { break }
                        if autoRefresh || (store.api.community && !store.cloudOnly && store.syncKey == nil && !store.accountExpired) {
                            await store.reload()
                        }
                    }
                }
        }
    }
    #endif
}

extension Color {
    static let signal = Color(red: 0.85, green: 0.19, blue: 0.155)
    static let ocean = Color(red: 0.12, green: 0.385, blue: 0.80)
    static let ink = Color(red: 0.08, green: 0.093, blue: 0.115)
    static let mutedInk = Color(red: 0.39, green: 0.41, blue: 0.445)
    static let paper = Color(red: 0.968, green: 0.968, blue: 0.963)
}

private struct NewsRoot: View {
    @Environment(NewsStore.self) private var store
    @Environment(WireNotifications.self) private var notifications
    @Environment(\.scenePhase) private var scene
    #if DEBUG && NEWSMAN_DEVICE
        @State private var inspectedLaunch = false
    #endif
    var body: some View {
        @Bindable var app = store
        NavigationStack(path: $app.path) {
            Group {
                switch store.tab {
                case .home: Edition()
                case .interests: InterestsPage()
                case .live: LiveWire()
                case .profile: AccountPage()
                case .compose: EmptyView()
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) { EditionBar() }
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .story(let id): ArticlePage(id: id)
                case .bulletin(let id):
                    if let entry = store.sharedBulletin, entry.id == id {
                        SharedBulletin(entry: entry)
                    } else {
                        ContentUnavailableView("Update unavailable", systemImage: "newspaper")
                    }
                case .search: SearchPage()
                case .posts: LibraryPage(isPosts: true)
                case .saved: LibraryPage()
                }
            }
        }
        .task(id: scene) {
            #if ONAIR_STORE_CHECK && os(iOS) && !targetEnvironment(simulator)
            if scene == .active, DistributionPolicy.isPublic,
               Bundle.main.bundleIdentifier == "com.example.onair.storecheck",
               let flag = ProcessInfo.processInfo.arguments.first(where: { $0.hasPrefix("-store-screen=") }) {
                let mode = String(flag.dropFirst("-store-screen=".count))
                Task { @MainActor in
                    for _ in 0..<72 where store.online != true || !store.liveConnected {
                        try? await Task.sleep(for: .milliseconds(200))
                    }
                    guard store.api.base == DistributionPolicy.server else { return }
                    switch mode {
                    case "interests": store.select(.interests)
                    case "live": store.select(.live)
                    case "topics": store.select(.interests); store.panel = .preferences
                    case "detail": if let first = store.top.first { store.open(first) }
                    case "privacy": store.select(.profile)
                    case "home": break
                    default: return
                    }
                    let stats: [String:Any] = [
                        "screen":mode, "time":NewsDate.full.string(from: Date()),
                        "public":store.api.community, "online":store.online == true, "home":store.top.count,
                        "feed":store.news.count, "wire":store.liveReports.count, "socket":store.liveConnected,
                        "consent":store.api.consent.granted, "session":store.api.hasSession,
                        "library":store.library?.hasSnapshot == true,
                        "licensed":store.news.filter { store.publisherPage(for: $0)?.licensed != nil }.count,
                        "mediaExport":store.top.contains(where: DistributionPolicy.canExport),
                        "covers":store.news.filter { $0.imageURL != nil }.count,
                        "youtube":store.news.filter { $0.video?.kind == "youtube" }.count
                    ]
                    let file = URL.cachesDirectory.appendingPathComponent("store-readback.json")
                    try? JSONSerialization.data(withJSONObject: stats).write(to: file, options:[.atomic,.completeFileProtection])
                }
            }
            #endif
            #if DEBUG && NEWSMAN_DEVICE
                if scene == .active && !inspectedLaunch {
                    inspectedLaunch = true
                    if ProcessInfo.processInfo.arguments.contains("-newsman-notification-settings") {
                        store.select(.profile)
                        store.panel = .notificationSettings
                    }
                    #if os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                        if HomeInspection.inspectingTopics || ProcessInfo.processInfo.arguments.contains("-onair-wire-audit") {
                            store.select(.live)
                        } else if ProcessInfo.processInfo.arguments.contains("-onair-topic-picker-audit") {
                            store.select(.interests)
                            store.panel = .preferences
                        }
                    #endif
                }
            #endif
            await notifications.scene(store, active: scene == .active)
        }
        .task(id: store.composing ? nil : store.readingLink) {
            guard !store.composing, let link = store.readingLink else { return }
            await store.followLink(link)
        }
        .overlay(alignment: .top) {
            if store.readingLink != nil && !store.composing {
                HStack {
                    ProgressView()
                    Text("Opening story…")
                    Button("Cancel") { store.readingLink = nil }
                }
                .font(.subheadline)
                .padding(.vertical, 12).padding(.horizontal, 16)
                .background(.regularMaterial, in: Capsule())
            }
        }
        .sheet(item: $app.browserLink) { link in
            if let page = link.browserURL { OriginalReader(url: page).ignoresSafeArea() }
        }
        .onChange(of: store.syncKey) { notifications.accountChanged() }
        .onChange(of: store.syncedAt) { notifications.editionChanged() }
        .onChange(of: store.composing) { notifications.deliverTap() }
        .onReceive(NotificationCenter.default.publisher(for: NSNotification.Name.NSSystemTimeZoneDidChange)) { _ in
            notifications.schedule()
        }
        .task(id: "\(scene)-\(store.syncKey ?? "")") {
            guard scene == .active else { return }
            await store.syncCommunity()
        }
        .onChange(of: store.readOnly) {
            if store.readOnly, let panel = store.panel, [.profile, .blocks, .link, .supervisor, .devices].contains(panel) {
                store.panel = nil
            }
        }
        .sheet(item: $app.panel) { panel in
            NavigationStack {
                switch panel {
                case .profile: Verification()
                case .preferences: TopicSelector()
                case .service: ServiceSettings()
                case .ranking: AboutRanking()
                case .blocks: BlockedList()
                case .link: SharePost()
                case .settings: AppSettings()
                #if DEBUG && NEWSMAN_DEVICE
                    case .notificationSettings: NewsNotificationSettings(showDone: true)
                #endif
                case .supervisor: SupervisorPage()
                case .devices: LinkedDevices()
                }
            }
        }
        .fullScreenCover(
            isPresented: $app.composing,
            onDismiss: {
                if store.videoSubmitted {
                    store.videoSubmitted = false
                    store.notice = Notice("Story submitted for video review. It will appear after a moderator approves it.")
                }
                if let panel = store.afterComposer {
                    store.afterComposer = nil
                    store.panel = panel
                }
                if let id = store.publishedID {
                    store.publishedID = nil
                    store.select(.profile)
                    store.path.append(.story(id))
                }
            }
        ) {
            ComposerView(
                canPublish: store.me.verified && !store.readOnly, draftOnly: store.readOnly, storage: store.draftStorage,
                onRequestVerification: {
                    if store.composing { store.afterComposer = .profile } else { store.panel = .profile }
                }, onPublish: store.publish)
        }
        .alert(item: $app.notice) { item in
            Alert(title: Text("onAir"), message: Text(item.message), dismissButton: .default(Text("OK")))
        }
    }
}

private struct EditionBar: View {
    @Environment(NewsStore.self) private var store
    private func icon(_ tab: TabID) -> String {
        switch tab {
        case .home: "globe.asia.australia"
        case .interests: "square.grid.2x2"
        case .compose: "square.and.pencil"
        case .live: "dot.radiowaves.left.and.right"
        case .profile: "person"
        }
    }
    var body: some View {
        HStack(spacing: 0) {
            ForEach(TabID.allCases, id: \.self) { tab in
                let selected = store.tab == tab
                Button {
                    store.select(tab)
                } label: {
                    VStack(spacing: 4) {
                        if tab == .live {
                            Image(systemName: icon(tab)).font(.system(size: 19, weight: .semibold))
                                .foregroundStyle(.white).frame(width: 46, height: 29)
                                .background(Color.signal, in: RoundedRectangle(cornerRadius: 10))
                        } else {
                            Image(systemName: icon(tab)).font(.system(size: 22, weight: .medium))
                                .symbolVariant(selected ? .fill : .none).frame(height: 29)
                        }
                        Text(tab.rawValue).font(.system(size: 11, weight: selected ? .bold : .medium))
                    }
                    .foregroundStyle(selected ? Color.signal : Color.ink.opacity(0.72))
                    .frame(maxWidth: .infinity).frame(minHeight: 55)
                    .contentShape(Rectangle())
                }
                .accessibilityLabel(tab.rawValue)
                .accessibilityIdentifier("tab.\(tab.rawValue)")
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 10).padding(.top, 5)
        .frame(maxWidth: 740)
        .frame(maxWidth: .infinity)
        .background(.white)
        .overlay(alignment: .top) { Divider() }
    }
}

struct PageHead<Actions: View>: View {
    let title: String
    @ViewBuilder var actions: () -> Actions
    var body: some View {
        HStack {
            Text(title).font(.system(size: 30, weight: .heavy)).foregroundStyle(Color.ink)
            Spacer()
            actions()
        }
        .padding(.top, 14).padding(.bottom, 8)
    }
}

struct SearchButton: View {
    @Environment(NewsStore.self) private var store
    var body: some View {
        Button {
            store.path.append(.search)
        } label: {
            Image(systemName: "magnifyingglass").font(.system(size: 21, weight: .medium))
                .frame(width: 43, height: 43).background(Color.paper, in: Circle())
        }.foregroundStyle(Color.ink).accessibilityLabel("Search stories")
    }
}

struct OfflineBanner: View {
    @Environment(NewsStore.self) private var store
    var body: some View {
        let note = store.editionDescription
        if !note.isEmpty {
            HStack(spacing: 8) {
                Image(systemName: store.online != true ? "wifi.slash" : (store.readOnly ? "icloud" : "clock"))
                Text(note).frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("edition.notice")
                if store.online != true {
                    Button(store.updating || store.online == nil ? "Syncing" : "Reconnect") {
                        Task { await store.reload() }
                    }
                    .disabled(store.updating || store.online == nil)
                    .accessibilityLabel("Offline edition · Reconnect")
                    .accessibilityIdentifier("edition.reconnect")
                }
                if store.online != true || store.readOnly {
                    Button {
                        store.panel = .service
                    } label: {
                        Image(systemName: "gearshape").frame(width: 33, height: 36)
                    }.accessibilityLabel("News service").accessibilityIdentifier("edition.service")
                }
            }
            .font(.footnote.weight(.medium)).foregroundStyle(Color.mutedInk)
            .padding(.horizontal, 12).padding(.vertical, 7)
            .background(Color.paper, in: RoundedRectangle(cornerRadius: 10))
        }
    }
}
