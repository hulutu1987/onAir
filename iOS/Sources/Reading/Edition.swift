import SwiftUI

struct Edition: View {
    @Environment(NewsStore.self) private var store
    @ViewBuilder var body: some View {
        #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            if HomeInspection.enabled {
                ScrollViewReader { proxy in
                    timeline.task { await HomeInspection.run(store, proxy: proxy) }
                }
            } else {
                timeline
            }
        #else
            timeline
        #endif
    }

    private var timeline: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 10) {
                    Image("mark").resizable().frame(width: 36, height: 36)
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    Text("onAir").font(.system(size: 30, weight: .black)).tracking(-1.4).lineLimit(1)
                        .minimumScaleFactor(0.75).layoutPriority(1).foregroundStyle(Color.ink)
                    Spacer()
                    Text(NewsDate.string(Date(), "EEE, MMM d")).font(.system(size: 12, weight: .medium)).lineLimit(1)
                        .minimumScaleFactor(0.8)
                        .foregroundStyle(Color.mutedInk)
                    SearchButton()
                }
                .padding(.vertical, 14)
                Divider().overlay(Color.ink)
                OfflineBanner().padding(.top, store.editionDescription.isEmpty ? 0 : 12)
                HStack(spacing: 7) {
                    Button {
                        store.panel = .ranking
                    } label: {
                        HStack(spacing: 6) {
                            Text(store.editionName).font(.system(size: 20, weight: .heavy))
                                .foregroundStyle(Color.ink).lineLimit(1).minimumScaleFactor(0.85)
                            Text("TOP 10").font(.system(size: 14, weight: .black, design: .rounded)).italic()
                                .foregroundStyle(Color.signal)
                            Image(systemName: "info.circle").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Sources and ranking").accessibilityIdentifier("edition.settings")
                    Spacer()
                    Button {
                        Task { await store.reload() }
                    } label: {
                        HStack(spacing: 5) {
                            if store.updating {
                                ProgressView().controlSize(.mini)
                            } else {
                                Image(systemName: "arrow.clockwise")
                            }
                            Text(store.status).lineLimit(1).minimumScaleFactor(0.8)
                        }.font(.caption).foregroundStyle(Color.mutedInk)
                    }
                    .accessibilityLabel("Sync stories. " + store.status)
                }.padding(.vertical, 15)
                let stories = store.top
                if stories.isEmpty {
                    if store.updating || store.online == nil {
                        ProgressView("Loading live stories…").frame(maxWidth: .infinity, minHeight: 240)
                    } else {
                        ContentUnavailableView(
                            "No recent stories", systemImage: "newspaper",
                            description: Text("Pull down to check for headlines from the last 24 hours."))
                    }
                }
                ForEach(Array(stories.enumerated()), id: \.element.id) { index, story in
                    TopStory(story: story, rank: index + 1).id(story.id)
                    if index != stories.count - 1 {
                        Divider().padding(.top, 16).padding(.bottom, 22)
                    }
                }
                if !stories.isEmpty {
                    Text(["Trending", "Latest"].contains(store.editionName) ? "You’re caught up" : "End of this edition").font(.footnote).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity).padding(.vertical, 32)
                }
            }
            .frame(maxWidth: 690).padding(.horizontal, 20).frame(maxWidth: .infinity)
        }
        .refreshable { await store.reload() }
    }
}

private struct TopStory: View {
    @Environment(NewsStore.self) private var store
    let story: Story
    let rank: Int
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                store.open(story)
            } label: {
                VStack(alignment: .leading, spacing: 0) {
                    Cover(story: story, ratio: 16.0 / 9, rank: rank)
                    Text(story.title).font(.system(size: rank == 1 ? 24 : 22, weight: .bold))
                        .foregroundStyle(Color.ink).lineSpacing(4).padding(.top, 10)
                        .fixedSize(horizontal: false, vertical: true)
                    if !story.brief.isEmpty {
                        Text(story.brief).font(.system(size: 16)).foregroundStyle(Color.ink.opacity(0.73))
                            .lineSpacing(5).lineLimit(3).padding(.top, 9)
                    }
                }
                .multilineTextAlignment(.leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("rank.\(rank)")
            HStack(spacing: 3) {
                Origin(story: story)
                Spacer()
                SaveButton(story: story)
            }.padding(.top, 5).padding(.trailing, -7)
        }
    }
}

