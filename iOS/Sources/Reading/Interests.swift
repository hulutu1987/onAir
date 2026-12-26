import SwiftUI

struct InterestsPage: View {
    @Environment(NewsStore.self) private var store
    @State private var active = "All"
    @State private var source = "All sources"
    private func filterButton(_ name: String) -> some View {
        Button {
            source = name
        } label: {
            if name == source {
                Label(platformName(name), systemImage: "checkmark")
            } else {
                Text(platformName(name))
            }
        }.accessibilityIdentifier("source." + name)
    }
    private var shown: [Story] {
        store.news.filter { item in
            guard store.interests.contains(item.topic) && (active == "All" || active == item.topic) else {
                return false
            }
            switch source {
            case "All sources": return true
            case "Publishers": return !item.isSocial && item.author == nil
            case "Social": return item.isSocial || item.includesPost()
            case "Creators": return item.owner != nil
            default: return item.matchesPlatform(source)
            }
        }
    }
    var body: some View {
        DiscoverList(stories: shown) { empty in
            PageHead(title: "Interests") {
                Button {
                    store.panel = .preferences
                } label: {
                    Label("Edit topics", systemImage: "slider.horizontal.3").font(.subheadline.bold())
                        .padding(.horizontal, 13).frame(height: 40)
                        .background(Color.signal.opacity(0.08), in: Capsule())
                }.accessibilityIdentifier("edit.interests")
            }
            OfflineBanner()
            if !store.interests.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 9) {
                        ForEach(["All"] + newsTopics.filter(store.interests.contains), id: \.self) { topic in
                            Button {
                                active = topic
                            } label: {
                                Text(topicName(topic)).font(.subheadline.weight(.semibold))
                                    .padding(.horizontal, 16).frame(height: 36)
                                    .foregroundStyle(active == topic ? .white : Color.ink)
                                    .background(active == topic ? Color.ink : Color.paper, in: Capsule())
                            }
                        }
                    }
                }.scrollIndicators(.hidden)
            }
            HStack(spacing: 10) {
                Menu {
                    Section("Show") {
                        ForEach(["All sources", "Publishers", "Social", "Creators"], id: \.self) { name in
                            filterButton(name)
                        }
                    }
                    Section("Platforms") {
                        ForEach(store.networks) { network in
                            filterButton(network.platform)
                        }
                    }
                    Button {
                        store.panel = .ranking
                    } label: {
                        Label("Source details", systemImage: "info.circle")
                    }
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "line.3.horizontal.decrease")
                        Text(platformName(source)).lineLimit(1).minimumScaleFactor(0.8)
                        Image(systemName: "chevron.down").font(.caption2)
                    }.foregroundStyle(Color.ink).frame(minHeight: 38)
                }.accessibilityIdentifier("source.filter")
                Spacer()
                if !store.readOnly {
                    Button {
                        store.panel = store.me.verified ? .link : .profile
                    } label: {
                        Label("Share link", systemImage: "link.badge.plus").frame(minHeight: 38)
                    }.accessibilityIdentifier("share.link")
                }
            }.font(.subheadline.weight(.semibold))
            Divider()
            if empty {
                ContentUnavailableView {
                    Label(
                        store.interests.isEmpty ? "Choose your topics" : "No matching stories",
                        systemImage: "square.grid.2x2")
                } description: {
                    if !store.readOnly, let network = store.networks.first(where: { $0.platform == source }), !network.configured {
                        Text("Automatic access is not connected. Verified creators can share a public post link.")
                    } else {
                        Text("Try another source or change your topics.")
                    }
                } actions: {
                    if source != "All sources" { Button("All sources") { source = "All sources" } }
                    Button("Choose topics") { store.panel = .preferences }.buttonStyle(.bordered)
                }.padding(.top, 70)
            }
        }
        .refreshable { await store.reload() }
        .onChange(of: store.interests) { active = "All" }
    }
}

