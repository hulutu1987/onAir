import SwiftUI

struct OriginalRating: View {
    @Environment(NewsStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let id: String

    var body: some View {
        NavigationStack {
            ScrollView {
                if let story = store.story(id), store.canEvaluate(story) {
                    VStack(alignment: .leading, spacing: 16) {
                        Text(story.title).font(.subheadline.weight(.semibold)).lineLimit(2)
                        Ballot(story: story)
                        ReviewPanel(story: story)
                    }
                    .padding(.horizontal, 20).padding(.vertical, 12)
                } else {
                    Text("Ratings unavailable").foregroundStyle(.secondary).onAppear { dismiss() }
                }
            }
            .navigationTitle("Rate this original").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }.accessibilityIdentifier("rating.close")
                }
            }
        }
    }
}

private struct ReviewPanel: View {
    @Environment(NewsStore.self) private var store
    let story: Story
    @State private var choice: String?
    private var attribution: String {
        switch story.review?.sourceStatus {
        case "matched": "Source matches publisher"
        case "account": story.author != nil ? "Verified creator account" : "Source account matched"
        default: "Source not confirmed"
        }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("AI review", systemImage: "sparkle.magnifyingglass").font(.headline)
                Spacer()
                Text(story.review?.status == "flagged" ? "Needs review" : "Facts unconfirmed")
                    .font(.caption.bold()).foregroundStyle(Color.ink)
                    .padding(.horizontal, 8).padding(.vertical, 5).background(
                        Color.orange.opacity(0.16), in: Capsule()
                    )
                    .accessibilityIdentifier("review.status")
            }
            Label(
                attribution,
                systemImage: story.review?.sourceStatus == "unverified"
                    ? "questionmark.circle" : "person.text.rectangle"
            )
            .fontWeight(.semibold)
            Text(story.review?.reason ?? "AI cannot confirm this story. Check the original source and the evidence.")
                .font(.footnote).foregroundStyle(Color.mutedInk)
            if let oversight = story.oversight {
                Divider()
                HStack {
                    Label("Supervisors", systemImage: "checkmark.shield").fontWeight(.semibold)
                    Spacer()
                    if let country = oversight.country { Text(Countries.name(country)).font(.caption) }
                }
                if oversight.yes + oversight.no > 0 {
                    HStack(spacing: 16) {
                        Text("True \(oversight.yes)").foregroundStyle(Color.signal)
                        Text("False \(oversight.no)").foregroundStyle(Color.ocean)
                        Spacer()
                        Text("3× weight").font(.caption)
                    }.fontWeight(.semibold)
                } else {
                    Text(
                        oversight.country == nil
                            ? "No single country identified. Local review unavailable." : "No local judgments yet."
                    )
                    .font(.footnote).foregroundStyle(Color.mutedInk)
                }
                if oversight.corrected {
                    Label("Recounted after invalid reviews were removed.", systemImage: "arrow.counterclockwise")
                        .font(.footnote)
                }
                if !store.readOnly && oversight.eligible && store.online == true {
                    HStack {
                        option("yes", "True", Color.signal)
                        option("no", "False", Color.ocean)
                    }
                }
            }
        }
        .font(.subheadline).frame(maxWidth: .infinity, alignment: .leading).padding(16)
        .background(Color.paper, in: RoundedRectangle(cornerRadius: 16))
        .confirmationDialog(
            "Submit a local supervisor judgment?",
            isPresented: Binding(get: { choice != nil }, set: { if !$0 { choice = nil } }), presenting: choice
        ) { vote in
            Button(vote == "yes" ? "Confirm True" : "Confirm False") { Task { await store.verdict(story, vote) } }
        } message: { _ in
            Text("Confirm that you checked the source. This replaces your regular vote and carries 3× weight.")
        }
    }
    func option(_ vote: String, _ title: String, _ color: Color) -> some View {
        Button {
            choice = vote
        } label: {
            HStack {
                if story.oversight?.myVerdict == vote { Image(systemName: "checkmark") }
                Text("Rate " + title)
            }.frame(maxWidth: .infinity)
        }.buttonStyle(.bordered).tint(color).accessibilityIdentifier("review." + vote)
    }
}
