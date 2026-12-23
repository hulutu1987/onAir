import Foundation
import Observation
import Security
import UIKit
import UserNotifications

/// Delegate callbacks can arrive before the view or the signed-in reader has
/// loaded. Hold the tap until both are available. Never persist an APNs token.
final class NewsPushDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken data: Data) {
        WireNotifications.shared.registered(data)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        WireNotifications.shared.registrationFailed()
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification)
        async -> UNNotificationPresentationOptions
    {
        guard let item = WireNotice(notification.request.content.userInfo),
              await WireNotifications.shared.present(item) else { return [] }
        return [.banner, .list, .sound]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let item = WireNotice(response.notification.request.content.userInfo) else { return }
        await WireNotifications.shared.open(item)
    }
}

@MainActor @Observable
final class WireNotifications {
    static let shared = WireNotifications()

    #if NEWSMAN_APNS && os(iOS) && !targetEnvironment(macCatalyst) && !targetEnvironment(simulator)
        private let canRegister = true
    #else
        private let canRegister = false
    #endif

    #if NEWSMAN_APNS_PRODUCTION
        private let environment = "production"
    #else
        private let environment = "sandbox"
    #endif

    private weak var store: NewsStore?
    private let center = UNUserNotificationCenter.current()
    private let defaults = UserDefaults.standard
    private let testID = "newsman.wire.local.test"
    private var active = false
    private var disconnecting = false
    private var requestedToken = false
    private var token: String?
    private var registration: BindingInfo?
    private var waitingForConnection = false
    private var needsUpdate = false
    private var pendingTap: WireNotice?
    private var diff = ForegroundWireDiff()
    @ObservationIgnored private var worker: Task<Void, Never>?
    @ObservationIgnored private var retry: Task<Void, Never>?
    private var retrySeconds = 4
    private(set) var allowed = UserDefaults.standard.bool(forKey: "wire.allow")
    private(set) var requesting = false
    private(set) var sendingTest = false
    private(set) var authorized = false
    private(set) var denied = false
    private(set) var lockScreenOff = false
    private(set) var failure: String?
    private(set) var testStatus: String?

    private struct BindingInfo: Equatable {
        let account, token, zone: String
    }

    private var registeredOnServer: Bool {
        get { defaults.bool(forKey: "wire.registered") }
        set { defaults.set(newValue, forKey: "wire.registered") }
    }
    var remote: Bool { canRegister && store?.api.community == true }
    var ready: Bool { allowed && authorized && account != nil && (!remote || registration?.account == account) }
    var summary: String {
        if denied { return "Blocked by system" }
        if !allowed { return "Off" }
        if !authorized { return "Permission needed" }
        if account == nil { return "Waiting for connection" }
        if !remote { return "While open" }
        if failure != nil { return "Retry" }
        if waitingForConnection { return "Waiting for connection" }
        if ready { return "On" }
        return "Connecting…"
    }

    // Used by stand-alone builds which do not have a cloud library.
    var localPreferences: WirePushPreferences = {
        guard let data = UserDefaults.standard.data(forKey: "wire.local.preferences"),
              let prefs = try? JSONDecoder().decode(WirePushPreferences.self, from: data), prefs.valid
        else { return WirePushPreferences() }
        return prefs
    }() {
        didSet { defaults.set(try? JSONEncoder().encode(localPreferences), forKey: "wire.local.preferences") }
    }

    func scene(_ store: NewsStore, active: Bool) async {
        self.store = store
        self.active = active
        if !active {
            diff = ForegroundWireDiff()
            retry?.cancel()
            return
        }
        deliverTap()
        await checkPermission()
    }

    func accountChanged() {
        diff = ForegroundWireDiff()
        testStatus = nil
        deliverTap()
        schedule()
    }

