import SwiftUI

struct StoryRatingPanel: View {
    let story: Story
    @Environment(NewsStore.self) private var store
    @State private var pending: Int?
    @State private var error: String?

    private var status: String {
        guard let rating = story.rating, rating.count > 0 else { return "No ratings yet" }
        let average = rating.average.formatted(.number.precision(.fractionLength(1)))
        let count = rating.count == 1 ? "1 rating" : "\(rating.count.formatted()) ratings"
        return (rating.mine.map { "Your rating \($0)/10 · " } ?? "") + "\(average) average · \(count)"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Rate this story").font(.title3.bold())
                Spacer()
                if pending != nil { ProgressView().controlSize(.small) }
            }
            Text("How useful was this report?").font(.subheadline).foregroundStyle(.secondary)
            Grid(horizontalSpacing: 8, verticalSpacing: 8) {
                ForEach(0..<2) { row in
                    GridRow {
                        ForEach(1...5, id: \.self) { column in
                            scoreButton(row * 5 + column)
                        }
                    }
                }
            }
            Text(status).font(.subheadline.weight(.semibold).monospacedDigit())
                .accessibilityIdentifier("rating.summary")
            if let error {
                Text(error).foregroundStyle(Color.signal).font(.footnote)
            } else {
                Text(hint).foregroundStyle(.secondary).font(.footnote)
            }
        }
        .padding(16).background(Color.paper, in: RoundedRectangle(cornerRadius: 18))
        .accessibilityIdentifier("article.rating")
    }

    private var hint: String {
        if story.editorialCorrection?.verdict == "no" { return "Ratings are closed for this corrected story." }
        if story.ownReport(store.me.id) { return "Readers can rate your story." }
        if !store.canRate(story) { return "Reconnect to rate this story." }
        return "Ratings help rank stories. You can change your score at any time."
    }

    private func scoreButton(_ score: Int) -> some View {
        let selected = story.rating?.mine == score
        return Button {
            guard pending == nil else { return }
            pending = score
            error = nil
            Task {
                defer { pending = nil }
                do { try await store.rate(story, score: score) }
                catch { self.error = "Couldn’t save your rating. Try again." }
            }
        } label: {
            Text(String(score)).font(.headline.monospacedDigit())
                .frame(maxWidth: .infinity, minHeight: 44)
                .foregroundStyle(selected ? Color.white : Color.ink)
                .background(selected ? Color.signal : Color(uiColor: .systemBackground),
                            in: RoundedRectangle(cornerRadius: 11))
                .overlay(RoundedRectangle(cornerRadius: 11).stroke(pending == score ? Color.signal : .clear))
        }
        .buttonStyle(.plain).disabled(!store.canRate(story) || pending != nil)
        .accessibilityLabel("\(score) out of 10")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("rating.score.\(score)")
    }
}
