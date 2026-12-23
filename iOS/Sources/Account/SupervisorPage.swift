import SwiftUI

struct SupervisorPage: View {
    @Environment(NewsStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var country = ""
    @State private var confirmed = false
    @State private var saving = false
    @State private var error = ""
    var body: some View {
        List {
            if let profile = store.me.supervisor {
                Section {
                    Label(
                        profile.status == "reader" ? "Reader" : profile.status.capitalized,
                        systemImage: profile.status == "active" ? "checkmark.shield.fill" : "shield"
                    )
                    .font(.title2.bold()).foregroundStyle(Color.ink)
                    if let value = profile.country {
                        LabeledContent("Country", value: Countries.name(value))
                    }
                    if let due = profile.dueAt, ["active", "paused"].contains(profile.status) {
                        LabeledContent("Review by", value: NewsDate.stamp(due, detailed: true))
                    }
                    if let reason = profile.reason { Text(reason).font(.footnote) }
                    if profile.status == "pending" {
                        Text("Waiting for a reviewer to confirm your country of residence and an available seat.")
                            .font(.footnote)
                        Text("Application ID · " + store.me.id).font(.caption).textSelection(.enabled)
                    }
                }
                Section {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text("Distinct evaluations").fontWeight(.medium)
                            Spacer()
                            Text("\(profile.streak) / \(profile.required)").monospacedDigit()
                        }
                        ProgressView(
                            value: Double(min(profile.required, profile.streak)),
                            total: Double(max(1, profile.required)))
                    }
                    LabeledContent("Seats filled", value: "\(profile.occupied) of \(profile.capacity)")
                } header: {
                    Text("Eligibility")
                } footer: {
                    Text(
                        "Evaluate 10 different original stories by other creators in 30 days. Reposts and repeat votes do not count. Up to 10% of active voters can supervise. If no seat is available, applications wait."
                    )
                }
                if ["reader", "rejected", "expired"].contains(profile.status) {
                    Section("Application") {
                        StoryCountryPicker(country: $country, label: "Residence", unset: "Choose country")
                            .onChange(of: country) { confirmed = false }
                        Toggle("I live in this country and agree to review sources fairly.", isOn: $confirmed)
                        Button("Apply for review") { apply() }.accessibilityIdentifier("supervisor.apply")
                            .disabled(
                                !profile.canApply || !confirmed || country.isEmpty || saving || store.online != true)
                    }
                }
                Section("Local reviews") {
                    Text(
                        "Check the source of a creator’s original story in your approved country. A supervisor judgment counts as one vote with \(profile.weight)× weight. Other votes carry normal weight."
                    )
                    Text(
                        "Review a new local story every 30 days to stay active. Automated mass judgments can revoke your role and trigger a recount. Disagreeing with the majority is allowed."
                    )
                    if profile.status == "active" {
                        let eligible = store.news.filter {
                            store.canEvaluate($0) && $0.oversight?.eligible == true && $0.oversight?.myVerdict == nil
                        }
                        if eligible.isEmpty { Text("No new local stories to review.").foregroundStyle(.secondary) }
                        ForEach(eligible) { story in
                            Button(story.title) {
                                dismiss()
                                store.open(story)
                            }.accessibilityIdentifier("supervisor.story." + story.id)
                        }
                    }
                }.font(.subheadline)
            } else {
                Text("Connect to your news service to see your review history.")
            }
            if !error.isEmpty { Text(error).foregroundStyle(Color.signal) }
        }.task { await refresh() }.refreshable { await refresh() }
            .navigationTitle("Supervisor").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() } }
    }
    func refresh() async {
        do {
            let state: SupervisorProfile = try await store.api.call("supervisor")
            store.me.supervisor = state
            error = ""
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
    func apply() {
        saving = true
        Task {
            defer { saving = false }
            do {
                let state: SupervisorProfile = try await store.api.call(
                    "supervisor", "POST", ["country": country, "confirmed": confirmed])
                store.me.supervisor = state
                error = ""
            } catch { self.error = error.localizedDescription }
        }
    }
}
