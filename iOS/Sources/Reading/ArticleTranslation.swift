import NaturalLanguage
import SwiftUI
import Translation

struct ArticleLanguage<Content: View>: View {
    let original: ReadingText
    let automatic: Bool
    let otherLanguage: () -> Void
    @ViewBuilder let content: ([String: String], String) -> Content

    // The app UI has an explicit English locale. Read the device preference
    // directly instead of inheriting that locale from the view tree.
    @Environment(\.scenePhase) private var scene
    @State private var preferred = Locale.preferredLanguages.first ?? Locale.current.identifier
    private var target: Locale.Language { ReadingLanguage.target(preferred) }
    private var language: String {
        Locale(identifier: "en").localizedString(forIdentifier: preferred)
            ?? target.languageCode?.identifier.uppercased() ?? "device language"
    }

    private struct Batch: Identifiable {
        let id = UUID()
        let source: Locale.Language
        let installed: Bool
        var words: [String]
    }
    private enum Phase: String { case original, ready, translating, needsPack, done, unavailable, failed }
    private struct Attempt: Equatable {
        var generation = 0
        var allowDownload = false
        var manual = false
    }
    @State private var attempt = Attempt()
    @State private var phase: Phase = .original
    @State private var translations: [String: String] = [:]
    @State private var showOriginal = false
    @State private var queue: [Batch] = []
    @State private var interactive: Batch?
    @State private var partial = false
    @State private var explainSimulator = false
    #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
        @State private var audit: [String: String] = [:]
        @State private var inspected = false
    #endif

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 8) {
                if phase == .translating {
                    ProgressView().controlSize(.small)
                    Text("Translating to \(language)…")
                    if !translations.isEmpty {
                        Spacer(minLength: 4)
                        Button(actionName) { act() }
                            .fontWeight(.semibold).foregroundStyle(Color.signal)
                            .accessibilityIdentifier("article.language")
                    }
                } else {
                    Label(
                        translations.isEmpty || showOriginal ? "Original" : "AI translation · \(language)",
                        systemImage: "translate")
                    Spacer(minLength: 4)
                    Button(actionName) { act() }
                        .fontWeight(.semibold)
                        .foregroundStyle(Color.signal)
                        .accessibilityIdentifier("article.language")
                }
            }
            .font(.subheadline)
            if let note { Text(note).font(.footnote) }
        }
        .foregroundStyle(Color.mutedInk)
        .onChange(of: automatic) { restart() }
        .onChange(of: original) { before, after in
            // The headline may already be translated or the reader may have
            // selected the original while waiting for the publisher.
            let sameStory = before.id == after.id && before.publisherLanguage == after.publisherLanguage
            restart(manual: sameStory && attempt.manual, allowDownload: sameStory && attempt.allowDownload,
                    preserve: sameStory)
        }
        .onChange(of: scene) {
            guard scene == .active else { return }
            let current = Locale.preferredLanguages.first ?? Locale.current.identifier
            if current != preferred || phase == .needsPack || phase == .failed {
                preferred = current
                restart()
            }
        }
        .task(id: attempt) { await plan(attempt) }
        .task(id: queue.first?.id) {
            if let batch = queue.first {
                if #available(iOS 26, macOS 26, *), batch.installed {
                    let session = TranslationSession(installedSource: batch.source, target: target)
                    await translate(batch, session: session)
                } else {
                    interactive = batch
                }
            }
        }
        .background {
            if let batch = interactive {
                // A new view identity gives retries and consecutive language
                // pairs their own session, even for identical configurations.
                Color.clear.translationTask(.init(source: batch.source, target: target)) { session in
                    await translate(batch, session: session)
                }.id(batch.id)
            }
        }
        #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            .task(id: phase) { await inspectTranslation() }
        #endif
        .alert("Translation on a device", isPresented: $explainSimulator) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("The simulator cannot run Apple’s translation models. On a supported device, download the languages when prompted.")
        }
        content(showOriginal ? [:] : translations, preferred)
    }

    private var actionName: String {
        if !translations.isEmpty { return showOriginal ? "Show translation" : "Show original" }
        switch phase {
        case .ready: return "Translate to \(language)"
        case .needsPack: return "Download & translate"
        case .failed: return "Try again"
        case .unavailable: return "Other languages"
        default: return "Translate…"
        }
    }

    private var note: String? {
        if phase == .needsPack {
            return "Your device needs language files for this translation. Review the download before continuing."
        }
        if phase == .failed { return "Translation could not finish. The original is shown." }
        if phase == .unavailable { return "Automatic translation to \(language) isn’t available for this story." }
        if phase == .done && partial && !showOriginal {
            return "Some sections remain in their original language."
        }
        return nil
    }

    private func act() {
        if !translations.isEmpty { showOriginal.toggle(); return }
        #if targetEnvironment(simulator)
            explainSimulator = true
        #else
            switch phase {
            case .ready, .needsPack, .failed:
                restart(manual: true, allowDownload: phase == .needsPack)
            default: otherLanguage()
            }
        #endif
    }

    private func restart(manual: Bool = false, allowDownload: Bool = false, preserve: Bool = false) {
        queue = []
        interactive = nil
        if preserve {
            let readable = Set(original.sections.joined())
            translations = translations.filter { readable.contains($0.key) }
        } else {
            translations = [:]
            showOriginal = false
        }
        #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            inspected = false
        #endif
        partial = false
        phase = .original
        attempt = Attempt(generation: attempt.generation + 1, allowDownload: allowDownload, manual: manual)
    }

    private func plan(_ request: Attempt) async {
        #if !targetEnvironment(simulator)
            guard phase != .done, queue.isEmpty else { return }
            let availability = LanguageAvailability()
            var batches = [Batch]()
            var planned = Set(translations.keys)
            for (index, group) in original.sections.enumerated() {
                let needed = group.filter { !$0.isEmpty && planned.insert($0).inserted }
                guard !needed.isEmpty else { continue }
                let text = group.joined(separator: "\n")
                let detected = NLLanguageRecognizer.dominantLanguage(for: text)
                let hint = index == 0 ? original.publisherLanguage : nil
                // An alternate report may be in a different language. A
                // missing pack for the original headline must not block it.
                let isReport = index == (original.alternate == nil ? 0 : 1)
                guard let source = ReadingLanguage.source(for: text, hint: hint, detected: detected) else {
                    partial = true
                    continue
                }
                if source.languageCode == target.languageCode && source.script == target.script { continue }
                var status = await availability.status(from: source, to: target)
                // Recheck transient status during rapid navigation. On recent
                // systems a noninteractive session can test readiness directly.
                if status == .supported && !request.allowDownload {
                    try? await Task.sleep(for: .milliseconds(220))
                    guard !Task.isCancelled, request == attempt else { return }
                    status = await availability.status(from: source, to: target)
                    if #available(iOS 26, macOS 26, *), status == .supported,
                       await TranslationSession(installedSource: source, target: target).isReady {
                        status = .installed
                    }
                }
                guard !Task.isCancelled, request == attempt else { return }
                #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                    if isReport {
                        audit = ["hint": hint ?? "-", "detected": detected?.rawValue ?? "-",
                                 "source": source.minimalIdentifier, "target": target.minimalIdentifier,
                                 "status": String(describing: status)]
                    }
                #endif
                if status == .supported && !request.allowDownload {
                    if isReport && batches.isEmpty { phase = .needsPack; return }
                    partial = true
                    continue
                }
                guard status == .installed || status == .supported else {
                    partial = true
                    if isReport && batches.isEmpty { phase = .unavailable; return }
                    continue
                }
                // Deliver long articles progressively and keep a failing later
                // passage from discarding the already translated opening.
                for word in needed {
                    let batch = batches.last
                    let count = batch?.words.reduce(0, { $0 + $1.count }) ?? 0
                    if batch?.source.isEquivalent(to: source) != true || (batch?.words.count ?? 0) >= 6
                        || (count > 0 && count + word.count > 2_800) {
                        batches.append(Batch(source: source, installed: status == .installed, words: []))
                    }
                    batches[batches.count - 1].words.append(word)
                }
            }
            guard !batches.isEmpty else {
                phase = translations.isEmpty ? (partial ? .unavailable : .original) : .done
                return
            }
            guard automatic || request.manual else { phase = .ready; return }
            phase = .translating
            queue = batches
        #endif
    }

    private func translate(_ batch: Batch, session: TranslationSession) async {
        guard queue.first?.id == batch.id else { return }
        do {
            if !batch.installed {
                guard attempt.allowDownload else { return }
                try await session.prepareTranslation()
            }
            let terminology = NewsTerminology(from: batch.source, to: target)
            let inputs = batch.words.map(terminology.input)
            let requests = inputs.enumerated().map {
                TranslationSession.Request(sourceText: $0.element, clientIdentifier: String($0.offset))
            }
            let responses = try await session.translations(from: requests)
            guard !Task.isCancelled, queue.first?.id == batch.id else { return }
            var completed = [String: String]()
            for response in responses {
                guard let raw = response.clientIdentifier, let index = Int(raw),
                    batch.words.indices.contains(index),
                    !response.targetText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                else { throw TranslationError.internalError }
                completed[batch.words[index]] = terminology.output(response.targetText, for: inputs[index])
            }
            guard completed.count == batch.words.count else { throw TranslationError.internalError }
            translations.merge(completed) { _, new in new }
        } catch {
            guard !Task.isCancelled, queue.first?.id == batch.id else { return }
            if translations.isEmpty {
                queue = []
                interactive = nil
                if #available(iOS 26, macOS 26, *), TranslationError.notInstalled ~= error {
                    phase = .needsPack
                } else {
                    phase = batch.installed ? .failed : .needsPack
                }
                return
            }
            // A secondary excerpt must never discard the translated headline.
            partial = true
        }
        interactive = nil
        queue.removeFirst()
        if queue.isEmpty { phase = .done }
    }

    #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
        private func inspectTranslation() async {
            let full = ProcessInfo.processInfo.arguments.contains("-onair-full-audit")
            guard !inspected, [.done, .needsPack, .failed, .unavailable].contains(phase),
                  original.publisherLanguage != nil, original.id.hasPrefix("feed-"),
                  (full && !original.paragraphs.isEmpty) || ProcessInfo.processInfo.arguments.contains("-onair-language-audit")
            else { return }
            inspected = true
            audit["phase"] = phase.rawValue
            audit["automatic"] = String(automatic)
            audit["headlineChanged"] = String(translations[original.headline].map { $0 != original.headline } ?? false)
            audit["leadChanged"] = String(translations[original.lead].map { $0 != original.lead } ?? false)
            audit["verifiedAt"] = NewsDate.full.string(from: Date())
            audit["paragraphs"] = String(original.paragraphs.count)
            audit["translatedParagraphs"] = String(original.paragraphs.filter { translations[$0] != nil }.count)
            audit["changedParagraphs"] = String(original.paragraphs.filter { translations[$0] != nil && translations[$0] != $0 }.count)
            let terms = ["众议院", "燃料储备", "国会", "会议纪要", "加息", "利率", "政策利率", "休市", "股票", "房屋",
                         "出口管制", "燃料股票", "眾議院", "燃料儲備"]
            let title = translations[original.headline] ?? ""
            audit["headlineTerms"] = terms.filter(title.contains).joined(separator: ", ")
            func save() {
                let location = URL.cachesDirectory.appendingPathComponent("onAir-" + original.id + ".json")
                try? JSONEncoder().encode(audit).write(to: location, options: [.atomic, .completeFileProtection])
            }
            save()
            guard phase == .done, !translations.isEmpty else { return }
            do {
                try await Task.sleep(for: .seconds(3))
                act()
                audit["original"] = String(showOriginal && actionName == "Show translation")
                try await Task.sleep(for: .seconds(3))
                act()
                audit["restored"] = String(!showOriginal && actionName == "Show original")
                save()
            } catch {}
        }
    #endif
}
