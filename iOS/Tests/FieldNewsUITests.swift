import XCTest

@MainActor
final class FieldNewsUITests: XCTestCase {
    private let app = XCUIApplication()
    private func launch(_ port: Int) {
        continueAfterFailure = false
        app.launchArguments = [
            "-service", "http://127.0.0.1:\(port)",
        ]
        app.launch()
        XCTAssertTrue(app.buttons["rank.1"].waitForExistence(timeout: 12))
    }
    private func shot(_ name: String) {
        Thread.sleep(forTimeInterval: 0.45)
        let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }
    private func tap(_ id: String, file: StaticString = #filePath, line: UInt = #line) {
        let button = app.buttons[id].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 6), "Missing \(id)", file: file, line: line)
        button.tap()
    }
    private func prefix(_ name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", name)).firstMatch
    }
    private func field(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }
    private func back() { app.navigationBars.buttons.firstMatch.tap() }
    private func assertNoRating(file: StaticString = #filePath, line: UInt = #line) {
        for identifier in ["review.status", "review.yes", "review.no", "rating.close", "article.rate"] {
            XCTAssertFalse(field(identifier).exists, identifier, file: file, line: line)
        }
        XCTAssertFalse(prefix("vote.yes.").exists, file: file, line: line)
        XCTAssertFalse(prefix("vote.no.").exists, file: file, line: line)
    }
    private func checkLive() {
        XCTAssertFalse(app.buttons["tab.Saved"].exists)
        tap("tab.24h Live")
        XCTAssertTrue(field("wire.auto").waitForExistence(timeout: 6))
        XCTAssertTrue(field("wire.refresh").exists)
        XCTAssertFalse(prefix("save.").exists)
        XCTAssertFalse(app.buttons["comment.record"].exists)
        XCTAssertFalse(app.buttons["article.share"].exists)
        assertNoRating()
    }

    #if !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
    /// Run alone on the paired phone. Do not use any of the simulator fixture accounts.
    func testPhysicalReader() {
        continueAfterFailure = false
        let monitor = addUIInterruptionMonitor(withDescription: "onAir local network") { alert in
            let text = ([alert.label] + alert.staticTexts.allElementsBoundByIndex.map(\.label))
                .joined(separator: " ").lowercased()
            guard text.contains("onAir"),
                ["local network", "本地网络", "局域网", "區域網路"].contains(where: text.contains)
            else { return false }
            for name in ["Allow", "OK", "允许", "好", "允許"] where alert.buttons[name].exists {
                alert.buttons[name].tap()
                return true
            }
            return false
        }
        defer { removeUIInterruptionMonitor(monitor) }
        app.launch()
        XCTAssertTrue(app.staticTexts["onAir"].waitForExistence(timeout: 15))
        tap("Refresh stories")
        XCTAssertTrue(app.buttons["rank.1"].waitForExistence(timeout: 10))
        let date = app.staticTexts.matching(NSPredicate(format: "identifier BEGINSWITH 'published.'")).firstMatch
        XCTAssertTrue(date.waitForExistence(timeout: 6))
        assertNoRating()
        shot("phonehome")
        tap("rank.1")
        XCTAssertTrue(app.buttons["article.original"].waitForExistence(timeout: 8))
        assertNoRating()
        let language = field("article.language")
        XCTAssertTrue(language.waitForExistence(timeout: 15))
        shot("phonearticle")
        if language.label == "Show original" {
            language.tap()
            XCTAssertTrue(language.wait(for: \.label, toEqual: "Show translation", timeout: 5))
            shot("phoneoriginal")
            language.tap()
        }
        tap("article.share")
        for id in ["share.card", "share.image", "share.permalink"] {
            XCTAssertTrue(field(id).waitForExistence(timeout: 10), id)
        }
        shot("phonesharing")
        tap("share.close")
        app.swipeUp()
        assertNoRating()
        shot("phonecoverage")
        back()
        tap("tab.Interests")
        XCTAssertTrue(app.buttons["source.filter"].waitForExistence(timeout: 6))
        shot("phoneinterests")
        tap("edit.interests")
        XCTAssertTrue(app.buttons["topic.World"].waitForExistence(timeout: 6))
        shot("phonetopics")
        tap("Cancel")
        checkLive()
        XCTAssertTrue(prefix("wire.story.").waitForExistence(timeout: 10))
        shot("phonewire")
        tap("tab.Profile")
        tap("open.saved")
        XCTAssertTrue(app.navigationBars["Saved"].waitForExistence(timeout: 6))
        assertNoRating()
        back()
        let service = app.buttons.matching(NSPredicate(format: "label CONTAINS 'News service'")).firstMatch
        XCTAssertTrue(service.waitForExistence(timeout: 5))
        if !service.isHittable { app.swipeUp() }
        let connected = ["Connected", "Cloud edition", "Cloud fallback"].contains(where: service.label.contains)
        shot(connected ? "phoneconnected" : "phonecheckconnection")
        if !app.buttons["open.settings"].isHittable { app.swipeDown() }
        tap("open.settings")
        XCTAssertTrue(field("settings.translation").waitForExistence(timeout: 6))
        XCTAssertTrue(field("settings.comments").exists)
        shot("phonesettings")
        tap("Done")
        tap("tab.Write")
        for id in ["composer.format.short", "composer.format.medium", "composer.format.long",
                   "composer.title", "composer.body"] {
            XCTAssertTrue(field(id).waitForExistence(timeout: 6), id)
        }
        // Do not retain a screenshot of any restored manuscript.
        if app.staticTexts["Autosave on"].exists { shot("phonecomposer") }
        tap("Save draft and close")
        tap("tab.Home")
        XCTAssertTrue(app.buttons["rank.1"].waitForExistence(timeout: 6))
        shot("phoneend")
    }
    #endif

    #if targetEnvironment(simulator) && NEWSMAN_CLOUD_QA
    // Run on an isolated simulator with a provisioned cloud edition and an unreachable default server.
    func testCloudReader() {
        continueAfterFailure = false
        app.launch()
        let fallback = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Cloud fallback'")).firstMatch
        XCTAssertTrue(fallback.waitForExistence(timeout: 35))
        XCTAssertTrue(app.buttons["rank.1"].waitForExistence(timeout: 5))
        XCTAssertFalse(prefix("vote.yes.").exists)
        XCTAssertFalse(prefix("vote.no.").exists)
        XCTAssertFalse(app.buttons["edition.reconnect"].exists)
        Thread.sleep(forTimeInterval: 2)
        shot("cloud-home")
        tap("edition.settings")
        XCTAssertTrue(app.staticTexts["Last synced"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Stories collected"].exists)
        shot("cloud-sources")
        tap("Done")
        tap("rank.1")
        XCTAssertTrue(field("article.original").waitForExistence(timeout: 8))
        assertNoRating()
        XCTAssertTrue(app.buttons["article.share"].exists)
        shot("cloud-article")
        let save = prefix("save.")
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        let bookmarkID = save.identifier
        let added = save.label == "Save story"
        if added { save.tap() }
        app.swipeUp()
        XCTAssertTrue(field("article.readOnly").waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["comment.record"].exists)
        XCTAssertFalse(app.buttons["Repost to Interests"].exists)
        XCTAssertFalse(prefix("vote.yes.").exists)
        shot("cloud-review")
        back()
        tap("tab.Interests")
        XCTAssertTrue(app.buttons["source.filter"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["share.link"].exists)
        shot("cloud-interests")
        tap("tab.Profile")
        XCTAssertTrue(app.buttons["open.service"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["open.profile"].exists)
        XCTAssertFalse(app.buttons["open.supervisor"].exists)
        shot("cloud-profile")
        tap("open.service")
        let toggle = app.switches["service.cloud"].firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        XCTAssertEqual(toggle.value as? String, "0")
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.5)).tap()
        XCTAssertTrue(app.staticTexts["service.connection"].firstMatch.wait(for: \.label, toEqual: "Cloud edition", timeout: 30))
        shot("cloud-service")
        tap("Done")
        tap("tab.Write")
        let title = field("composer.title")
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        let draft = "Test draft on this device"
        if title.value as? String != draft {
            title.tap()
            title.typeText(draft)
        }
        tap("Preview")
        XCTAssertTrue(app.buttons["Save draft"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["Publish"].exists)
        XCTAssertFalse(app.buttons["Save draft and verify"].exists)
        tap("Save draft")
        XCTAssertTrue(app.buttons["tab.Home"].waitForExistence(timeout: 6))
        app.terminate()
        app.launch()
        let manual = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Cloud edition'")).firstMatch
        XCTAssertTrue(manual.waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["rank.1"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["edition.reconnect"].waitForNonExistence(timeout: 30))
        shot("cloud-relaunch")
        tap("tab.Write")
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        tap("Preview")
        XCTAssertTrue(app.staticTexts[draft].waitForExistence(timeout: 6))
        tap("Save draft")
        tap("tab.Profile")
        tap("open.saved")
        XCTAssertTrue(app.buttons[bookmarkID].waitForExistence(timeout: 6))
        if added { tap(bookmarkID) }
        back()
        tap("tab.Home")
        tap("edition.service")
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        XCTAssertEqual(toggle.value as? String, "1")
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.5)).tap()
        XCTAssertTrue(app.staticTexts["service.connection"].firstMatch.wait(for: \.label, toEqual: "Cloud fallback", timeout: 35))
        tap("Done")
        XCTAssertTrue(fallback.waitForExistence(timeout: 5))
        app.terminate()
        launch(18793)
        XCTAssertTrue(app.buttons["edition.reconnect"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Included archive'")).firstMatch.exists)
        XCTAssertFalse(fallback.exists)
        shot("custom-archive")
    }
    #endif

    func testActiveSupervisor() {
        launch(18794)
        tap("tab.Profile")
        tap("open.supervisor")
        XCTAssertTrue(app.staticTexts["Active"].waitForExistence(timeout: 8))
        shot("active")
        let original = prefix("supervisor.story.")
        for _ in 0..<5 {
            if original.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(original.isHittable)
        original.tap()
        if !field("rating.close").waitForExistence(timeout: 3) { tap("article.rate") }
        let target = app.buttons["review.yes"]
        for _ in 0..<4 {
            if target.isHittable { break }
            app.swipeUp()
        }
        tap("review.yes")
        tap("Confirm True")
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Weighted score'")).firstMatch
                .waitForExistence(timeout: 7))
        shot("judgment")
    }

    func testReaderAndTopics() {
        launch(18791)
        assertNoRating()
        let save = prefix("save.")
        if save.label != "Remove bookmark" { save.tap() }
        tap("rank.1")
        XCTAssertTrue(app.buttons["article.original"].waitForExistence(timeout: 5))
        assertNoRating()
        shot("article")
        back()
        tap("tab.Profile")
        tap("open.saved")
        XCTAssertTrue(prefix("save.").waitForExistence(timeout: 4))
        assertNoRating()
        prefix("save.").tap()
        back()
        checkLive()
        tap("tab.Interests")
        tap("edit.interests")
        if app.buttons["Select all"].exists { tap("Select all") }
        tap("Clear")
        tap("topic.World")
        tap("topic.Tech")
        tap("topic.Culture")
        shot("categories")
        tap("Save")
        tap("Tech")
        XCTAssertTrue(prefix("story.row.").waitForExistence(timeout: 4))
        assertNoRating()
        shot("interests")
        tap("edit.interests")
        tap("Select all")
        tap("Save")
        tap("tab.Profile")
        tap("open.profile")
        XCTAssertTrue(app.buttons["Submit for review"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Submit for review"].isEnabled)
        shot("verification")
    }

    func testRateOnlyOriginal() {
        launch(18791)
        tap("tab.Interests")
        tap("source.filter")
        tap("source.Creators")
        let row = prefix("story.row.post-")
        XCTAssertTrue(row.waitForExistence(timeout: 6))
        assertNoRating()
        row.tap()
        tap("rating.close")
        XCTAssertTrue(app.buttons["article.rate"].waitForExistence(timeout: 5))
        back()
        row.tap()
        XCTAssertTrue(app.buttons["article.rate"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["rating.close"].exists)
        tap("article.rate")
        let yes = prefix("vote.yes.")
        let no = prefix("vote.no.")
        XCTAssertTrue(yes.waitForExistence(timeout: 5))
        yes.tap()
        XCTAssertTrue(yes.wait(for: \.isSelected, toEqual: true, timeout: 5))
        no.tap()
        XCTAssertTrue(no.wait(for: \.isSelected, toEqual: true, timeout: 5))
        tap("rating.close")
        back()
        row.tap()
        XCTAssertTrue(app.buttons["article.rate"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["rating.close"].exists)
    }

    func testCreator() {
        launch(18792)
        tap("tab.Profile")
        XCTAssertTrue(app.staticTexts["Creator points"].waitForExistence(timeout: 4))
        shot("creator")
        tap("tab.Write")
        tap("composer.format.medium")
        tap("composer.format.long")
        tap("composer.format.short")
        shot("composer")
        let title = field("composer.title")
        let body = field("composer.body")
        title.tap()
        title.typeText("Community book exchange")
        body.tap()
        body.typeText("A neighbourhood reading club met at the library. " + String(UUID().uuidString.prefix(6)))
        tap("Save draft and close")
        tap("tab.Write")
        XCTAssertTrue(field("composer.title").waitForExistence(timeout: 6))
        tap("Preview")
        XCTAssertTrue(app.staticTexts["Community book exchange"].waitForExistence(timeout: 5))
        tap("Publish")
        tap("Confirm and publish")
        XCTAssertTrue(app.navigationBars["Story"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Community book exchange"].exists)
        assertNoRating()
        shot("published")
        back()
        tap("tab.Home")
        tap("rank.1")
        for _ in 0..<5 {
            if app.buttons["Repost to Interests"].isHittable || app.buttons["Reposted"].isHittable { break }
            app.swipeUp()
        }
        if app.buttons["Repost to Interests"].exists {
            tap("Repost to Interests")
            tap("Confirm repost")
        }
        XCTAssertTrue(app.buttons["Reposted"].waitForExistence(timeout: 6))
        back()
        tap("tab.Profile")
        XCTAssertTrue(app.staticTexts["55"].waitForExistence(timeout: 5))
        shot("points")
        tap("points.details")
        XCTAssertTrue(app.staticTexts["Original stories"].waitForExistence(timeout: 6))
        shot("pointdetails")
        XCTAssertEqual(field("quota.originals").value as? String, "1 of 3 used")
        XCTAssertEqual(field("quota.shares").value as? String, "1 of 10 used")
        tap("Done")
        tap("tab.Interests")
        let repost = prefix("story.row.share-")
        XCTAssertTrue(repost.waitForExistence(timeout: 6))
        repost.tap()
        XCTAssertTrue(app.navigationBars["Story"].waitForExistence(timeout: 6))
        assertNoRating()
        back()
        tap("share.link")
        XCTAssertTrue(field("share.url").waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["share.submit"].isEnabled)
        shot("share")
        let url = field("share.url")
        url.tap()
        url.typeText("https://x.com/desk/status/12345678")
        let handle = field("share.handle")
        handle.tap()
        handle.typeText("@desk")
        let checked = app.switches["share.checked"].firstMatch
        checked.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.5)).tap()
        let headline = field("share.title")
        headline.tap()
        headline.typeText("Morning report")
        let summary = field("share.summary")
        summary.tap()
        summary.typeText("A test summary for the local edition.")
        tap("share.submit")
        tap("Confirm share")
        XCTAssertTrue(app.navigationBars["Story"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["Morning report"].exists)
        XCTAssertTrue(app.buttons["article.original"].exists)
        assertNoRating()
        shot("shared")
        back()
        tap("tab.Profile")
        XCTAssertTrue(app.staticTexts["60"].waitForExistence(timeout: 5))
    }

    func testGuestVerificationGate() {
        launch(18791)
        tap("tab.Write")
        tap("Preview")
        XCTAssertFalse(app.buttons["Publish"].exists)
        tap("Save draft and verify")
        XCTAssertTrue(app.navigationBars["Creator verification"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["Submit for review"].isEnabled)
    }

    func testSourcesAndDates() {
        launch(18791)
        XCTAssertTrue(app.staticTexts["onAir"].waitForExistence(timeout: 5))
        let date = app.staticTexts.matching(NSPredicate(format: "identifier BEGINSWITH 'published.'")).firstMatch
        XCTAssertTrue(date.waitForExistence(timeout: 5))
        XCTAssertNotNil(
            date.label.range(
                of: #"[A-Z][a-z]{2} [0-9]{1,2}, [0-9]{4} · [0-9]{2}:[0-9]{2}"#, options: .regularExpression))
        tap("edition.settings")
        let language = app.switches["edition.english"].firstMatch
        XCTAssertTrue(language.waitForExistence(timeout: 5))
        let control = language.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.5))
        if language.value as? String == "0" { control.tap() }
        shot("ranking")
        control.tap()
        XCTAssertEqual(language.value as? String, "0")
        control.tap()
        XCTAssertEqual(language.value as? String, "1")
        tap("Done")
        tap("tab.Interests")
        tap("source.filter")
        shot("sources")
        tap("source.Bluesky")
        XCTAssertTrue(prefix("story.row.").waitForExistence(timeout: 5))
        assertNoRating()
        shot("social")
        tap("share.link")
        XCTAssertTrue(app.navigationBars["Creator verification"].waitForExistence(timeout: 6))
    }

    func testDiscussionAndShares() {
        launch(18791)
        tap("rank.1")
        XCTAssertTrue(field("article.language").waitForExistence(timeout: 6))
        tap("article.share")
        for id in ["share.card", "share.image", "share.permalink"] {
            XCTAssertTrue(field(id).waitForExistence(timeout: 10), id)
        }
        shot("sharing")
        tap("share.close")
        assertNoRating()
        app.swipeUp()
        shot("coverage")
        let input = field("comment.text")
        for _ in 0..<5 {
            if input.isHittable && app.buttons["comment.record"].isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(input.isHittable)
        input.tap()
        input.typeText("Where can I find the full report?")
        tap("comment.post")
        XCTAssertTrue(app.staticTexts["Where can I find the full report?"].waitForExistence(timeout: 10))
        app.swipeUp()
        shot("discussion")
        prefix("comment.menu.").tap()
        tap("Delete")
        tap("Delete comment")
        XCTAssertTrue(app.staticTexts["Be the first to comment."].waitForExistence(timeout: 6))
    }
    func testSettingsAndSupervisor() {
        launch(18791)
        tap("tab.Profile")
        tap("open.settings")
        XCTAssertTrue(field("settings.translation").waitForExistence(timeout: 5))
        shot("settings")
        let comments = app.switches["settings.comments"].firstMatch
        let toggle = comments.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.5))
        toggle.tap()
        XCTAssertEqual(comments.value as? String, "0")
        toggle.tap()
        if !app.buttons["cache.clear"].isHittable { app.swipeUp() }
        tap("cache.clear")
        tap("Clear now")
        XCTAssertTrue(app.staticTexts["Cache cleared"].waitForExistence(timeout: 5))
        tap("Done")
        tap("open.supervisor")
        XCTAssertTrue(app.buttons["supervisor.apply"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["supervisor.apply"].isEnabled)
        shot("supervisor")
    }

    func testOffline() {
        launch(18793)
        XCTAssertTrue(app.staticTexts["onAir"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Offline edition · Reconnect"].waitForExistence(timeout: 10))
        shot("offline")
        tap("rank.1")
        XCTAssertTrue(app.buttons["article.original"].waitForExistence(timeout: 6))
        tap("article.share")
        for id in ["share.card", "share.image", "share.permalink"] {
            XCTAssertTrue(field(id).waitForExistence(timeout: 10), id)
        }
        shot("sharing")
        tap("share.close")
    }
}
