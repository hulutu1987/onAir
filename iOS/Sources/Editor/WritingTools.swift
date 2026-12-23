import NaturalLanguage
import SwiftUI
import Translation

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
