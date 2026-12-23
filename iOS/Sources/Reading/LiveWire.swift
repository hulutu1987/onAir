import SwiftUI

struct LiveWire: View {
    @Environment(NewsStore.self) private var store
    @AppStorage("showShareTools") private var showShareTools = true
    @State private var sharing: WireEntry?
    @AppStorage("autoRefresh") private var autoRefresh = true
    @State private var webpage: WebPage?
    @State private var position = ScrollPosition(edge: .top)
    @State private var highlighted: String?
    @State private var readingIDs: Set<String>?
    @State private var linkedReport: WireEntry?
    @State private var topicChange = 0

    private var status: String {
        if store.updating || store.online == nil { return "Checking for updates…" }
        let time = store.lastFetch.map { " · " + NewsDate.string($0, "HH:mm:ss") } ?? ""
        if store.online != true { return "Offline" + time }
        if store.editionOrigin != "live" { return "Waiting for a live edition" }
        guard let date = store.lastFetch else { return "Last update unknown" }
        return (abs(store.clock.timeIntervalSince(date)) >= 900 ? "Delayed" : "Updated") + time
    }

    var body: some View {
        let current = store.liveReports
        // Delay insertions while reading. Withdrawals and expirations still take effect immediately.
        let visible = current.filter { readingIDs?.contains($0.id) ?? true }
        let reports = visible.isEmpty ? current : visible
        let pending = current.count - reports.count
        VStack(spacing: 0) {
            header(count: current.count)
            Divider().overlay(Color.ink)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
                    if reports.isEmpty {
                        emptyState
                    } else {
                        let calendar = Calendar.current
                        let groups = Dictionary(grouping: reports) { calendar.startOfDay(for: $0.date) }
                        ForEach(groups.keys.sorted(by: >), id: \.self) { day in
                            Section {
                                ForEach(groups[day] ?? []) { entry in
                                    HStack(alignment: .top, spacing: 2) {
                                        Button { webpage = WebPage(id: entry.url) } label: {
                                            WireRow(entry: entry, breaking: entry.breaking(at: store.clock), latest: entry.id == current.first?.id)
                                        }
                                        .buttonStyle(.plain)
                                        .accessibilityIdentifier("wire.story." + entry.id)
                                        .accessibilityHint(entry.report.voice == nil ? "Open original story" : "Open original post")
                                        if showShareTools {
                                            Button { sharing = entry } label: {
                                                Image(systemName: "square.and.arrow.up").font(.subheadline.weight(.medium))
                                                    .foregroundStyle(Color.mutedInk).frame(width: 44, height: 44)
                                                    .contentShape(Rectangle())
                                            }
                                            .accessibilityLabel("Share update")
                                            .accessibilityIdentifier("wire.share." + entry.id)
                                        }
                                    }
                                    .background {
                                        if highlighted == entry.id {
                                            RoundedRectangle(cornerRadius: 9).fill(Color.signal.opacity(0.09))
                                                .padding(.horizontal, -6)
                                        }
                                    }
                                    .id(entry.id)
                                }
                            } header: {
                                dayHeader(day)
                            }
                        }
                        Text("End of the last 24 hours")
                            .font(.footnote).foregroundStyle(Color.mutedInk)
                            .frame(maxWidth: .infinity).padding(.vertical, 23)
                    }
                }
                .padding(.horizontal, 18)
            }
            .scrollPosition($position)
            .task(id: store.wireTarget) {
                guard let id = store.wireTarget else { return }
                webpage = nil
                linkedReport = nil
                readingIDs = nil
                if !store.wire.contains(where: { $0.id == id }) {
                    if !store.updating { await store.reload() }
                    while store.updating && !Task.isCancelled {
                        do { try await Task.sleep(for: .milliseconds(120)) } catch { return }
                    }
                }
                guard !Task.isCancelled, store.wireTarget == id else { return }
                if let entry = store.wire.first(where: { $0.id == id && Date().timeIntervalSince($0.date) < 86400 }) {
                    // A push or deep link can refer to a hidden topic. Open it
                    // without changing the saved choices or repopulating the feed.
                    if !store.wireFilter.matches(entry) {
                        linkedReport = entry
                        store.wireTarget = nil
                        return
                    }
                    highlighted = id
                    await Task.yield()
                    position.scrollTo(id: id, anchor: .center)
                    #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                        if showShareTools, ShareDeviceCheck.requested(id) {
                            sharing = store.wire.first { $0.id == id }
                        }
                    #endif
                } else {
                    store.notice = Notice("This update is no longer available in 24h Live.")
                }
                store.wireTarget = nil
            }
            .task(id: highlighted) {
                guard highlighted != nil else { return }
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
                withAnimation { highlighted = nil }
            }
            .onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.contentOffset.y + geometry.contentInsets.top > 24
            } action: { _, reading in
                readingIDs = reading ? Set(current.map(\.id)) : nil
            }
            .onChange(of: store.server) { readingIDs = nil }
            .onChange(of: visible.isEmpty) { if visible.isEmpty { readingIDs = nil } }
            .refreshable { await store.reload() }
            .overlay(alignment: .top) {
                if pending > 0 {
                    Button {
                        readingIDs = nil
                        position.scrollTo(edge: .top)
                    } label: {
                        Label(pending == 1 ? "1 new update" : "\(pending) new updates", systemImage: "arrow.up")
                            .font(.subheadline.bold()).foregroundStyle(.white)
                            .padding(.horizontal, 16).frame(height: 40)
                            .background(Color.signal, in: Capsule()).shadow(color: .black.opacity(0.14), radius: 5, y: 3)
                    }
                    .accessibilityIdentifier("wire.new").padding(.top, 6)
                }
            }
        }
        .frame(maxWidth: 720).frame(maxWidth: .infinity)
        #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            .task {
                if HomeInspection.inspectingTopics || ProcessInfo.processInfo.arguments.contains("-onair-wire-audit") {
                    await HomeInspection.inspectWire(store, select: selectTopic)
                }
            }
        #endif
        .task(id: topicChange) {
            guard topicChange > 0 else { return }
            do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
            if !store.updating { await store.reload() }
        }
        .sheet(item: $linkedReport) { entry in
            NavigationStack {
                SharedBulletin(entry: entry)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { linkedReport = nil } } }
            }
        }
        .sheet(item: $sharing) { entry in ShareStory(entry: entry, url: store.permalink(entry)) }
        .onChange(of: store.readingLink) {
            if store.readingLink != nil { sharing = nil; webpage = nil; linkedReport = nil }
        }
        .sheet(item: $webpage) { web in OriginalReader(url: web.id).ignoresSafeArea() }
    }

    private func selectTopic(_ topic: String?) {
        readingIDs = nil
        highlighted = nil
        store.setWireFilter(store.wireFilter.toggling(topic))
        position.scrollTo(edge: .top)
        topicChange += 1
    }

    private func chip(_ topic: String?) -> some View {
        let label = topic.map(topicName) ?? "All"
        let selected = topic.map { store.wireFilter.selected.contains($0) } ?? store.wireFilter.selected.isEmpty
        return Button { selectTopic(topic) } label: {
            HStack(spacing: 5) {
                if selected && topic != nil {
                    Image(systemName: "checkmark").font(.caption.bold()).accessibilityHidden(true)
                }
                Text(label).font(.subheadline.weight(.semibold))
            }
            .foregroundStyle(selected ? Color.white : Color.ink)
            .padding(.horizontal, 13).frame(minHeight: 34)
            .background(selected ? Color.ink : Color.paper, in: Capsule())
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityIdentifier("wire.topic." + label)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityHint(topic == nil ? "Show all topics" : "Toggle this topic. Select multiple topics to combine them.")
    }

    private func header(count: Int) -> some View {
        VStack(spacing: 0) {
            PageHead(title: "24h Live") {
                Toggle("Auto-refresh", isOn: store.setting($autoRefresh, "autoRefresh"))
                    .font(.caption.weight(.semibold)).foregroundStyle(Color.mutedInk)
                    .fixedSize().accessibilityIdentifier("wire.auto")
            }
            HStack(spacing: 7) {
                chip(nil)
                ScrollViewReader { scroller in
                    ScrollView(.horizontal) {
                        HStack(spacing: 7) {
                            ForEach(WireFilter.topics, id: \.self) { topic in chip(topic).id(topic) }
                        }
                    }
                    .scrollIndicators(.hidden)
                    .onChange(of: store.wireFilter, initial: true) { old, new in
                        // Keep a restored or newly selected topic visible even
                        // if it falls outside the first screen of categories.
                        let added = new.selected.subtracting(old.selected)
                        if let topic = WireFilter.topics.first(where: (added.isEmpty ? new.selected : added).contains) {
                            scroller.scrollTo(topic, anchor: .center)
                        }
                    }
                }
            }
            HStack {
                Text("\(count) · English · Local time").foregroundStyle(Color.mutedInk)
                Spacer()
                Button {
                    Task { await store.reload() }
                } label: {
                    HStack(spacing: 6) {
                        Text(status).monospacedDigit()
                        Image(systemName: "arrow.clockwise")
                    }
                    .frame(minHeight: 36)
                }.disabled(store.updating)
                .accessibilityIdentifier("wire.refresh")
                .accessibilityHint("Refresh news")
            }
            .font(.caption.weight(.medium))
        }
        .padding(.horizontal, 18).padding(.bottom, 4)
    }

    private func dayHeader(_ day: Date) -> some View {
        let calendar = Calendar.current
        let today = calendar.isDate(day, inSameDayAs: store.clock)
        let yesterday = calendar.isDate(day, inSameDayAs: calendar.date(byAdding: .day, value: -1, to: store.clock) ?? store.clock)
        return HStack(spacing: 10) {
            if today || yesterday {
                Text(today ? "Today" : "Yesterday").font(.subheadline.bold()).foregroundStyle(Color.ink)
            }
            Text(NewsDate.string(day, "EEE, MMM d")).font(.caption).foregroundStyle(Color.mutedInk)
            Rectangle().fill(Color.ink.opacity(0.12)).frame(height: 1)
        }
        .padding(.vertical, 12).background(.white)
    }

    private var emptyState: some View {
        VStack(spacing: 10) {
            if store.updating || store.online == nil {
                ProgressView("Loading updates…")
            } else {
                Text(store.wireFilter.selected.isEmpty ? "No updates in the last 24 hours" : "No updates in these topics")
                    .font(.headline)
                Text(store.online == false ? "Reconnect to load the latest news." : "Pull down to check for new English reports.")
                    .foregroundStyle(Color.mutedInk).font(.subheadline)
                Button("Refresh") { Task { await store.reload() } }.buttonStyle(.bordered)
                if !store.wireFilter.selected.isEmpty { Button("Show all topics") { selectTopic(nil) } }
            }
        }
        .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.top, 100)
        .accessibilityIdentifier("wire.empty")
    }
}

