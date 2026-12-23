import SwiftUI
import WebKit

private enum PlayerPhase: Equatable {
    case loading, ready, playing, unavailable(String)
}

struct YouTubePlayback: View {
    let url: URL
    let reportID: String?
    @State private var phase = PlayerPhase.loading
    @State private var attempt = 0

    static func requested(_ id: String?) -> Bool {
        #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            guard let id, id.hasPrefix("feed-"), NewsLink(id: id) != nil else { return false }
            return ProcessInfo.processInfo.arguments.contains("-onair-youtube-check=" + id)
        #else
            return false
        #endif
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            switch phase {
            case .unavailable(let explanation):
                VStack(alignment: .leading, spacing: 12) {
                    Label("Video unavailable here", systemImage: "play.slash").font(.headline)
                    Text(explanation).font(.subheadline).foregroundStyle(.secondary)
                    Button("Retry player", systemImage: "arrow.clockwise") {
                        attempt += 1
                        phase = .loading
                    }.buttonStyle(.bordered)
                }.padding(16).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
            default:
                Color.clear.aspectRatio(16 / 9, contentMode: .fit).frame(minHeight: 208)
                    .overlay { EmbeddedPlayer(url: url, reportID: reportID, phase: $phase).id(attempt) }
                if phase == .loading {
                    ProgressView("Loading YouTube…").font(.caption).controlSize(.small)
                }
            }
        }
    }
}

private struct EmbeddedPlayer: UIViewRepresentable {
    let url: URL
    let reportID: String?
    @Binding var phase: PlayerPhase

    // Use the system WebView and YouTube's supported iframe event protocol.
    // The local parent is identified by the bundle ID. No reader, pairing,
    // cookie store or article URL is supplied to this third-party player.
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = .audio
        config.userContentController.add(context.coordinator, name: "playerState")
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.isOpaque = false
        guard let app = Bundle.main.bundleIdentifier?.lowercased(), let origin = URL(string: "https://" + app),
              url.host == "www.youtube-nocookie.com",
              url.lastPathComponent.wholeMatch(of: #/[a-zA-Z0-9_-]{11}/#) != nil else { return view }
        let html = """
        <!doctype html><html lang="en"><head>
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <meta name="referrer" content="strict-origin-when-cross-origin">
        <style>html,body,#clip{width:100%;height:100%;margin:0;border:0;overflow:hidden}</style>
        </head><body>
        <iframe id="clip" title="YouTube video" allowfullscreen allow="autoplay; encrypted-media; picture-in-picture"
          src="https://www.youtube-nocookie.com/embed/\(url.lastPathComponent)?playsinline=1&amp;enablejsapi=1&amp;origin=https%3A%2F%2F\(app)"></iframe>
        <script>
        let clipPlayer;
        function signal(event, value=0) {
          window.webkit.messageHandlers.playerState.postMessage({event, value});
        }
        function onYouTubeIframeAPIReady() {
          clipPlayer = new YT.Player('clip', {events:{
            onReady: e => signal('ready'),
            onStateChange: e => signal('state',e.data),
            onError: e => signal('error',e.data),
            onAutoplayBlocked: e => signal('blocked')
          }});
        }
        </script>
        <script src="https://www.youtube.com/iframe_api" onerror="signal('network')"></script>
        </body></html>
        """
        view.loadHTMLString(html, baseURL: origin)
        context.coordinator.start(view)
        return view
    }

