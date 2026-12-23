import CoreImage.CIFilterBuiltins
import SwiftUI

/// Only the public byline, original headline and a short lead appear on an
/// exported image. Media rights and account details stay out of the payload.
private struct ShareContent {
    let title, topic, byline, publishedAt, brief: String
    let repostedBy, correction, reviewLabel: String?

    init(story: Story) {
        title = story.title
        topic = story.topic
        byline = story.byline
        publishedAt = story.publishedAt
        brief = story.linkShared == true ? "" : story.brief
        repostedBy = story.forwardedBy?.name
        correction = story.editorialCorrection?.note
        if correction != nil { reviewLabel = "Editorial correction" }
        else if !story.isOriginal { reviewLabel = nil }
        else if story.review?.status == "flagged" { reviewLabel = "Needs review" }
        else if story.review?.sourceStatus == "unverified" { reviewLabel = "Source unverified" }
        else if story.review == nil || story.review?.status == "uncertain" { reviewLabel = "Facts unverified" }
        else { reviewLabel = nil }
    }

    init(report: WireItem) {
        title = report.title
        topic = report.topic
        byline = report.byline
        publishedAt = report.publishedAt
        brief = report.brief
        repostedBy = nil
        correction = nil
        reviewLabel = nil
    }
}

struct ShareStory: View {
    // A wire entry has passed the 24h text and source filters and has no photo to export.
    private var canExport: Bool { report.map(DistributionPolicy.canExport) ?? true }
    private let story: ShareContent
    private let url: URL?
    private var report: Story?
    private var article: ArticleBody?
    @AppStorage("showShareTools") private var showShareTools = true
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var card: Image?
    @State private var picture: Image?
    @State private var failed = false
    @State private var copied = false
    @State private var manual: ShareDestination?

    init(story: Story, url: URL?, article: ArticleBody? = nil) {
        self.story = ShareContent(story: story)
        self.url = url
        report = story
        self.article = article
    }

