import Foundation

extension ReaderChecks {
    @MainActor
    static func checkRouting() async throws {
        let service = "https://onair-community.routing-test.workers.dev"
        let other = "https://onair-global.routing-test.workers.dev"
        let base = URL(string: service)!
        var t: TimeInterval = 100
        let gateway = CommunityRouting(base: base, signedOrigin: service, ticket: "reader-test", clock: { t })!
        precondition(gateway.global.absoluteString == other)
        for address in ["https://other.workers.dev", other, "https://example.org", service + ".invalid",
                        service + ":8443", service + "/library", service + "?key=1", service + "#x",
                        service.replacingOccurrences(of: "https://", with: "http://")] {
            let candidate = URL(string: address)!
            precondition(CommunityRouting(base: candidate, signedOrigin: service, ticket: "test") == nil)
            precondition(CommunityRouting(base: candidate, signedOrigin: address, ticket: "test") == nil)
        }
        let cover = "safe-" + String(repeating: "f", count: 64)
        for path in ["edition.json", "edition/updatedAt.json", "photos/" + cover + ".json"] {
            let req = try gateway.publicRequest(path: path)
            precondition(req.value(forHTTPHeaderField: "Authorization") == nil)
            precondition(req.value(forHTTPHeaderField: "X-Newsman-Preview") == "reader-test")
            precondition(req.url?.absoluteString == other + "/" + path)
            var forbidden = URLRequest(url: base.appendingPathComponent(path))
            forbidden.setValue("Bearer test", forHTTPHeaderField: "Authorization")
            do {
                _ = try await gateway.run(forbidden) { _ in preconditionFailure("Authenticated public request") }
                preconditionFailure()
            } catch { precondition((error as? URLError)?.code == .badURL) }
        }
        for path in ["session", "../edition.json", "//example.org", "library", "photos/user.json", "edition.json?q"] {
            precondition((try? gateway.publicRequest(path: path)) == nil)
        }
        print("Passed signed gateway, custom origin isolation and account-free public mirror requests.")

        var feed = URLRequest(url: base.appendingPathComponent("feed"))
        feed.setValue("Bearer test", forHTTPHeaderField: "Authorization")
        let etag = "W/\"feed-" + String(repeating: "b", count: 64) + "\""
        feed.setValue(etag, forHTTPHeaderField: "If-None-Match")
        let session = UUID()
        let known = CommunityValidator(tag: etag, account: "reader", libraryRevision: 5, session: session)!
        func reply(_ req: URLRequest, _ code: Int, tag: String? = nil) -> HTTPURLResponse {
            HTTPURLResponse(url: req.url!, statusCode: code, httpVersion: nil,
                            headerFields: tag.map { ["ETag": $0] })!
        }
        var seen = [String]()
        let (_, response) = try await gateway.run(feed) { request in
            seen.append(request.url!.absoluteString)
            precondition(request.value(forHTTPHeaderField: "If-None-Match") == etag)
            precondition(request.value(forHTTPHeaderField: "Authorization") == "Bearer test")
            if seen.count == 1 { throw URLError(.timedOut) }
            return (Data(), reply(request, 304, tag: etag))
        }
        precondition(seen == [service + "/feed", other + "/feed"])
        precondition(known.matches(response) && !known.matches(reply(feed, 304, tag: "different")))
        precondition(!known.matches(reply(feed, 200, tag: etag)))
        for candidate in [nil, "", "*", "W/\"other\"", etag + "\r\nX: y"] {
            precondition(CommunityValidator(tag: candidate, account: "reader", libraryRevision: 5, session: session) == nil)
        }
        precondition(CommunityValidator(tag: etag, account: "", libraryRevision: nil, session: session) == nil)
        precondition(gateway.order(.community) == [.global, .primary])
        print("Passed primary timeout, secondary read, weak validator and empty 304 response checks.")

        for method in ["POST", "DELETE", "PUT"] {
            var write = URLRequest(url: base.appendingPathComponent("library"))
            write.httpMethod = method
            let target = gateway.order(.community)[0]
            seen = []
            let (_, result) = try await gateway.run(write) { req in
                seen.append(req.url!.absoluteString)
                return (Data(), reply(req, 503))
            }
            precondition(seen == [(target == .global ? other : service) + "/library"] && result.statusCode == 503)
            t += 1
        }
        var upload = URLRequest(url: base.appendingPathComponent("stories"))
        upload.httpMethod = "POST"
        upload.httpBody = Data("{}".utf8)
        seen = []
        do {
            _ = try await gateway.run(upload) { req in
                seen.append(req.url!.absoluteString)
                throw URLError(.networkConnectionLost)
            }
            preconditionFailure()
        } catch {
            precondition(seen.count == 1 && (error as? URLError)?.code == .networkConnectionLost)
        }
        print("Passed interrupted publication without replay and rejection of authenticated mirror requests.")
        t += 31
        precondition(gateway.order(.community) == [.primary, .global])
        for code in [301, 302, 400, 401, 403, 404, 409, 429] {
            seen = []
            let (_, result) = try await gateway.run(feed) { req in
                seen.append(req.url!.absoluteString)
                return (Data(), reply(req, code))
            }
            precondition(seen == [service + "/feed"] && result.statusCode == code)
        }
        var attempts = 0
        do {
            _ = try await gateway.run(feed) { _ in attempts += 1; throw URLError(.serverCertificateUntrusted) }
            preconditionFailure()
        } catch { precondition(attempts == 1) }
        seen = []
        _ = try await gateway.run(feed) { req in
            seen.append(req.url!.absoluteString)
            return (Data(), reply(req, 502))
        }
        precondition(seen == [service + "/feed", other + "/feed"])
        let ws = try gateway.events(.global, token: "test")
        precondition(ws.url?.scheme == "wss" && ws.url?.host == gateway.global.host && ws.url?.path == "/events")
        gateway.outcome(.primary, .events, failed: true)
        precondition(gateway.order(.events) == [.global, .primary])
        print("Passed write non-replay, recovery, terminal status, TLS, dual failure and WSS routing checks.")

        var image = URLRequest(url: base.appendingPathComponent("media/" + cover))
        image.setValue("Bearer unwanted", forHTTPHeaderField: "Authorization")
        seen = []
        do {
            _ = try await gateway.run(image) { req in
                precondition(req.value(forHTTPHeaderField: "Authorization") == nil)
                seen.append(req.url!.host!)
                return (Data([0xff,0xd8,0xff,0x00]), reply(req, 200))
            }
            preconditionFailure()
        } catch {
            precondition((error as? URLError)?.code == .cannotDecodeContentData)
            precondition(seen == [gateway.global.host!, base.host!])
        }
        print("Passed edge-first cover reads and corrupt-image rejection across both addresses.")

        let now = Date().addingTimeInterval(-10)
        let stamp = NewsDate.full.string(from: now)
        let item = try story(["publishedAt": stamp, "kind": "media", "url": "https://example.org/world"])
        let sample = Feed(revision: nil, editionOrigin: "live", editionStatus: nil, platforms: nil,
                          top: [item], stories: [item], wire: [], me: .guest, updatedAt: stamp)
        let bytes = try JSONEncoder().encode(sample)
        let payload = String(decoding: bytes, as: UTF8.self)
        let edition = CloudNews.Edition(updatedAt: stamp, payload: payload, digest: LibraryDraft.digest(bytes))
        let checked = try CloudNews.validate(edition, minimum: now.addingTimeInterval(-1), requireDigest: true)
        precondition(checked.updatedAt == stamp)
        let legacy = CloudNews.Edition(updatedAt: stamp, payload: payload, digest: nil)
        let accepted = try CloudNews.validate(legacy, minimum: nil, requireDigest: false)
        precondition(accepted.updatedAt == stamp && accepted.hiddenMediaIDs == nil)
        var withExclusions = sample
        withExclusions.hiddenMediaIDs = ["feed-" + String(repeating: "a", count: 24)]
        withExclusions.dismissedIDs = ["feed-" + String(repeating: "b", count: 24)]
        withExclusions.supportsDismissals = true
        let roundTrip = try JSONDecoder().decode(Feed.self, from: JSONEncoder().encode(withExclusions))
        precondition(roundTrip.supportsDismissals == true && roundTrip.dismissedIDs == withExclusions.dismissedIDs)
        let accountBytes = try JSONEncoder().encode(withExclusions)
        let accountEdition = CloudNews.Edition(updatedAt: stamp, payload: String(decoding: accountBytes, as: UTF8.self),
                                               digest: LibraryDraft.digest(accountBytes))
        precondition((try? CloudNews.validate(accountEdition, minimum: nil, requireDigest: true)) == nil)
        precondition(roundTrip.hiddenMediaIDs == withExclusions.hiddenMediaIDs)
        let privateFeed = Feed(revision: nil, editionOrigin: "live", editionStatus: nil, platforms: nil,
                               top: [], stories: [try original()], wire: [], me: .guest, updatedAt: stamp)
        let privateBytes = try JSONEncoder().encode(privateFeed)
        let polluted = CloudNews.Edition(updatedAt: stamp, payload: String(decoding: privateBytes, as: UTF8.self),
                                         digest: LibraryDraft.digest(privateBytes))
        precondition((try? CloudNews.validate(polluted, minimum: nil, requireDigest: true)) == nil)
        print("Passed optional hidden IDs, legacy Firebase publication and public creator-content rejection.")
        precondition((try? CloudNews.validate(edition, minimum: now.addingTimeInterval(1), requireDigest: true)) == nil)
        for digest in [nil, "invalid"] {
            let altered = CloudNews.Edition(updatedAt: stamp, payload: payload, digest: digest)
            precondition((try? CloudNews.validate(altered, minimum: nil, requireDigest: true)) == nil)
        }
        let mixed = CloudNews.Edition(updatedAt: "older", payload: payload, digest: edition.digest)
        precondition((try? CloudNews.validate(mixed, minimum: nil, requireDigest: true)) == nil)
        print("Passed mirror digest, timestamp consistency and rollback protection checks.")
    }
}
