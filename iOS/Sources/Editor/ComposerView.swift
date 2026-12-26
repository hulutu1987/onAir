import SwiftUI

struct ComposerView: View {
    let canPublish: Bool
    let draftOnly: Bool
    let storage: DraftStorage
    let onRequestVerification: () -> Void
    let onPublish: (String, String, String, NewsFormat, [DraftPicture], String, DraftVideo?) async throws -> Void

    init(
        canPublish: Bool = true, draftOnly: Bool = false, storage: DraftStorage = .local,
        onRequestVerification: @escaping () -> Void = {},
        onPublish: @escaping (String, String, String, NewsFormat, [DraftPicture], String, DraftVideo?) async throws -> Void
    ) {
        self.canPublish = canPublish
        self.draftOnly = draftOnly
        self.storage = storage
        self.onRequestVerification = onRequestVerification
        self.onPublish = onPublish
    }

    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(NewsStore.self) private var store
    @State private var draftBase = 0
    @State private var observedChange = 0
    @State private var showHistory = false
    @State private var editingPhoto = false
    @State private var importingVideo = false
    @State private var draft = ComposerDraft()
    @State private var lastSaved: ComposerDraft? = ComposerDraft()
    @State private var saveNumber = 0
    @State private var history: [(before: Manuscript, after: Manuscript)] = []
    @State private var loaded = false
    @State private var finishing = false
    @State private var preview = false
    @State private var confirmClear = false
    @State private var errorMessage: String?
    @State private var saveFailed = false
    @State private var tool: WritingSheet?
    @State private var notice: String?
    @FocusState private var focus: Field?

