import Foundation

/// An export is assembled only at the reader's request. The PDF can include
/// the current local reading result without putting its text back into Story.
struct ExportText {
    let headline: String
    let byline: String
    let origin: String
    let correction: String?
    let lines: [String]
    let credits: [String]

    static func credit(for path: String, story: Story) -> String {
        if let author = story.author { return author.name }
        guard path == story.imageURL else { return story.byline }
        let outlet = story.imagePublisher ?? story.source
        guard let credit = story.coverCredit, !credit.isEmpty else { return outlet }
        return credit.localizedCaseInsensitiveContains(outlet) ? credit : outlet + " · " + credit
    }

    init(story: Story, article: ArticleBody?, link: URL?) {
        let words = ReadingText(story, article: article)
        let alternate = article?.alternate
        headline = words.headline
        let primary = story.author?.name ?? story.source
        byline = alternate?.source ?? primary
        origin = (story.byline == primary ? primary : primary + " · " + story.byline)
            + "  ·  " + NewsDate.stamp(story.publishedAt, detailed: true)
        correction = story.editorialCorrection?.note
        var body = [String](), sources = [String]()
        if let repost = story.forwardedBy { sources.append("Reposted by " + repost.name) }
        if let alternate {
            body.append("Same event · " + alternate.source + " · " + NewsDate.stamp(alternate.publishedAt, detailed: true))
            if alternate.title != headline { body.append(alternate.title) }
        }
        if !words.lead.isEmpty { body.append(words.lead) }
        if !words.body.isEmpty { body.append(words.body) }
        body += words.paragraphs
        for other in words.coverage {
            if let credit = other.credit { body.append(credit) }
            body.append(other.text)
        }
        if article == nil && story.format == nil && story.author == nil {
            body.insert("Summary · Read the full report at the source.", at: 0)
        }
        sources.append("Source · " + byline)
        if let article {
            if !article.byline.isEmpty && article.byline != byline { sources.append(article.byline) }
            if let license = article.license, let url = article.licenseURL { sources.append(license + " · " + url.absoluteString) }
        }
        if let alternate { sources.append(alternate.url.absoluteString) }
        if alternate != nil { sources.append("Headline · " + primary) }
        if story.platform == "Bluesky", let page = PublisherPage(story) { sources.append(page.url.absoluteString) }
        if let url = story.originalLink { sources.append(url.absoluteString) }
        if let link, link.scheme == "https", link != story.originalLink, NewsLink(link) != nil {
            sources.append(link.absoluteString)
        }
        lines = body
        credits = sources
    }
}
