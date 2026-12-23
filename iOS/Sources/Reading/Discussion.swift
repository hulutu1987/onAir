import SwiftUI

private struct Comment: Decodable, Identifiable {
    let id, text, createdAt: String
    let author: Publisher
    let transcript: String?
    let seconds: Double?
}
private struct CommentPage: Decodable {
    let comments: [Comment]
    let more: Bool
    let total: Int
}
private struct Clip: Decodable { let voice: Data }

struct Discussion: View {
    @Environment(NewsStore.self) private var store
    @Environment(\.scenePhase) private var scene
    @AppStorage("enableVoice") private var voiceEnabled = true
    @State private var comments: [Comment] = []
    @State private var total = 0
    @State private var more = false
    @State private var message = ""
    @State private var text = ""
    @State private var busy = false
    @State private var voice = VoiceComment()
    @State private var action: Task<Void, Never>?
    @State private var liveUpdate: Task<Void, Never>?
    @State private var pendingUpdate = false
    @State private var removing: Comment?
    @FocusState private var focused: Bool
    let story: Story
    private var path: String { "stories/\(story.id)/comments" }
    private var canPost: Bool {
        !busy && store.api.consent.granted && store.online == true && text.count <= 1000 && (voice.mode == .idle || voice.mode == .ready)
            && (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || voice.audio != nil)
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 15) {
            HStack {
                Text("Comments").font(.title2.bold())
                Text("\(total)").font(.headline).foregroundStyle(Color.mutedInk)
                Spacer()
                Button {
                    run { try await load() }
                } label: {
                    Image(systemName: "arrow.clockwise").frame(width: 42, height: 42)
                }
                .accessibilityLabel("Refresh comments").disabled(busy)
            }
            VStack(alignment: .leading, spacing: 12) {
                TextField("Join the discussion", text: $text, axis: .vertical)
                    .lineLimit(2...6).focused($focused).disabled(busy)
                    .accessibilityIdentifier("comment.text")
                if voiceEnabled { recording }
                PublicationAccess(label: "Review terms to comment")
                if !voice.warning.isEmpty { Text(voice.warning).font(.footnote).foregroundStyle(Color.signal) }
                HStack {
                    if voiceEnabled && voice.mode == .idle {
                        Button {
                            focused = false
                            Task { await voice.start() }
                        } label: {
                            Label("Voice", systemImage: "mic.fill").frame(minHeight: 42)
                        }
                        .accessibilityIdentifier("comment.record").disabled(busy || store.online != true)
                    }
                    Spacer()
                    if busy { ProgressView().controlSize(.small) }
                    if text.count > 0 {
                        Text("\(text.count)/1000").font(.caption).foregroundStyle(
                            text.count > 1000 ? Color.signal : Color.mutedInk)
                    }
                    Button("Post") {
                        focused = false
                        run { try await post() }
                    }.buttonStyle(.borderedProminent)
                        .disabled(!canPost).accessibilityIdentifier("comment.post")
                }
            }.padding(15).background(Color.paper, in: RoundedRectangle(cornerRadius: 15))
            if !message.isEmpty { Text(message).foregroundStyle(Color.signal).font(.footnote) }
            if store.online != true {
                Text("Connect to read and post comments.").font(.footnote).foregroundStyle(Color.mutedInk)
            } else if comments.isEmpty && !busy && message.isEmpty {
                Text("Be the first to comment.").font(.subheadline).foregroundStyle(Color.mutedInk)
            }
            ForEach(comments) { comment in
                row(comment)
                Divider()
            }
            if more, let last = comments.last {
                Button("Earlier comments") { run { try await load(before: last.id) } }.disabled(busy)
            }
        }.task(id: "\(story.canonical)-\(store.me.id)-\(store.online==true)-\(scene)") {
            if store.online == true && scene == .active { run { try await load() } }
        }.onChange(of: store.discussionVersion) {
            if let id = store.changedStoryID, id != story.canonical && id != story.id { return }
            refreshSilently()
        }.onDisappear {
            action?.cancel()
            liveUpdate?.cancel()
            pendingUpdate = false
            voice.reset()
        }
        .onChange(of: scene) { if scene == .background { voice.reset() } }
        .confirmationDialog(
            "Delete your comment?",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing
        ) { comment in
            Button("Delete comment", role: .destructive) { run { try await change(comment, remove: true) } }
        }
    }
    @ViewBuilder private var recording: some View {
        switch voice.mode {
        case .idle: EmptyView()
        case .recording:
            Button {
                voice.stop()
            } label: {
                Label("Stop · \(voice.seconds)s / 30s", systemImage: "stop.circle.fill")
            }.buttonStyle(.bordered)
        case .requesting, .transcribing:
            HStack {
                ProgressView().controlSize(.small)
                Text(voice.mode == .requesting ? "Starting microphone…" : "Transcribing on device…")
                Spacer()
                Button("Cancel") { voice.reset() }
            }.font(.footnote)
        case .ready:
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Button {
                        if let data = voice.audio { voice.play(data, id: "draft") }
                    } label: {
                        Label(voice.playing == "draft" ? "Stop" : "Listen", systemImage: "waveform")
                    }
                    Spacer()
                    Button("Discard", role: .destructive) { voice.reset() }
                }.disabled(busy)
                Text(voice.transcript)
                Text(
                    "Posting shares the audio and this automatic transcript. Discard and record again if it’s inaccurate."
                ).font(.footnote).foregroundStyle(.secondary)
            }
        }
    }
    private func row(_ comment: Comment) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Portrait(path: comment.author.avatarURL, side: 30)
                VStack(alignment: .leading, spacing: 2) {
                    Text(comment.author.name).font(.subheadline.bold())
                    Text(NewsDate.stamp(comment.createdAt)).font(.caption2).foregroundStyle(Color.mutedInk)
                }
                Spacer()
                Menu {
                    if comment.author.id == store.me.id {
                        Button("Delete", role: .destructive) { removing = comment }
                    } else {
                        Button("Report and hide", role: .destructive) {
                            run { try await change(comment, remove: false) }
                        }
                        Button("Block reader", role: .destructive) {
                            run {
                                try await store.moderate(path: "users/\(comment.author.id)/block", method: "POST")
                                try await load()
                            }
                        }
                    }
                } label: {
                    Image(systemName: "ellipsis").frame(width: 44, height: 42)
                }
                .disabled(busy).accessibilityIdentifier("comment.menu." + comment.id)
            }
            if let transcript = comment.transcript {
                if voiceEnabled {
                    Button {
                        listen(comment)
                    } label: {
                        Label(
                            voice.playing == comment.id ? "Stop" : "Play · \(Int(ceil(comment.seconds ?? 0)))s",
                            systemImage: "waveform")
                    }.buttonStyle(.bordered).disabled(busy || voice.mode != .idle)
                }
                Text("Auto-transcript").font(.caption.bold()).foregroundStyle(Color.mutedInk)
                Text(transcript).textSelection(.enabled)
            }
            if !comment.text.isEmpty { Text(comment.text).textSelection(.enabled) }
        }
    }
    private func listen(_ comment: Comment) {
        if voice.playing == comment.id {
            voice.stopPlaying()
            return
        }
        run {
            let clip: Clip = try await store.api.call(path + "/" + comment.id + "/voice")
            if !Task.isCancelled { voice.play(clip.voice, id: comment.id) }
        }
    }
    private func run(_ work: @escaping () async throws -> Void) {
        guard !busy else { return }
        liveUpdate?.cancel()
        busy = true
        message = ""
        action = Task { @MainActor in
            defer {
                busy = false
                if pendingUpdate && !Task.isCancelled { refreshSilently() }
            }
            do { try await work() } catch { if !Task.isCancelled { message = error.localizedDescription } }
        }
    }
    private func refreshSilently() {
        guard scene == .active, store.online == true, !store.readOnly else { return }
        guard !busy else { pendingUpdate = true; return }
        pendingUpdate = false
        liveUpdate?.cancel()
        liveUpdate = Task {
            do {
                try await Task.sleep(for: .milliseconds(80))
                try await load()
            } catch {
                if !Task.isCancelled { message = "Couldn’t update comments. Refresh to retry." }
            }
        }
    }
    private func update(_ page: CommentPage, append: Bool = false) {
        if append { comments += page.comments } else { comments = page.comments }
        more = page.more
        total = page.total
    }
    private func load(before: String? = nil) async throws {
        let client = store.api
        let page: CommentPage = try await client.call(path + (before.map { "/older/" + $0 } ?? ""))
        guard !Task.isCancelled, client === store.api else { return }
        message = ""
        update(page, append: before != nil)
    }
    private func post() async throws {
        var body: [String: Any] = ["text": text]
        if let audio = voice.audio {
            body["voice"] = audio.base64EncodedString()
            body["transcript"] = voice.transcript
        }
        let page: CommentPage = try await store.api.call(path, "POST", body)
        update(page)
        text = ""
        voice.reset()
    }
    private func change(_ comment: Comment, remove: Bool) async throws {
        let page: CommentPage = try await store.api.call(
            path + "/" + comment.id + (remove ? "" : "/report"), remove ? "DELETE" : "POST", [:])
        if voice.playing == comment.id { voice.stopPlaying() }
        update(page)
    }
}
