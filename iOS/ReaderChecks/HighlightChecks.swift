import Foundation

extension ReaderChecks {
    @MainActor static func checkHighlights() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let archive = HighlightArchive(account: "A", story: "1", root: root)
        let other = HighlightArchive(account: "B", story: "1", root: root)
        let story = HighlightArchive(account: "A", story: "2", root: root)
        let url = URL(string: "https://example.org/coverage")!
        let onAir = NewsLink(id: "feed-" + String(repeating: "a", count: 24))!.publicURL!
        let first = "🌍 更新 • one", second = "Two — santé!"
        func block(_ section: String = "report", source: URL? = url, language: String? = nil) -> ReadingPassage {
            ReadingPassage([first, second], section: section, credit: "Actual Media · Writer", source: source,
                           translations: language == nil ? [:] : [first: first], language: language ?? "en")
        }
        let original = block()
        let quote = "one\n\nTwo"
        var mark = original.selection((original.text as NSString).range(of: quote))!
        mark.note = "Private reminder"
        precondition(mark.quote == quote && original.includes(mark))
        for range in [NSRange(location: 0, length: 1), NSRange(location: 0, length: 0),
                      NSRange(location: 1, length: 1), NSRange(location: 2, length: 1),
                      NSRange(location: NSNotFound, length: 1), NSRange(location: 5, length: Int.max)] {
            precondition(original.selection(range) == nil)
        }
        let shared = mark.shareText(permalink: onAir)
        precondition(shared.contains(quote) && shared.contains(url.absoluteString) && shared.contains(mark.credit))
        precondition(shared.contains(onAir.absoluteString) && !shared.contains(mark.note))
        precondition(!mark.shareText(permalink: URL(string: "https://example.invalid/private")).contains("private"))
        let adjacent = original.selection(NSRange(location: 0, length: mark.offset))!
        let overlapping = original.selection(NSRange(location: mark.offset + 1, length: 2))!
        precondition(!mark.overlaps(adjacent) && mark.overlaps(overlapping))
        let translated = block(language: "es")
        let sameWords = translated.selection(mark.range)!
        precondition(!original.includes(sameWords) && !translated.includes(mark) && !mark.overlaps(sameWords))
        precondition(!block(language: "fr").includes(sameWords) && !block("lead").includes(mark))
        precondition(!block(source: nil).includes(mark) && sameWords.shareText(permalink: onAir).contains("Translation"))
        print("Passed Unicode, cross-paragraph excerpts, source, local notes and translation boundaries.")
        try archive.write([mark, adjacent])
        var saved = try archive.read()
        let otherItems = try other.read(), anotherStory = try story.read()
        precondition(saved == [mark, adjacent] && otherItems.isEmpty && anotherStory.isEmpty)
        saved.removeFirst()
        try archive.write(saved)
        let restored = try archive.read()
        precondition(restored == [adjacent])
        try archive.write([])
        let empty = try archive.read()
        precondition(empty.isEmpty)
        try archive.write([mark])
        try story.write([mark])
        try other.write([sameWords])
        HighlightArchive.erase(account: "A", root: root)
        let removed = try archive.read(), removedStory = try story.read(), retained = try other.read()
        precondition(removed.isEmpty && removedStory.isEmpty && retained == [sameWords])
        print("Passed highlight persistence, single removal, account and story isolation, and account erasure.")
        let state = StoryHighlights()
        state.load(archive)
        state.mark(mark, note: false)
        state.mark(overlapping, note: false)
        guard case .editor(let existing) = state.panel else { preconditionFailure() }
        precondition(existing == mark && state.items == [mark])
        state.panel = nil
        state.mark(adjacent, note: true)
        guard case .editor(let proposed) = state.panel else { preconditionFailure() }
        precondition(proposed == adjacent && state.items == [mark])
        var updated = proposed
        updated.note = String(repeating: "🌍", count: 1_000)
        precondition(state.update(updated) && state.items == [updated, mark])
        updated.note += "!"
        precondition(!state.update(updated) && state.items[0].note.unicodeScalars.count == 1_000)
        precondition(state.update(updated, removing: true) && state.items == [mark])
        state.load(other)
        precondition(state.panel == nil && state.items == [sameWords] && !state.failure)
        print("Passed highlight and note actions, overlap protection, Unicode note limits and account switching.")
    }
}
