import SwiftUI

struct Portrait: View {
    @Environment(NewsStore.self) private var store
    var path: String?
    var side: CGFloat = 28
    var body: some View {
        NewsImage(url: path.flatMap { URL(string: $0, relativeTo: store.api.base) }) { phase in
            if let image = phase.image {
                image.resizable().scaledToFill()
            } else {
                Image(systemName: "person.fill").font(.system(size: side * 0.45))
                    .foregroundStyle(Color.mutedInk).frame(width: side, height: side).background(Color.paper)
            }
        }
        .frame(width: side, height: side).clipShape(Circle())
    }
}

struct VideoBadge: View {
    var body: some View {
        Label("Video", systemImage: "play.fill")
            .labelStyle(.titleAndIcon).font(.caption2.weight(.bold)).lineLimit(1).fixedSize()
            .foregroundStyle(.white).padding(.horizontal, 9).padding(.vertical, 5)
            .background(Color.ink.opacity(0.9), in: Capsule())
            .accessibilityIdentifier("story.video")
    }
}

struct Cover: View {
    @Environment(NewsStore.self) private var store
    let story: Story
    var ratio: CGFloat = 1.74
    var rank: Int?
    var rounded: CGFloat = 13
    var thumbnailWidth: CGFloat?
    var showSource: ((URL) -> Void)? = nil
    var body: some View {
        if let path = story.imageURL, let url = URL(string: path, relativeTo: store.api.base) {
            NewsImage(url: url, home: rank != nil) { phase in
                if let image = phase.image {
                    if let rank {
                        VStack(alignment: .leading, spacing: 8) {
                            HomePhotoLayout {
                                image.resizable().scaledToFit().accessibilityHidden(true)
                            }
                            .background(Color.ink)
                            .clipShape(RoundedRectangle(cornerRadius: rounded, style: .continuous))
                            .overlay(alignment: .topLeading) { section(rank, overlay: true).padding(10) }
                            .overlay(alignment: .bottomLeading) {
                                if story.video != nil { VideoBadge().padding(10) }
                            }
                            .accessibilityIdentifier("rank.photo.\(rank)")
                            #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                                .onAppear { HomeInspection.loaded(path: path) }
                            #endif
                            HStack(spacing: 8) {
                                signal
                                Spacer(minLength: 0)
                                Label(story.coverCredit ?? story.source, systemImage: "photo")
                                    .font(.caption2).lineLimit(2).multilineTextAlignment(.trailing)
                                    .foregroundStyle(Color.mutedInk)
                            }
                        }
                    } else if let showSource {
                        VStack(alignment: .leading, spacing: 9) {
                            image.resizable().scaledToFit()
                                .clipShape(RoundedRectangle(cornerRadius: rounded, style: .continuous))
                            if let source = story.imageSourceURL.flatMap(NewsAPI.link), let credit = story.coverCredit {
                                Button { showSource(source) } label: {
                                    Label(credit, systemImage: "photo").multilineTextAlignment(.leading)
                                    Image(systemName: "arrow.up.right").accessibilityHidden(true)
                                }.font(.caption).foregroundStyle(Color.mutedInk)
                                    .accessibilityLabel("Photo by \(credit). Open source.")
                                    .accessibilityIdentifier("article.photo.source")
                            }
                        }
                    } else {
                        frame(image)
                    }
                } else if phase.error == nil {
                    Color.paper.aspectRatio(ratio, contentMode: .fit)
                        .frame(width: thumbnailWidth).overlay { ProgressView() }
                        .clipShape(RoundedRectangle(cornerRadius: rounded))
                        .accessibilityHidden(true)
                } else if let rank {
                    textHeader(rank)
                }
            }
        } else if let rank {
            textHeader(rank)
        }
    }

