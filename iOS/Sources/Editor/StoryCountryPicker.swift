import SwiftUI

enum Countries {
    static let english = Locale(identifier: "en_US")
    static func name(_ code: String) -> String { english.localizedString(forRegionCode: code) ?? code }
    static let all = Locale.Region.isoRegions.map(\.identifier)
        .filter { $0.count == 2 && $0 != "ZZ" }
        .sorted { name($0) < name($1) }
}

struct StoryCountryPicker: View {
    @Binding var country: String
    let label: String
    let unset: String
    @State private var choosing = false
    @State private var search = ""
    var body: some View {
        Button {
            search = ""
            choosing = true
        } label: {
            HStack(spacing: 7) {
                Image(systemName: "mappin.and.ellipse")
                Text(label)
                Spacer()
                Text(country.isEmpty ? unset : Countries.name(country)).foregroundStyle(.secondary)
                Image(systemName: "chevron.right").font(.caption)
            }.font(.subheadline).contentShape(Rectangle())
        }
        .sheet(isPresented: $choosing) {
            NavigationStack {
                List {
                    if search.isEmpty { choose("", unset) }
                    ForEach(
                        Countries.all.filter {
                            search.isEmpty || Countries.name($0).localizedCaseInsensitiveContains(search)
                                || $0.localizedCaseInsensitiveContains(search)
                        }, id: \.self
                    ) { code in
                        choose(code, Countries.name(code))
                    }
                }.searchable(text: $search, prompt: "Country or code")
                    .navigationTitle(label).navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { choosing = false } } }
            }
        }
    }
    func choose(_ value: String, _ text: String) -> some View {
        Button {
            country = value
            choosing = false
        } label: {
            HStack {
                Text(text).foregroundStyle(Color.primary)
                Spacer()
                if value == country { Image(systemName: "checkmark") }
            }
        }
    }
}