    private func checkPermission() async {
        let settings = await center.notificationSettings()
        denied = settings.authorizationStatus == .denied
        authorized = settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional
        lockScreenOff = authorized && settings.lockScreenSetting == .disabled
        schedule()
    }

    func setAllowed(_ enable: Bool) async {
        guard !requesting else { return }
        requesting = true
        defer { requesting = false }
        failure = nil
        testStatus = nil
        diff = ForegroundWireDiff()
        if enable {
            do {
                let settings = await center.notificationSettings()
                if settings.authorizationStatus == .notDetermined {
                    _ = try await center.requestAuthorization(options: [.alert, .sound])
                }
            } catch {
                failure = "Couldn’t request notification access. Try again."
                return
            }
        }
        allowed = enable
        defaults.set(enable, forKey: "wire.allow")
        if !enable {
            stopDelivery()
            center.removeAllDeliveredNotifications()
            pendingTap = nil
        }
        await checkPermission()
        if enable { editionChanged() }
    }

    func retryNow() async {
        failure = nil
        retrySeconds = 4
        await checkPermission()
    }

    func registered(_ data: Data) {
        requestedToken = false
        guard allowed && authorized && remote && !disconnecting, !data.isEmpty else { return }
        token = data.map { String(format: "%02x", $0) }.joined()
        schedule()
    }

    func registrationFailed() {
        requestedToken = false
        guard allowed && authorized && remote && !disconnecting else { return }
        token = nil
        failure = "Couldn’t connect to Apple notifications. We’ll retry."
        retryLater()
    }

    private func stopDelivery() {
        center.removePendingNotificationRequests(withIdentifiers: [testID])
        if canRegister && (registration != nil || requestedToken || registeredOnServer || token != nil) {
            UIApplication.shared.unregisterForRemoteNotifications()
        }
        requestedToken = false
        token = nil
        registration = nil
    }

    // Keep the app's random installation identifier out of iCloud backups and
    // separate from account credentials. The OS can rotate APNs tokens.
    private func installation() throws -> String {
        let key: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                  kSecAttrService as String: "com.example.onair.push",
                                  kSecAttrAccount as String: "installation"]
        var search = key
        search[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &item)
        if status == errSecSuccess, let data = item as? Data, let value = String(data: data, encoding: .utf8),
           UUID(uuidString: value) != nil { return value }
        guard status == errSecItemNotFound else { throw URLError(.userAuthenticationRequired) }
        let value = UUID().uuidString.lowercased()
        var record = key
        record[kSecValueData as String] = Data(value.utf8)
        record[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(record as CFDictionary, nil) == errSecSuccess else { throw URLError(.userAuthenticationRequired) }
        return value
    }

    private func disable(on api: NewsAPI) async throws {
        guard registeredOnServer, api.community, !api.readOnly, api.hasSession else { return }
        let _: NewsAPI.Receipt = try await api.call("push/device", "POST", ["installation": try installation(), "enabled": false])
        registeredOnServer = false
    }

    // Serialize opt-out with any pending registration before changing identity.
    // A later sign-in also atomically rebinds the installation on the server.
    func disconnect(from api: NewsAPI) async {
        guard api.community else { return }
        disconnecting = true
        retry?.cancel()
        stopDelivery()
        pendingTap = nil
        center.removeAllDeliveredNotifications()
        await worker?.value
        try? await disable(on: api)
        disconnecting = false
    }

    func schedule() {
        guard !disconnecting, active || !allowed else { return }
        retry?.cancel()
        needsUpdate = true
        guard worker == nil else { return }
        worker = Task {
            defer { worker = nil }
            while needsUpdate && !disconnecting {
                needsUpdate = false
                do { try await reconcile() }
                catch {
                    if disconnecting { return }
                    failure = allowed ? "Couldn’t sync this phone. We’ll retry." : "Waiting to remove this phone from news alerts."
                    retryLater()
                }
            }
        }
    }

