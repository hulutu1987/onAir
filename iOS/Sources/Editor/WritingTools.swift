import NaturalLanguage
import SwiftUI
import Translation

private struct ManuscriptPreview: View {
    let text: Manuscript
    let format: NewsFormat

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !text.title.isEmpty { Text(verbatim: text.title).font(.headline) }
            if !text.body.isEmpty { Text(verbatim: text.body).lineSpacing(4) }
            Text("Headline \(text.title.count)/\(ComposerDraft.maximumTitle) · \(format.label) \(text.body.count)/\(format.limit)")
                .font(.caption.monospacedDigit())
                .foregroundStyle(text.withinLimits(format) ? Color.secondary : .red)
        }
        .textSelection(.enabled)
    }
}

struct ParagraphSheet: View {
    let text: Manuscript
    let format: NewsFormat
    let apply: (Manuscript) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var action = ParagraphTool.clean

    var body: some View {
        let output = action.apply(text)
        let fits = output.withinLimits(format)
        NavigationStack {
            Form {
                Section {
                    Picker("Style", selection: $action) {
                        ForEach(ParagraphTool.allCases) { tool in
                            Label(tool.rawValue, systemImage: tool.symbol).tag(tool)
                        }
                    }.pickerStyle(.inline).labelsHidden()
                } footer: {
                    Text("Applies to the whole draft. Each nonempty line becomes one list item or quote.")
                }
                Section("Preview") {
                    ManuscriptPreview(text: output, format: format)
                    if !fits {
                        Text("Shorten the draft or choose a longer format. Your text hasn’t changed.")
                            .foregroundStyle(.red)
                    } else if output == text {
                        Text("No changes for this style.").foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle("Format")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Apply") { apply(output); dismiss() }
                        .disabled(!fits || output == text)
                        .accessibilityIdentifier("composer.format.apply")
                }
            }
        }
    }
}

struct GemmaSheet: View {
    let text: Manuscript
    let format: NewsFormat
    let apply: (Manuscript) -> Void
    @Environment(NewsStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var request: Task<Void, Never>?
    @State private var suggestion: Manuscript?
    @State private var failure: String?

    private var available: Bool {
        store.syncKey != nil && store.online == true && store.library?.gemmaEditorEnabled == true
    }

    var body: some View {
        NavigationStack {
            Form {
                if let suggestion {
                    Section {
                        Label("Check names, quotes, numbers and facts before applying AI edits.", systemImage: "exclamationmark.circle")
                            .font(.subheadline)
                        ManuscriptPreview(text: suggestion, format: format)
                    } header: {
                        Text("Suggested edit")
                    }
                    Section("Original") { ManuscriptPreview(text: text, format: format) }
                } else {
                    Section {
                        Text("Cloudflare runs Google Gemma 4 for onAir. Tap Send to Gemma to share the headline, story and template below for editing. This request excludes photos, video and profile details.")
                        Text("Remove private information first. You can review the suggestion before changing your draft.")
                            .font(.subheadline).foregroundStyle(.secondary)
                    }
                    Section("To be shared") {
                        ManuscriptPreview(text: text, format: format)
                        if !text.validForGemma(format) {
                            Text("Check your headline and story. Gemma needs both fields within the template limits and a combined size of 9,600 bytes or less.")
                                .foregroundStyle(.red)
                        } else if !available {
                            Text("Editing is unavailable. Reconnect and try again.").foregroundStyle(.secondary)
                        } else if request != nil {
                            ProgressView("Editing…")
                        } else {
                            if let failure { Text(failure).foregroundStyle(.red) }
                            Button("Send to Gemma") { send() }
                                .accessibilityIdentifier("composer.gemma.send")
                        }
                    }
                }
            }
            .navigationTitle(suggestion == nil ? "Edit with Gemma" : "Review changes")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(suggestion == nil ? "Cancel" : "Discard") { request?.cancel(); dismiss() }
                }
                if let suggestion {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Apply changes") { apply(suggestion); dismiss() }
                            .disabled(!available)
                            .accessibilityIdentifier("composer.gemma.apply")
                    }
                }
            }
        }
        .onDisappear { request?.cancel() }
        .onChange(of: store.syncKey) { request?.cancel(); dismiss() }
        .onChange(of: ObjectIdentifier(store.api)) { request?.cancel(); dismiss() }
    }

    private func send() {
        guard available, request == nil, let account = store.syncKey,
              let payload = text.gemmaPayload(format: format, consent: true) else { return }
        failure = nil
        let client = store.api
        request = Task { @MainActor in
            defer { request = nil }
            do {
                try Task.checkCancellation()
                let response: Manuscript = try await client.call("editor/gemma", "POST", payload)
                try Task.checkCancellation()
                guard available, account == store.syncKey, client === store.api else { return }
                let result = response.trimmed
                guard result.validForGemma(format) else {
                    failure = "The suggestion didn’t meet the template requirements. Your draft is unchanged."
                    return
                }
                if result == text { failure = "No changes suggested." }
                else { suggestion = result }
            } catch NewsAPI.APIError.editorLimit {
                failure = NewsAPI.APIError.editorLimit.localizedDescription
            } catch {
                if !Task.isCancelled { failure = "Gemma couldn’t edit this draft. Your text is unchanged." }
            }
        }
    }
}

