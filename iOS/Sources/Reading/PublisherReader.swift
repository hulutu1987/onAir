import Foundation
import WebKit

/// Deliberately independent from the community session and the user's browser.
/// Only the HTTPS document itself is fetched. Everything else stays offline.
private final class PublisherDownload: NSObject, URLSessionTaskDelegate {
    let page: ReportAddress
    init(_ page: ReportAddress) { self.page = page }

    struct HTML: Sendable {
        let data: Data
        let url: URL
        let encoding: String
    }
    enum Failure: Error { case restricted, unavailable }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        guard let address = request.url, PublisherPage.allows(address, domains: page.domains),
              request.httpMethod == "GET", task.countOfBytesReceived == 0 else {
            completionHandler(nil)
            return
        }
        completionHandler(Self.request(address))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let trust = challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
        completionHandler(trust ? .performDefaultHandling : .cancelAuthenticationChallenge, nil)
    }

    private static func request(_ url: URL) -> URLRequest {
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 9)
        request.httpShouldHandleCookies = false
        request.setValue("onAir/1.0 (article reader)", forHTTPHeaderField: "User-Agent")
        request.setValue("text/html,application/xhtml+xml", forHTTPHeaderField: "Accept")
        return request
    }

    func document() async throws -> HTML {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForResource = 13
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (bytes, raw) = try await session.bytes(for: Self.request(page.url))
        guard let response = raw as? HTTPURLResponse, let final = response.url,
              PublisherPage.allows(final, domains: page.domains) else { throw Failure.unavailable }
        let policy = response.value(forHTTPHeaderField: "X-Robots-Tag")
        if [401, 402, 403, 429, 451].contains(response.statusCode)
            || PublisherPage.restrictedByPublisher(policy) {
            throw Failure.restricted
        }
        let limit = 4 * 1024 * 1024
        guard response.statusCode == 200, ["text/html", "application/xhtml+xml"].contains(response.mimeType),
              response.expectedContentLength <= limit else { throw Failure.unavailable }
        var data = Data()
        for try await byte in bytes {
            if data.count.isMultiple(of: 32_768) { try Task.checkCancellation() }
            guard data.count < limit else { throw Failure.unavailable }
            data.append(byte)
        }
        try Task.checkCancellation()
        guard !data.isEmpty else { throw Failure.unavailable }
        // Use the publisher's declared encoding when available. Some Chinese
        // sites declare GBK inside the document instead of in the HTTP header.
        let header = String(decoding: data.prefix(4096), as: UTF8.self).lowercased()
        let encoding = response.textEncodingName
            ?? (header.range(of: #"charset\s*=\s*["']?gb(2312|k|18030)"#, options: .regularExpression) == nil ? "utf-8" : "gb18030")
        return HTML(data: data, url: final, encoding: encoding)
    }
}

/// The WebView is never attached to the UI. The publisher cannot execute
/// JavaScript, load subresources or navigate. Only the signed reader expression
/// can run, in an isolated content world, without any native message handler.
@MainActor final class PublisherReader: NSObject, WKNavigationDelegate {
    private static let script = Bundle.main.url(forResource: "OnAirReader", withExtension: "js")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }
    private static let rules: Task<WKContentRuleList?, Never> = Task { @MainActor in
        let policy = #"""
        [{"trigger":{"url-filter":".*","resource-type":["image","style-sheet","script","font","raw",
            "svg-document","media","popup","ping","websocket","fetch","other"]},"action":{"type":"block"}}]
        """#
        return try? await WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: "onair.reader.offline.v1", encodedContentRuleList: policy)
    }

    private var browser: WKWebView?
    private var target: URL?
    private var pending: CheckedContinuation<String?, Never>?
    private var deadline: Task<Void, Never>?
    private var initial = true

    func load(_ article: PublisherPage) async -> ArticleRead {
        await article.read { report in
            // Each attempt gets its own WebKit navigation, deadline and ephemeral session.
            let reader = report == article.primary ? self : PublisherReader()
            return await reader.load(report, for: article)
        }
    }

    private func load(_ report: ReportAddress, for article: PublisherPage) async -> ArticleRead {
        guard Self.script != nil, let rules = await Self.rules.value, !Task.isCancelled else { return .unavailable }
        do {
            let html = try await PublisherDownload(report).document()
            try Task.checkCancellation()
            let value = await withTaskCancellationHandler {
                await withCheckedContinuation { continuation in
                    pending = continuation
                    guard !Task.isCancelled else { finish(nil); return }
                    let config = WKWebViewConfiguration()
                    config.websiteDataStore = .nonPersistent()
                    config.defaultWebpagePreferences.allowsContentJavaScript = false
                    config.preferences.javaScriptCanOpenWindowsAutomatically = false
                    config.mediaTypesRequiringUserActionForPlayback = .all
                    config.userContentController.add(rules)
                    let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: config)
                    browser = view
                    target = html.url
                    view.navigationDelegate = self
                    deadline = Task { [weak self] in
                        do { try await Task.sleep(for: .seconds(7)) } catch { return }
                        self?.finish(nil)
                    }
                    view.load(html.data, mimeType: "text/html", characterEncodingName: html.encoding, baseURL: html.url)
                }
            } onCancel: {
                Task { @MainActor in self.finish(nil) }
            }
            try Task.checkCancellation()
            guard let value else { return .unavailable }
            return article.result(value, for: report)
        } catch PublisherDownload.Failure.restricted { return .restricted }
        catch { return .unavailable }
    }

    private func finish(_ value: String?) {
        guard let pending else { return }
        self.pending = nil
        deadline?.cancel()
        deadline = nil
        browser?.navigationDelegate = nil
        browser?.stopLoading()
        browser = nil
        pending.resume(returning: value)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard initial, webView === browser, action.targetFrame?.isMainFrame == true,
              action.request.url == target, action.navigationType == .other, !action.shouldPerformDownload else {
            decisionHandler(.cancel)
            return
        }
        initial = false
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === browser, webView.url == target, let script = Self.script else { finish(nil); return }
        webView.evaluateJavaScript(script, in: nil, in: .defaultClient) { [weak self] result in
            self?.finish((try? result.get()) as? String)
        }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(nil) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(nil) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finish(nil) }
}