    func makeCoordinator() -> Coordinator { Coordinator($phase, reportID: reportID) }
    func updateUIView(_ view: WKWebView, context: Context) {}
    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.stop()
        view.configuration.userContentController.removeScriptMessageHandler(forName: "playerState")
        view.navigationDelegate = nil
        view.pauseAllMediaPlayback()
        view.stopLoading()
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        @Binding var phase: PlayerPhase
        let reportID: String?
        weak var view: WKWebView?
        private var deadline: Task<Void, Never>?
        private var check: Task<Void, Never>?
        init(_ phase: Binding<PlayerPhase>, reportID: String?) {
            _phase = phase
            self.reportID = reportID
        }
        func start(_ view: WKWebView) {
            self.view = view
            timeout()
        }
        func stop() {
            deadline?.cancel()
            check?.cancel()
            view = nil
        }
        private func timeout() {
            deadline?.cancel()
            deadline = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(14)) } catch { return }
                self?.unavailable("timeout")
            }
        }
        private func unavailable(_ code: String) {
            guard view != nil else { return }
            deadline?.cancel()
            check?.cancel()
            switch code {
            case "101", "150": phase = .unavailable("The publisher limits embedded playback. Try watching on YouTube.")
            case "100": phase = .unavailable("The video may have been removed or made private.")
            default: phase = .unavailable("Try again or use the YouTube link below.")
            }
            record("unavailable", code: code)
        }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            if (error as? URLError)?.code != .cancelled { unavailable("network") }
        }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as? URLError)?.code != .cancelled { unavailable("network") }
        }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { unavailable("terminated") }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, let view, message.webView === view,
                  let item = message.body as? [String: Any], let event = item["event"] as? String else { return }
            let value = item["value"] as? Int ?? -1
            switch event {
            case "ready":
                deadline?.cancel()
                phase = .ready
                inspect(view)
            case "state" where value == 3: timeout()
            case "state" where [0, 1, 2, 5].contains(value):
                deadline?.cancel()
                phase = value == 1 ? .playing : .ready
            case "error": unavailable(String(value))
            case "network": unavailable("network")
            case "blocked":
                check?.cancel()
                record("gesture required")
            default: break
            }
        }

        private func record(_ event: String, code: String = "", seconds: Double = 0) {
            #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                guard let id = reportID, YouTubePlayback.requested(id), let view else { return }
                let stats = ["time": NewsDate.full.string(from: Date()), "id": id, "kind": "youtube",
                             "event": event, "code": code, "seconds": String(seconds),
                             "width": String(Int(view.bounds.width)), "height": String(Int(view.bounds.height))]
                let path = URL.cachesDirectory.appendingPathComponent("onAir-youtube-check.json")
                try? JSONEncoder().encode(stats).write(to: path, options: [.atomic, .completeFileProtection])
            #endif
        }

        // Only a developer-requested public report can initiate a short,
        // visible, muted playback check. Use documented player methods.
        private func inspect(_ view: WKWebView) {
            #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
                guard YouTubePlayback.requested(reportID), check == nil else { return }
                check = Task { [weak self, weak view] in
                    guard let self, let view else { return }
                    var started = false
                    // Allow a pair of active-display screenshots during a developer
                    // inspection. Ordinary launches never start this playback.
                    let motion = ProcessInfo.processInfo.arguments.contains("-onair-motion-check")
                    for _ in 0..<(motion ? 96 : 64) {
                        do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
                        guard let window = view.window, window.isKeyWindow,
                              window.windowScene?.activationState == .foregroundActive else { continue }
                        let bounds = view.convert(view.bounds, to: window)
                        let visible = window.bounds.intersection(bounds)
                        guard visible.width * visible.height > bounds.width * bounds.height * 0.6 else { continue }
                        if !started {
                            started = true
                            _ = try? await view.evaluateJavaScript("clipPlayer.mute(); clipPlayer.playVideo(); void 0")
                        }
                        if phase == .playing,
                           let seconds = try? await view.evaluateJavaScript("clipPlayer.getCurrentTime()") as? Double,
                           seconds > (motion ? 9 : 1) {
                            record("playing", seconds: seconds)
                            _ = try? await view.evaluateJavaScript("clipPlayer.pauseVideo(); void 0")
                            return
                        }
                    }
                    record(started ? "ready without playback" : "ready outside viewport")
                }
            #endif
        }
    }
}
