package com.fieldnews.reader

import android.annotation.SuppressLint
import android.net.Uri
import android.app.Dialog
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.webkit.*
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.media3.common.*
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.*
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import kotlinx.coroutines.*
import okhttp3.Dns
import okhttp3.OkHttpClient
import java.io.File
import java.io.IOException
import java.net.UnknownHostException

// Never share session headers, cookies or the paired client with publishers.
// Every requested HLS segment must also use an approved HTTPS origin.
private val publisherVideoClient by lazy {
    OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .dns(object : Dns {
            override fun lookup(hostname: String) = Dns.SYSTEM.lookup(hostname).also { addresses ->
                if (addresses.any { it.isAnyLocalAddress || it.isLoopbackAddress || it.isLinkLocalAddress ||
                        it.isSiteLocalAddress || it.isMulticastAddress ||
                        (it.address.size == 16 && (it.address[0].toInt() and 254) == 252) ||
                        (it.address.size == 4 && it.address[0].toInt() == 100 &&
                            (it.address[1].toInt() and 255) in 64..127) }) throw UnknownHostException()
            }
        }).addInterceptor { chain ->
            val req = chain.request()
            if (!req.url.mediaOrigin()) throw IOException("Video origin unavailable.")
            chain.proceed(req)
        }.build()
}

@Composable
internal fun StoryVideo(vm: NewsVM, story: org.json.JSONObject) {
    val clip = story.storyVideo() ?: return
    VideoPanel(vm, clip)
}

@Composable
internal fun VideoPanel(vm: NewsVM, clip: VideoSource, local: ByteArray? = null) {
    val context = LocalContext.current
    val slot = vm.storageKey
    key(clip, local, slot) {
        var playing by remember { mutableStateOf(false) }
        var failed by remember { mutableStateOf(false) }
        var file by remember { mutableStateOf<File?>(null) }
        var progress by remember { mutableStateOf<VideoProgress?>(null) }
        val privateClip = clip.kind == "upload"
        val downloading = playing && privateClip && local == null && file == null
        val owner = LocalLifecycleOwner.current
        DisposableEffect(owner) {
            val observer = LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_STOP) playing = false
            }
            owner.lifecycle.addObserver(observer)
            onDispose { owner.lifecycle.removeObserver(observer) }
        }
        if (playing && privateClip && local == null) LaunchedEffect(Unit) {
            var target: File? = null
            try {
                target = File.createTempFile("clip-", ".mp4", context.cacheDir)
                progress = null
                vm.loadVideo(slot, clip.url.removePrefix("/videos/"), target) { current ->
                    if (isActive) progress = current
                }
                file = target
                awaitCancellation()
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { failed = true; playing = false }
            finally { file = null; target?.delete() }
        }
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Box(Modifier.fillMaxWidth().heightIn(min = 200.dp).aspectRatio(16f / 9)
                .clip(RoundedCornerShape(15.dp))
                .background(Color(0xff121720)).testTag("article.video"),
                contentAlignment = Alignment.Center) {
                when {
                    !playing -> Column(Modifier.fillMaxSize().clickable(role = Role.Button,
                            onClickLabel = "Play video") { failed = false; playing = true },
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center) {
                        Icon(Icons.Default.PlayArrow, null, Modifier.size(52.dp).background(Signal,
                            RoundedCornerShape(50)).padding(8.dp), tint = Color.White)
                        Spacer(Modifier.height(10.dp))
                        Text(if (failed) "Video unavailable · Retry" else "Play video", color = Color.White,
                            fontWeight = FontWeight.Bold, fontSize = 14.sp)
                    }
                    clip.kind == "youtube" -> YouTubePlayer(vm, clip, close = { playing = false }) {
                        failed = true
                        playing = false
                    }
                    downloading -> Column(Modifier.fillMaxWidth().padding(28.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text(progress?.label ?: "Preparing video…", color = Color.White, fontSize = 15.sp)
                        val percent = progress?.percent
                        if (percent == null) LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = Color.White)
                        else LinearProgressIndicator(progress = { percent / 100f }, modifier = Modifier.fillMaxWidth(),
                            color = Color.White, trackColor = Color.DarkGray)
                    }
                    else -> InlinePlayer(clip, local, file) { failed = true; playing = false }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(context.getString(R.string.video_caption, clip.source), Modifier.weight(1f), color = Muted, fontSize = 13.sp)
                if (clip.kind == "youtube") TextButton(onClick = {
                    openWeb(context, vm, "https://www.youtube.com/watch?v=" + clip.url.substringAfterLast('/'))
                }) { Text("Open YouTube", color = Signal) }
                if (playing) TextButton(onClick = { playing = false }) {
                    Text(if (downloading) "Cancel download" else "Close video", color = Signal)
                }
            }
        }
    }
}

