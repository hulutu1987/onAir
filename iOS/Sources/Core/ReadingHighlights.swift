import Foundation
import Observation

/// The reader's rendered strings never enter the library or community APIs.
/// Only an explicitly selected excerpt is saved with the reader's private note.
struct ReadingPassage: Equatable {
    let text, key, credit: String
    let source: URL?
    let translation: String?

    init(_ paragraphs: [String], section: String, credit: String, source: URL?,
         translations: [String: String], language: String) {
        text = paragraphs.map { translations[$0] ?? $0 }.joined(separator: "\n\n")
        self.credit = credit
        self.source = source
        translation = paragraphs.contains(where: { translations[$0] != nil }) ? language : nil
        let fields = [section, credit, source?.absoluteString ?? "", translation ?? "", text]
        key = LibraryDraft.digest(Data(fields.joined(separator: "\u{0}").utf8))
    }

    func selection(_ range: NSRange) -> ReadingHighlight? {
        guard range.location >= 0, range.length > 0, range.location < text.utf16.count,
              range.length <= text.utf16.count - range.location,
              (text as NSString).rangeOfComposedCharacterSequences(for: range) == range,
              let indices = Range(range, in: text)
        else { return nil }
        let quote = String(text[indices])
        guard quote.contains(where: { !$0.isWhitespace }) else { return nil }
        return ReadingHighlight(id: UUID(), passage: key, offset: range.location, quote: quote,
                                credit: credit, source: source, translation: translation)
    }

    func includes(_ entry: ReadingHighlight) -> Bool {
        guard entry.passage == key, entry.offset >= 0, entry.offset < text.utf16.count,
              entry.range.length <= text.utf16.count - entry.offset,
              let indices = Range(entry.range, in: text) else { return false }
        return text[indices].utf16.elementsEqual(entry.quote.utf16)
    }
}

struct ReadingHighlight: Codable, Identifiable, Equatable {
    static let noteLimit = 1_000
    let id: UUID
    let passage: String
    let offset: Int
    let quote, credit: String
    let source: URL?
    let translation: String?
    var note = ""

    var range: NSRange { NSRange(location: offset, length: quote.utf16.count) }
    var languageLabel: String {
        guard let translation else { return "Original" }
        let language = Locale(identifier: "en").localizedString(forIdentifier: translation) ?? translation
        return "Translation · " + language
    }

    func overlaps(_ other: ReadingHighlight) -> Bool {
        passage == other.passage && NSIntersectionRange(range, other.range).length > 0
    }

    func shareText(permalink: URL?) -> String {
        var lines = ["“" + quote + "”", "— " + credit]
        if translation != nil { lines.append(languageLabel) }
        if let source, NewsAPI.link(source.absoluteString) != nil { lines.append(source.absoluteString) }
        if let permalink, let link = NewsLink(permalink), let url = link.publicURL ?? link.localURL {
            lines.append("onAir · " + url.absoluteString)
        } else { lines.append("onAir") }
        return lines.joined(separator: "\n")
    }
}

/// One protected document per account and story, deliberately outside caches,
/// backups, feed serialization and the device-link sync protocol.
struct HighlightArchive: Hashable {
    private let file: URL
    static var root: URL {
        URL.applicationSupportDirectory.appendingPathComponent("com.fieldnews.reader/Highlights", isDirectory: true)
    }

    private static func folder(for account: String, in root: URL) -> URL {
        root.appendingPathComponent(LibraryDraft.digest(Data(account.utf8)), isDirectory: true)
    }

    init(account: String, story: String, root: URL = Self.root) {
        file = Self.folder(for: account, in: root)
            .appendingPathComponent(LibraryDraft.digest(Data(story.utf8)) + ".json")
    }

    func read() throws -> [ReadingHighlight] {
        do { return try JSONDecoder().decode([ReadingHighlight].self, from: Data(contentsOf: file)) }
        catch CocoaError.fileReadNoSuchFile { return [] }
    }

    func write(_ entries: [ReadingHighlight]) throws {
        if entries.isEmpty {
            do { try FileManager.default.removeItem(at: file) } catch CocoaError.fileNoSuchFile {}
            return
        }
        var directory = file.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try directory.setResourceValues(flags)
        try JSONEncoder().encode(entries).write(to: file, options: [.atomic, .completeFileProtection])
    }

    static func erase(account: String, root: URL = Self.root) {
        try? FileManager.default.removeItem(at: folder(for: account, in: root))
    }
}

@MainActor @Observable final class StoryHighlights {
    enum Panel: Identifiable {
        case all, editor(ReadingHighlight), share(ReadingHighlight)
        var id: String {
            switch self {
            case .all: return "highlights"
            case .editor(let mark): return "edit-" + mark.id.uuidString
            case .share(let mark): return "share-" + mark.id.uuidString
            }
        }
    }

    private(set) var items: [ReadingHighlight] = []
    private var archive: HighlightArchive?
    var panel: Panel?
    var failure = false

    func load(_ file: HighlightArchive) {
        guard archive != file else { return }
        panel = nil
        items = []
        archive = nil
        failure = false
        do {
            items = try file.read()
            archive = file
        } catch { failure = true }
    }

    func mark(_ selection: ReadingHighlight, note: Bool) {
        if let old = items.first(where: { $0.overlaps(selection) }) {
            panel = .editor(old)
        } else if note {
            panel = .editor(selection)
        } else {
            _ = update(selection)
        }
    }

    func update(_ mark: ReadingHighlight, removing: Bool = false) -> Bool {
        guard let archive, removing || mark.note.unicodeScalars.count <= ReadingHighlight.noteLimit else {
            failure = true
            return false
        }
        var next = items.filter { $0.id != mark.id }
        if !removing { next.insert(mark, at: 0) }
        do {
            try archive.write(next)
            items = next
            return true
        } catch {
            failure = true
            return false
        }
    }
}