    @ViewBuilder private var signal: some View {
        if let label = story.ranking?.trendLabel {
            HStack(spacing: 4) {
                Image(systemName: "chart.line.uptrend.xyaxis").foregroundStyle(Color.signal)
                    .accessibilityHidden(true)
                Text(label).foregroundStyle(Color.ink)
            }
            .font(.caption.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
            .layoutPriority(1)
        }
    }

    private func textHeader(_ rank: Int) -> some View {
        HStack(spacing: 8) {
            section(rank, overlay: false)
            if story.video != nil { VideoBadge() }
            Spacer(minLength: 0)
            signal
        }
    }

    private func section(_ rank: Int, overlay: Bool) -> some View {
        HStack(spacing: 0) {
            Text(String(format: "%02d", rank))
                .font(.system(size: 17, weight: .heavy, design: .rounded)).italic()
                .foregroundStyle(.white).padding(.horizontal, 10).frame(height: 29).background(Color.signal)
            Text(topicName(story.topic)).font(.system(size: 12, weight: .semibold))
                .foregroundStyle(overlay ? Color.white : Color.ink)
                .padding(.horizontal, 10).frame(height: 29)
                .background(overlay ? Color.black.opacity(0.74) : Color.paper)
        }
        .clipShape(RoundedRectangle(cornerRadius: 7))
        .accessibilityLabel("Number \(rank), \(topicName(story.topic))")
    }

    private func frame(_ image: Image) -> some View {
        Rectangle().fill(Color.paper).aspectRatio(ratio, contentMode: .fit)
            .frame(width: thumbnailWidth)
            .overlay {
                visual(image, note: story.coverCredit?.components(separatedBy: " · ").first ?? story.source)
            }
            .clipped()
            .clipShape(RoundedRectangle(cornerRadius: rounded, style: .continuous))
    }
    private func visual(_ image: Image, note: String) -> some View {
        GeometryReader { geo in
            image.resizable().scaledToFill().frame(width: geo.size.width, height: geo.size.height)
                .overlay(alignment: .bottomTrailing) {
                    if thumbnailWidth == nil {
                        Text(note).font(.system(size: 10, weight: .medium)).foregroundStyle(.white)
                            .lineLimit(2).padding(.horizontal, 6).padding(.vertical, 3)
                            .background(.black.opacity(0.52), in: RoundedRectangle(cornerRadius: 4)).padding(9)
                    }
                }
        }
    }
}

// Measure at the column width first, then limit the space reserved for very
// tall or panoramic sources. The photo fits inside this space without cropping.
private struct HomePhotoLayout: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let photo = subviews.first else { return .zero }
        let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? photo.sizeThatFits(.unspecified).width
        let height = photo.sizeThatFits(ProposedViewSize(width: width, height: nil)).height
        return CGSize(width: width, height: min(width / 1.25, max(width / 2.1, height)))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: CGPoint(x: bounds.midX, y: bounds.midY), anchor: .center,
                              proposal: ProposedViewSize(bounds.size))
    }
}

struct Origin: View {
    let story: Story
    var detailed = false

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 7) {
                if let author = story.author {
                    Portrait(path: author.avatarURL, side: 22)
                } else if story.isSocial {
                    Image(systemName: "at").foregroundStyle(Color.signal)
                } else {
                    Circle().fill(Color.signal).frame(width: 6, height: 6)
                }
                Text(story.byline).fontWeight(.semibold).foregroundStyle(Color.ink)
                if let format = story.format {
                    Text(format.label).foregroundStyle(Color.signal)
                } else if !story.related.isEmpty {
                    Text("+\(story.related.count) more")
                }
            }.lineLimit(detailed ? 3 : 1)
            if !detailed && story.editorialCorrection != nil {
                Label("Correction available", systemImage: "exclamationmark.bubble").foregroundStyle(Color.signal)
            }
            if detailed && !story.isOriginal {
                if story.review?.sourceStatus == "matched" {
                    Label("Source matches publisher", systemImage: "checkmark.seal")
                } else if story.review?.sourceStatus == "account" {
                    Label(story.author != nil ? "Verified creator account" : "Source account matched",
                          systemImage: "person.text.rectangle")
                }
            }
            Text(detailed ? "Published " + NewsDate.stamp(story.publishedAt, detailed: true) : story.time)
                .font(.caption.monospacedDigit()).accessibilityIdentifier("published.\(story.id)")
            if detailed, let contributor = story.submittedBy, contributor.id != story.forwardedBy?.id {
                HStack(spacing: 5) {
                    Portrait(path: contributor.avatarURL, side: 20)
                    Text("Summary by \(contributor.name)").fontWeight(.medium)
                }
            }
            if let who = story.forwardedBy {
                HStack(spacing: 5) {
                    Portrait(path: who.avatarURL, side: 20)
                    Text("Reposted by \(who.name)").fontWeight(.medium)
                }
                if detailed, let stamp = story.repostedAt {
                    Text(NewsDate.stamp(stamp, detailed: true)).font(.caption)
                }
            }
        }
        .font(.system(size: 13)).foregroundStyle(Color.mutedInk)
    }
}

