import SwiftUI

struct AppSettings: View {
    @Environment(NewsStore.self) private var store
    @Environment(WireNotifications.self) private var notifications
    @Environment(\.dismiss) private var dismiss
    @AppStorage("autoTranslate") private var translate = true
    @AppStorage("autoRefresh") private var refresh = true
    @AppStorage("showComments") private var comments = true
    @AppStorage("enableVoice") private var voice = true
    @AppStorage("showShareTools") private var sharing = true
    @AppStorage("cacheNews") private var cache = true
    @AppStorage("cacheMB") private var mb = 64
    @State private var size = 0
    @State private var cleared = false
    @State private var confirm = false
    private var language: String {
        let id = Locale.preferredLanguages.first ?? Locale.current.identifier
        return Locale(identifier: "en").localizedString(forIdentifier: id) ?? id
    }
    var body: some View {
        @Bindable var app = store
        Form {
            Section {
                NavigationLink {
                    NewsNotificationSettings()
                } label: {
                    LabeledContent {
                        Text(notifications.summary)
                    } label: {
                        Label("News notifications", systemImage: "bell.badge")
                    }
                }.accessibilityIdentifier("settings.notifications")
            }
            Section {
                Toggle("Prefer English on Home", isOn: $app.preferEnglish)
                Toggle("Auto-translate stories", isOn: store.setting($translate, "autoTranslate")).accessibilityIdentifier("settings.translation")
                LabeledContent("Device language", value: language)
                Toggle("Refresh news every minute", isOn: store.setting($refresh, "autoRefresh"))
                if let library = store.library, store.syncKey != nil, store.online == true, library.supportsPersonalizedNews {
                    @Bindable var account = library
                    Toggle("Personalize news", isOn: $account.personalizedNews)
                        .accessibilityIdentifier("settings.personalizedNews")
                    Text("Your saves, ratings, comments, reposts, reports and “Not interested” choices help rank Interests and select important alerts. Stories you hide stay hidden in Interests and Search even when personalization is off. Reading history is never tracked. Breaking alerts, topics and quiet hours stay the same.")
                        .font(.footnote).foregroundStyle(.secondary)
                    if library.personalizationPending { LibraryStatus(library: library) }
                }
            } header: {
                Text("Reading")
            } footer: {
                Text(
                    "Translation uses language packs on this device. You can switch back to the original on each story. Home syncs when opened, even with refresh off."
                )
            }
            Section {
                Toggle("Show comments", isOn: store.setting($comments, "showComments")).accessibilityIdentifier("settings.comments")
                Toggle("Voice comments", isOn: store.setting($voice, "enableVoice")).disabled(!comments)
                Toggle("Show sharing tools", isOn: store.setting($sharing, "showShareTools"))
            } header: {
                Text("Community")
            } footer: {
                Text(
                    store.api.community
                        ? "While the app is open, community activity syncs across devices. Recordings are uploaded only when you post them."
                        : "Only recordings you choose to post are uploaded. Safety checks and source notices stay on for everyone."
                )
            }
            Section {
                Toggle("Cache news and images", isOn: $cache)
                    .onChange(of: cache) {
                        store.configureCache(enabled: cache)
                        refreshSize()
                    }
                Picker("Image cache limit", selection: $mb) {
                    ForEach([16, 32, 64, 128, 256], id: \.self) { n in Text("\(n) MB").tag(n) }
                }.disabled(!cache).onChange(of: mb) {
                    store.configureCache(limit: mb)
                    refreshSize()
                }
                LabeledContent(
                    "Cache in use", value: ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file))
                Button {
                    confirm = true
                } label: {
                    Label("Clear cache", systemImage: "trash")
                }.accessibilityIdentifier("cache.clear")
                if cleared { Label("Cache cleared", systemImage: "checkmark.circle").foregroundStyle(.secondary) }
            } header: {
                Text("Storage")
            } footer: {
                Text(
                    "Clearing cached stories and images keeps your account, bookmarks and drafts. The latest stories will load when you reconnect."
                )
            }
        }
        .onAppear { refreshSize() }
        .navigationTitle("Settings").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Done") { dismiss() } }
        .confirmationDialog("Clear cached stories and images?", isPresented: $confirm, titleVisibility: .visible) {
            Button("Clear now", role: .destructive) {
                store.clearCache()
                refreshSize()
                cleared = true
            }
        }
    }
    func refreshSize() {
        size = store.cacheBytes
        cleared = false
    }
}

// Capture only user input. UserDefaults also receives remote changes and a
// generic onChange observer would upload those again from every open screen.
extension NewsStore {
    func setting(_ value: Binding<Bool>, _ key: String) -> Binding<Bool> {
        Binding(get: { value.wrappedValue }, set: { newValue in
            value.wrappedValue = newValue
            self.library?.setSetting(key, newValue)
        })
    }
}