    init(entry: WireEntry, url: URL?) {
        story = ShareContent(report: entry.report)
        self.url = url
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    summary
                    if canExport, let report {
                        StoryDownloads(story: report, article: article, link: url)
                    }
                    if showShareTools, let url {
                        recipients(url)
                        Button {
                            UIPasteboard.general.string = url.absoluteString
                            copied = true
                        } label: {
                            Label(copied ? "Link copied" : "Copy link", systemImage: copied ? "checkmark" : "link")
                                .font(.headline).frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent).controlSize(.large)
                        .accessibilityIdentifier("share.copy")
                        if url.scheme == "newsman" {
                            Text("This local link opens only on devices using the same service.")
                                .font(.footnote).foregroundStyle(Color.mutedInk)
                        } else if NewsLink(url) != nil {
                            Text("Anyone with the link can read this published story. The receiving app controls the preview.")
                                .font(.footnote).foregroundStyle(Color.mutedInk)
                        }
                    } else if showShareTools {
                        Label("This story has no shareable link.", systemImage: "link.badge.plus")
                            .font(.footnote).foregroundStyle(Color.mutedInk)
                    }
                    if showShareTools, canExport {
                        Divider()
                        Text("Share as an image").font(.headline)
                        if let card, let picture {
                            HStack(alignment: .top, spacing: 16) {
                                graphic(card, name: "News card", id: "card")
                                graphic(picture, name: "Image", id: "image")
                            }
                        } else if failed {
                            Button("Try preparing the images again") { render() }
                        } else {
                            ProgressView("Preparing images…").frame(maxWidth: .infinity, minHeight: 172)
                        }
                    }
                }
                .frame(maxWidth: 520).padding(20).frame(maxWidth: .infinity)
            }
            .navigationTitle(showShareTools ? "Share story" : "Download story").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }.accessibilityIdentifier("share.close")
                }
            }
            .task(id: canExport) {
                card = nil
                picture = nil
                if showShareTools && canExport { render() }
            }
            .sheet(item: $manual) { target in
                if let url {
                    ShareOptions(target: target, title: story.title, url: url, card: canExport ? card : nil)
                        .presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
                }
            }
        }
    }

    private var summary: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 7) {
                Image("mark").resizable().frame(width: 24, height: 24)
                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                Text("onAir").font(.headline.weight(.black)).tracking(-0.5)
                Spacer()
                Text(topicName(story.topic).uppercased()).font(.caption2.bold()).tracking(1)
                    .foregroundStyle(Color.signal)
            }
            Text(story.title).font(.headline).lineLimit(3)
            Text(story.byline + " · " + NewsDate.stamp(story.publishedAt, detailed: true))
                .font(.caption).foregroundStyle(Color.mutedInk)
            if let forwarded = story.repostedBy { Text("Reposted by " + forwarded).font(.caption) }
            if let note = story.correction ?? story.reviewLabel {
                Label(note, systemImage: "exclamationmark.bubble")
                    .font(.subheadline.weight(.medium)).foregroundStyle(Color.signal)
            }
        }
        .padding(15).background(Color.paper, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    private func recipients(_ link: URL) -> some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4),
                                 count: typeSize.isAccessibilitySize ? 2 : 4), spacing: 14) {
            ForEach(ShareDestination.allCases) { target in
                Button { handOff(target, link) } label: {
                    destination(target)
                }
                .accessibilityLabel(target == .rednote ? "RedNote, Xiaohongshu" : target.rawValue)
                .accessibilityIdentifier("share." + target.id.lowercased())
            }
            // Send a single URL. Attaching a bitmap as well can cause an
            // extension to discard the tappable link and send only the bitmap.
            ShareLink(item: link, subject: Text(story.title),
                      preview: SharePreview(story.title, icon: Image("mark"))) {
                destination(nil)
            }
            .accessibilityLabel("Share link with more apps")
            .accessibilityIdentifier("share.permalink")
        }
        .buttonStyle(.plain)
    }

    private func destination(_ target: ShareDestination?) -> some View {
        let style: (String, Color) = switch target {
        case .wechat: ("bubble.left.and.bubble.right.fill", Color(red: 0, green: 0.62, blue: 0.34))
        case .weibo: ("dot.radiowaves.left.and.right", Color(red: 0.92, green: 0.28, blue: 0.12))
        case .whatsapp: ("phone.bubble.fill", Color(red: 0, green: 0.51, blue: 0.38))
        case .x: ("X", .black)
        case .rednote: ("book.closed.fill", Color(red: 0.94, green: 0.12, blue: 0.27))
        case .telegram: ("paperplane.fill", Color(red: 0.07, green: 0.54, blue: 0.82))
        case .line: ("LINE", Color(red: 0.02, green: 0.63, blue: 0.2))
        case nil: ("ellipsis", Color.paper)
        }
        return VStack(spacing: 7) {
            Group {
                if target == .x || target == .line {
                    Text(style.0).font(.system(size: target == .line ? 15 : 21, weight: .black))
                } else {
                    Image(systemName: style.0).font(.system(size: 20, weight: .semibold))
                }
            }
            .foregroundStyle(target == nil ? Color.ink : .white)
            .frame(width: 48, height: 48)
            .background(style.1, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
            Text(target?.rawValue ?? "More").font(.caption.weight(.medium))
                .foregroundStyle(Color.ink).lineLimit(1).minimumScaleFactor(0.72)
        }
        .frame(maxWidth: .infinity).contentShape(Rectangle())
    }

    private func handOff(_ target: ShareDestination, _ link: URL) {
        guard let composer = target.composer(for: link) else { manual = target; return }
        let options: [UIApplication.OpenExternalURLOptionsKey: Any] =
            composer.scheme == "https" ? [.universalLinksOnly: true] : [:]
        UIApplication.shared.open(composer, options: options) { accepted in
            if !accepted { manual = target }
        }
    }

    private func graphic(_ image: Image, name: String, id: String) -> some View {
        ShareLink(
            item: image, subject: Text(story.title),
            preview: SharePreview(story.title, image: image)
        ) {
            VStack(spacing: 12) {
                Rectangle().fill(Color.paper).aspectRatio(0.8, contentMode: .fit)
                    .overlay { image.resizable().scaledToFit() }
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .overlay { RoundedRectangle(cornerRadius: 12).stroke(Color.ink.opacity(0.12)) }
                Label(name, systemImage: "square.and.arrow.up")
                    .font(.subheadline.bold()).frame(maxWidth: .infinity)
            }
        }
        .buttonStyle(.plain).foregroundStyle(Color.signal)
        .accessibilityLabel("Share \(name)").accessibilityIdentifier("share." + id)
    }

    private func render() {
        guard canExport else { return }
        failed = false
        func export(_ card: Bool) -> Image? {
            let graphic = ShareGraphic(story: story, link: url, isCard: card)
                .environment(\.colorScheme, .light).dynamicTypeSize(.large)
            let renderer = ImageRenderer(content: graphic)
            renderer.scale = 3
            renderer.isOpaque = true
            guard let image = renderer.uiImage else { return nil }
            #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                if card, let url { ShareDeviceCheck.inspect(image, link: url) }
            #endif
            return Image(uiImage: image)
        }
        card = export(true)
        picture = export(false)
        failed = card == nil || picture == nil
    }
}