private struct WireRow: View {
    let entry: WireEntry
    let breaking: Bool
    let latest: Bool
    @Environment(\.colorScheme) private var scheme

    private var alert: Color {
        scheme == .dark ? Color(red: 1, green: 0.41, blue: 0.39) : Color(red: 0.76, green: 0.09, blue: 0.12)
    }

    var body: some View {
        let item = entry.report
        HStack(alignment: .top, spacing: 9) {
            Text(NewsDate.string(entry.date, "HH:mm:ss"))
                .font(.system(size: 13, weight: .semibold, design: .monospaced))
                .foregroundStyle(item.important ? alert : (latest ? Color.ink : Color.mutedInk))
                .fixedSize().padding(.top, 8)
            Circle()
                .fill(item.important ? alert : (latest ? Color.ink : Color.mutedInk))
                .frame(width: 7, height: 7)
                .background(Circle().fill(.white).padding(-3))
                .overlay { if latest { Circle().stroke((item.important ? alert : Color.ink).opacity(0.16), lineWidth: 6) } }
                .padding(.top, 12)
                .frame(maxHeight: .infinity, alignment: .top)
                .background(Color.ink.opacity(0.14).frame(width: 1))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 7) {
                if breaking {
                    Label("BREAKING", systemImage: "bolt.fill")
                        .labelStyle(.titleAndIcon)
                        .font(.caption2.weight(.heavy)).tracking(0.7)
                        .foregroundStyle(alert)
                        .padding(.horizontal, 7).padding(.vertical, 4)
                        .background(alert.opacity(0.09), in: RoundedRectangle(cornerRadius: 5))
                        .accessibilityLabel("Breaking news")
                }
                Text(item.title)
                    .font(item.important ? .headline.bold() : .headline)
                    .lineSpacing(3).foregroundStyle(item.important ? alert : Color.ink)
                    .accessibilityLabel((item.important && !breaking ? "Important. " : "") + item.title)
                if !item.brief.isEmpty {
                    Text(item.brief).font(.subheadline).lineSpacing(3).foregroundStyle(Color.ink.opacity(0.8))
                }
                Text(item.byline + "  ·  " + topicName(item.topic))
                    .font(.caption.weight(.medium)).foregroundStyle(Color.mutedInk)
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 5).padding(.bottom, 22)
        }
        .fixedSize(horizontal: false, vertical: true)
        .contentShape(Rectangle())
    }
}


