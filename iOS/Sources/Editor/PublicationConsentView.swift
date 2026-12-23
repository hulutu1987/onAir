import SwiftUI

/// A reader can decline both checks and keep their work. Accepting never
/// submits content. The reader must still press the original action button.
struct PublicationAccess: View {
    @Environment(NewsStore.self) private var store
    @State private var showing = false
    var label = "Review publishing terms"
    var body: some View {
        if DistributionPolicy.isPublic && !store.api.consent.granted {
            Button { showing = true } label: {
                Label(label, systemImage: "checkmark.shield")
                    .font(.subheadline.weight(.semibold)).multilineTextAlignment(.leading)
            }
            .buttonStyle(.borderless)
            .accessibilityIdentifier("consent.review")
            .sheet(isPresented: $showing) { PublishingPrivacy() }
        }
    }
}

struct PublishingPrivacy: View {
    @Environment(NewsStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var terms = false
    @State private var safety = false
    private var access: PublicationConsent { store.api.consent }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Label("Read without contributing", systemImage: "newspaper")
                        .font(.headline)
                    Text("You can read and translate news without agreeing to AI review. Translation and voice transcription run on your device.")
                    Text("onAir uses an account on this device to sync preferences, bookmarks and private drafts. Opening a report may connect to the publisher or YouTube to load the full text or video. These providers can see your IP address. onAir keeps your account credentials private.")
                }
                Section {
                    Text("Only share content you have the right to publish. Harassment, threats, sexual material, graphic violence and exploitation of children are prohibited.")
                    Text("To check safety, onAir sends submitted text, link handles, captions, images, profile photos and comment transcripts to Cloudflare Workers AI. Reviewers check videos manually.")
                    Text("Account credentials, the creator contact field and original audio and video files are excluded from AI review. Keep private details out of public posts and comments.")
                    policy("Community terms", "terms", "doc.text")
                    policy("Privacy policy", "privacy", "hand.raised")
                } header: {
                    Text("Before contributing")
                }
                Section {
                    if access.granted {
                        Label("Contribution permissions enabled", systemImage: "checkmark.circle.fill")
                            .foregroundStyle(.green)
                        Button("Withdraw consent", role: .destructive) {
                            access.set(false)
                            terms = false
                            safety = false
                        }.accessibilityIdentifier("consent.withdraw")
                    } else {
                        Toggle("I agree to the Community terms", isOn: $terms)
                            .accessibilityIdentifier("consent.terms")
                        Toggle("I consent to AI safety checks by Cloudflare Workers AI", isOn: $safety)
                            .accessibilityIdentifier("consent.safety")
                        Button("Agree and continue") {
                            guard terms && safety && access.available else { return }
                            access.set(true)
                            store.library?.refresh()
                            dismiss()
                        }.disabled(!terms || !safety || !access.available)
                            .accessibilityIdentifier("consent.accept")
                        if !access.available { Text("Reconnect to save your choice.").font(.footnote) }
                        Button("Continue reading") { dismiss() }.accessibilityIdentifier("consent.decline")
                    }
                } footer: {
                    Text("Required to submit a profile, story, video, external link, repost or comment. Withdraw anytime on this device. Existing submissions remain until removed.")
                }
                Section("Help and rights") {
                    policy("Editorial contact", "support", "envelope")
                    policy("Report a copyright issue", "copyright", "c.circle")
                    policy("Delete account instructions", "delete-account", "person.crop.circle.badge.minus")
                }
            }
            .navigationTitle("Privacy & consent")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() } }
            .onChange(of: store.me.id) { terms = false; safety = false }
        }
    }

    private func policy(_ title: String, _ path: String, _ symbol: String) -> some View {
        Link(destination: DistributionPolicy.website.appendingPathComponent(path)) {
            Label(title, systemImage: symbol)
        }
    }
}