private struct ShareOptions: View {
    let target: ShareDestination
    let title: String
    let url: URL
    let card: Image?
    @Environment(\.dismiss) private var dismiss
    @State private var status: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text("Choose the app in the iOS share sheet, then pick a chat and confirm. If it only offers a public post, copy the link into a private message instead.")
                        .font(.subheadline).foregroundStyle(Color.mutedInk)
                    ShareLink(item: url, subject: Text(title), preview: SharePreview(title, icon: Image("mark"))) {
                        Label("Share link via iOS", systemImage: "square.and.arrow.up")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent).accessibilityIdentifier("share.system")
                    if let launch = target.launchURL {
                        Button {
                            UIPasteboard.general.string = url.absoluteString
                            UIApplication.shared.open(launch) { opened in
                                status = opened ? "Link copied. Paste it into a chat."
                                    : "Link copied. Couldn’t open \(target.rawValue). Paste it into a chat or use the share sheet."
                            }
                        } label: {
                            Label("Copy & open \(target.rawValue)", systemImage: "arrow.up.forward.app")
                                .frame(maxWidth: .infinity)
                        }
                        .accessibilityIdentifier("share.copyOpen")
                    } else {
                        Button {
                            UIPasteboard.general.string = url.absoluteString
                            status = "Link copied. Paste it into a chat."
                        } label: {
                            Label("Copy link", systemImage: "link").frame(maxWidth: .infinity)
                        }
                    }
                    if let status { Text(status).font(.footnote).foregroundStyle(Color.mutedInk) }
                    if let card {
                        ShareLink(item: card, subject: Text(title), preview: SharePreview(title, image: card)) {
                            Label("Share a QR image", systemImage: "qrcode").frame(maxWidth: .infinity)
                        }
                    }
                }
                .buttonStyle(.bordered).controlSize(.large).padding(20)
            }
            .navigationTitle(target == .rednote ? "RedNote · Xiaohongshu" : target.rawValue)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
    }
}

private struct ShareGraphic: View {
    let story: ShareContent
    let link: URL?
    let isCard: Bool

