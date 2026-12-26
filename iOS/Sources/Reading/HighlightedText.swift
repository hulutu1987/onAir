import SwiftUI
import UIKit

private extension EnvironmentValues {
    @Entry var canShareExcerpt = false
}

struct HighlightTools: ViewModifier {
    @Bindable var highlights: StoryHighlights
    let permalink: URL?
    let canShare: Bool

    func body(content: Content) -> some View {
        content
            .environment(highlights)
            .environment(\.canShareExcerpt, canShare)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { highlights.panel = .all } label: {
                        HStack(spacing: 3) {
                            Image(systemName: "highlighter")
                            if !highlights.items.isEmpty {
                                Text("\(highlights.items.count)").font(.caption.weight(.semibold)).monospacedDigit()
                            }
                        }
                    }
                    .accessibilityLabel("Highlights")
                    .accessibilityValue("\(highlights.items.count)")
                    .accessibilityIdentifier("article.highlights")
                }
            }
            .sheet(item: $highlights.panel) { panel in
                switch panel {
                case .share(let mark):
                    if canShare {
                        ExcerptActivity(text: mark.shareText(permalink: permalink))
                            .presentationDetents([.medium, .large])
                    }
                case .all, .editor:
                    NavigationStack {
                        if case .editor(let entry) = panel {
                            HighlightEditor(highlights: highlights, entry: entry, permalink: permalink, canShare: canShare)
                        } else {
                            list
                        }
                    }
                    .presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
                    .alert("Couldn’t save this change", isPresented: $highlights.failure) {
                        Button("OK", role: .cancel) {}
                    }
                }
            }
            .alert("Highlights unavailable", isPresented: Binding(
                get: { highlights.failure && highlights.panel == nil },
                set: { highlights.failure = $0 }
            )) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("Check the available storage on this device, then reopen the story.")
            }
    }

    private var list: some View {
        Group {
            if highlights.items.isEmpty {
                ContentUnavailableView("No highlights yet", systemImage: "highlighter",
                    description: Text("Select text in this story, then tap Highlight or Note. Your highlights stay on this device."))
            } else {
                List {
                    Section {
                        ForEach(highlights.items) { entry in
                            NavigationLink {
                                HighlightEditor(highlights: highlights, entry: entry, permalink: permalink, canShare: canShare)
                            } label: {
                                VStack(alignment: .leading, spacing: 7) {
                                    Text(entry.credit + " · " + entry.languageLabel)
                                        .font(.caption.weight(.medium)).foregroundStyle(Color.mutedInk)
                                    Text(verbatim: entry.quote).font(.system(.body, design: .serif)).lineLimit(3)
                                    if !entry.note.isEmpty {
                                        Label(entry.note, systemImage: "note.text")
                                            .font(.subheadline).foregroundStyle(Color.ocean).lineLimit(2)
                                    }
                                }.padding(.vertical, 5)
                            }
                        }
                    } footer: { Text("Saved on this device. Your notes stay private when you share a quote.") }
                }
            }
        }
        .navigationTitle("Highlights").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) { Button("Done") { highlights.panel = nil } }
        }
    }
}

private struct HighlightEditor: View {
    let highlights: StoryHighlights
    let entry: ReadingHighlight
    let permalink: URL?
    let canShare: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var note = ""
    @State private var copied = false
    @State private var confirmRemoval = false
    @State private var expanded = false
    @State private var initialized = false
    @FocusState private var editing: Bool
    private var saved: Bool { highlights.items.contains { $0.id == entry.id } }
    private var count: Int { note.unicodeScalars.count }
    private var exceedsLimit: Bool { count > ReadingHighlight.noteLimit }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 9) {
                    Text(verbatim: entry.quote).font(.system(.body, design: .serif)).lineSpacing(4)
                        .lineLimit(expanded ? nil : 6).textSelection(.enabled)
                    if entry.quote.count > 100 || entry.quote.split(separator: "\n").count > 4 {
                        Button(expanded ? "Show less" : "Show full quote") { expanded.toggle() }
                            .font(.caption.weight(.semibold))
                    }
                    Text(entry.credit + " · " + entry.languageLabel).font(.caption).foregroundStyle(Color.mutedInk)
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding(14)
                .background(.yellow.opacity(0.17), in: RoundedRectangle(cornerRadius: 14))
                TextField("Add a private note", text: $note, axis: .vertical)
                    .lineLimit(3...8).focused($editing).padding(12)
                    .background(Color.paper, in: RoundedRectangle(cornerRadius: 12))
                    .accessibilityIdentifier("highlight.note")
                HStack {
                    Label("On this device", systemImage: "lock")
                    Spacer()
                    Text("\(count)/\(ReadingHighlight.noteLimit)").monospacedDigit()
                        .foregroundStyle(exceedsLimit ? Color.signal : Color.mutedInk)
                }.font(.caption).foregroundStyle(Color.mutedInk)
                HStack(spacing: 18) {
                    Button {
                        UIPasteboard.general.string = entry.quote
                        copied = true
                    } label: { Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc") }
                    if canShare {
                        ShareLink(item: entry.shareText(permalink: permalink)) {
                            Label("Share", systemImage: "square.and.arrow.up")
                        }
                    }
                    Spacer()
                    if saved {
                        Button(role: .destructive) { confirmRemoval = true } label: {
                            Label("Remove", systemImage: "trash").labelStyle(.iconOnly)
                        }.accessibilityIdentifier("highlight.remove")
                    }
                }.font(.subheadline.weight(.semibold)).frame(minHeight: 44)
            }.padding(20)
        }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(saved ? "Highlight" : "Add note").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") {
                    var updated = entry
                    updated.note = note.trimmingCharacters(in: .whitespacesAndNewlines)
                    if highlights.update(updated) { dismiss() }
                }.disabled(exceedsLimit).accessibilityIdentifier("highlight.save")
            }
        }
        .onAppear {
            guard !initialized else { return }
            initialized = true
            note = entry.note
            editing = !saved
        }
        .confirmationDialog("Remove this highlight and its note?", isPresented: $confirmRemoval, titleVisibility: .visible) {
            Button("Remove", role: .destructive) {
                if highlights.update(entry, removing: true) { dismiss() }
            }
        }
    }
}

