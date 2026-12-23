import Foundation

extension ReaderChecks {
    static func checkMedia() throws {
        let youtube = "https://www.youtube-nocookie.com/embed/pppPPPP_5-2"
        let cases = [
            StoryVideo(kind: "mp4", url: "https://video.euronews.com/mp4/ED/64/video.mp4", source: "Africanews"),
            StoryVideo(kind: "hls", url: "https://videous.cgtn.com/news/2026-12-23/video/news.m3u8", source: "CGTN"),
            StoryVideo(kind: "youtube", url: youtube, source: "NASA"),
        ]
        for video in cases {
            precondition(video.publicURL?.absoluteString == video.url && video.uploadID == nil)
            if video.kind == "youtube" {
                precondition(video.watchURL?.absoluteString == "https://www.youtube.com/watch?v=pppPPPP_5-2")
            } else { precondition(video.watchURL == nil) }
            for url in [video.url + "?access=private", video.url + "#end", "http://localhost/private.mp4",
                        video.url.replacingOccurrences(of: ".com/", with: ".com.example/"), "file:///tmp/movie.mp4"] {
                let unsafe = StoryVideo(kind: video.kind, url: url, source: video.source)
                precondition(unsafe.publicURL == nil && unsafe.uploadID == nil)
            }
        }
        let id = UUID().uuidString.lowercased()
        let item = try original(["video": ["kind": "upload", "url": "/videos/" + id, "source": "Author"]])
        precondition(item.reviewed()?.video?.uploadID == id && item.video?.publicURL == nil)
        precondition(StoryVideo(kind: "upload", url: youtube, source: "Author").uploadID == nil)
        let reader = try story(["rating": ["count": 3, "average": 8.5, "mine": 9]])
        precondition(reader.rating?.valid == true && reader.rating?.mine == 9 && !reader.ownReport("author"))
        precondition(item.ownReport("author") && reader.vote == nil)
        precondition(!StoryRating(average: 11, count: 1, mine: 7).valid)
        precondition(!StoryRating(average: 8, count: 1, mine: 0).valid)
        let reference = ReportAddress(source: "Second newsroom", title: "Another report", publishedAt: reader.publishedAt,
                                      url: URL(string: "https://example.com/report")!, domains: ["example.com"])
        let article = ArticleBody(paragraphs: ["First paragraph.", "Last paragraph."], byline: "Report author",
                                  headline: reference.title, lead: "", alternate: reference)!
        let copy = ExportText(story: reader, article: article, link: nil)
        precondition(copy.byline == reference.source && copy.lines.suffix(2) == article.paragraphs[...])
        precondition(copy.credits.contains(reference.url.absoluteString) && copy.credits.contains("Report author"))
        precondition(ExportText.credit(for: "photo", story: item) == "Author")
        print("Passed publisher video allowlist, private clip boundary, rating range, authorship and PDF attribution.")
    }
}
