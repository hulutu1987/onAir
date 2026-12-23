import SwiftUI

struct ComposerPreview: View {
    @Environment(NewsStore.self) private var store
    let draft: ComposerDraft
    let canPublish: Bool
    let draftOnly: Bool
    let busy: Bool
    let submit: () -> Void
    @State private var confirm = false
    private var final: Manuscript { draft.finalText }
    private var title: String { final.title.isEmpty ? "Headline" : final.title }
    private var immersive: Bool { draft.format == .long && !draft.pictures.isEmpty }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if draft.format != .short, let first = draft.pictures.first {
                    hero(first)
                }
                VStack(alignment: .leading, spacing: 18) {
                    if !immersive {
                        HStack(spacing: 9) {
                            Text(topicName(draft.topic)).fontWeight(.bold).foregroundStyle(.tint)
                            Text("/").foregroundStyle(.secondary)
                            Text(draft.format.label)
                        }.font(.subheadline)
                        Text(title)
                            .font(.system(size: 28, weight: .bold, design: draft.format == .long ? .serif : .default))
                            .lineSpacing(5)
                    }
                    Text(
                        final.body.count == 1
                            ? "Original story  ·  1 character" : "Original story  ·  \(final.body.count) characters"
                    )
                    .font(.subheadline).foregroundStyle(.secondary)
                    if draft.format == .short {
                        Rectangle().fill(.tint).frame(width: 38, height: 3)
                    } else {
                        Divider()
                    }
                    if let clip = draft.video { InlineVideo(clip: clip) }
                    Text(final.body.isEmpty ? "Story text" : final.body)
                        .font(
                            .system(
                                draft.format == .short ? .title3 : .body,
                                design: draft.format == .long ? .serif : .default)
                        )
                        .lineSpacing(draft.format == .long ? 10 : 7)
                        .textSelection(.enabled)
                    ForEach(draft.pictures.dropFirst(draft.format == .short ? 0 : 1)) { picture in
                        if let image = UIImage(data: picture.data) {
                            Image(uiImage: image).resizable().scaledToFit()
                            caption(picture)
                        }
                    }
                }
            }
            .frame(maxWidth: 702, alignment: .leading)
            .padding(.horizontal, 20).padding(.top, 14).padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
        .safeAreaInset(edge: .bottom) { publishBar }
        .navigationTitle("Preview")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(busy)
        .confirmationDialog(
            "Have you checked the facts and confirmed you have the right to publish this story and its attachments?",
            isPresented: $confirm, titleVisibility: .visible
        ) {
            Button(draft.video == nil ? "Confirm and publish" : "Submit for review", action: submit)
            Button("Review again", role: .cancel) {}
        }
    }

    @ViewBuilder private func hero(_ picture: DraftPicture) -> some View {
        if let image = UIImage(data: picture.data) {
            if immersive {
                VStack(alignment: .leading, spacing: 12) {
                    Spacer(minLength: 120)
                    Text("\(topicName(draft.topic))  /  \(draft.format.label)").font(.headline)
                    Text(title).font(.system(.largeTitle, design: .serif, weight: .bold))
                }
                .padding(22)
                .frame(maxWidth: .infinity, minHeight: 336, alignment: .bottomLeading)
                .foregroundStyle(.white)
                .background(
                    LinearGradient(
                        colors: [.black.opacity(0.05), .black.opacity(0.84)],
                        startPoint: .top, endPoint: .bottom)
                )
                .background { Image(uiImage: image).resizable().scaledToFill() }
                .clipShape(RoundedRectangle(cornerRadius: 12))
            } else {
                Image(uiImage: image).resizable().scaledToFit()
            }
            caption(picture)
        }
    }

    @ViewBuilder private func caption(_ picture: DraftPicture) -> some View {
        if !picture.caption.isEmpty {
            Text(picture.caption).font(.footnote).foregroundStyle(.secondary)
        }
    }

    private var publishBar: some View {
        VStack(spacing: 10) {
            Divider()
            VStack(spacing: 10) {
                if canPublish { PublicationAccess() }
                if let message = draft.validationMessage {
                    Text(message).font(.footnote).foregroundStyle(.tint)
                } else if draftOnly {
                    Text("Draft saved locally. Reconnect to sync and publish.")
                        .font(.footnote).foregroundStyle(.secondary)
                } else if !canPublish {
                    Text("Verify your real name, profile photo and contact details to publish.")
                        .font(.footnote).foregroundStyle(.secondary)
                } else if draft.video != nil {
                    Label("A moderator reviews every video before publication.", systemImage: "shield")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Button {
                    if canPublish { confirm = true } else { submit() }
                } label: {
                    Group {
                        if busy {
                            ProgressView().tint(.white)
                        } else {
                            Text(draftOnly ? "Save draft" : (canPublish ? (draft.video == nil ? "Publish" : "Submit for review") : "Save draft and verify")).fontWeight(.semibold)
                        }
                    }.frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(busy || (canPublish && (draft.validationMessage != nil || !store.api.consent.granted)))
            }.padding(.horizontal, 20).padding(.bottom, 8).frame(maxWidth: 720)
        }.background(.regularMaterial)
    }
}
