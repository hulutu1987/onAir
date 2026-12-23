import Foundation
import AppKit
import ImageIO
import AVFoundation

@main struct StoreChecks {
    /// Match InlineVideo's AVFoundation options. Only explicitly requested
    /// publisher streams play here, muted, without saving footage or audio.
    @MainActor static func checkStreams(_ videos: [StoryVideo]) async -> [[String: Any]] {
        var stats = [[String: Any]]()
        for video in videos where ["mp4", "hls"].contains(video.kind) {
            guard let url = video.publicURL else { continue }
            let restrictions: AVAssetReferenceRestrictions = [.forbidRemoteReferenceToLocal, .forbidCrossSiteReference]
            var options: [String: Any] = [AVURLAssetReferenceRestrictionsKey: restrictions.rawValue]
            if video.kind == "mp4", url.pathExtension == "mp4" { options[AVURLAssetOverrideMIMETypeKey] = "video/mp4" }
            let item = AVPlayerItem(asset: AVURLAsset(url: url, options: options))
            let player = AVPlayer(playerItem: item)
            player.allowsExternalPlayback = false
            player.isMuted = true
            player.play()
            for _ in 0..<100 {
                try? await Task.sleep(for: .milliseconds(200))
                if item.status == .failed || item.currentTime().seconds > 1.5 { break }
            }
            player.pause()
            let elapsed = item.currentTime().seconds
            stats.append(["publisher":video.source, "kind":video.kind, "ready":item.status == .readyToPlay,
                          "width":Int(item.presentationSize.width), "height":Int(item.presentationSize.height),
                          "elapsedMs":elapsed.isFinite ? Int(elapsed * 1000) : 0])
            player.replaceCurrentItem(with: nil)
        }
        return stats
    }

    /// Only --media tests contact the approved image and article origins.
    /// No article, image or account information is included in the output.
    @MainActor static func checkMedia(_ stories: [Story], home: [Story], global: [Story],
                                      hidden: Set<String>) async throws -> [String: Any] {
        let api = NewsAPI(base: DistributionPolicy.server)
        precondition(!api.hasSession && !api.consent.granted)
        let homeIDs = Set((home + global).map(\.id))
        let targets = stories.filter { homeIDs.contains($0.id) }
        precondition(Story.coverIDs(in: home).count == 10 && Story.coverIDs(in: global).count == 10)
        var received = 0
        for story in stories where story.owner == nil {
            guard let path = story.imageURL, path.hasPrefix("/media/safe-") else { continue }
            let url = URL(string: path, relativeTo: api.base)!.absoluteURL
            let bytes = try await api.publicMedia(url, reload: true)
            guard PublisherPhoto.matches(bytes, path: path),
                  let src = CGImageSourceCreateWithData(bytes as CFData, nil),
                  let image = CGImageSourceCreateImageAtIndex(src, 0, nil),
                  image.width > 0, image.height > 0,
                  !ExportText.credit(for: path, story: story).isEmpty else { throw URLError(.cannotDecodeContentData) }
            received += 1
        }
        var ready = Set<String>()
        var other = 0, restricted = 0, unavailable = 0, paragraphs = 0
        _ = NSApplication.shared
        for story in targets {
            guard let page = PublisherPage(story, hidden: hidden) else { unavailable += 1; continue }
            switch await PublisherReader().load(page) {
            case .ready(let article):
                let export = ExportText(story: story, article: article, link: nil)
                let source = article.alternate ?? page.primary
                precondition(!article.paragraphs.isEmpty && export.byline == source.source)
                precondition(export.credits.contains(source.url.absoluteString))
                precondition(export.lines.contains(article.paragraphs[0]))
                ready.insert(story.id)
                paragraphs += article.paragraphs.count
                if article.alternate != nil { other += 1 }
            case .restricted: restricted += 1
            case .unavailable: unavailable += 1
            }
        }
        return ["anonymousVerifiedJPEGs":received, "distinctFrontStories":targets.count,
                "fullTextWithExportCredits":ready.count, "paragraphs":paragraphs,
                "globalFullText":global.filter { ready.contains($0.id) }.count,
                "englishFullText":home.filter { ready.contains($0.id) }.count,
                "alternatePublisher":other, "restricted":restricted, "unavailable":unavailable]
    }

