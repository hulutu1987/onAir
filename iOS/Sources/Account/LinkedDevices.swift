import SwiftUI

struct LinkedDevices: View {
    @Environment(NewsStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scene
    @State private var generated: NewsAPI.PairCode?
    @State private var entered = ""
    @State private var working = false
    @State private var confirming = false
    @State private var warning = ""
    @State private var key = ""
    @State private var recovery = ""
    @State private var creatingKey = false
    @State private var usingKey = false
    private var validKey: Bool {
        recovery.range(of: #"^[A-Za-z0-9_-]{32}$"#, options: .regularExpression) != nil
    }
    private var linked: Bool { store.api.linkedID != nil }

    var body: some View {
        Form {
            Section {
                Label(store.me.name ?? "Reader", systemImage: "person.crop.circle")
                LabeledContent("Account", value: String(store.me.id.prefix(8)).uppercased())
                LabeledContent("Community", value: store.liveConnected ? "Live sync" : "Reconnecting")
                if let library = store.library { LibraryStatus(library: library) }
            } footer: {
                Text("Your account syncs bookmarks, drafts and photos, interests, reading settings, profile, posts, points and comments. Wait for Synced before switching devices.")
            }
            Section {
                if let generated, let end = NewsDate.date(generated.expiresAt), scene == .active {
                    TimelineView(.periodic(from: .now, by: 1)) { time in
                        let remaining = Int(ceil(end.timeIntervalSince(time.date)))
                        if remaining > 0 {
                            VStack(spacing: 6) {
                                Text(generated.code.prefix(5) + " " + generated.code.suffix(5))
                                    .font(.system(size: 32, weight: .semibold, design: .monospaced))
                                    .lineLimit(1).minimumScaleFactor(0.65)
                                    .privacySensitive().accessibilityIdentifier("pair.code")
                                Text("Expires in \(remaining / 60)m \(remaining % 60)s")
                                    .font(.caption).monospacedDigit().foregroundStyle(.secondary)
                            }.frame(maxWidth: .infinity).padding(.vertical, 8)
                        } else {
                            Text("Code expired. Generate another one.").foregroundStyle(.secondary)
                        }
                    }
                }
                Button("Generate code") {
                    perform {
                        let result: NewsAPI.PairCode = try await store.api.call("pair", "POST", [:])
                        if scene == .active { generated = result }
                    }
                }.accessibilityIdentifier("pair.generate")
            } header: {
                Text("Use this account on another phone")
            } footer: {
                Text("Open Profile → Link devices on your other phone and enter this one-time code. Anyone with the code can access your account, including private contact details.")
            }
            recoverySection
            if linked {
                Section {
                    Button("Return to previous account") { confirming = true }
                        .accessibilityIdentifier("pair.return")
                } footer: {
                    Text("To use another account, first return to the original account on this phone.")
                }
            } else {
                Section {
                    TextField("10-digit code", text: $entered)
                        .keyboardType(.numberPad).textContentType(.oneTimeCode)
                        .privacySensitive().accessibilityIdentifier("pair.input")
                        .onChange(of: entered) {
                            entered = String(entered.filter { $0.isASCII && $0.isNumber }.prefix(10))
                        }
                    Button("Link this device") { usingKey = false; confirming = true }
                        .disabled(entered.count != 10).accessibilityIdentifier("pair.link")
                } header: {
                    Text("Use an account from another phone")
                } footer: {
                    Text("Get a code from your other phone. You can return to your original account at any time.")
                }
            }
            if !warning.isEmpty { Text(warning).foregroundStyle(Color.signal) }
            if working { ProgressView() }
        }
        .disabled(working || store.online != true || store.me.id.isEmpty)
        .interactiveDismissDisabled(working)
        .navigationTitle("Link devices").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Done") { dismiss() }.disabled(working) }
        .confirmationDialog(linked ? "Return to your previous account?" : "Switch to the account on your other phone?",
                            isPresented: $confirming, titleVisibility: .visible) {
            Button(linked ? "Return to previous account" : "Switch account") {
                let code = usingKey ? recovery : entered
                let recover = usingKey
                entered = ""
                recovery = ""
                key = ""
                perform {
                    if linked { try await store.returnToDevice() }
                    else { try await store.linkDevice(code, recovery: recover) }
                    dismiss()
                }
            }
        } message: {
            Text((store.library?.pending == true
                ? "Some edits are only on this phone. To sync them, wait for Synced before switching. " : "")
                + (linked
                    ? "This removes the linked sign-in. Save a recovery key first if this is your last device. You’ll need a new code or key to sign back in."
                    : "The other account’s library and profile will open on this phone. Your original account stays here."
                        + (usingKey ? " This key can only be used once. Create a new recovery key after signing in." : "")))
        }
        .onChange(of: scene) {
            if scene != .active { generated = nil; entered = ""; confirming = false; creatingKey = false; recovery = ""; key = "" }
        }
    }

    private var recoverySection: some View {
        Section {
            if !key.isEmpty && scene == .active {
                Text("Shown once. Save this key now.").font(.footnote.weight(.semibold))
                Text(key).font(.system(.subheadline, design: .monospaced))
                    .textSelection(.enabled).privacySensitive().accessibilityIdentifier("recovery.key")
                Button("Hide key") { key = "" }
            }
            Button("Create recovery key") { creatingKey = true }
                .accessibilityIdentifier("recovery.create")
                .confirmationDialog("Replace your previous recovery key?", isPresented: $creatingKey, titleVisibility: .visible) {
                    Button("Create recovery key") {
                        perform {
                            key = ""
                            let result: NewsAPI.Recovery = try await store.api.call("recovery", "POST", [:])
                            if scene == .active { key = result.key }
                        }
                    }
                } message: {
                    Text("You’ll see the new key once. Your previous key will stop working immediately.")
                }
            if !linked {
                SecureField("32-character key", text: $recovery)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .privacySensitive().accessibilityIdentifier("recovery.input")
                    .onChange(of: recovery) {
                        recovery = recovery.trimmingCharacters(in: .whitespacesAndNewlines)
                    }
                Button("Use recovery key") { usingKey = true; confirming = true }
                    .disabled(!validKey).accessibilityIdentifier("recovery.use")
            }
        } header: {
            Text("Recovery key")
        } footer: {
            Text("Create a key now to sign in if you lose access to this phone. Keep this one-time key in your password manager. Never share it. Creating a new key replaces your old one.")
        }
    }

    private func perform(_ operation: @escaping @MainActor () async throws -> Void) {
        guard !working else { return }
        working = true
        warning = ""
        Task {
            defer { working = false }
            do { try await operation() } catch { warning = error.localizedDescription }
        }
    }
}
