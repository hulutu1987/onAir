import SafariServices
import SwiftUI
import Translation

struct WebPage: Identifiable { let id: URL }
struct OriginalReader: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController {
        let reader = SFSafariViewController(url: url)
        return reader
    }
    func updateUIViewController(_ uiViewController: SFSafariViewController, context: Context) {}
}

struct ArticlePage: View {
    @Environment(NewsStore.self) private var store
    let id: String

    var body: some View {
        let archive = HighlightArchive(account: store.highlightAccount, story: id)
        ArticleDetail(archive: archive, id: id).id(archive)
    }
}

private struct ArticleDetail: View {
    let archive: HighlightArchive
    @State private var highlights = StoryHighlights()
    @Environment(NewsStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let id: String
    @State private var webpage: WebPage?
    @State private var report = false
    @State private var removing = false
    @AppStorage("autoTranslate") private var autoTranslate = true
    @AppStorage("showShareTools") private var showShareTools = true
    @AppStorage("showComments") private var showComments = true
    @State private var sharing = false
    @State private var rating = false
    @State private var translate = false
    @State private var reason = ""
    @State private var blocked: Publisher?
    @State private var repost = false
    @State private var keep: Story?
    @State private var opened: (page: PublisherPage, result: ArticleRead)?
    @State private var retry = 0
    private struct ReadingRequest: Hashable {
        let page: PublisherPage?
        let attempt: Int
    }

    var body: some View {
        Group {
            if let item = store.story(id) ?? (keep?.owner == nil && keep?.submittedBy == nil ? keep : nil) {
                ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        OfflineBanner()
                        reading(item)
                        if let signals = item.ranking, store.top.contains(where: { $0.id == item.id }) {
                            DisclosureGroup {
                                VStack(alignment: .leading, spacing: 6) {
                                    Text("Published " + NewsDate.stamp(item.publishedAt, detailed: true))
                                    if signals.version == 3, let count = signals.searchMarkets, count > 0 {
                                        Text(count == 1 ? "Matched a trending search in one market."
                                                        : "Matched trending searches in \(count) markets.")
                                    }
                                    if let count = signals.recentSources, count > 1 {
                                        Text("Related coverage from at least \(count) publishers within 30 minutes of this report.")
                                    }
                                    if signals.networkMomentum == true {
                                        Text("More early interactions than other recent posts from this account.")
                                    }
                                    if signals.readerInterest == true {
                                        Text("Several verified readers engaged in the last 30 minutes.")
                                    }
                                    Text("We balance recent reporting across publishers, topics and regions.")
                                }
                                .font(.footnote).foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.top, 5)
                            } label: {
                                Label("Why this story?", systemImage: "chart.bar")
                                    .font(.subheadline.weight(.semibold))
                            }
                            .accessibilityIdentifier("story.ranking")
                        }
                        if store.canEvaluate(item) {
                            Button { rating = true } label: {
                                Label("Check the facts", systemImage: "checkmark.bubble")
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.bordered).controlSize(.large)
                            .accessibilityIdentifier("article.rate")
                        }
                        if !item.visibleSources.isEmpty { references(item) }
                        if store.readOnly {
                            Label("Connect to your news service to comment or repost.", systemImage: "lock")
                                .font(.footnote).foregroundStyle(Color.mutedInk)
                                .accessibilityIdentifier("article.readOnly")
                        } else {
                            repostButton(item)
                            if showComments {
                                Divider()
                                Discussion(story: item)
                            }
                        }
                        Divider()
                        StoryRatingPanel(story: item)
                    }
                    .frame(maxWidth: 702, alignment: .leading)
                    .padding(.horizontal, 20).padding(.top, 14).padding(.bottom, 36)
                    .frame(maxWidth: .infinity)
                }
                #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                    .task(id: item.video) {
                        guard let video = item.video, video.kind == "youtube",
                              YouTubePlayback.requested(item.id) else { return }
                        do { try await Task.sleep(for: .milliseconds(950)) } catch { return }
                        proxy.scrollTo(video, anchor: .center)
                    }
                #endif
                }
                .sheet(isPresented: $sharing) {
                    ShareStory(story: item, url: store.permalink(item), article: articleBody(item))
                }
                .toolbar {
                    if showShareTools {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button {
                                sharing = true
                            } label: {
                                Label("Share story", systemImage: "square.and.arrow.up")
                            }
                            .accessibilityIdentifier("article.share")
                        }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        SaveButton(story: item)
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu {
                            Button {
                                translate = true
                            } label: {
                                Label("Translate story", systemImage: "translate")
                            }
                            if !showShareTools && DistributionPolicy.canExport(item) {
                                Button { sharing = true } label: {
                                    Label("Download story", systemImage: "square.and.arrow.down")
                                }
                            }
                            if DistributionPolicy.isPublic {
                                Link(destination: DistributionPolicy.website.appendingPathComponent("copyright")) {
                                    Label("Report a copyright issue", systemImage: "c.circle")
                                }
                            }
                            if !store.readOnly {
                                if let person = item.author, person.id != store.me.id { blockButton(person) }
                                if let person = item.submittedBy, person.id != item.forwardedBy?.id,
                                    person.id != store.me.id
                                {
                                    blockButton(person)
                                }
                                if let person = item.forwardedBy, person.id != store.me.id { blockButton(person) }
                                if item.owner?.id == store.me.id {
                                    Button(role: .destructive) {
                                        removing = true
                                    } label: {
                                        Label("Delete post", systemImage: "trash")
                                    }
                                } else {
                                    Button(role: .destructive) {
                                        report = true
                                    } label: {
                                        Label("Report content or copyright", systemImage: "flag")
                                    }
                                }
                            }
                        } label: {
                            Image(systemName: "ellipsis").accessibilityLabel("More actions")
                        }
                    }
                }
                #if targetEnvironment(macCatalyst)
                    .sheet(isPresented: $translate) {
                        TranslationSheet(
                            text: Manuscript(
                                title: item.title,
                                body: ReadingText(item, article: articleBody(item)).translationBody),
                            apply: nil)
                    }
                #else
                    .translationPresentation(
                        isPresented: $translate,
                        text: [item.title, ReadingText(item, article: articleBody(item)).translationBody]
                            .filter { !$0.isEmpty }.joined(separator: "\n\n"))
                #endif
                .alert("Report this story", isPresented: $report) {
                    TextField("Describe the issue", text: $reason)
                    Button("Cancel", role: .cancel) {}
                    Button("Submit") { moderate("stories/\(item.id)/report", "POST", item, ["reason": reason]) }
                } message: {
                    Text("We’ll hide this story for you and send the report to a reviewer.")
                }
                .confirmationDialog(
                    "Delete this post and reverse its points?", isPresented: $removing, titleVisibility: .visible
                ) {
                    Button("Delete", role: .destructive) { moderate("stories/\(item.id)", "DELETE", item) }
                }
                .confirmationDialog("Repost to Interests?", isPresented: $repost, titleVisibility: .visible) {
                    Button("Confirm repost") { Task { await store.repost(item) } }
                } message: {
                    Text("Your name and photo appear with the source. An eligible first share earns 5 points, up to 10 shares per UTC day.")
                }
                .confirmationDialog(
                    "Block this user’s posts and reposts?",
                    isPresented: Binding(get: { blocked != nil }, set: { if !$0 { blocked = nil } }),
                    titleVisibility: .visible, presenting: blocked
                ) { person in
                    Button("Block \(person.name)", role: .destructive) {
                        moderate("users/\(person.id)/block", "POST", item)
                    }
                }
                .modifier(HighlightTools(highlights: highlights, permalink: store.permalink(item),
                                         canShare: showShareTools && DistributionPolicy.canExport(item)))
                .onAppear { keep = item; highlights.load(archive) }
            } else {
                ContentUnavailableView("Story unavailable", systemImage: "newspaper")
            }
        }
        .task(id: id) {
            await store.loadArchived(id)
            guard !Task.isCancelled, store.path.last == .story(id) else { return }
            guard let item = store.story(id) else { keep = nil; return }
            rating = store.shouldPrompt(item)
            #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                if showShareTools, item.owner == nil, item.submittedBy == nil,
                   ShareDeviceCheck.requested(id), store.permalink(item)?.scheme == "https" {
                    sharing = true
                }
            #endif
        }
        .task(id: store.discussionVersion) {
            guard store.discussionVersion > 0, store.path.last == .story(id), store.changedStoryID == nil else { return }
            await store.loadArchived(id)
        }
        .onChange(of: store.readingLink) {
            if store.readingLink != nil { sharing = false; webpage = nil; highlights.panel = nil }
        }
        .navigationTitle("Story").navigationBarTitleDisplayMode(.inline)
        .sheet(item: $webpage) { web in OriginalReader(url: web.id).ignoresSafeArea() }
        .sheet(isPresented: $rating) {
            OriginalRating(id: id).presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
        }
    }

    private func blockButton(_ person: Publisher) -> some View {
        Button {
            blocked = person
        } label: {
            Label("Block \(person.name)", systemImage: "person.slash")
        }
    }

    private func moderate(_ path: String, _ method: String, _ item: Story, _ body: [String: Any] = [:]) {
        Task {
            await store.run {
                try await store.moderate(path: path, method: method, body: body, removed: item)
                dismiss()
            }
        }
    }

    @ViewBuilder private func articleTitle(_ item: Story, _ headline: String) -> some View {
        HStack(spacing: 9) {
            Text(topicName(item.topic)).fontWeight(.bold).foregroundStyle(Color.signal)
            Text("/").foregroundStyle(.secondary)
            Text(item.format?.label ?? regionName(item.region))
        }.font(.subheadline)
        Text(headline).font(.system(size: 28, weight: .bold, design: item.format == .long ? .serif : .default))
            .lineSpacing(5).foregroundStyle(Color.ink).textSelection(.enabled)
    }

    private func reading(_ item: Story) -> some View {
        let page = store.publisherPage(for: item)
        let result = page?.licensed.map(ArticleRead.ready) ?? (opened?.page == page ? opened?.result : nil)
        let detail: ArticleBody? = if case .ready(let value) = result { value } else { nil }
        let words = ReadingText(item, article: detail)
        return VStack(alignment: .leading, spacing: 18) {
            ArticleLanguage(original: words, automatic: autoTranslate, otherLanguage: { translate = true }) { translation, language in
                article(item, words: words, translation: translation, language: language, page: page, result: result)
            }.id(item.id)
        }
        .task(id: ReadingRequest(page: page, attempt: retry)) {
            guard let page else { opened = nil; return }
            guard opened?.page != page else { return }
            opened = nil
            let reading = await PublisherReader().load(page)
            guard !Task.isCancelled else { return }
            opened = (page, reading)
            #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                inspect(page, reading)
            #endif
        }
    }

    private func articleBody(_ story: Story) -> ArticleBody? {
        guard let page = store.publisherPage(for: story) else { return nil }
        if let licensed = page.licensed { return licensed }
        if opened?.page == page, case .ready(let article) = opened?.result { return article }
        return nil
    }

    @ViewBuilder private func publisherText(_ page: PublisherPage, result: ArticleRead?,
                                            translation: [String: String], language: String) -> some View {
        switch result {
        case .ready(let article):
            if let report = article.alternate {
                VStack(alignment: .leading, spacing: 8) {
                    Label("Same event · Report by \(report.source)", systemImage: "newspaper")
                        .font(.subheadline.weight(.semibold)).foregroundStyle(Color.ocean)
                    if report.title != page.primary.title {
                        Text(verbatim: translation[report.title] ?? report.title)
                            .font(.title3.bold()).lineSpacing(4).textSelection(.enabled)
                    }
                }.accessibilityIdentifier("article.alternate")
            }
            let origin = article.alternate ?? page.primary
            let credit = article.byline.isEmpty || article.byline == origin.source
                ? origin.source : origin.source + " · " + article.byline
            HighlightedText(passage: ReadingPassage(article.paragraphs, section: "report", credit: credit,
                                                     source: origin.url, translations: translation, language: language),
                            style: .report)
                .accessibilityIdentifier("article.paragraph.0")
                #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                    .onAppear { inspect(page, .ready(article), paragraphAppeared: true) }
                #endif
            VStack(alignment: .leading, spacing: 7) {
                Divider()
                let report = article.alternate ?? page.primary
                Text(verbatim: report.source).font(.subheadline.weight(.semibold))
                if !article.byline.isEmpty, article.byline != report.source {
                    Text(verbatim: article.byline).font(.subheadline)
                }
                if article.alternate != nil {
                    Text(NewsDate.stamp(report.publishedAt, detailed: true)).font(.footnote)
                }
                if let license = article.license, let licenseURL = article.licenseURL {
                    Button { webpage = WebPage(id: licenseURL) } label: {
                        Label(license, systemImage: "info.circle")
                    }.font(.footnote).foregroundStyle(Color.ocean)
                        .accessibilityIdentifier("article.license")
                }
            }.foregroundStyle(Color.mutedInk).accessibilityIdentifier("article.credit")
        case .restricted:
            Text("Continue reading on \(page.source) in the in-app browser. Access may require a subscription.")
                .font(.subheadline).foregroundStyle(Color.mutedInk).accessibilityIdentifier("article.restricted")
        case .unavailable:
            HStack {
                Text("The full article couldn’t load. Open the publisher’s page or retry.")
                Spacer()
                Button("Retry") { opened = nil; retry += 1 }.fontWeight(.semibold)
            }.font(.subheadline).foregroundStyle(Color.mutedInk).accessibilityIdentifier("article.unavailable")
        case nil:
            HStack(spacing: 10) {
                ProgressView().controlSize(.small)
                Text(page.alternatives.isEmpty ? "Loading article from \(page.source)…" : "Loading coverage of this event…")
                    .font(.subheadline).foregroundStyle(Color.mutedInk)
            }.accessibilityIdentifier("article.loading")
        }
    }

    @ViewBuilder private func alternativeLinks(_ page: PublisherPage, result: ArticleRead?) -> some View {
        switch result {
        case .restricted, .unavailable:
            if !page.alternatives.isEmpty {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Same event · Other publishers").font(.subheadline.bold())
                    ForEach(page.alternatives, id: \.url) { report in
                        Button { webpage = WebPage(id: report.url) } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(report.source).font(.caption.bold()).foregroundStyle(Color.signal)
                                    Text(verbatim: report.title).font(.subheadline).foregroundStyle(Color.ink)
                                        .multilineTextAlignment(.leading)
                                }
                                Spacer()
                                Image(systemName: "arrow.up.right")
                            }
                        }.accessibilityIdentifier("article.alternateLink." + report.source)
                    }
                }
            }
        case .ready, nil: EmptyView()
        }
    }

    @ViewBuilder private func article(_ item: Story, words: ReadingText, translation: [String: String],
                                      language: String, page: PublisherPage?, result: ArticleRead?) -> some View {
        let headline = translation[words.headline] ?? words.headline
        let format = item.format
        if format == .long, let path = item.imageURL, let url = URL(string: path, relativeTo: store.api.base) {
            NewsImage(url: url) { phase in
                if let image = phase.image {
                    VStack(alignment: .leading, spacing: 12) {
                        Spacer(minLength: 120)
                        Text("\(topicName(item.topic))  /  Feature").font(.headline)
                        Text(headline).font(.system(.largeTitle, design: .serif, weight: .bold))
                    }
                    .padding(22).frame(maxWidth: .infinity, minHeight: 336, alignment: .bottomLeading)
                    .foregroundStyle(.white)
                    .background(
                        LinearGradient(
                            colors: [.black.opacity(0.05), .black.opacity(0.84)], startPoint: .top, endPoint: .bottom)
                    )
                    .background { image.resizable().scaledToFill() }
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    if let caption = item.pictures?.first?.caption, !caption.isEmpty {
                        Text(caption).font(.caption).foregroundStyle(.secondary)
                    }
                } else {
                    articleTitle(item, headline)
                }
            }
        } else {
            if format == .medium, let first = item.pictures?.first { photo(first) }
            articleTitle(item, headline)
        }
        Origin(story: item, detailed: true)
        if let correction = item.editorialCorrection {
            VStack(alignment: .leading, spacing: 8) {
                Label("Editorial correction", systemImage: "exclamationmark.bubble.fill")
                    .font(.headline).foregroundStyle(Color.signal)
                Text(correction.note).textSelection(.enabled)
                if let url = NewsAPI.link(correction.sourceURL) { Link("View evidence", destination: url) }
                Text(NewsDate.stamp(correction.date, detailed: true)).font(.caption)
            }
            .font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
            .padding(14).background(Color.paper, in: RoundedRectangle(cornerRadius: 12))
        }
        if let url = item.originalLink, let host = url.host {
            Button {
                webpage = WebPage(id: url)
            } label: {
                Label(host, systemImage: "arrow.up.right.square").lineLimit(1).font(.subheadline.weight(.semibold))
            }.accessibilityIdentifier("article.source")
        }
        if item.linkShared == true {
            Label(
                "Contributor summary. Check the original post for the author, date and context.", systemImage: "link"
            )
            .font(.footnote).foregroundStyle(Color.mutedInk)
        }
        if format == nil { Cover(story: item, showSource: { webpage = WebPage(id: $0) }) }
        if let video = item.video, video.uploadID != nil || video.publicURL != nil {
            InlineVideo(video: video, reportID: item.id).id(video)
        }
        if format == nil {
            if !words.lead.isEmpty {
                let credit = item.submittedBy.map { "Summary by " + $0.name + " · " + item.byline } ?? item.byline
                HighlightedText(passage: ReadingPassage([words.lead], section: "lead", credit: credit,
                                                         source: page?.url ?? item.originalLink, translations: translation,
                                                         language: language), style: .lead)
                    .accessibilityIdentifier("article.lead")
            }
            if let page { publisherText(page, result: result, translation: translation, language: language) }
            if let url = words.alternate?.url ?? page?.url ?? item.originalLink {
                Button {
                    webpage = WebPage(id: url)
                } label: {
                    HStack {
                        Image(systemName: "newspaper")
                        Text(page == nil ? item.openLabel : "Read original · " + (words.alternate?.source ?? item.source))
                            .multilineTextAlignment(.leading)
                        Spacer()
                        Image(systemName: "arrow.up.right")
                    }.font(.subheadline.bold()).padding(14).foregroundStyle(.white)
                        .background(Color.ink, in: RoundedRectangle(cornerRadius: 12))
                }.accessibilityIdentifier("article.original")
            }
            if let page { alternativeLinks(page, result: result) }
            if words.alternate != nil, let page {
                Button { webpage = WebPage(id: page.url) } label: {
                    Label("Headline source · " + page.source, systemImage: "link")
                }.font(.subheadline.weight(.medium)).accessibilityIdentifier("article.headlineSource")
            }
            if page != nil, item.isSocial, let post = item.originalLink {
                Button { webpage = WebPage(id: post) } label: {
                    Label(item.openLabel, systemImage: "link")
                }.font(.subheadline.weight(.medium))
            }
            if !words.coverage.isEmpty {
                Divider()
                Text("More coverage").font(.title3.bold())
                ForEach(Array(words.coverage.enumerated()), id: \.offset) { index, excerpt in
                    VStack(alignment: .leading, spacing: 7) {
                        if let credit = excerpt.credit {
                            Text(credit).font(.caption.bold()).foregroundStyle(Color.mutedInk)
                        }
                        let source = item.visibleSources.first {
                            excerpt.credit == $0.source || excerpt.credit?.hasPrefix($0.source + " · ") == true
                        }
                        HighlightedText(passage: ReadingPassage([excerpt.text], section: "coverage-\(index)",
                                                                credit: excerpt.credit ?? item.byline,
                                                                source: source.flatMap { NewsAPI.link($0.url) },
                                                                translations: translation, language: language),
                                        style: .coverage)
                    }
                }
            }
            Text("Check the original for updates and corrections. Rights belong to the original publishers.")
                .font(.caption).foregroundStyle(Color.mutedInk)
        } else {
            if format == .short { Rectangle().fill(Color.signal).frame(width: 38, height: 3) } else { Divider() }
            HighlightedText(passage: ReadingPassage([words.body], section: "creator", credit: item.byline,
                                                     source: item.originalLink, translations: translation, language: language),
                            style: format == .short ? .short : format == .long ? .long : .medium)
                .accessibilityIdentifier("article.creatorText")
            ForEach((item.pictures ?? []).dropFirst(format == .short ? 0 : 1), id: \.url) { pic in photo(pic) }
        }
    }

    #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
        private func inspect(_ page: PublisherPage, _ result: ArticleRead, paragraphAppeared: Bool = false) {
            guard ProcessInfo.processInfo.arguments.contains("-onair-full-audit") else { return }
            var report = ["time": NewsDate.full.string(from: Date()), "publisher": page.source,
                          "licensed": String(page.licensed != nil)]
            switch result {
            case .ready(let body):
                report["status"] = "ready"
                report["actualPublisher"] = body.alternate?.source ?? page.source
                report["alternate"] = String(body.alternate != nil)
                report["candidateCount"] = String(page.alternatives.count)
                report["firstParagraphAppeared"] = String(paragraphAppeared)
                report["paragraphs"] = String(body.paragraphs.count)
                report["characters"] = String(body.paragraphs.reduce(0) { $0 + $1.count })
                report["byline"] = String(!body.byline.isEmpty)
                report["redundantLeadHidden"] = String(body.repeatsLead)
            case .restricted: report["status"] = "restricted"
            case .unavailable: report["status"] = "unavailable"
            }
            let file = URL.cachesDirectory.appendingPathComponent("onAir-article-" + page.id + ".json")
            try? JSONEncoder().encode(report).write(to: file, options: [.atomic, .completeFileProtection])
        }
    #endif

    private func photo(_ picture: Story.Picture) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            NewsImage(url: URL(string: picture.url, relativeTo: store.api.base)) { phase in
                if let image = phase.image {
                    image.resizable().scaledToFit()
                } else if phase.error != nil {
                    Label("Image unavailable", systemImage: "photo")
                } else {
                    ProgressView()
                }
            }
            if !picture.caption.isEmpty { Text(picture.caption).font(.footnote).foregroundStyle(.secondary) }
        }
    }

    private func references(_ item: Story) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Related sources").font(.title3.bold())
            ForEach(item.visibleSources, id: \.url) { reference in
                if let url = NewsAPI.link(reference.url) {
                    Divider()
                    Button {
                        webpage = WebPage(id: url)
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 6) {
                                Text(reference.source).font(.caption.bold()).foregroundStyle(Color.signal)
                                if let date = reference.publishedAt {
                                    Text(NewsDate.stamp(date, detailed: true)).font(.caption).foregroundStyle(
                                        Color.mutedInk)
                                }
                                Text(reference.title).foregroundStyle(Color.ink).multilineTextAlignment(.leading)
                            }
                            Spacer()
                            Image(systemName: "arrow.up.right").foregroundStyle(Color.mutedInk)
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private func repostButton(_ item: Story) -> some View {
        if item.author?.id != store.me.id {
            let already = item.hasReposted == true
            if !already && store.me.verified { PublicationAccess(label: "Review terms to repost") }
            Button {
                if store.me.verified { repost = true } else { store.requestVerification() }
            } label: {
                Label(
                    already ? "Reposted" : "Repost to Interests",
                    systemImage: already ? "checkmark" : "arrow.2.squarepath"
                )
                .frame(maxWidth: .infinity)
            }.buttonStyle(.bordered).controlSize(.large)
                .disabled(already || (store.me.verified && !store.api.consent.granted))
        }
    }
}
