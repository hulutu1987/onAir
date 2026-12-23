import Foundation
import NaturalLanguage

/// The publisher language applies to the story, never to separately credited
/// excerpts or to a reader's own text. Detection can misidentify proper names.
enum ReadingLanguage {
    static func target(_ preference: String) -> Locale.Language {
        let language = Locale.Language(identifier: preference)
        // Chinese packs are script-specific. A regional subtag (e.g.
        // zh-Hans-CN) is not an additional translation resource.
        if language.languageCode?.identifier == "zh" {
            return Locale.Language(identifier: language.script?.identifier == "Hant" ? "zh-Hant" : "zh-Hans")
        }
        return language
    }

    static func publisherHint(_ story: Story) -> String? {
        guard story.format == nil, story.author == nil, story.submittedBy == nil,
              story.linkShared != true, story.review?.sourceStatus == "matched",
              story.review?.safety == "passed", story.canonical.hasPrefix("feed-") else { return nil }
        return story.language ?? story.ranking?.language
    }

    static func source(for text: String, hint: String?, detected: NLLanguage?) -> Locale.Language? {
        if let hint, Locale.Language(identifier: hint).languageCode == .english {
            // Only trust the feed hint for a predominantly Latin-script text.
            // A publisher can also publish in a different language or script.
            let letters = text.unicodeScalars.filter { CharacterSet.letters.contains($0) }
            let ascii = letters.lazy.filter(\.isASCII).count
            if ascii >= 3, ascii * 5 >= letters.count * 4 {
                return Locale.Language(identifier: "en")
            }
        }
        return detected.map { target($0.rawValue) }
    }
}
