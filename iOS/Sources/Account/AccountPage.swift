import PhotosUI
import SwiftUI

struct AccountPage: View {
    @Environment(NewsStore.self) private var store
    @State private var delete = false
    @State private var showPoints = false
    @State private var privacy = false
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                PageHead(title: "Profile") {
                    Button {
                        store.panel = .settings
                    } label: {
                        Image(systemName: "gearshape").font(.title3).frame(width: 44, height: 44)
                    }.accessibilityLabel("Settings").accessibilityIdentifier("open.settings")
                }
                OfflineBanner()
                if store.readOnly {
                    Label("Your account and posts are on your news service. You can still save stories and work on drafts here.", systemImage: "lock")
                        .font(.subheadline).foregroundStyle(Color.mutedInk)
                } else {
                    creatorProfile
                }
                VStack(spacing: 0) {
                    if store.api.community && !store.readOnly {
                        row("Link devices", "link", store.api.linkedID == nil ? "" : "Linked") {
                            store.panel = .devices
                        }.accessibilityIdentifier("open.devices")
                        Divider()
                    }
                    if let library = store.library {
                        LibraryStatus(library: library)
                        Divider()
                    }
                    if !store.readOnly {
                        row("Supervisor", "checkmark.shield", store.me.supervisor?.status.capitalized ?? "Apply") {
                            store.panel = .supervisor
                        }.accessibilityIdentifier("open.supervisor")
                        Divider()
                        row("My posts", "newspaper", String(store.myPosts.count)) { store.path.append(.posts) }
                        Divider()
                    }
                    row("Saved", "bookmark", String(store.saved.count)) {
                        store.path.append(.saved)
                    }.accessibilityIdentifier("open.saved")
                    Divider()
                    row("Write", "square.and.pencil", store.readOnly ? "Draft" : "") {
                        store.select(.compose)
                    }.accessibilityIdentifier("open.write")
                    Divider()
                    row("My interests", "square.grid.2x2", "\(store.interests.count) topics") {
                        store.panel = .preferences
                    }
                    Divider()
                    if !store.readOnly {
                        row("Blocked users", "person.slash", "") { store.panel = .blocks }
                        Divider()
                    }
                    row("News service", "network", store.connection) {
                        store.panel = .service
                    }.accessibilityIdentifier("open.service")
                    Divider()
                    row("Ranking and sources", "info.circle", "") { store.panel = .ranking }
                    if DistributionPolicy.isPublic {
                        Divider()
                        row("Privacy & consent", "hand.raised", "") { privacy = true }
                            .accessibilityIdentifier("open.privacy")
                        Divider()
                        Link(destination: DistributionPolicy.website.appendingPathComponent("support")) {
                            Label("Editorial contact", systemImage: "envelope")
                                .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                        }
                    }
                }
                if !store.readOnly {
                    Text(store.api.community
                        ? "To switch phones, open Link devices. Save a recovery key before losing access to this phone."
                        : "This account is tied to this device. Keep your sign-in details private.").font(.footnote)
                        .foregroundStyle(.secondary)
                }
                if !store.readOnly && !store.me.id.isEmpty {
                    Button("Delete account", role: .destructive) { delete = true }.font(.footnote)
                }
            }
            .frame(maxWidth: 610).padding(.horizontal, 22).padding(.bottom, 32).frame(maxWidth: .infinity)
        }
        .refreshable { await store.reload() }
        .sheet(isPresented: $showPoints) { PointsDetails() }
        .sheet(isPresented: $privacy) { PublishingPrivacy() }
        #if ONAIR_STORE_CHECK
        .onAppear {
            if Bundle.main.bundleIdentifier == "com.example.onair.storecheck",
               ProcessInfo.processInfo.arguments.contains("-store-screen=privacy") { privacy = true }
        }
        #endif
        .confirmationDialog(
            "Permanently delete this account, posts, comments, votes, bookmarks, drafts, history and preferences across devices?", isPresented: $delete,
            titleVisibility: .visible
        ) {
            Button("Delete permanently", role: .destructive) {
                Task { await store.run { try await store.deleteAccount() } }
            }
        }
    }

    @ViewBuilder private var creatorProfile: some View {
        Button {
            store.panel = .profile
        } label: {
            HStack(spacing: 15) {
                Portrait(path: store.me.avatarURL, side: 66)
                VStack(alignment: .leading, spacing: 7) {
                    Text(store.me.name ?? "Reader").font(.title2.bold()).foregroundStyle(Color.ink)
                    Label(
                        store.me.verification,
                        systemImage: store.me.verified ? "checkmark.seal.fill" : "person.text.rectangle"
                    )
                    .font(.subheadline)
                }
                Spacer()
                Image(systemName: "chevron.right").foregroundStyle(Color.mutedInk)
            }.contentShape(Rectangle())
        }.accessibilityIdentifier("open.profile")
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .lastTextBaseline) {
                Text("\(store.me.points)").font(.system(size: 40, weight: .bold, design: .rounded))
                Text("Creator points").font(.headline)
                Spacer()
                Button { showPoints = true } label: {
                    Image(systemName: "info.circle").font(.title3).frame(width: 40, height: 40)
                }
                .accessibilityLabel("How points work")
                .accessibilityIdentifier("points.details")
            }
            Divider().overlay(.white.opacity(0.28))
            HStack(alignment: .top, spacing: 10) {
                pointRule("Original", "+50", "square.and.pencil")
                pointRule("Repost", "+5", "arrow.2.squarepath")
                pointRule("Quality", "Up to +20", "star.fill")
            }
            if let balance = store.me.pointBreakdown {
                HStack {
                    Text("Rating bonus earned")
                    Spacer()
                    Text("+\(balance.quality ?? 0)").fontWeight(.semibold).monospacedDigit()
                }.font(.footnote).foregroundStyle(.white.opacity(0.9))
            }
        }
        .foregroundStyle(.white).padding(22)
        .background(Color.ink, in: RoundedRectangle(cornerRadius: 18))
        Button { showPoints = true } label: {
            HStack(spacing: 5) {
                if let balance = store.me.pointBreakdown {
                    Text("Today · \(balance.todayOriginals)/3 originals · \(balance.todayShares)/10 reposts")
                } else {
                    Text("How creator points work")
                }
                Spacer()
                Image(systemName: "chevron.right")
            }.font(.footnote.weight(.medium)).foregroundStyle(Color.mutedInk)
        }
        .accessibilityIdentifier("points.today")
    }

    private func pointRule(_ title: String, _ reward: String, _ symbol: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Image(systemName: symbol).font(.caption.bold()).foregroundStyle(.white.opacity(0.8))
            Text(reward).font(.subheadline.bold()).minimumScaleFactor(0.74).lineLimit(1)
            Text(title).font(.caption).foregroundStyle(.white.opacity(0.85))
        }.frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
    }

    private func row(_ name: String, _ icon: String, _ value: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: icon).frame(width: 25)
                Text(name)
                Spacer()
                Text(value).font(.subheadline).foregroundStyle(Color.mutedInk)
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(.secondary)
            }.frame(minHeight: 57).contentShape(Rectangle())
        }.foregroundStyle(Color.ink)
    }
}