private struct ExcerptActivity: UIViewControllerRepresentable {
    let text: String
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [text], applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

/// A single selectable text view for the whole report allows the drag handles
/// to cross paragraph breaks. The outer SwiftUI ScrollView owns all scrolling.
struct HighlightedText: UIViewRepresentable {
    let passage: ReadingPassage
    let style: Style
    @Environment(StoryHighlights.self) private var highlights
    @Environment(\.canShareExcerpt) private var canShare
    @Environment(\.dynamicTypeSize) private var textSize

    enum Style {
        case report, lead, short, medium, long, coverage

        func attributes(_ traits: UITraitCollection) -> [NSAttributedString.Key: Any] {
            let body = UIFont.preferredFont(forTextStyle: self == .short ? .title3 : .body, compatibleWith: traits)
            var font = body
            if self == .report || self == .long, let descriptor = body.fontDescriptor.withDesign(.serif) {
                font = UIFont(descriptor: descriptor, size: body.pointSize)
            } else if self == .lead {
                font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 19, weight: .medium),
                                                                   compatibleWith: traits)
            }
            let paragraph = NSMutableParagraphStyle()
            paragraph.lineSpacing = switch self {
            case .long: 10
            case .lead: 8
            case .coverage: 6
            default: 7
            }
            return [.font: font, .foregroundColor: UIColor(Color.ink), .paragraphStyle: paragraph]
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView(usingTextLayoutManager: true)
        view.backgroundColor = .clear
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.delegate = context.coordinator
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.open(_:)))
        tap.delegate = context.coordinator
        tap.cancelsTouchesInView = false
        view.addGestureRecognizer(tap)
        return view
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0, width.isFinite else { return nil }
        let size = uiView.sizeThatFits(CGSize(width: width, height: CGFloat.greatestFiniteMagnitude))
        return CGSize(width: width, height: ceil(size.height))
    }

    func updateUIView(_ view: UITextView, context: Context) {
        let coordinator = context.coordinator
        coordinator.highlights = highlights
        coordinator.canShare = canShare
        let marks = highlights.items.filter(passage.includes)
        // Feed and rating refreshes must not disturb an active selection.
        guard coordinator.passage?.key != passage.key || coordinator.marks != marks ||
              coordinator.textSize != textSize || coordinator.style != style else { return }
        coordinator.passage = passage
        coordinator.marks = marks
        coordinator.textSize = textSize
        coordinator.style = style
        let attributed = NSMutableAttributedString(string: passage.text, attributes: style.attributes(view.traitCollection))
        for mark in marks {
            attributed.addAttribute(.backgroundColor, value: UIColor(red: 1, green: 0.91, blue: 0.52, alpha: 0.8),
                                    range: mark.range)
            if !mark.note.isEmpty {
                attributed.addAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, range: mark.range)
                attributed.addAttribute(.underlineColor, value: UIColor(Color.ocean), range: mark.range)
            }
        }
        view.attributedText = attributed
        view.invalidateIntrinsicContentSize()
    }

    @MainActor final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
        weak var highlights: StoryHighlights?
        var passage: ReadingPassage?
        var marks = [ReadingHighlight]()
        var textSize: DynamicTypeSize?
        var style: Style?
        var canShare = false

        private func hit(_ tap: UIGestureRecognizer) -> ReadingHighlight? {
            guard let view = tap.view as? UITextView, view.selectedRange.length == 0, !marks.isEmpty else { return nil }
            let point = tap.location(in: view)
            guard let range = view.characterRange(at: point),
                  view.firstRect(for: range).insetBy(dx: -2, dy: -2).contains(point) else { return nil }
            let offset = view.offset(from: view.beginningOfDocument, to: range.start)
            return marks.first { NSLocationInRange(offset, $0.range) }
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            hit(gestureRecognizer) != nil
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
            true
        }

        @objc func open(_ tap: UITapGestureRecognizer) {
            if let entry = hit(tap) { highlights?.panel = .editor(entry) }
        }

        func textView(_ textView: UITextView, editMenuForTextIn range: NSRange,
                      suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard let mark = passage?.selection(range), let highlights else { return nil }
            func action(_ name: String, icon: String, run: @escaping () -> Void) -> UIAction {
                UIAction(title: name, image: UIImage(systemName: icon)) { [weak textView, weak self] _ in
                    guard self?.passage?.key == mark.passage else { return }
                    textView?.selectedTextRange = nil
                    textView?.resignFirstResponder()
                    run()
                }
            }
            var actions: [UIMenuElement] = [
                action("Copy", icon: "doc.on.doc") { UIPasteboard.general.string = mark.quote },
                action("Highlight", icon: "highlighter") { highlights.mark(mark, note: false) },
                action("Note", icon: "note.text") { highlights.mark(mark, note: true) }
            ]
            if canShare {
                actions.append(action("Share", icon: "square.and.arrow.up") { highlights.panel = .share(mark) })
            }
            if range.length < textView.text.utf16.count {
                actions.append(UIAction(title: "Select All") { [weak textView] _ in textView?.selectAll(nil) })
            }
            return UIMenu(children: actions)
        }
    }
}