    @ViewBuilder private var badge: some View {
        if let reviewLabel = story.reviewLabel {
            Text(reviewLabel).font(.system(size: 12, weight: .semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, 9).padding(.vertical, 5)
                .background(story.correction != nil ? Color.signal : Color.ink.opacity(0.9), in: Capsule())
        }
    }
    private var signature: some View {
        HStack(spacing: 6) {
            Image("mark").resizable().frame(width: 23, height: 23).clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
            Text("onAir").font(.system(size: 21, weight: .black)).tracking(-1)
            Spacer()
            Text(topicName(story.topic).uppercased()).font(.system(size: 11, weight: .bold)).tracking(1)
        }
    }
    private var credit: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(story.byline).font(.system(size: 14, weight: .bold)).lineLimit(2)
            if let forwarded = story.repostedBy {
                Text("Reposted by \(forwarded)").lineLimit(1)
            }
            Text(NewsDate.stamp(story.publishedAt, detailed: true)).lineLimit(1)
        }
        .minimumScaleFactor(0.78).font(.system(size: 12)).frame(maxWidth: .infinity, alignment: .leading)
    }
    private var title: some View {
        Text(story.title).font(.system(size: isCard ? 27 : 29, weight: .bold))
            .lineSpacing(2).lineLimit(isCard ? 6 : 5).minimumScaleFactor(0.7)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    var body: some View {
        if isCard {
            VStack(alignment: .leading, spacing: 12) {
                signature
                Rectangle().fill(Color.signal).frame(height: 3)
                badge
                title.layoutPriority(1)
                if let correction = story.correction {
                    Text(correction).font(.system(size: 15, weight: .medium)).lineLimit(3).foregroundStyle(
                        Color.signal)
                } else if !story.brief.isEmpty {
                    Text(story.brief).font(.system(size: 16)).lineSpacing(3).lineLimit(5).foregroundStyle(Color.mutedInk)
                }
                Spacer(minLength: 0)
                Divider()
                HStack(spacing: 8) {
                    credit
                    if let code = qrCode {
                        Image(uiImage: code).interpolation(.none).resizable().frame(width: 62, height: 62)
                    }
                }.frame(height: 62)
            }
            .padding(18).frame(width: 360, height: 450)
            .foregroundStyle(Color.ink).background(Color.white)
        } else {
            VStack(alignment: .leading, spacing: 13) {
                signature
                Spacer(minLength: 0)
                badge
                title
                Rectangle().fill(Color.signal).frame(width: 38, height: 4)
                credit
            }
            .padding(20).frame(width: 360, height: 360)
            .foregroundStyle(Color.white).background(Color.ink)
        }
    }

    private var qrCode: UIImage? {
        guard let link, link.absoluteString.utf8.count <= 220 else { return nil }
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(link.absoluteString.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { return nil }
        let padded = output.composited(over: CIImage(color: .white))
            .cropped(to: output.extent.insetBy(dx: -4, dy: -4))
        guard let rendered = CIContext().createCGImage(padded, from: padded.extent) else { return nil }
        return UIImage(cgImage: rendered)
    }
}

#if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
    /// Private on-device check. A developer must supply a specific media ID
    /// at launch. No share service is invoked and no user data is captured.
    enum ShareDeviceCheck {
        static func requested(_ id: String) -> Bool {
            id.hasPrefix("feed-") && NewsLink(id: id) != nil &&
                ProcessInfo.processInfo.arguments.contains("-onair-share-check=" + id)
        }

        static func inspect(_ card: UIImage, link: URL) {
            guard let article = NewsLink(link), link == article.publicURL, requested(article.id),
                  let image = CIImage(image: card),
                  let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: nil,
                                            options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]) else { return }
            let codes = detector.features(in: image).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
            let check: [String: Any] = [
                "checkedAt": NewsDate.full.string(from: Date()),
                "publicMediaID": article.id,
                "directTargets": ShareDestination.allCases.filter { $0.composer(for: link) != nil }.count,
                "destinations": ShareDestination.allCases.count,
                "qrMatches": codes == [link.absoluteString],
                "width": image.extent.width,
                "height": image.extent.height
            ]
            let file = URL.cachesDirectory.appendingPathComponent("onAir-share-check.json")
            try? JSONSerialization.data(withJSONObject: check, options: [.prettyPrinted, .sortedKeys])
                .write(to: file, options: [.atomic, .completeFileProtection])
        }
    }
#endif
