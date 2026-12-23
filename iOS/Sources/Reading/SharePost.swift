import SwiftUI

/// The service validates the canonical post address. A shared link is attributed to
/// the contributor, kept separate from automatic imports, and earns repost points.
struct SharePost: View {
    @Environment(NewsStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var url = ""
    @State private var handle = ""
    @State private var date = Date()
    @State private var dateChecked = false
    @State private var topic = newsTopics[0]
    @State private var title = ""
    @State private var summary = ""
    @State private var publishing = false
    @State private var message = ""
    @State private var confirm = false

    private var valid: Bool {
        store.api.consent.granted && !publishing && dateChecked && date <= Date()
            && [url, handle, title, summary].allSatisfy {
                !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            } && title.count <= 120 && summary.count <= 300 && handle.count <= 80
    }

    var body: some View {
        Form {
            Section {
                TextField("Full public post URL", text: $url)
                    .keyboardType(.URL).autocorrectionDisabled().textInputAutocapitalization(.never)
                    .accessibilityIdentifier("share.url")
                    .onChange(of: url) { dateChecked = false }
                TextField("Original author or @handle", text: $handle)
                    .autocorrectionDisabled().textInputAutocapitalization(.never)
                    .accessibilityIdentifier("share.handle")
                DatePicker("Posted", selection: $date, in: ...Date()).onChange(of: date) { dateChecked = false }
                Toggle("I checked the author and original date.", isOn: $dateChecked)
                    .accessibilityIdentifier("share.checked")
            } header: {
                Text("Original post")
            } footer: {
                Text(
                    "Paste a full X, Weibo, TikTok, Douyin, RedNote (Xiaohongshu) or Bluesky link. Use your local time. Short links and profiles are not supported."
                )
            }
            Section {
                Picker("Topic", selection: $topic) {
                    ForEach(newsTopics, id: \.self) { value in Text(topicName(value)).tag(value) }
                }
                TextField("Headline", text: $title).accessibilityIdentifier("share.title")
                TextField("Summarize the post in your own words.", text: $summary, axis: .vertical)
                    .lineLimit(4...12).accessibilityIdentifier("share.summary")
                HStack {
                    Text("Title \(title.count)/120").foregroundStyle(
                        title.count > 120 ? Color.signal : Color.mutedInk)
                    Spacer()
                    Text("Summary \(summary.count)/300").foregroundStyle(
                        summary.count > 300 ? Color.signal : Color.mutedInk)
                }.font(.caption)
            } header: {
                Text("Your summary")
            } footer: {
                Text(
                    "Your name and photo will appear on this repost. If the original is already indexed, the source’s own preview will be used."
                )
            }
            if !message.isEmpty { Text(message).foregroundStyle(Color.signal) }
            PublicationAccess(label: "Review terms to share a post")
        }
        .navigationTitle("Share a post").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(publishing) }
            ToolbarItem(placement: .confirmationAction) {
                Button("Share") { confirm = true }.disabled(!valid).accessibilityIdentifier("share.submit")
            }
        }
        .interactiveDismissDisabled(publishing)
        .confirmationDialog("Share this post to Interests?", isPresented: $confirm, titleVisibility: .visible) {
            Button("Confirm share") {
                Task {
                    guard valid else { return }
                    publishing = true
                    defer { publishing = false }
                    do {
                        try await store.shareLink(
                            url: url, handle: handle, date: date, topic: topic, title: title, summary: summary)
                        dismiss()
                    } catch { message = error.localizedDescription }
                }
            }
        }
    }
}