    private enum Field { case title, story }
    private enum WritingSheet: String, Identifiable {
        case proofread, translate, replace, format, gemma
        var id: String { rawValue }
    }
    private let accent = Color(red: 219 / 255, green: 55 / 255, blue: 45 / 255)
    private var editorBusy: Bool {
        focus != nil || preview || finishing || tool != nil || showHistory || editingPhoto || importingVideo || confirmClear || draft != lastSaved
    }
    private var containsText: Bool { !draft.text.isEmpty }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    templates
                    Divider()
                    writingFields
                    Divider()
                    StoryCountryPicker(country: $draft.country, label: "Story location", unset: "Global or unknown")
                    DraftPhotos(pictures: $draft.pictures, editing: $editingPhoto)
                    PublicationAccess()
                    DraftVideoPicker(video: $draft.video, importing: $importingVideo, canPublish: canPublish && store.api.consent.granted)
                    if canPublish && !store.api.consent.granted && draft.video != nil {
                        Label("This video stays on your phone until you agree to the publishing terms.", systemImage: "lock")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    if draft.video != nil && !canPublish {
                        Label(draftOnly ? "Video saved on this device. Reconnect to sync it."
                              : "This draft stays on your device until your creator profile is verified.",
                              systemImage: "lock.fill").font(.footnote).foregroundStyle(.secondary)
                    }
                    Label("Text and photos must pass a safety check before publication.",systemImage:"shield")
                        .font(.footnote).foregroundStyle(.secondary)
                    if store.library?.draftTooLarge == true {
                        Label("This draft is saved on this phone. Shorten the text or photo captions to sync it.", systemImage: "icloud.slash")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    if draftOnly {
                        Label("Reconnect to sync and publish. You can still save drafts on this device.", systemImage: "lock")
                            .font(.footnote).foregroundStyle(.secondary)
                    } else if !canPublish {
                        verification
                    }
                }
                .frame(maxWidth: 720)
                .padding(.horizontal, 20).padding(.vertical, 16)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom, spacing: 0) { tools }
            .navigationTitle("Write a story")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { navigation }
            .disabled(!loaded || finishing)
            .navigationDestination(isPresented: $preview) {
                ComposerPreview(draft: draft, canPublish: canPublish, draftOnly: draftOnly, busy: finishing) {
                    Task {
                        if canPublish { await publish() } else { await finish(verify: !draftOnly) }
                    }
                }
            }
        }
        .tint(accent)
        .interactiveDismissDisabled()
        .sheet(item: $tool) { action in
            Group {
                switch action {
                case .proofread: ProofreadSheet(text: draft.text, apply: updateText)
                case .translate: TranslationSheet(text: draft.text.trimmed, apply: updateText)
                case .replace: ReplaceWordsSheet(text: draft.text, apply: updateText)
                case .format: ParagraphSheet(text: draft.text, format: draft.format, apply: updateText)
                case .gemma:
                    GemmaSheet(text: draft.text.trimmed, format: draft.format, apply: updateText)
                }
            }.tint(accent)
        }
        .sheet(isPresented: $showHistory) {
            if let library = store.library {
                DraftHistory(library: library) { recovered in
                    draft = recovered
                    draftBase = library.draftVersion
                    observedChange = library.remoteChange
                    history = []
                    Task { await persist(force: true) }
                }
            }
        }
        .confirmationDialog(
            store.library == nil ? "Delete this draft and its attachments?" : "Clear this draft and its attachments across your devices?", isPresented: $confirmClear,
            titleVisibility: .visible
        ) {
            Button("Delete draft", role: .destructive) {
                draft = ComposerDraft()
                history = []
                Task { await persist() }
            }
            Button("Cancel", role: .cancel) {}
        }
        .alert(
            "Write a story",
            isPresented: Binding(get: { errorMessage != nil }, set: { if !$0 { errorMessage = nil } })
        ) {
            Button("OK") {}
        } message: {
            Text(errorMessage ?? "")
        }
        .alert("Couldn’t save draft", isPresented: $saveFailed) {
            Button("Try again") { Task { await persist() } }
            Button("Keep editing", role: .cancel) {}
            Button("Discard changes and close", role: .destructive) { dismiss() }
        } message: {
            Text("Check your device storage and try again.")
        }
        .task {
            guard !loaded else { return }
            defer {
                loaded = true
                refreshFromCloud()
            }
            observedChange = store.library?.remoteChange ?? 0
            draftBase = store.library?.draftVersion ?? 0
            do {
                if let previous = try await storage.load() {
                    lastSaved = previous
                    draft = previous
                    notice = "Draft restored"
                }
            } catch { errorMessage = "Couldn’t open your previous draft. Saving a new draft will replace it." }
        }
        .task(id: draft) {
            guard loaded, !finishing, draft != lastSaved else { return }
            do { try await Task.sleep(for: .milliseconds(650)) } catch { return }
            guard !Task.isCancelled, !finishing else { return }
            await persist()
        }
        .task(id: notice) {
            guard notice != nil else { return }
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
            notice = nil
        }
        .onChange(of: store.library?.remoteChange) { refreshFromCloud() }
        .onChange(of: draft.video?.id) {
            if loaded, !finishing { Task { await persist() } }
        }
        .onChange(of: store.library?.draftVersion) {
            if let library = store.library, observedChange == library.remoteChange, !library.hasPendingDraft {
                draftBase = library.draftVersion
            }
        }
        .onChange(of: editorBusy) { if !editorBusy { refreshFromCloud() } }
        .onChange(of: scenePhase) {
            if scenePhase != .active && loaded && !finishing { Task { await persist() } }
        }
    }

    @ToolbarContentBuilder private var navigation: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button {
                Task { await finish() }
            } label: {
                Image(systemName: "xmark")
            }
            .disabled(!loaded || finishing || importingVideo)
            .accessibilityLabel("Save draft and close")
        }
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                Button(action: undoToolEdit) {
                    Label("Undo last tool edit", systemImage: "arrow.uturn.backward")
                }.disabled(history.last?.after != draft.text)
                Button {
                    showTool(.replace)
                } label: {
                    Label("Find and replace", systemImage: "text.magnifyingglass")
                }.disabled(!containsText)
                Toggle("Autoformat on preview and publish", isOn: $draft.autoFormat)
                if store.library != nil {
                    Button {
                        focus = nil
                        showHistory = true
                    } label: {
                        Label("Draft history", systemImage: "clock.arrow.circlepath")
                    }.accessibilityIdentifier("composer.history")
                }
                Divider()
                Button(role: .destructive) {
                    confirmClear = true
                } label: {
                    Label("Delete draft", systemImage: "trash")
                }.disabled(draft.isEmpty)
            } label: {
                Image(systemName: "ellipsis")
            }.accessibilityLabel("More editing options").disabled(importingVideo)
        }
        ToolbarItem(placement: .confirmationAction) {
            Button("Preview") {
                focus = nil
                preview = true
            }.fontWeight(.semibold).disabled(!loaded || finishing || importingVideo)
        }
    }

    private var templates: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Story format").font(.headline)
                Spacer()
                Menu {
                    Picker("Story topic", selection: $draft.topic) {
                        ForEach(newsTopics, id: \.self) { topic in Text(topicName(topic)).tag(topic) }
                    }
                } label: {
                    HStack(spacing: 5) {
                        Text("Topic").foregroundStyle(.secondary)
                        Text(topicName(draft.topic)).fontWeight(.semibold)
                        Image(systemName: "chevron.down").font(.caption2.bold())
                    }
                }.font(.subheadline)
            }
            HStack(spacing: 10) {
                ForEach(NewsFormat.allCases) { format in
                    let selected = draft.format == format
                    Button {
                        draft.format = format
                    } label: {
                        VStack(alignment: .leading, spacing: 10) {
                            HStack {
                                LayoutGlyph(format: format)
                                Spacer()
                                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                                    .font(.subheadline)
                                    .foregroundStyle(selected ? accent : Color(uiColor: .tertiaryLabel))
                            }
                            VStack(alignment: .leading, spacing: 2) {
                                Text(format.label).font(.subheadline.weight(.semibold)).lineLimit(1)
                                    .minimumScaleFactor(0.8)
                                Text("\(format.limit) chars").font(.caption.monospacedDigit()).lineLimit(1)
                                    .minimumScaleFactor(0.8)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            selected ? accent.opacity(0.045) : Color(uiColor: .secondarySystemBackground),
                            in: RoundedRectangle(cornerRadius: 10)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 10).stroke(selected ? accent : .clear, lineWidth: 1.4))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(format.label), up to \(format.limit) characters")
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier("composer.format.\(format.id)")
                }
            }
        }
    }

    private var writingFields: some View {
        let final = draft.finalText
        return VStack(alignment: .leading, spacing: 12) {
            if history.last?.after == draft.text {
                Button("Undo last tool edit", systemImage: "arrow.uturn.backward", action: undoToolEdit)
                    .font(.subheadline).accessibilityIdentifier("composer.undo")
            }
            wordCounter("Headline", count: final.title.count, limit: ComposerDraft.maximumTitle)
            TextField("Write a headline", text: $draft.text.title, axis: .vertical)
                .font(.system(.title2, design: draft.format == .long ? .serif : .default, weight: .bold))
                .lineLimit(1...4)
                .focused($focus, equals: .title)
                .accessibilityIdentifier("composer.title")
                .onChange(of: draft.text.title) {
                    if draft.text.title.contains(where: \.isNewline) {
                        draft.text.title = draft.text.title.split(whereSeparator: \.isNewline).joined(separator: " ")
                        focus = .story
                    }
                }
            Divider().padding(.vertical, 4)
            wordCounter("Story", count: final.body.count, limit: draft.format.limit)
            TextField(bodyHint, text: $draft.text.body, axis: .vertical)
                .font(.system(.body, design: draft.format == .long ? .serif : .default))
                .lineLimit(6...36)
                .lineSpacing(6)
                .focused($focus, equals: .story)
                .accessibilityIdentifier("composer.body")
            if final.body.count > draft.format.limit || final.title.count > ComposerDraft.maximumTitle {
                Text("Your full draft is here. Shorten it or choose a longer format to publish.")
                    .font(.footnote).foregroundStyle(accent)
            }
        }
    }

    private var bodyHint: String {
        switch draft.format {
        case .short: "What happened, where and when?"
        case .medium: "Describe the scene, explain what happened and cite your sources."
        case .long: "Lead with the news. Add context, responses and the impact on the people involved."
        }
    }

    private func wordCounter(_ title: String, count: Int, limit: Int) -> some View {
        HStack {
            Text(title).font(.subheadline.weight(.medium))
            Spacer()
            Text("\(String(count)) / \(String(limit))")
                .font(.caption.monospacedDigit())
                .foregroundStyle(count > limit ? accent : Color.secondary)
        }.foregroundStyle(.secondary)
    }

    private var verification: some View {
        Button {
            Task { await finish(verify: true) }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: "person.crop.circle.badge.checkmark")
                Text("You can save a draft while you wait for verification.")
                    .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.leading)
                Spacer()
                Text("Verify").font(.footnote.weight(.semibold))
                Image(systemName: "chevron.right").font(.caption.bold())
            }.padding(.vertical, 8)
        }
    }

    private var tools: some View {
        VStack(spacing: 0) {
            Divider()
            HStack(spacing: 12) {
                toolButton("Format", icon: "text.alignleft") { showTool(.format) }
                if !draftOnly, store.library?.gemmaEditorEnabled == true, store.syncKey != nil, store.online == true {
                    toolButton("Gemma", icon: "wand.and.stars") { showTool(.gemma) }
                        .accessibilityLabel("Edit with Gemma")
                        .accessibilityIdentifier("composer.gemma")
                }
                toolButton("AI proofread", icon: "sparkles") { showTool(.proofread) }
                toolButton("Translate", icon: "translate") { showTool(.translate) }
                Spacer(minLength: 0)
                if focus != nil {
                    Button {
                        focus = nil
                    } label: {
                        Image(systemName: "keyboard.chevron.compact.down").frame(width: 40, height: 42)
                    }.accessibilityLabel("Hide keyboard")
                } else {
                    Text(notice ?? saveStatus)
                        .font(.caption2).foregroundStyle(.secondary)
                        .multilineTextAlignment(.trailing).lineLimit(2).minimumScaleFactor(0.8)
                }
            }
            .padding(.horizontal, 16).frame(minHeight: 62)
        }
        .background(.regularMaterial)
    }

    private func toolButton(_ label: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 4) {
                Image(systemName: icon).font(.body.weight(.medium))
                Text(label).font(.caption2.weight(.medium)).lineLimit(1).minimumScaleFactor(0.85)
            }.frame(minWidth: 48, minHeight: 48)
        }
        .buttonStyle(.plain)
        .disabled(!containsText)
    }

    private func showTool(_ sheet: WritingSheet) {
        focus = nil
        tool = sheet
    }

    private func undoToolEdit() {
        guard history.last?.after == draft.text, let previous = history.popLast() else { return }
        draft.text = previous.before
    }

    private func updateText(_ value: Manuscript) {
        guard value != draft.text else { return }
        history.append((before: draft.text, after: value))
        if history.count > 20 { history.removeFirst() }
        draft.text = value
    }

    private var saveStatus: String {
        if draft != lastSaved { return "Saving…" }
        if draft.isEmpty { return "Autosave on" }
        guard let library = store.library else { return "Draft saved" }
        return draftOnly || library.status == .failed ? "Saved on device" : library.status.rawValue
    }

    private func refreshFromCloud() {
        guard loaded, !editorBusy, let library = store.library, library.remoteChange != observedChange else { return }
        let incoming = library.remoteChange
        Task {
            do {
                let value = try await storage.load() ?? ComposerDraft()
                guard !editorBusy, incoming == library.remoteChange, incoming != observedChange else { return }
                observedChange = incoming
                draftBase = library.draftVersion
                history = []
                lastSaved = value
                draft = value
                notice = "Updated from cloud"
            } catch { errorMessage = "Couldn’t load the latest draft." }
        }
    }

    private func persist(force: Bool = false) async {
        let value = draft
        guard force || value != lastSaved, storage === store.draftStorage else { return }
        // A quick undo during an in-flight write must itself be autosaved.
        saveNumber += 1
        let number = saveNumber
        lastSaved = nil
        do {
            if let library = store.library {
                try await library.save(value, base: draftBase)
                observedChange = library.remoteChange
            } else { try await storage.save(value) }
            if number == saveNumber { lastSaved = value }
        } catch { if number == saveNumber { saveFailed = true } }
    }

    private func finish(verify: Bool = false) async {
        guard !finishing else { return }
        finishing = true
        focus = nil
        await persist()
        guard draft == lastSaved else {
            finishing = false
            return
        }
        if verify { onRequestVerification() }
        dismiss()
    }

    private func publish() async {
        guard !finishing, canPublish, draft.validationMessage == nil else { return }
        finishing = true
        let final = draft.finalText
        do {
            await persist()
            guard draft == lastSaved else { finishing = false; return }
            try await onPublish(final.title, final.body, draft.topic, draft.format, draft.pictures, draft.country, draft.video)
            do {
                if let library = store.library {
                    try await library.save(ComposerDraft(), base: draftBase)
                } else { try await storage.save(ComposerDraft()) }
            } catch {
                store.notice = Notice("Your story was submitted. Couldn’t clear the saved draft on this phone.")
            }
            dismiss()
        } catch {
            finishing = false
            errorMessage = error.localizedDescription
        }
    }
}

