package com.fieldnews.reader

internal val playerEvents = setOf("onAir:ready", "onAir:buffering", "onAir:playing", "onAir:paused", "onAir:unavailable")
private val identifier = Regex("[A-Za-z0-9_-]{11}")
private val packagePattern = Regex("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+")

/**
 * An app-owned page sets the API client origin through loadDataWithBaseURL.
 * This page only takes validated identifiers. The embed has no native JS bridge.
 */
internal fun embeddedVideoPage(packageName: String, videoId: String): String {
    require(packagePattern.matches(packageName) && identifier.matches(videoId))
    val origin = "https://$packageName"
    return """
        <!doctype html>
        <html lang="en"><head>
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <meta name="referrer" content="strict-origin-when-cross-origin">
          <style>html,body,iframe{margin:0;border:0;width:100%;height:100%;display:block;background:#101010}</style>
        </head><body>
          <iframe id="player" title="YouTube video player" referrerpolicy="strict-origin-when-cross-origin"
            allow="encrypted-media; picture-in-picture; fullscreen" allowfullscreen
            src="https://www.youtube-nocookie.com/embed/$videoId?enablejsapi=1&amp;playsinline=1&amp;origin=$origin"></iframe>
          <script>
          function onYouTubeIframeAPIReady() {
            window.onAirPlayer = new YT.Player('player', {host:'https://www.youtube-nocookie.com',events: {
              onReady: function() { document.title='onAir:ready'; },
              onStateChange: function(event) {
                if (event.data === YT.PlayerState.BUFFERING) document.title='onAir:buffering';
                else if (event.data === YT.PlayerState.PLAYING) document.title='onAir:playing';
                else if (event.data !== YT.PlayerState.UNSTARTED) document.title='onAir:paused';
              },
              onError: function() { document.title='onAir:unavailable'; }
            }});
          }
          </script>
          <script src="https://www.youtube.com/iframe_api" async></script>
        </body></html>
    """.trimIndent()
}