struct AboutRanking: View {
    @Environment(NewsStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        let media = store.news.filter { $0.author == nil && $0.forwardedBy == nil && !$0.isSocial }
        let sources = Set(media.map(\.source) + media.flatMap { $0.related.filter { !$0.isPost }.map(\.source) }).sorted()
        List {
            Section("Home language") {
                @Bindable var preferences = store
                Toggle("Prefer English", isOn: $preferences.preferEnglish)
                    .accessibilityIdentifier("edition.english")
                Text(
                    "Give priority to recent reports in English. Turn this off to see the global ranking across languages. Interests includes all languages."
                )
                .font(.footnote).foregroundStyle(Color.mutedInk)
            }
            Section("Feed activity") {
                LabeledContent("Edition", value: store.editionName)
                if let sync = store.syncedAt {
                    LabeledContent("Last synced", value: NewsDate.string(sync, "MMM d, HH:mm z"))
                }
                if let fetch = store.lastFetch {
                    LabeledContent("Last successful fetch", value: NewsDate.string(fetch, "MMM d, HH:mm z"))
                }
                if let info = store.editionStatus {
                    if let attempt = info.lastAttemptAt.flatMap(NewsDate.date) {
                        LabeledContent("Last check", value: NewsDate.string(attempt, "MMM d, HH:mm z"))
                    }
                    if let n = info.feedCount {
                        LabeledContent("Publisher feeds with results", value: info.feedTotal.map { "\(n) of \($0)" } ?? "\(n)")
                    }
                    if let n = info.sourceCount { LabeledContent("Sources included", value: "\(n)") }
                    if let n = info.storyCount { LabeledContent("Stories collected", value: "\(n)") }
                    let images = Set(store.news.filter { $0.owner == nil }.compactMap(\.imageURL))
                    LabeledContent("Source images", value: "\(images.count)")
                }
                if !store.editionDescription.isEmpty {
                    Text(store.editionDescription).font(.footnote).foregroundStyle(Color.mutedInk)
                }
            }
            Section("Top 10") {
                if let since = store.editionStatus?.homeSince.flatMap(NewsDate.date) {
                    LabeledContent("Published", value: NewsDate.string(since, "MMM d, HH:mm z"))
                    if let next = store.editionStatus?.homeRefreshAfter.flatMap(NewsDate.date) {
                        LabeledContent("Next edition from", value: NewsDate.string(next, "MMM d, HH:mm z"))
                    }
                    Text("Each edition stays in place for at least two hours. Corrections and withdrawals can take effect sooner. For the latest headlines, see 24h Live.")
                }
                if let updated = store.editionStatus?.homeSince.flatMap(NewsDate.date) ?? store.updated, !store.top.isEmpty {
                    let recent = store.top.filter { item in
                        guard let date = NewsDate.date(item.publishedAt) else { return false }
                        return (0...1800).contains(updated.timeIntervalSince(date))
                    }.count
                    let publishers = Set(store.top.map { item in
                        ["BBC Sport", "BBC News"].contains(item.source) ? "BBC" : item.source
                    })
                    LabeledContent("Publishers", value: "\(publishers.count)")
                    LabeledContent("Under 30 min at refresh", value: "\(recent) of \(store.top.count)")
                }
                if store.usesTrendRanking {
                    Text("We rank recent events using coverage across publishers and regions, public activity, search trends and reader ratings.")
                    Text("Search counts show how many markets have a matching search trend. Source counts show recent coverage across publishers. Popularity alone does not verify a report.")
                } else {
                    Text("We select recent events from different publishers, topics and regions. Multiple outlets covering the same event can help it enter the list.")
                }
                Text(
                    "A burst of activity on a source account or engagement from verified readers can give a small boost. Reader reposts never reset the publication date."
                )
                Text(
                    "The app checks for new reports while it’s open. Pull down to sync. If updates are delayed, check the last successful fetch above."
                )
            }
            Section("Platforms") {
                ForEach(store.networks) { source in
                    HStack {
                        Text(platformName(source.platform))
                        Spacer()
                        Text(store.sourceState(source)).font(.caption).foregroundStyle(Color.mutedInk)
                    }
                }
                Text(
                    "X and Truth Social counts include reports with a related original post. Open Related sources in a report to view the post. Creators write their own summaries for shared links."
                ).font(.footnote).foregroundStyle(Color.mutedInk)
            }
            Section("Attribution") {
                Text(
                    "Open the original for the full story and corrections. A photo may come from another publisher covering the same event. Tap the photo credit in the story to open its source."
                )
            }
            if let rows = store.editionStatus?.sources, !rows.isEmpty {
                Section("Stories by source") {
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        LabeledContent(row.name, value: "\(row.count)")
                    }
                }
            } else {
                Section("Publishers in this edition · \(sources.count)") {
                    ForEach(sources, id: \.self) { source in Text(source) }
                }
            }
        }
        .navigationTitle("Sources & ranking").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Done") { dismiss() } }
    }
}
