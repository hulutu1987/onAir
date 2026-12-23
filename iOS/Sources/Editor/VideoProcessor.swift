import AVFoundation
import Foundation

enum VideoProcessor {
    static func localAsset(_ url: URL) -> AVURLAsset {
        AVURLAsset(url: url, options: [
            AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue,
            AVURLAssetPreferPreciseDurationAndTimingKey: true,
        ])
    }

    static func validate(_ asset: AVURLAsset, encoded: Bool) async throws {
        let seconds = try await asset.load(.duration).seconds
        guard seconds.isFinite && seconds > 0 && seconds <= 30 else {
            throw Notice("Choose a video up to 30 seconds long.")
        }
        let tracks = try await asset.loadTracks(withMediaType: .video)
        guard let track = tracks.first, try await asset.load(.isPlayable) else {
            throw Notice("Choose a playable video.")
        }
        if encoded {
            let formats = try await track.load(.formatDescriptions)
            guard tracks.count == 1, !formats.isEmpty,
                  formats.allSatisfy({ CMFormatDescriptionGetMediaSubType($0) == kCMVideoCodecType_H264 }) else {
                throw Notice("Choose an H.264 video.")
            }
        }
    }

    // Read the temporary picker file in place. A 30-second 4K MOV may be
    // hundreds of MB, so only load the final bounded MP4 into memory.
    static func prepare(_ input: URL) async throws -> DraftVideo {
        guard input.isFileURL else { throw URLError(.badURL) }
        let source = localAsset(input)
        try await validate(source, encoded: false)
        for preset in [AVAssetExportPreset1280x720, AVAssetExportPreset960x540, AVAssetExportPreset640x480] {
            try Task.checkCancellation()
            let file = URL.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")
            defer { try? FileManager.default.removeItem(at: file) }
            guard let session = AVAssetExportSession(asset: source, presetName: preset),
                  session.supportedFileTypes.contains(.mp4) else { continue }
            session.metadata = []
            session.metadataItemFilter = .forSharing()
            session.shouldOptimizeForNetworkUse = true
            do {
                try await session.export(to: file, as: .mp4)
                guard let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize,
                      (1...DraftVideo.limit).contains(size) else { continue }
                try await validate(localAsset(file), encoded: true)
                return DraftVideo(data: try Data(contentsOf: file))
            } catch { try Task.checkCancellation() }
        }
        throw Notice("Couldn’t prepare an H.264 MP4 under 12 MB. Try a shorter clip.")
    }
}