struct TopicSelector: View {
    @Environment(NewsStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var pending = Set<String>()

    private func symbol(_ topic: String) -> String {
        [
            "国际": "globe", "财经": "chart.line.uptrend.xyaxis", "科技": "cpu", "社会": "person.3",
            "文化": "theatermasks", "体育": "figure.run", "健康": "heart.text.square", "环境": "leaf",
            "科学": "atom", "生活": "cup.and.saucer",
            "政治": "building.columns", "金融": "banknote", "游戏": "gamecontroller", "加密币": "bitcoinsign.circle",
            "娱乐": "film", "动漫": "books.vertical",
        ][topic] ?? "newspaper"
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                HStack {
                    Text("\(pending.count) selected").foregroundStyle(Color.mutedInk)
                    Spacer()
                    Button(pending.count == newsTopics.count ? "Clear" : "Select all") {
                        pending = pending.count == newsTopics.count ? [] : Set(newsTopics)
                    }
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 144), spacing: 12)], spacing: 12) {
                    ForEach(newsTopics, id: \.self) { topic in
                        let on = pending.contains(topic)
                        Button {
                            if on { pending.remove(topic) } else { pending.insert(topic) }
                        } label: {
                            VStack(alignment: .leading, spacing: 18) {
                                HStack {
                                    Image(systemName: symbol(topic)).font(.title2.weight(.medium))
                                    Spacer()
                                    Image(systemName: on ? "checkmark.circle.fill" : "circle")
                                        .font(.title2).foregroundStyle(on ? Color.signal : Color.mutedInk)
                                        .background(.white, in: Circle())
                                }
                                Text(topicName(topic)).font(.headline).lineLimit(2).minimumScaleFactor(0.82)
                                    .multilineTextAlignment(.leading)
                            }
                            .foregroundStyle(on ? Color.white : Color.ink)
                            .padding(14).frame(maxWidth: .infinity)
                            .background(on ? Color.ink : Color.paper, in: RoundedRectangle(cornerRadius: 13))
                        }
                        .accessibilityLabel(topicName(topic)).accessibilityAddTraits(on ? .isSelected : [])
                        .accessibilityIdentifier("topic.\(topicName(topic))")
                    }
                }
            }.padding(20)
        }
        .navigationTitle("Choose topics").navigationBarTitleDisplayMode(.inline)
        #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            .defaultScrollAnchor(ProcessInfo.processInfo.arguments.contains("-onair-topic-picker-audit") ? .bottom : .top,
                                 for: .initialOffset)
        #endif
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") {
                    store.interests = pending
                    dismiss()
                }
            }
        }
        .onAppear { pending = store.interests }
        .onChange(of: store.interests) { old, current in
            if pending == old { pending = current }
        }
    }
}

struct LibraryPage: View {
    @Environment(NewsStore.self) private var store
    var isPosts = false
    var body: some View {
        let items = isPosts ? store.myPosts : store.saved
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                OfflineBanner()
                if items.isEmpty {
                    ContentUnavailableView(
                        isPosts ? "No posts yet" : "No saved stories",
                        systemImage: isPosts ? "square.and.pencil" : "bookmark",
                        description: Text(
                            isPosts
                                ? "Verify your profile to publish or repost stories."
                                : "Tap the bookmark next to a story to save it here.")
                    )
                    .padding(.top, 100)
                }
                StoryRows(stories: items)
            }.frame(maxWidth: 710).padding(20).frame(maxWidth: .infinity)
        }
        .navigationTitle(isPosts ? "My posts" : "Saved").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !isPosts {
                ToolbarItem(placement: .topBarTrailing) { SearchButton() }
            }
        }
        .refreshable { await store.reload() }
    }
}

struct SearchPage: View {
    @Environment(NewsStore.self) private var store
    @State private var query = ""
    private var results: [Story] {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let visible = Set(store.news.map(\.id))
        let all = store.news + store.saved.filter { !visible.contains($0.id) }
        return term.isEmpty
            ? all
            : all.filter {
                [
                    $0.title, topicName($0.topic), $0.byline, regionName($0.region), $0.source, $0.summary, $0.body,
                    $0.forwardedBy?.name ?? "",
                ]
                .contains { $0.localizedCaseInsensitiveContains(term) }
            }
    }
    var body: some View {
        DiscoverList(stories: results) { empty in
            OfflineBanner()
            if empty { ContentUnavailableView.search(text: query) }
        }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Search stories").navigationBarTitleDisplayMode(.inline)
        .searchable(
            text: $query, placement: .navigationBarDrawer(displayMode: .always),
            prompt: "Title, source, region or author")
    }
}

/// Native list swipes keep horizontal gestures separate from the article
/// and bookmark buttons. The Saved and My posts pages never opt in.
private struct DiscoverList<Header: View>: View {
    @Environment(NewsStore.self) private var store
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    let stories: [Story]
    @ViewBuilder let header: (Bool) -> Header
    @State private var recent: Story?