private struct LayoutGlyph: View {
    let format: NewsFormat

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            switch format {
            case .short:
                Rectangle().frame(width: 27, height: 4)
                line(31)
                line(24)
                line(18)
            case .medium:
                HStack(spacing: 3) {
                    Rectangle().frame(width: 13, height: 11).opacity(0.6)
                    VStack(alignment: .leading, spacing: 3) {
                        line(14)
                        line(11)
                    }
                }
                line(30)
                line(24)
            case .long:
                Rectangle().frame(width: 30, height: 11).opacity(0.65)
                HStack(spacing: 3) {
                    VStack(spacing: 2) {
                        line(13)
                        line(13)
                    }
                    VStack(spacing: 2) {
                        line(13)
                        line(13)
                    }
                }
            }
        }.frame(height: 23).accessibilityHidden(true)
    }

    private func line(_ width: CGFloat) -> some View {
        Rectangle().frame(width: width, height: 2).opacity(0.45)
    }
}

private struct ReplaceWordsSheet: View {
    let text: Manuscript
    let apply: (Manuscript) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var find = ""
    @State private var replace = ""

    var body: some View {
        let count =
            find.isEmpty ? 0 : [text.title, text.body].reduce(0) { $0 + $1.components(separatedBy: find).count - 1 }
        let tooLong = count * max(0, replace.count - find.count) > 8_000
        NavigationStack {
            Form {
                Section {
                    TextField("Find", text: $find)
                    TextField("Replace with", text: $replace)
                } footer: {
                    if tooLong {
                        Text("Choose a shorter replacement.").foregroundStyle(.red)
                    } else {
                        Text(
                            count == 1
                                ? "One match. Leave the replacement blank to delete it."
                                : "\(count) matches. Leave the replacement blank to delete them.")
                    }
                }
            }
            .navigationTitle("Find and replace")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Replace all") {
                        apply(
                            .init(
                                title: text.title.replacingOccurrences(of: find, with: replace),
                                body: text.body.replacingOccurrences(of: find, with: replace)))
                        dismiss()
                    }.disabled(count == 0 || find == replace || tooLong)
                }
            }
        }.presentationDetents([.medium, .large])
    }
}