@OptIn(UnstableApi::class)
@Composable
private fun InlinePlayer(clip: VideoSource, bytes: ByteArray?, file: File?, error: () -> Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val player = remember {
        val data = when {
            bytes != null -> DataSource.Factory { ByteArrayDataSource(bytes) }
            file != null -> FileDataSource.Factory()
            else -> OkHttpDataSource.Factory(publisherVideoClient)
        }
        // A local clip cannot initiate a network request, even if malformed.
        val uri = when {
            bytes != null -> Uri.parse("memory:///preview.mp4")
            file != null -> Uri.fromFile(file)
            else -> Uri.parse(clip.url)
        }
        val item = MediaItem.Builder().setUri(uri)
            .setMimeType(if (clip.kind == "hls") MimeTypes.APPLICATION_M3U8 else MimeTypes.VIDEO_MP4).build()
        ExoPlayer.Builder(context).setMediaSourceFactory(DefaultMediaSourceFactory(data)).build().apply {
            setAudioAttributes(AudioAttributes.DEFAULT, true)
            setHandleAudioBecomingNoisy(true)
            addListener(object : Player.Listener {
                override fun onPlayerError(e: PlaybackException) = error()
            })
            setMediaItem(item)
            playWhenReady = true
            prepare()
        }
    }
    DisposableEffect(player, owner) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_PAUSE) player.pause() }
        owner.lifecycle.addObserver(observer)
        onDispose { owner.lifecycle.removeObserver(observer); player.release() }
    }
    AndroidView(modifier = Modifier.fillMaxSize(), factory = { PlayerView(it).apply {
        layoutParams = ViewGroup.LayoutParams(-1, -1)
        setShowBuffering(PlayerView.SHOW_BUFFERING_ALWAYS)
        setShowNextButton(false)
        setShowPreviousButton(false)
        this.player = player
    } }, onRelease = { it.player = null })
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun YouTubePlayer(vm: NewsVM, clip: VideoSource, close: () -> Unit, error: () -> Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val id = clip.url.substringAfterLast('/')
    val origin = "https://${context.packageName}/"
    val page = remember(id, origin) { embeddedVideoPage(context.packageName, id) }
    // Use a hardware-accelerated native window, outside the article's scrolling Compose layer.
    DisposableEffect(context, id, owner) {
        val window = Dialog(context, android.R.style.Theme_Material_NoActionBar)
        window.window?.addFlags(WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED)
        val density = context.resources.displayMetrics.density
        val padding = (16 * density).toInt()
        val stack = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(android.graphics.Color.BLACK)
            gravity = Gravity.CENTER
            fitsSystemWindows = true
        }
        val caption = TextView(context).apply {
            setTextColor(android.graphics.Color.WHITE)
            textSize = 16f
            text = context.getString(R.string.video_loading, clip.source)
            gravity = Gravity.CENTER
            maxLines = 2
            setPadding(padding, padding, padding, padding)
        }
        stack.addView(caption, -1, -2)
        val timeout = Runnable { error() }
        val browser = WebView(context).apply {
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = false
                allowContentAccess = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                mediaPlaybackRequiresUserGesture = true
            }
            CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
            webChromeClient = object : WebChromeClient() {
                override fun onReceivedTitle(view: WebView, title: String?) {
                    if (title !in playerEvents) return
                    view.removeCallbacks(timeout)
                    when (title) {
                        "onAir:unavailable" -> error()
                        "onAir:buffering" -> {
                            caption.text = context.getString(R.string.video_loading, clip.source)
                            view.postDelayed(timeout, 18_000L)
                        }
                        "onAir:playing" -> caption.text = context.getString(R.string.video_playing, clip.source)
                        else -> caption.text = context.getString(R.string.video_caption, clip.source)
                    }
                }
            }
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                    request.url.scheme != "https" || request.isForMainFrame
                override fun onReceivedError(view: WebView, request: WebResourceRequest, detail: WebResourceError) {
                    if (request.isForMainFrame) error()
                }
            }
        }
        stack.addView(browser, LinearLayout.LayoutParams(-1, 0, 1f))
        val actions = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(padding / 2, padding / 2, padding / 2, padding / 2)
        }
        fun action(label: String, click: () -> Unit) {
            actions.addView(Button(context).apply {
                text = label
                isAllCaps = false
                backgroundTintList = android.content.res.ColorStateList.valueOf(0xff303640.toInt())
                setTextColor(android.graphics.Color.WHITE)
                setOnClickListener { click() }
            }, LinearLayout.LayoutParams(0, -2, 1f))
        }
        action("Open YouTube") { openWeb(context, vm, "https://www.youtube.com/watch?v=$id") }
        action("Close video", close)
        stack.addView(actions, -1, -2)
        window.setOnCancelListener { close() }
        window.setContentView(stack)
        window.show()
        browser.postDelayed(timeout, 18_000L)
        browser.loadDataWithBaseURL(origin, page, "text/html", "UTF-8", null)
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) {
                browser.evaluateJavascript("window.onAirPlayer?.pauseVideo?.()", null)
                browser.onPause()
            } else if (event == Lifecycle.Event.ON_RESUME) browser.onResume()
        }
        owner.lifecycle.addObserver(observer)
        onDispose {
            owner.lifecycle.removeObserver(observer)
            browser.removeCallbacks(timeout)
            window.setOnCancelListener(null)
            browser.stopLoading()
            browser.webChromeClient = null
            stack.removeView(browser)
            window.dismiss()
            browser.destroy()
        }
    }
}
