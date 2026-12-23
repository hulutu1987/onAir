import SwiftUI

struct NewsNotificationSettings: View {
    @Environment(NewsStore.self) private var store
    @Environment(WireNotifications.self) private var alerts
    @Environment(\.openURL) private var openURL
    @Environment(\.dismiss) private var dismiss
    @State private var invalidHours = false
    var showDone = false

    private var prefs: WirePushPreferences { store.library?.push ?? alerts.localPreferences }
    private var activeTopics: Int { store.interests.intersection(prefs.topics).count }

    var body: some View {
        Form {
            device
            if let library = store.library, !library.hasSnapshot {
                Section {
                    Text("Connect to your account to load notification preferences.")
                    LibraryStatus(library: library)
                }
            } else {
                newsSettings
            }
        }
        .navigationTitle("News notifications")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if showDone { Button("Done") { dismiss() } }
        }
    }

    @ViewBuilder private var newsSettings: some View {
        Section {
            Toggle(isOn: toggle(\.breaking)) {
                Label("Breaking news", systemImage: "bolt.fill").foregroundStyle(Color.signal)
            }.accessibilityIdentifier("notifications.breaking")
            Toggle(isOn: toggle(\.important)) {
                Label("Important news", systemImage: "newspaper")
            }.accessibilityIdentifier("notifications.important")
        } header: {
            Text("24h Live")
        } footer: {
            VStack(alignment: .leading, spacing: 5) {
                Text("Breaking news covers all topics. Important alerts follow your interests and the topics you allow below.")
                if let sync = store.library {
                    if sync.pushPending {
                        Text("Changes take effect on other devices after sync.").foregroundStyle(Color.signal)
                    } else {
                        Text("News types, topics and quiet hours sync with your account.")
                    }
                }
            }
        }
        quietHours
        Section {
            ForEach(newsTopics, id: \.self) { topic in
                Toggle(isOn: topicToggle(topic)) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(topicName(topic))
                        if !store.interests.contains(topic) {
                            Text("Outside your interests").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
                .disabled(!prefs.important)
                .accessibilityIdentifier("notifications.topic." + topicName(topic))
            }
        } header: {
            Text("Important news by topic")
        } footer: {
            Text("Matching topics · \(activeTopics) of \(newsTopics.count). Change your interests under Interests → Edit topics.")
        }
    }

    private var device: some View {
        Section {
            Toggle("Allow notifications", isOn: Binding(
                get: { alerts.allowed && !alerts.denied },
                set: { enable in Task { await alerts.setAllowed(enable) } }
            ))
            .disabled(alerts.requesting || alerts.denied)
            .accessibilityIdentifier("notifications.allow")
            if alerts.denied || alerts.lockScreenOff {
                Label(alerts.denied ? "Notifications are blocked in Settings." : "Lock Screen alerts are off in Settings.",
                      systemImage: "bell.slash").font(.subheadline)
            }
            if alerts.denied || alerts.authorized {
                Button("Open notification settings") {
                    if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                        openURL(url)
                    }
                }.accessibilityIdentifier("notifications.system")
            }
            if let message = alerts.failure {
                Text(message).font(.subheadline).foregroundStyle(Color.signal)
                Button("Retry") { Task { await alerts.retryNow() } }
            }
            if alerts.allowed && !alerts.denied {
                Button {
                    Task { await alerts.sendTest() }
                } label: {
                    HStack {
                        Text("Send test notification")
                        if alerts.sendingTest { Spacer(); ProgressView() }
                    }
                }
                .disabled(!alerts.ready || alerts.sendingTest)
                .accessibilityIdentifier("notifications.test")
                if let status = alerts.testStatus {
                    Text(status).font(.subheadline).foregroundStyle(.secondary)
                }
            }
        } header: {
            HStack {
                Text("This phone")
                Spacer()
                Text(alerts.summary).foregroundStyle(.secondary)
            }
        } footer: {
            VStack(alignment: .leading, spacing: 5) {
                if alerts.remote {
                    Text("Allow Lock Screen alerts in Settings. Focus and notification summaries can delay delivery.")
                } else {
                    Text("This build shows news alerts only while onAir is open. Automatic Lock Screen delivery is unavailable.")
                }
                if alerts.allowed && !alerts.denied {
                    Text(alerts.remote ? "The test bypasses quiet hours." : "The local test runs after 8 seconds, even during quiet hours.")
                }
            }
        }
    }

    private var quietHours: some View {
        Section {
            Toggle(isOn: toggle(\.quiet)) {
                Label("Quiet hours", systemImage: "moon")
            }.accessibilityIdentifier("notifications.quiet")
            if prefs.quiet {
                DatePicker("From", selection: time(\.start), displayedComponents: .hourAndMinute)
                    .environment(\.timeZone, TimeZone(secondsFromGMT: 0)!)
                    .accessibilityIdentifier("notifications.start")
                DatePicker("To", selection: time(\.end), displayedComponents: .hourAndMinute)
                    .environment(\.timeZone, TimeZone(secondsFromGMT: 0)!)
                    .accessibilityIdentifier("notifications.end")
                if invalidHours {
                    Text("Choose different start and end times. Your previous schedule is still in effect.")
                        .foregroundStyle(Color.signal).font(.subheadline)
                }
            }
        } footer: {
            Text("Silence all news, including breaking alerts, during these hours. Each phone uses its local time. Missed alerts stay in 24h Live.")
        }
    }

    private func save(_ update: (inout WirePushPreferences) -> Void) {
        var next = prefs
        update(&next)
        invalidHours = !next.valid
        guard next.valid else { return }
        if let sync = store.library { sync.setPush(next) }
        else { alerts.localPreferences = next }
    }

    private func toggle(_ key: WritableKeyPath<WirePushPreferences, Bool>) -> Binding<Bool> {
        Binding(get: { prefs[keyPath: key] }, set: { value in save { $0[keyPath: key] = value } })
    }

    private func topicToggle(_ topic: String) -> Binding<Bool> {
        Binding(get: { prefs.topics.contains(topic) }, set: { value in
            save { next in
                let old = next.topics
                next.topics = newsTopics.filter { $0 == topic ? value : old.contains($0) }
            }
        })
    }

    // A fixed UTC day lets the time picker represent every wall-clock minute,
    // including hours skipped by a daylight-saving change on today's date.
    private func time(_ key: WritableKeyPath<WirePushPreferences, Int>) -> Binding<Date> {
        Binding(get: { Date(timeIntervalSinceReferenceDate: Double(prefs[keyPath: key] * 60)) }, set: { value in
            save { $0[keyPath: key] = (Int(value.timeIntervalSinceReferenceDate) / 60 % 1440 + 1440) % 1440 }
        })
    }
}
