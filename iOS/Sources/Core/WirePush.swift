import Foundation

// Account preferences. Permission, the device token and the phone's time zone
// are local to this installation and never enter a library snapshot.
struct WirePushPreferences: Codable, Equatable {
    var breaking = true
    var important = true
    var topics = newsTopics
    var quiet = false
    var start = 22 * 60
    var end = 7 * 60

    var valid: Bool {
        (0..<1440).contains(start) && (0..<1440).contains(end)
            && (!quiet || start != end) && Set(topics).isSubset(of: newsTopics)
    }

    func muted(at minute: Int) -> Bool {
        guard quiet else { return false }
        return start < end ? (start..<end).contains(minute) : minute >= start || minute < end
    }

    func allows(priority: String, topic: String, interests: Set<String>, now: Date, zone: TimeZone = .current) -> Bool {
        if priority == "test" { return true }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let minute = calendar.component(.hour, from: now) * 60 + calendar.component(.minute, from: now)
        guard valid, !muted(at: minute) else { return false }
        switch priority {
        case "breaking": return breaking
        case "important": return important && topics.contains(topic) && interests.contains(topic)
        default: return false
        }
    }
}

// Resolve a news alert only against the screened wire. URLs in an incoming
// payload must never be opened, even if they look like publisher links.
struct WireNotice: Equatable, Sendable {
    let account, priority, topic: String
    let id: String?
    let expires: Date?

    init?(_ fields: [AnyHashable: Any]) {
        guard fields["kind"] as? String == "wire",
              let account = fields["account"] as? String, !account.isEmpty,
              let priority = fields["priority"] as? String,
              ["test", "breaking", "important"].contains(priority) else { return nil }
        if priority == "important",
           fields["recommendAlert"] as? Bool == false || fields["recommendAlert"] as? String == "false" { return nil }
        self.account = account
        self.priority = priority
        self.topic = fields["topic"] as? String ?? ""
        self.expires = (fields["expiresAt"] as? String).flatMap(NewsDate.date)
        if priority == "test" {
            self.id = nil
        } else {
            guard let id = fields["id"] as? String, id.utf8.count == 29,
                  id.range(of: #"^feed-[0-9a-f]{24}$"#, options: .regularExpression) != nil,
                  newsTopics.contains(topic), expires != nil else { return nil }
            self.id = id
        }
    }

    func canPresent(to current: String?, preferences: WirePushPreferences, interests: Set<String>, now: Date) -> Bool {
        account == current && (expires.map { $0 > now } ?? true)
            && preferences.allows(priority: priority, topic: topic, interests: interests, now: now)
    }
}

// Unsigned previews and builds without APNs can show new alerts while the
// reader is open. Never replay a cached edition or queue quiet-hour items.
struct ForegroundWireDiff {
    private var started = false
    private var history = [String: (level: Int, published: Date)]()
    private var delivered = Set<String>()

    mutating func markDelivered(_ id: String) { delivered.insert(id) }

    mutating func update(_ rows: [WireEntry], now: Date) -> [WireEntry] {
        history = history.filter { now.timeIntervalSince($0.value.published) < 90 * 60 }
        delivered.formIntersection(history.keys)
        defer { started = true }
        return rows.filter { item in
            let age = now.timeIntervalSince(item.date)
            guard age >= 0 && age < 90 * 60 else { return false }
            let old = history[item.id]
            let level = item.report.breaking ? 2 : (item.report.important ? 1 : 0)
            history[item.id] = (max(old?.level ?? 0, level), old?.published ?? item.date)
            guard started, level > (old?.level ?? 0), !delivered.contains(item.id) else { return false }
            // A server-suppressed important item stays visible in Live. Remember
            // its level so a settings change cannot replay it as a new alert.
            guard item.report.breaking || item.report.recommendAlert != false else { return false }
            return age < ((old != nil && item.report.breaking) ? 90 * 60 : 15 * 60)
        }.sorted { $0.report.breaking && !$1.report.breaking }
    }
}