    @MainActor static func main() async throws {
        let policy = DistributionPolicy.self
        precondition(policy.isPublic && NewsAPI.local == policy.origin && CloudNews.shared == nil)
        precondition(NewsAPI.validated("http://127.0.0.1:8790") == nil)
        precondition(NewsAPI.validated("https://example.org") == nil)
        precondition(NewsAPI.routes(for: policy.server) == nil)
        let permission = PublicationConsent()
        let one = UUID().uuidString
        permission.bind(to: one)
        precondition(!permission.granted)
        func request(_ path: String, method: String = "POST", origin: URL = policy.server) throws -> URLRequest {
            var value = URLRequest(url: origin.appendingPathComponent(path))
            value.httpMethod = method
            try permission.authorize(&value, path: path)
            precondition(value.value(forHTTPHeaderField: "X-Newsman-Preview") == nil)
            return value
        }
        let cases = ["profile", "links", "stories", "videos", "stories/post-1/comments", "stories/post-1/repost"]
        for path in cases { precondition((try? request(path)) == nil) }
        precondition((try? request("profile", method: "PUT")) == nil)
        precondition((try? request("session")) != nil)
        for path in ["feed", "videos/id", "stories/post-1/comments", "library"] {
            precondition((try? request(path, method: "GET")) != nil)
        }
        permission.set(true)
        precondition((try? request("stories", origin: URL(string:"https://example.org")!)) == nil)
        for path in cases {
            let value = try request(path)
            precondition(value.value(forHTTPHeaderField:"X-OnAir-Consent") == policy.revision)
        }
        let profile = try request("profile", method: "PUT")
        precondition(profile.value(forHTTPHeaderField:"X-OnAir-Consent") == policy.revision)
        permission.bind(to: UUID().uuidString)
        precondition(!permission.granted)
        permission.bind(to: one)
        precondition(permission.granted)
        permission.set(false)
        precondition((try? request("stories")) == nil)
        precondition(policy.brief("Published by BBC News.", source: "BBC News").isEmpty)
        precondition(policy.brief("World · BBC News", source: "BBC News").isEmpty)
        precondition(policy.brief("Reported in London.", source: "BBC News") == "Reported in London.")
        precondition(policy.brief("Related coverage from Reuters.", source: "BBC News") == "Related coverage from Reuters.")
        for (title,valid) in [("NASA launches · Technology",true),("Online 新闻",false),("Online 한글",false),
                              ("Online ひらがな",false),("English <img>",false),("Video: Space",false)] {
            let bulletin = WireItem(id:"test",title:title,summary:"Science · NASA",topic:"科学",region:"World",
                                   source:"NASA",url:"https://www.nasa.gov/news/",publishedAt:"",platform:nil,handle:nil,language:"en")
            precondition(bulletin.isEnglishText == valid)
        }
        let media = CommandLine.arguments.contains("--media")
        var summaries = [[String: Any]]()
        let streams = CommandLine.arguments.contains("--streams")
        for file in CommandLine.arguments.dropFirst() where !["--media","--streams"].contains(file) {
            let feed = try JSONDecoder().decode(Feed.self, from: Data(contentsOf: URL(fileURLWithPath: file)))
            let now = Date()
            let edition = LiveEdition(origin:feed.editionOrigin,stories:feed.stories,top:feed.top.map(\.id),wire:feed.wire,now:now)
            let home = LiveEdition.home(stories:edition.stories,topIDs:edition.topIDs,preferEnglish:true,now:now)
            let wire = WireFilter().visible(in:edition.wire,at:now)
            precondition(home.count == 10 && !wire.isEmpty && wire.allSatisfy { $0.report.isEnglishText })
            let global = LiveEdition.home(stories:edition.stories,topIDs:edition.topIDs,preferEnglish:false,now:now)
            precondition(global.count == 10 && (home + global).allSatisfy(policy.canExport))
            var unreviewed = home[0]
            unreviewed.review = nil
            precondition(!policy.canExport(unreviewed))
            precondition(edition.stories.allSatisfy { item in
                item.owner != nil || item.video == nil || item.video?.publicURL != nil
            })
            let videos = edition.stories.filter { $0.owner == nil }.compactMap(\.video)
            let counts = Dictionary(grouping: videos, by: \.kind).mapValues(\.count)
            let expired = feed.wire?.compactMap { NewsDate.date($0.publishedAt) }
                .filter { now.timeIntervalSince($0) >= 86400 }.count ?? 0
            var summary: [String:Any] = ["updatedAt":feed.updatedAt,"checkedAt":NewsDate.full.string(from:now),
                    "home":home.count,"reports":edition.stories.count,"wireExpired":expired,
                    "wireSource":feed.wire?.count ?? 0,"wireVisible":wire.count,
                    "withMiddleDot":wire.filter { $0.report.summary.contains(" · ") }.count,
                    "hiddenBylines":wire.filter { $0.report.brief.isEmpty }.count,
                    "mediaVideos":counts, "globalDistinctCovers":Story.coverIDs(in: global).count,
                    "englishDistinctCovers":Story.coverIDs(in: home).count,
                    "storiesWithBrief":edition.stories.filter { !$0.brief.isEmpty }.count,
                    "storiesWithRelatedSources":edition.stories.filter { !$0.visibleSources.isEmpty }.count]
            if media {
                summary["liveMedia"] = try await checkMedia(edition.stories, home:home, global:global,
                                                           hidden:Set(feed.hiddenMediaIDs ?? []))
            }
            if streams { summary["avFoundation"] = await checkStreams(videos) }
            summaries.append(summary)
        }
        let output:[String:Any] = ["runtime":"Shared Swift models on macOS, no simulator", "editions":summaries,
             "checks":["HTTPS origin","No preview header","Read without consent","Consent by action and session","Withdrawal","English wire","Attribution","Reviewed publication exports"]]
        print(String(decoding:try JSONSerialization.data(withJSONObject:output,options:[.prettyPrinted,.sortedKeys]),as:UTF8.self))
    }
}