    private func retryLater() {
        retry?.cancel()
        let delay = retrySeconds
        retrySeconds = min(60, retrySeconds * 2)
        retry = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            self?.schedule()
        }
    }

    private func reconcile() async throws {
        guard let store else { return }
        waitingForConnection = false
        guard allowed && authorized else {
            stopDelivery()
            try await disable(on: store.api)
            failure = nil
            return
        }
        guard remote else { return }
        guard let account = store.syncKey else {
            waitingForConnection = true
            return
        }
        guard let token else {
            if !requestedToken {
                requestedToken = true
                UIApplication.shared.registerForRemoteNotifications()
            }
            return
        }
        let binding = BindingInfo(account: account, token: token, zone: TimeZone.current.identifier)
        if registration == binding { return }
        let device = try installation()
        // Also clean up a successful write if the response was lost.
        registeredOnServer = true
        let _: NewsAPI.Receipt = try await store.api.call("push/device", "POST", [
            "installation": device, "enabled": true, "platform": "ios", "token": token,
            "timeZone": binding.zone, "environment": environment
        ])
        guard !disconnecting && allowed && authorized && self.token == token && store.syncKey == account else { return }
        registration = binding
        retrySeconds = 4
        failure = nil
    }

    private var account: String? {
        guard let store else { return nil }
        return store.api.community ? store.syncKey : "local"
    }

    func present(_ notice: WireNotice) -> Bool {
        guard let store, allowed && authorized else { return false }
        return notice.canPresent(to: account, preferences: store.library?.push ?? localPreferences,
                                 interests: store.interests, now: Date())
    }

    func open(_ notice: WireNotice) {
        pendingTap = notice
        deliverTap()
    }

    func deliverTap() {
        // Wait for the user to finish composing before opening a different tab.
        guard active, let store, !store.composing, let account, let notice = pendingTap else { return }
        pendingTap = nil
        guard notice.account == account, allowed else { return }
        store.panel = nil
        store.select(.live)
        store.wireTarget = notice.id
    }

    func sendTest() async {
        guard ready, !sendingTest, let account, let store else { return }
        sendingTest = true
        defer { sendingTest = false }
        testStatus = nil
        do {
            if remote {
                let _: NewsAPI.Receipt = try await store.api.call("push/test", "POST", ["installation": try installation()])
                testStatus = "Test sent to this phone."
            } else {
                let content = UNMutableNotificationContent()
                content.title = "onAir · Local test"
                content.body = "On-device notifications work. Tap to open 24h Live."
                content.sound = .default
                content.userInfo = ["kind": "wire", "priority": "test", "account": account]
                try await center.add(UNNotificationRequest(identifier: testID, content: content,
                                                          trigger: UNTimeIntervalNotificationTrigger(timeInterval: 8, repeats: false)))
                testStatus = "Local test scheduled. Lock this phone within 8 seconds."
            }
        } catch {
            testStatus = "Couldn’t send the test. Check notification access and try again."
        }
    }

    func editionChanged() {
        guard active, !remote, allowed && authorized, let store, let account, store.online == true else { return }
        let now = Date()
        let candidates = diff.update(store.wire, now: now)
        for row in candidates {
            let article = row.report
            guard let priority = article.priority else { continue }
            let fields = ["kind": "wire", "priority": priority, "account": account, "id": row.id, "topic": article.topic,
                          "expiresAt": NewsDate.full.string(from: now.addingTimeInterval(300))]
            guard let notice = WireNotice(fields), present(notice) else { continue }
            let content = UNMutableNotificationContent()
            content.title = (article.breaking ? "⚡ Breaking news" : "Important news") + " · " + article.byline
            content.body = article.title
            content.sound = .default
            content.threadIdentifier = "newsman.wire"
            content.userInfo = fields
            diff.markDelivered(row.id)
            center.add(UNNotificationRequest(identifier: "wire." + row.id, content: content, trigger: nil)) { _ in }
        }
    }
}