private struct DraftHistory: View {
    let library: LibrarySync
    let restore: (ComposerDraft) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var selected: DraftBackup?
    @State private var loading = false
    @State private var failed = false

    var body: some View {
        NavigationStack {
            List {
                if library.history.isEmpty {
                    ContentUnavailableView("No earlier drafts", systemImage: "clock.arrow.circlepath",
                        description: Text("When edits from two devices overlap, earlier versions appear here."))
                        .listRowBackground(Color.clear)
                } else {
                    ForEach(library.history) { backup in
                        Button { selected = backup } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                Text(backup.draft.title.isEmpty ? "Untitled" : backup.draft.title)
                                    .font(.headline).lineLimit(2)
                                Text(backup.draft.body).font(.subheadline).lineLimit(3)
                                HStack {
                                    if let date = NewsDate.date(backup.updatedAt) {
                                        Text(date.formatted(date: .abbreviated, time: .shortened))
                                    }
                                    if !backup.draft.pictures.isEmpty {
                                        Label(String(backup.draft.pictures.count), systemImage: "photo")
                                    }
                                    if backup.draft.videoID != nil { Image(systemName: "video.fill").accessibilityLabel("Video") }
                                }.font(.caption).foregroundStyle(.secondary)
                            }.foregroundStyle(.primary)
                        }.accessibilityIdentifier("draft.restore")
                    }
                }
            }
            .overlay { if loading { ProgressView() } }
            .disabled(loading)
            .navigationTitle("Draft history")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() }.disabled(loading) }
            .confirmationDialog("Replace the current draft on your devices?",
                isPresented: Binding(get: { selected != nil }, set: { if !$0 { selected = nil } }),
                titleVisibility: .visible, presenting: selected
            ) { backup in
                Button("Restore draft") {
                    loading = true
                    Task {
                        defer { loading = false }
                        do {
                            restore(try await library.recover(backup))
                            dismiss()
                        } catch { failed = true }
                    }
                }
            }
            .alert("Couldn’t restore this draft. Reconnect and try again.", isPresented: $failed) { Button("OK") {} }
        }.interactiveDismissDisabled(loading)
    }
}