struct Verification: View {
    @Environment(NewsStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var selected: PhotosPickerItem?
    @State private var avatar: Data?
    @State private var name = ""
    @State private var contact = ""
    @State private var agreed = false
    @State private var busy = false
    @State private var message = ""
    @State private var submitted = false
    private var enabled: Bool {
        avatar != nil && !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !contact.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && agreed && !busy
            && store.online == true && store.api.consent.granted
    }
    var body: some View {
        let portraitURL = store.me.avatarURL
        Form {
            Section {
                if store.me.status == "pending" {
                    Label("Submitted for review.", systemImage: "clock").foregroundStyle(Color.signal)
                } else if store.me.verified {
                    Label("Verified. Changes require a new review.", systemImage: "checkmark.seal.fill")
                } else if store.me.status == "rejected" {
                    Text("Verification declined. Please check your details.").foregroundStyle(Color.signal)
                }
                PhotosPicker(selection: $selected, matching: .images) {
                    HStack(spacing: 14) {
                        if let avatar, let image = UIImage(data: avatar) {
                            Image(uiImage: image).resizable().scaledToFill().frame(width: 70, height: 70).clipShape(
                                Circle())
                        } else {
                            Portrait(path: portraitURL, side: 70)
                        }
                        Text(avatar == nil ? "Choose a clear photo of your face" : "Change photo")
                        Spacer()
                        Image(systemName: "camera")
                    }
                }
                TextField("Full legal name", text: $name).textContentType(.name)
                TextField("Phone number or email", text: $contact).keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
            } header: {
                Text("Your details")
            } footer: {
                Text(
                    "Your name and photo will appear on your posts after verification. Only reviewers can see your contact details."
                )
            }
            Section {
                Toggle("I confirm these are my details and agree to their use as described.", isOn: $agreed)
            } footer: {
                Text(
                    "A reviewer checks your identity and contact details before you can publish or repost. You can write and save a draft while you wait."
                )
            }
            if store.online != true {
                Text("Connect to the news service in Profile to submit your details.")
            }
            if !message.isEmpty { Text(message).foregroundStyle(Color.signal) }
            PublicationAccess(label: "Review terms for profile submission")
            Section {
                Button {
                    Task {
                        guard enabled, let avatar else { return }
                        busy = true
                        defer { busy = false }
                        do {
                            try await store.submit(name: name, contact: contact, avatar: avatar)
                            submitted = true
                        } catch { message = error.localizedDescription }
                    }
                } label: {
                    HStack {
                        Spacer()
                        if busy { ProgressView() } else { Text("Submit for review").fontWeight(.semibold) }
                        Spacer()
                    }
                }.disabled(!enabled)
            }
        }
        .navigationTitle("Creator verification").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        .alert("Details submitted", isPresented: $submitted) {
            Button("Done") { dismiss() }
        } message: {
            Text("Refresh your profile to check your status.")
        }
        .onAppear {
            name = store.me.name ?? ""
            contact = store.me.contact ?? ""
        }
        .task(id: selected) {
            guard let selected else { return }
            avatar = nil
            do {
                guard let raw = try await selected.loadTransferable(type: Data.self),
                    let source = CGImageSourceCreateWithData(raw as CFData, nil),
                    let thumb = CGImageSourceCreateThumbnailAtIndex(
                        source, 0,
                        [
                            kCGImageSourceCreateThumbnailFromImageAlways: true,
                            kCGImageSourceCreateThumbnailWithTransform: true,
                            kCGImageSourceThumbnailMaxPixelSize: 1024,
                        ] as CFDictionary), min(thumb.width, thumb.height) >= 140
                else {
                    throw Notice("Choose a clear portrait at least 140 pixels wide and tall.")
                }
                guard !Task.isCancelled else { return }
                avatar = UIImage(cgImage: thumb).jpegData(compressionQuality: 0.85)
                message = ""
            } catch { if !Task.isCancelled { message = error.localizedDescription } }
        }
    }
}

struct ServiceSettings: View {
    @Environment(NewsStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var address = ""
    @State private var error = ""
    @State private var checking = false
    @State private var reset = false
    var body: some View {
        Form {
            Section("Connection") {
                Label(store.connection, systemImage: store.online == true ? "checkmark.circle.fill" : "wifi.slash")
                    .accessibilityIdentifier("service.connection")
                if store.api.community && !store.readOnly {
                    LabeledContent("Community", value: store.liveConnected ? "Live sync" : "Reconnecting")
                        .accessibilityIdentifier("service.live")
                }
                if let date = store.lastFetch ?? store.newestReport {
                    LabeledContent(store.lastFetch == nil ? "Newest report" : "Last successful fetch",
                                   value: NewsDate.string(date, "MMM d, HH:mm z"))
                }
                if !store.lastError.isEmpty { Text(store.lastError).font(.caption) }
                Button(store.cloudOnly ? "Refresh edition" : "Reconnect") { Task { await store.reload() } }
                    .disabled(store.updating || checking)
                if store.api.community && store.accountExpired {
                    Text("Your account session has expired. Reconnect to retry without removing it.").font(.footnote)
                    Button(store.api.linkedID == nil ? "Start a new account" : "Return to previous account") {
                        reset = true
                    }.disabled(checking || store.updating)
                }
            }
            if store.hasCloud {
                Section {
                    Toggle(store.api.community ? "Read-only edition" : "Cloud edition", isOn: Binding(
                        get: { store.cloudOnly },
                        set: { enabled in
                            checking = true
                            Task {
                                await store.setCloudOnly(enabled)
                                checking = false
                            }
                        }))
                        .accessibilityIdentifier("service.cloud")
                        .disabled(checking)
                } header: {
                    Text("Read-only access")
                } footer: {
                    Text(store.cloudOnly
                         ? "Only public news and photos are downloaded. Turn this off to reconnect to your saved server for comments and publishing."
                         : "Read public news without connecting your account. This is also the automatic fallback when the default service is unavailable. Custom servers stay separate.")
                }
            }
            if !DistributionPolicy.isPublic {
              Section {
                TextField("https://", text: $address).keyboardType(.URL).textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                if !error.isEmpty { Text(error).foregroundStyle(Color.signal) }
                Button("Save and connect") {
                    guard let url = NewsAPI.validated(address) else {
                        error = "Enter an HTTPS origin or a local loopback address."
                        return
                    }
                    checking = true
                    Task {
                        await store.changeService(url)
                        checking = false
                        if store.online == true { dismiss() }
                    }
                }.disabled(checking)
                Button("Use default server") { address = NewsAPI.local }
            } header: {
                Text("Server address")
            } footer: {
                Text(
                    store.api.community || store.hasCloud
                        ? "Only connect to trusted HTTPS servers. Automatic library sync is available on the default community service."
                        : "Connect to a trusted onAir server over HTTPS to load live stories."
                )
            }
            .disabled(store.cloudOnly || checking)
            }
        }
        .onAppear { address = store.server }
        .confirmationDialog(
            store.api.linkedID == nil
                ? "Remove this expired sign-in and start a new account? Access to the previous account will require a link code from another device."
                : "Remove this device’s linked sign-in and return to the previous account?",
            isPresented: $reset, titleVisibility: .visible
        ) {
            Button("Continue", role: .destructive) {
                checking = true
                Task {
                    defer { checking = false }
                    do { try await store.resetExpiredSession() }
                    catch { self.error = error.localizedDescription }
                }
            }
        }
        .navigationTitle("News service").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Done") { dismiss() } }
    }
}

struct BlockedList: View {
    @Environment(NewsStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var people: [Publisher] = []
    @State private var error = ""
    @State private var loading = true
    var body: some View {
        List {
            if !error.isEmpty {
                Text(error)
            } else if loading {
                ProgressView()
            } else if people.isEmpty {
                Text("You haven’t blocked anyone.")
            }
            ForEach(people) { person in
                HStack {
                    Portrait(path: person.avatarURL)
                    Text(person.name)
                    Spacer()
                    Button("Unblock") {
                        Task {
                            do {
                                try await store.moderate(path: "users/\(person.id)/block", method: "DELETE")
                                people.removeAll { $0.id == person.id }
                            } catch { self.error = error.localizedDescription }
                        }
                    }
                }
            }
        }
        .navigationTitle("Blocked users").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Done") { dismiss() } }
        .task(id: store.discussionVersion) {
            guard store.changedStoryID == nil || loading else { return }
            defer { loading = false }
            do {
                let list: NewsAPI.BlockList = try await store.api.call("blocks")
                guard !Task.isCancelled else { return }
                error = ""
                people = list.users
            } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        }
    }
}

private struct PointsDetails: View {
    @Environment(NewsStore.self) private var store
    private var reader: Reader { store.me }
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(alignment: .firstTextBaseline) {
                        Text("\(reader.points)").font(.system(size: 38, weight: .bold, design: .rounded))
                        Text("points").font(.headline)
                    }
                    if let totals = reader.pointBreakdown {
                        amount("Original stories", totals.originals)
                        amount("Reposts and links", totals.shares)
                        amount("Reader ratings", totals.quality ?? 0)
                        amount("Reader participation", totals.participation)
                        amount("Supervisor reviews", totals.review)
                    } else {
                        Text("Refresh your profile while online to see the breakdown.").font(.footnote)
                    }
                } header: { Text("Your balance") }
                if let totals = reader.pointBreakdown {
                    Section {
                        quota("Originals", totals.todayOriginals, 3)
                        quota("Reposts and links", totals.todayShares, 10)
                    } header: { Text("Today’s rewards") } footer: {
                        Text("Resets at midnight UTC. You can keep posting after reaching a limit. Extra posts earn no points.")
                    }
                }
                Section("Original · up to 90") {
                    rule("50", "Publish an eligible original story. Changing the title or spacing on an old story does not count.")
                    rule("20", "After three distinct verified readers rate your report, each point of their average above 5 earns 4 points. The bonus rounds to the nearest point, changes with ratings and tops out at 20.")
                    rule("2", "Each verified reader who votes or comments counts once, up to 10 points per story. Either vote counts. Your own activity and formal reviews are excluded.")
                    rule("10", "At least two eligible local supervisors judge the story true with no opposing formal review.")
                }
                Section("Reposts and links") {
                    rule("5", "Share a distinct story in Interests. Sending a card or link outside onAir does not earn points.")
                }
                Section {
                    Text("Rewards follow current eligibility. Removed stories and stories corrected as false lose their points, including repost rewards. Daily slots stay used.")
                    Text("Points do not change voting weight or guarantee a place in the Top 10.")
                }.font(.footnote).foregroundStyle(.secondary)
            }
            .navigationTitle("Creator points").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() } }
        }
    }
    private func amount(_ label: String, _ value: Int) -> some View {
        LabeledContent(label) { Text("\(value)").monospacedDigit().foregroundStyle(Color.ink) }
    }
    private func quota(_ label: String, _ count: Int, _ cap: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            LabeledContent(label) { Text("\(count) / \(cap)").monospacedDigit() }
            ProgressView(value: Double(count), total: Double(cap)).tint(Color.signal)
        }.padding(.vertical, 3)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
            .accessibilityValue("\(count) of \(cap) used")
            .accessibilityIdentifier(cap == 3 ? "quota.originals" : "quota.shares")
    }
    private func rule(_ number: String, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text("+\(number)").font(.headline).monospacedDigit().foregroundStyle(Color.signal)
                .frame(width: 38, alignment: .leading)
            Text(text).font(.subheadline)
        }
    }
}

struct LibraryStatus: View {
    @Environment(NewsStore.self) private var store
    let library: LibrarySync

    var body: some View {
        let connected = store.syncKey != nil && store.online == true
        let retry = !connected || library.status == .failed || library.status == .local
        HStack {
            Label("Library sync", systemImage: retry ? "icloud.slash" : "icloud")
                .foregroundStyle(Color.ink)
            Spacer()
            if retry {
                VStack(alignment: .trailing, spacing: 3) {
                    Text("Saved on device").foregroundStyle(.secondary)
                    if library.draftTooLarge {
                        Button("Shorten draft to sync") { store.select(.compose) }
                    } else {
                        Button("Retry") {
                            Task {
                                if !connected { await store.reload() }
                                library.refresh()
                            }
                        }.disabled(store.cloudOnly || store.accountExpired)
                    }
                }.font(.footnote)
            } else {
                Text(library.status.rawValue).font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .frame(minHeight: 52)
        .accessibilityIdentifier("library.status")
    }
}