struct SaveButton: View {
    @Environment(NewsStore.self) private var store
    let story: Story
    var body: some View {
        let on = store.isSaved(story)
        Button {
            store.toggleSave(story)
        } label: {
            Image(systemName: on ? "bookmark.fill" : "bookmark")
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(on ? Color.signal : Color.ink)
                .frame(width: 39, height: 42)
        }
        .accessibilityLabel(on ? "Remove bookmark" : "Save story")
        .accessibilityIdentifier("save.\(story.id)")
    }
}

struct Ballot: View {
    @Environment(NewsStore.self) private var store
    @State private var replacing: String?
    let story: Story
    private var yes: Int { story.yes ?? 0 }
    private var no: Int { story.no ?? 0 }
    private var total: Int { yes + no }
    private var weightedYes: Int { story.oversight?.weightedYes ?? yes }
    private var weightedNo: Int { story.oversight?.weightedNo ?? no }
    private var fraction: CGFloat {
        let sum = weightedYes + weightedNo
        return sum == 0 ? 0.5 : CGFloat(weightedYes) / CGFloat(sum)
    }

    private func voteButton(agree: Bool) -> some View {
        let color: Color = agree ? Color.signal : Color.ocean
        let vote = agree ? "yes" : "no"
        let picked = story.vote == vote
        let label = agree ? "True" : "False"
        let count = agree ? yes : no
        return Button {
            if story.oversight?.myVerdict != nil {
                if !picked { replacing = vote }
            } else {
                Task { await store.vote(story, vote) }
            }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: agree ? "checkmark" : "xmark").font(.system(size: 11, weight: .heavy))
                Text(label)
                Text("\(count)").monospacedDigit()
            }
            .font(.system(size: 15, weight: .semibold))
            .lineLimit(1).minimumScaleFactor(0.75)
            .foregroundStyle(picked ? .white : color)
            .padding(.horizontal, 11).frame(height: 42)
            .background(picked ? color : color.opacity(0.085), in: Capsule())
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(label) \(count) votes")
        .accessibilityIdentifier("vote.\(vote).\(story.id)")
        .accessibilityAddTraits(picked ? .isSelected : [])
    }

    private var track: some View {
        GeometryReader { geo in
            let width = geo.size.width
            HStack(spacing: 0) {
                Color.signal.frame(width: max(0, width * fraction - (fraction == 1 ? 0 : 1.5)))
                Spacer(minLength: 0)
                Color.ocean.frame(width: max(0, width * (1 - fraction) - (fraction == 0 ? 0 : 1.5)))
            }
        }
        .opacity(total == 0 ? 0.44 : 1).frame(height: 8).clipShape(Capsule())
        .animation(.easeOut(duration: 0.24), value: fraction)
        .accessibilityHidden(true)
    }
    var body: some View {
        VStack(spacing: 12) {
            HStack {
                Text("Is this accurate?").font(.headline)
                Spacer()
                Text(total == 1 ? "1 vote" : "\(total) votes").font(.caption).foregroundStyle(Color.mutedInk)
            }
            track
            HStack(spacing: 4) {
                voteButton(agree: true)
                Spacer(minLength: 0)
                if total > 0 {
                    let pct = Int((fraction * 100).rounded())
                    HStack(spacing: 3) {
                        Text("\(pct)%").foregroundStyle(Color.signal)
                        Text("/").foregroundStyle(.secondary)
                        Text("\(100-pct)%").foregroundStyle(Color.ocean)
                    }
                    .font(.caption.bold()).lineLimit(1).minimumScaleFactor(0.75)
                }
                Spacer(minLength: 0)
                voteButton(agree: false)
            }
            if weightedYes + weightedNo != total {
                Text("Weighted score · True \(weightedYes)  /  False \(weightedNo)").font(.caption.bold())
            }
            Text("The bar includes supervisor weight. Votes reflect opinion. Check the evidence before deciding.")
                .font(.footnote).foregroundStyle(Color.mutedInk).frame(maxWidth: .infinity, alignment: .leading)
        }
        .confirmationDialog(
            "Replace your supervisor judgment with a regular vote?",
            isPresented: Binding(get: { replacing != nil }, set: { if !$0 { replacing = nil } }),
            titleVisibility: .visible, presenting: replacing
        ) { vote in
            Button(vote == "yes" ? "Vote True" : "Vote False") { Task { await store.vote(story, vote) } }
        }
    }
}