struct ProofreadSheet: View {
    let text: Manuscript
    let apply: (Manuscript) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var result: EditorialCheck?
    @State private var selected: Set<UUID> = []

    var body: some View {
        NavigationStack {
            Group {
                if let result {
                    List {
                        Section {
                            if result.changes.isEmpty {
                                Label("No obvious typos found", systemImage: "checkmark.circle")
                            }
                            ForEach(result.changes) { change in
                                Button {
                                    if !selected.insert(change.id).inserted { selected.remove(change.id) }
                                } label: {
                                    HStack(alignment: .top, spacing: 12) {
                                        Image(
                                            systemName: selected.contains(change.id)
                                                ? "checkmark.circle.fill" : "circle"
                                        )
                                        .font(.title3).foregroundStyle(.tint)
                                        VStack(alignment: .leading, spacing: 6) {
                                            HStack {
                                                Text(change.old).strikethrough().foregroundStyle(.secondary)
                                                Image(systemName: "arrow.right").font(.caption)
                                                Text(change.new).bold()
                                            }
                                            Text("\(change.headline ? "Headline" : "Story") · \(change.context)")
                                                .font(.subheadline).foregroundStyle(.secondary)
                                        }
                                    }
                                }.buttonStyle(.plain)
                            }
                        } footer: {
                            Text(result.note)
                        }
                    }
                } else {
                    ProgressView("Checking your headline and story…")
                }
            }
            .navigationTitle("Spelling")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Apply (\(selected.count))") {
                        let choices = result?.changes.filter { selected.contains($0.id) } ?? []
                        apply(ProofEdit.applying(choices, to: text))
                        dismiss()
                    }.disabled(selected.isEmpty)
                }
            }
            .task { result = await EditorialCheck.review(text) }
        }
    }
}

struct TranslationSheet: View {
    let text: Manuscript
    let apply: ((Manuscript) -> Void)?
    @Environment(\.dismiss) private var dismiss
    @State private var configuration: TranslationSession.Configuration?
    @State private var target = "en"
    @State private var output: Manuscript?
    @State private var failure: String?
    @State private var running = false
    private let choices = [
        ("en", "English"), ("zh-Hans", "Simplified Chinese"), ("ja", "Japanese"), ("ko", "Korean"),
        ("es", "Spanish"), ("fr", "French"), ("de", "German"), ("ar", "Arabic"),
        ("ru", "Russian"), ("it", "Italian"), ("pt", "Portuguese"),
    ]

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Translate to", selection: $target) {
                        ForEach(choices, id: \.0) { id, title in Text(title).tag(id) }
                    }
                    .disabled(running)
                    .onChange(of: target) {
                        output = nil
                        failure = nil
                    }
                    Button {
                        failure = nil
                        output = nil
                        running = true
                        configuration = .init(target: Locale.Language(identifier: target))
                    } label: {
                        if running {
                            HStack {
                                ProgressView()
                                Text("Translating…")
                            }
                        } else {
                            Label("Translate headline and story", systemImage: "translate")
                        }
                    }.disabled(running)
                } footer: {
                    Text(
                        "Your device detects the source language and may need to download a language pack. Check names, places and numbers before using the translation."
                    )
                }

                if let failure { Text(failure).foregroundStyle(.red) }
                if let output {
                    Section("Translation") {
                        translatedText(output)
                        Button("Copy translation") {
                            UIPasteboard.general.string = [output.title, output.body].filter { !$0.isEmpty }.joined(
                                separator: "\n")
                        }
                    }
                }
                Section("Original") { translatedText(text) }
            }
            .onAppear {
                let source = NLLanguageRecognizer.dominantLanguage(for: text.title + "\n" + text.body)
                if source == .english && target == "en" {
                    let preferred = Locale.preferredLanguages.compactMap { code in
                        choices.first { $0.0 != "en" && code.hasPrefix($0.0.prefix(2)) }?.0
                    }.first
                    target = preferred ?? "zh-Hans"
                }
            }
            .navigationTitle("Translate")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                if let apply {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Use translation") {
                            if let output {
                                apply(output)
                                dismiss()
                            }
                        }.disabled(output == nil)
                    }
                }
            }
            .translationTask(configuration) { session in
                defer {
                    running = false
                    configuration = nil
                }
                do {
                    var result = Manuscript()
                    if !text.body.isEmpty { result.body = try await session.translate(text.body).targetText }
                    if !text.title.isEmpty { result.title = try await session.translate(text.title).targetText }
                    output = result
                } catch {
                    failure =
                        "Translation failed. Choose another language or check the language packs on your device."
                }
            }
        }
    }

    @ViewBuilder private func translatedText(_ value: Manuscript) -> some View {
        if !value.title.isEmpty { Text(value.title).font(.headline).textSelection(.enabled) }
        if !value.body.isEmpty { Text(value.body).lineSpacing(5).textSelection(.enabled) }
    }
}