    var body: some View {
        let hidden = store.dismissedIDs
        let visible = hidden.isEmpty ? stories : stories.filter { !hidden.contains($0.id) || !$0.canDismiss }
        List {
            VStack(alignment: .leading, spacing: 14) { header(visible.isEmpty) }
                .buttonStyle(.plain)
                .listRowSeparator(.hidden)
                .listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 0, trailing: 20))
                .listRowBackground(Color.clear)
            StoryRows(stories: visible) { story in
                store.setDismissed(story, hidden: true)
                recent = story
            }
            .listRowSeparator(.hidden)
            .listRowInsets(EdgeInsets(top: 14, leading: 20, bottom: 0, trailing: 20))
            .listRowBackground(Color.clear)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .frame(maxWidth: 750).frame(maxWidth: .infinity)
        .safeAreaInset(edge: .bottom) {
            if let recent, hidden.contains(recent.id) {
                HStack(spacing: 12) {
                    Label("Story hidden", systemImage: "eye.slash").font(.subheadline)
                    Spacer()
                    Button("Undo") {
                        store.setDismissed(recent, hidden: false)
                        self.recent = nil
                    }
                    .font(.subheadline.bold())
                    .frame(minHeight: 44)
                    .accessibilityHint(recent.title)
                    .accessibilityIdentifier("dismiss.undo")
                }
                .padding(.horizontal, 18).padding(.vertical, 4)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
                .frame(maxWidth: 680).padding(.horizontal, 16).padding(.bottom, 8)
                .task(id: recent.id) {
                    do { try await Task.sleep(for: .seconds(voiceOver ? 30 : 8)) } catch { return }
                    if self.recent?.id == recent.id { self.recent = nil }
                }
            }
        }
        .onChange(of: ObjectIdentifier(store.api)) { recent = nil }
        .onChange(of: store.me.id) { recent = nil }
    }
}

struct StoryRows: View {
    @Environment(NewsStore.self) private var store
    let stories: [Story]
    var hide: ((Story) -> Void)? = nil
    var body: some View {
        let covers = Story.coverIDs(in: stories)
        ForEach(stories) { item in
            let showImage = covers.contains(item.id)
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    store.open(item)
                } label: {
                    VStack(alignment: .leading, spacing: 10) {
                        switch item.format {
                        case .long:
                            if showImage { Cover(story: item, ratio: 2.18) }
                            if item.video != nil { VideoBadge() }
                            Text(item.title).font(.system(size: 24, weight: .bold, design: .serif))
                            Text(item.brief).font(.body).lineLimit(3).foregroundStyle(Color.mutedInk)
                        case .short:
                            HStack(spacing: 11) {
                                Rectangle().fill(Color.signal).frame(width: 3)
                                VStack(alignment: .leading, spacing: 7) {
                                    if item.video != nil { VideoBadge() }
                                    Text(item.title).font(.headline)
                                    Text(item.brief).font(.subheadline).foregroundStyle(Color.mutedInk).lineLimit(3)
                                }
                                Spacer(minLength: 0)
                                if showImage {
                                    Cover(story: item, ratio: 1, rounded: 8, thumbnailWidth: 76)
                                }
                            }
                        default:
                            HStack(alignment: .top, spacing: 14) {
                                VStack(alignment: .leading, spacing: 7) {
                                    HStack(spacing: 8) {
                                        Text(topicName(item.topic)).font(.caption.bold()).foregroundStyle(Color.signal)
                                        if item.video != nil { VideoBadge() }
                                    }
                                    Text(item.title).font(.system(size: 18, weight: .semibold)).lineSpacing(3)
                                        .lineLimit(4)
                                    if !item.brief.isEmpty {
                                        Text(item.brief).font(.subheadline).lineSpacing(3).foregroundStyle(
                                            Color.mutedInk
                                        ).lineLimit(2)
                                    }
                                }
                                Spacer(minLength: 0)
                                if showImage {
                                    Cover(story: item, ratio: 1.23, rounded: 10, thumbnailWidth: 112)
                                }
                            }
                        }
                    }
                    .multilineTextAlignment(.leading).foregroundStyle(Color.ink).contentShape(Rectangle())
                }.buttonStyle(.plain)
                    .accessibilityIdentifier("story.row." + item.id)
                HStack {
                    Origin(story: item)
                    Spacer(minLength: 1)
                    if let hide, item.canDismiss {
                        Menu {
                            Button("Not interested", systemImage: "eye.slash") { hide(item) }
                        } label: {
                            Image(systemName: "ellipsis").foregroundStyle(Color.mutedInk)
                                .frame(width: 40, height: 42)
                        }
                        .accessibilityLabel("Story options")
                        .accessibilityIdentifier("options." + item.id)
                    }
                    SaveButton(story: item).buttonStyle(.plain)
                }.padding(.top, 5)
                Divider().padding(.top, 12)
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                if let hide, item.canDismiss {
                    Button("Not interested", systemImage: "eye.slash") { hide(item) }
                        .tint(.orange)
                        .accessibilityIdentifier("dismiss." + item.id)
                }
            }
        }
    }
}