struct NewsImage<Content: View>: View {
    @Environment(NewsStore.self) private var store
    let url: URL?
    var home = false
    @ViewBuilder var content: (AsyncImagePhase) -> Content
    @State private var loaded: URL?
    @State private var phase = AsyncImagePhase.empty
    @State private var retryAt: Date?

    private struct Request: Equatable {
        let url: URL
        let retryAt: Date?
    }

    var body: some View {
        if store.readOnly {
            // Do not fall through to the paired server or a third-party URL.
            if let url {
                image(for: url) { _ in try await store.cloudPhoto(url) }
            } else {
                content(.empty)
            }
        } else {
            #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                if let url, PhonePreview.paired.matches(url) {
                    image(for: url) { retry in
                        if retry == 1, store.api.automaticCloud, url.path.hasPrefix("/media/safe-") {
                            return try await store.cloudPhoto(url)
                        }
                        return try await store.api.pairedMedia(url, revalidate: retry > 0)
                    }
                } else {
                    AsyncImage(url: url, content: content)
                }
            #else
                if DistributionPolicy.isPublic, let url {
                    image(for: url) { retry in try await store.api.publicMedia(url, reload: retry > 0) }
                } else {
                    AsyncImage(url: url, content: content)
                }
            #endif
        }
    }

    private func image(for url: URL, fetch: @escaping (Int) async throws -> Data) -> some View {
        content(loaded == url ? phase : .empty)
            .onChange(of: store.syncedAt) { _, sync in
                if home, loaded == url, phase.error != nil { retryAt = sync }
            }
            .task(id: Request(url: url, retryAt: retryAt)) {
                guard loaded != url || phase.image == nil else { return }
                for retry in 0...(home ? 2 : 0) {
                    do {
                        if retry > 0 { try await Task.sleep(for: .milliseconds(retry == 1 ? 450 : 1_200)) }
                        try Task.checkCancellation()
                        let data = try await fetch(retry)
                        try Task.checkCancellation()
                        guard let image = UIImage(data: data) else { throw URLError(.cannotDecodeContentData) }
                        phase = .success(Image(uiImage: image))
                        loaded = url
                        return
                    } catch {
                        guard !Task.isCancelled else { return }
                        if home, retry < 2, error is DecodingError || (error as? URLError).map(Self.transient) == true {
                            continue
                        }
                        phase = .failure(error)
                        loaded = url
                        return
                    }
                }
            }
    }

    private static func transient(_ error: URLError) -> Bool {
        [.timedOut, .cannotConnectToHost, .dnsLookupFailed, .networkConnectionLost,
         .badServerResponse, .notConnectedToInternet, .cannotDecodeContentData, .cannotFindHost, .resourceUnavailable].contains(error.code)
    }
}
