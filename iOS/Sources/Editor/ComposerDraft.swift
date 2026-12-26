import Foundation

struct DraftPicture: Codable, Identifiable, Equatable {
    let id: UUID
    let data: Data
    let caption: String

    init(data: Data, caption: String) {
        self.id = UUID()
        self.data = data
        self.caption = caption
    }
}

struct Manuscript: Codable, Equatable {
    var title = ""
    var body = ""

    var trimmed: Self {
        .init(
            title: title.trimmingCharacters(in: .whitespacesAndNewlines),
            body: body.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    var isEmpty: Bool { trimmed == Manuscript() }

    /// Only normalize prose spacing. Keep punctuation in URLs, quotes, dates and numbers intact.
    var formatted: Self {
        let headline = Self.cleanLine(title.split(whereSeparator: \.isNewline).joined(separator: " "))
        let paragraphs = body.split(whereSeparator: \.isNewline)
            .map { Self.cleanLine(String($0)) }
            .filter { !$0.isEmpty }
        return .init(title: headline, body: paragraphs.joined(separator: "\n"))
    }

    private static func cleanLine(_ text: String) -> String {
        text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            .replacingOccurrences(of: #" +([，。、！？；：）》」】,;:!?)])"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #" +\.(?=\s|$)"#, with: ".", options: .regularExpression)
            .replacingOccurrences(of: #"([（《「【(]) +"#, with: "$1", options: .regularExpression)
    }
}

enum ParagraphTool: String, CaseIterable, Identifiable {
    case clean = "Clean paragraphs"
    case split = "Split long paragraphs"
    case bullets = "Bullets"
    case numbers = "Numbering"
    case quote = "Quote"
    case clear = "Remove formatting"

    var id: Self { self }
    var symbol: String {
        switch self {
        case .clean: "text.alignleft"
        case .split: "paragraphsign"
        case .bullets: "list.bullet"
        case .numbers: "list.number"
        case .quote: "text.quote"
        case .clear: "eraser"
        }
    }

    func apply(_ text: Manuscript) -> Manuscript {
        if self == .clean { return text.formatted }
        var lines = [String]()
        for raw in text.body.split(whereSeparator: \.isNewline) {
            let line = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !line.isEmpty else { continue }
            if self == .split {
                lines.append(Self.splitSentences(line))
                continue
            }
            // Only strip explicit, space-separated markers. Preserve dates,
            // negative amounts, decimal values and unmarked text.
            let plain = line.replacingOccurrences(
                of: #"^(?:[•*>-]|[1-9][0-9]{0,2}[.)、])\s+(?=\S)"#, with: "", options: .regularExpression)
            switch self {
            case .bullets: lines.append("• " + plain)
            case .numbers: lines.append("\(lines.count + 1). " + plain)
            case .quote: lines.append("> " + plain)
            case .clear: lines.append(plain)
            case .clean, .split: break
            }
        }
        return Manuscript(title: text.title, body: lines.joined(separator: "\n"))
    }

    private static func splitSentences(_ line: String) -> String {
        guard line.count > 120 else { return line }
        // Group whole sentences. Do not break long URLs, decimals or quotes
        // in the middle, even if a single sentence exceeds the target.
        let boundary = #/(?:[。！？؟۔।॥]+[”’」』】）]*|[.!?]+["'”’)]*(?=\s|$))\s*/#
        var start = line.startIndex
        var paragraphs = [String]()
        for match in line.matches(of: boundary) {
            let end = match.range.upperBound
            guard line.distance(from: start, to: end) >= 120 else { continue }
            paragraphs.append(line[start..<end].trimmingCharacters(in: .whitespaces))
            start = end
        }
        if start < line.endIndex { paragraphs.append(String(line[start...])) }
        return paragraphs.joined(separator: "\n")
    }
}

extension Manuscript {
    func withinLimits(_ format: NewsFormat) -> Bool {
        title.count <= ComposerDraft.maximumTitle && body.count <= format.limit
    }

    func validForGemma(_ format: NewsFormat) -> Bool {
        withinLimits(format) && title.utf8.count + body.utf8.count <= 9_600
            && ComposerDraft(text: self, format: format, autoFormat: false).validationMessage == nil
    }

    /// Keep the Gemma endpoint separate from draft sync. Only an explicit
    /// send in the review sheet may construct this request.
    func gemmaPayload(format: NewsFormat, consent: Bool) -> [String: Any]? {
        guard consent, validForGemma(format) else { return nil }
        return ["title": title, "body": body, "format": format.rawValue, "consent": true]
    }
}

struct DraftVideo: Equatable, Identifiable {
    static let limit = 12 * 1_024 * 1_024
    let id: UUID
    let data: Data?
    let videoID: String?

    init(id: UUID = UUID(), data: Data? = nil, videoID: String? = nil) {
        self.id = id
        self.data = data
        self.videoID = videoID
    }
}

struct ComposerDraft: Equatable {
    static let maximumPictures = 4
    static let maximumTitle = 120
    static let maximumCaption = 150
    var text = Manuscript()
    var topic = newsTopics.first ?? "社会"
    var format = NewsFormat.short
    var country = ""
    var pictures: [DraftPicture] = []
    var autoFormat = true
    var video: DraftVideo?

    var finalText: Manuscript { autoFormat ? text.formatted : text.trimmed }
    var isEmpty: Bool { text.isEmpty && pictures.isEmpty && video == nil }

    var validationMessage: String? {
        let final = finalText
        if final.title.isEmpty { return "Add a headline." }
        if final.title.contains(where: { $0.isNewline || $0 == "\t" }) {
            return "Remove line breaks and tabs from the headline."
        }
        if final.title.count > Self.maximumTitle {
            return "Keep the headline within \(Self.maximumTitle) characters."
        }
        if final.body.isEmpty { return "Add your story." }
        if final.body.count > format.limit {
            return "Your story exceeds the \(format.limit)-character limit. Shorten it or choose a longer format."
        }
        if pictures.count > Self.maximumPictures { return "Add up to \(Self.maximumPictures) photos." }
        if pictures.contains(where: { $0.caption.count > Self.maximumCaption }) {
            return "Keep each caption within \(Self.maximumCaption) characters."
        }
        let fields = [final.title, final.body] + pictures.map(\.caption)
        if fields.contains(where: {
            $0.range(
                of: #"[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u202A-\u202E\u2066-\u2069]"#,
                options: .regularExpression) != nil
        }) {
            return "Remove hidden control characters from the headline, story or captions."
        }
        if !newsTopics.contains(topic) { return "Choose a topic." }
        return nil
    }
}

/// Persist metadata and immutable JPEGs separately so typing never rewrites a multi-MB photo.
/// A failed save leaves the last index intact. A later successful save removes orphan JPEGs.
actor DraftStorage {
    static let local = DraftStorage()
    private let folder: URL
    private var index: URL { folder.appendingPathComponent("draft.json") }

    init(
        folder: URL = URL.applicationSupportDirectory.appendingPathComponent(
            "com.example.onair/Composer", isDirectory: true)
    ) {
        self.folder = folder
    }

    private struct FileReference: Codable {
        let id: UUID
        let caption: String
    }

    private struct Archive: Codable {
        let text: Manuscript
        let topic: String
        let format: NewsFormat
        let country: String?
        let pictures: [FileReference]
        let autoFormat: Bool
        let localVideo: UUID?
        let videoID: String?
    }

    private func file(_ id: UUID) -> URL {
        folder.appendingPathComponent(id.uuidString).appendingPathExtension("jpg")
    }

    private func movie(_ id: UUID) -> URL {
        folder.appendingPathComponent(id.uuidString).appendingPathExtension("mp4")
    }

    func load() throws -> ComposerDraft? {
        guard FileManager.default.fileExists(atPath: index.path) else { return nil }
        let archive = try JSONDecoder().decode(Archive.self, from: Data(contentsOf: index))
        let pictures = try archive.pictures.map {
            DraftPicture(id: $0.id, data: try Data(contentsOf: file($0.id)), caption: $0.caption)
        }
        var video: DraftVideo?
        if let id = archive.localVideo {
            video = DraftVideo(id: id, data: try Data(contentsOf: movie(id)), videoID: archive.videoID)
        } else if let remote = archive.videoID {
            video = DraftVideo(videoID: remote)
        }
        return ComposerDraft(
            text: archive.text, topic: archive.topic, format: archive.format, country: archive.country ?? "",
            pictures: pictures, autoFormat: archive.autoFormat, video: video)
    }

    func save(_ draft: ComposerDraft) throws {
        let fm = FileManager.default
        if draft.isEmpty {
            if fm.fileExists(atPath: folder.path) { try fm.removeItem(at: folder) }
            return
        }
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        let options: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        for image in draft.pictures where !fm.fileExists(atPath: file(image.id).path) {
            try image.data.write(to: file(image.id), options: options)
        }
        let localVideo = draft.video.flatMap { $0.data == nil ? nil : $0.id }
        if let id = localVideo, let data = draft.video?.data, !fm.fileExists(atPath: movie(id).path) {
            guard (1...DraftVideo.limit).contains(data.count) else { throw URLError(.dataLengthExceedsMaximum) }
            try data.write(to: movie(id), options: [.atomic, .completeFileProtection])
        }
        let archive = Archive(
            text: draft.text, topic: draft.topic, format: draft.format, country: draft.country,
            pictures: draft.pictures.map { FileReference(id: $0.id, caption: $0.caption) },
            autoFormat: draft.autoFormat, localVideo: localVideo, videoID: draft.video?.videoID)
        try JSONEncoder().encode(archive).write(to: index, options: options)
        var retained = Set(draft.pictures.map { file($0.id).lastPathComponent })
        if let localVideo { retained.insert(movie(localVideo).lastPathComponent) }
        for url in try fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        where ["jpg", "mp4"].contains(url.pathExtension) && !retained.contains(url.lastPathComponent) {
            try fm.removeItem(at: url)
        }
    }
}

extension DraftPicture {
    fileprivate init(id: UUID, data: Data, caption: String) {
        self.id = id
        self.data = data
        self.caption = caption
    }
}
