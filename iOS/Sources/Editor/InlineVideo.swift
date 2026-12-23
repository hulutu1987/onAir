import AVKit
import CoreTransferable
import PhotosUI
import SwiftUI

private struct SelectedMovie: Transferable {
    let video: DraftVideo

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { file in
            try await SelectedMovie(video: VideoProcessor.prepare(file.file))
        }
    }
}

struct DraftVideoPicker: View {
    @Binding var video: DraftVideo?
    @Binding var importing: Bool
    let canPublish: Bool
    @State private var selection: PhotosPickerItem?
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("Video review", systemImage: "video").font(.headline)
                Spacer()
                if let video {
                    if let bytes = video.data?.count {
                        Text(ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .binary))
                            .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                    }
                }
            }
            if let video {
                InlineVideo(clip: video).id(video.id)
                Button(role: .destructive) { self.video = nil } label: {
                    Label("Remove video", systemImage: "trash")
                }.buttonStyle(.bordered).accessibilityIdentifier("composer.video.remove")
            } else if importing {
                ProgressView("Preparing video…").font(.subheadline)
            } else {
                PhotosPicker(selection: $selection, matching: .videos, preferredItemEncoding: .current) {
                    Label("Add video", systemImage: "plus").frame(maxWidth: .infinity, minHeight: 32)
                }.buttonStyle(.bordered).accessibilityIdentifier("composer.video.add")
            }
            if let error { Text(error).foregroundStyle(.red).font(.footnote) }
            Text("MP4 · H.264 · Up to 30 seconds and 12 MB. A moderator reviews every video before publication.")
                .font(.footnote).foregroundStyle(.secondary)
            if canPublish {
                Text("Selected videos sync privately with your draft.").font(.footnote).foregroundStyle(.secondary)
            }
        }
        .padding(14).background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
        .task(id: selection) {
            guard let selection else { return }
            importing = true
            defer { importing = false; self.selection = nil }
            error = nil
            do {
                guard let result = try await selection.loadTransferable(type: SelectedMovie.self) else {
                    throw Notice("Choose a video from Photos.")
                }
                try Task.checkCancellation()
                video = result.video
            } catch {
                if !Task.isCancelled {
                    self.error = (error as? Notice)?.message ?? "Choose a playable video up to 30 seconds. Try a shorter clip if needed."
                }
            }
        }
    }
}

struct InlineVideo: View {
    var clip: DraftVideo?
    var video: StoryVideo?
    var reportID: String?
    @Environment(NewsStore.self) private var store
    @State private var player: AVPlayer?
    @State private var temporaryFile: URL?
    @State private var failed = false
    @State private var attempt = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let video {
                Label("Watch video · " + video.source, systemImage: "play.circle.fill")
                    .font(.subheadline.weight(.semibold))
                    .accessibilityIdentifier("article.video.source")
            }
            if let url = video?.publicURL, video?.kind == "youtube" {
                YouTubePlayback(url: url, reportID: reportID)
            } else {
                ZStack {
                    Color.black
                    if failed {
                        Button { attempt += 1 } label: {
                            Label("Retry video", systemImage: "arrow.clockwise")
                        }.foregroundStyle(.white).buttonStyle(.bordered)
                    } else if let player {
                        VideoPlayer(player: player)
                            #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                                .task { await inspect(player) }
                            #endif
                            .onReceive(player.publisher(for: \.currentItem).compactMap { $0 }
                                .flatMap { $0.publisher(for: \.status) }) {
                                if $0 == .failed { failed = true }
                            }
                    } else {
                        ProgressView().tint(.white)
                    }
                }
                .aspectRatio(16 / 9, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .task(id: attempt) { await load() }
                .onDisappear { reset() }
            }
            if let url = video?.watchURL {
                Link(destination: url) {
                    Label("Watch on YouTube", systemImage: "arrow.up.right.square").font(.subheadline.weight(.medium))
                }.accessibilityIdentifier("article.video.youtube")
            }
        }.accessibilityIdentifier("article.video")
    }

    private func reset() {
        player?.pause()
        player?.replaceCurrentItem(with: nil)
        player = nil
        if let temporaryFile { try? FileManager.default.removeItem(at: temporaryFile) }
        temporaryFile = nil
    }

    private func load() async {
        reset()
        failed = false
        do {
            let asset: AVURLAsset
            if let url = video?.publicURL {
                let restrictions: AVAssetReferenceRestrictions = [.forbidRemoteReferenceToLocal, .forbidCrossSiteReference]
                var options: [String: Any] = [AVURLAssetReferenceRestrictionsKey: restrictions.rawValue]
                if video?.kind == "mp4", url.pathExtension == "mp4" { options[AVURLAssetOverrideMIMETypeKey] = "video/mp4" }
                asset = AVURLAsset(url: url, options: options)
            } else {
                let bytes: Data
                if let local = clip?.data {
                    bytes = local
                } else if let remote = clip?.videoID ?? video?.uploadID {
                    let client = store.api, account = store.me.id
                    bytes = try await client.privateVideo(remote)
                    guard client === store.api, account == store.me.id else { throw CancellationError() }
                } else { throw URLError(.badURL) }
                try Task.checkCancellation()
                let file = URL.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")
                try bytes.write(to: file, options: [.atomic, .completeFileProtection])
                temporaryFile = file
                asset = VideoProcessor.localAsset(file)
            }
            try Task.checkCancellation()
            let controller = AVPlayer(playerItem: AVPlayerItem(asset: asset))
            if temporaryFile != nil { controller.allowsExternalPlayback = false }
            player = controller
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }

    #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
        // Opt-in physical phone check. Only the requested public report plays,
        // muted and briefly. No frames, reader IDs or private URLs leave the view.
        private func inspect(_ player: AVPlayer) async {
            #if ONAIR_FIELD_TEST
            guard let id = reportID, id.hasPrefix("post-"), let video, video.uploadID != nil, let item = player.currentItem,
                  PlaybackCheck.allows(store.api.base), ProcessInfo.processInfo.arguments.contains("-onair-test-result") else { return }
            #else
            guard let id = reportID, id.hasPrefix("feed-"), NewsLink(id: id) != nil,
                  ProcessInfo.processInfo.arguments.contains("-onair-video-check=" + id),
                  let video, video.publicURL != nil, let item = player.currentItem else { return }
            #endif
            let muted = player.isMuted
            player.isMuted = true
            player.play()
            defer { player.pause(); player.isMuted = muted }
            for _ in 0..<100 {
                do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
                if item.status == .failed || item.currentTime().seconds > 1 { break }
            }
            let stats = ["time": NewsDate.full.string(from: Date()), "id": id, "kind": video.kind,
                         "source": video.source, "ready": String(item.status == .readyToPlay),
                         "played": String(item.currentTime().seconds), "width": String(Int(item.presentationSize.width)),
                         "height": String(Int(item.presentationSize.height))]
            let path = URL.cachesDirectory.appendingPathComponent("onAir-video-check.json")
            try? JSONEncoder().encode(stats).write(to: path, options: [.atomic, .completeFileProtection])
        }
    #endif
}