/// A bulletin shared after it left 24h Live gets its own read-only page.
struct SharedBulletin: View {
    @Environment(NewsStore.self) private var store
    @AppStorage("showShareTools") private var showShareTools = true
    @State private var sharing = false
    @State private var webpage: WebPage?
    let entry: WireEntry

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text(topicName(entry.report.topic).uppercased()).font(.caption.bold()).tracking(1)
                    .foregroundStyle(Color.signal)
                Text(entry.report.title).font(.title.bold())
                Text(entry.report.byline).font(.headline)
                Text(NewsDate.stamp(entry.report.publishedAt, detailed: true))
                    .font(.subheadline).foregroundStyle(Color.mutedInk)
                Divider()
                if !entry.report.brief.isEmpty {
                    Text(entry.report.brief).lineSpacing(4)
                }
                Button { webpage = WebPage(id: entry.url) } label: {
                    Label(entry.report.voice == nil ? "Read original" : "Open original post", systemImage: "arrow.up.right")
                }
                .buttonStyle(.borderedProminent)
            }
            .frame(maxWidth: 702, alignment: .leading).padding(20)
        }
        .navigationTitle("Shared update").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if showShareTools {
                Button { sharing = true } label: { Label("Share update", systemImage: "square.and.arrow.up") }
            }
        }
        .sheet(item: $webpage) { web in OriginalReader(url: web.id).ignoresSafeArea() }
        .sheet(isPresented: $sharing) { ShareStory(entry: entry, url: store.permalink(entry)) }
        .onChange(of: store.readingLink) {
            if store.readingLink != nil { sharing = false; webpage = nil }
        }
    }
}
