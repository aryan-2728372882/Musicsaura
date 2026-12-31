package com.musicsaura.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var controllerFuture: ListenableFuture<MediaController>? = null
    private var mediaController: MediaController? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    private val appUrl = "https://musicsaura.vercel.app/"

    private val notificationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ -> }

    private val stateSyncRunnable = object : Runnable {
        override fun run() {
            pushPlayerStateToWeb()
            mainHandler.postDelayed(this, 500L)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        val bgColor = Color.parseColor("#07070E")
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(bgColor),
            navigationBarStyle = SystemBarStyle.dark(bgColor)
        )
        super.onCreate(savedInstanceState)

        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }

        requestNotificationPermissionIfNeeded()

        val root = FrameLayout(this).apply {
            setBackgroundColor(bgColor)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        root.addView(webView)
        setContentView(root)

        ViewCompat.setOnApplyWindowInsetsListener(root) { v, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            v.setPadding(insets.left, insets.top, insets.right, insets.bottom)
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(root)

        webView.setBackgroundColor(bgColor)
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_DEFAULT
            userAgentString = "$userAgentString MusicsAuraNative/3.0"
        }

        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                pushPlayerStateToWeb()
            }
        }

        webView.addJavascriptInterface(NativeAudioBridge(), "MusicsAuraNative")
        webView.loadUrl(appUrl)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    moveTaskToBack(true)
                }
            }
        })
    }

    override fun onStart() {
        super.onStart()
        val token = SessionToken(this, ComponentName(this, PlaybackService::class.java))
        controllerFuture = MediaController.Builder(this, token).buildAsync()
        controllerFuture?.addListener(
            {
                try {
                    mediaController = controllerFuture?.get()
                    mediaController?.addListener(object : Player.Listener {
                        override fun onIsPlayingChanged(isPlaying: Boolean) {
                            pushPlayerStateToWeb()
                        }

                        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                            pushPlayerStateToWeb()
                        }

                        override fun onPlaybackStateChanged(playbackState: Int) {
                            pushPlayerStateToWeb()
                        }

                        override fun onPositionDiscontinuity(
                            oldPosition: Player.PositionInfo,
                            newPosition: Player.PositionInfo,
                            reason: Int
                        ) {
                            pushPlayerStateToWeb()
                        }
                    })
                    pushPlayerStateToWeb()
                } catch (_: Exception) {
                }
            },
            MoreExecutors.directExecutor()
        )
        mainHandler.post(stateSyncRunnable)
    }

    override fun onStop() {
        mainHandler.removeCallbacks(stateSyncRunnable)
        controllerFuture?.let { MediaController.releaseFuture(it) }
        controllerFuture = null
        mediaController = null
        super.onStop()
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    private fun buildMediaItem(obj: JSONObject): MediaItem? {
        val link = obj.optString("link", "").trim()
        if (link.isEmpty()) return null
        val id = obj.optString("id", link).ifEmpty { link }
        val title = obj.optString("title", "MusicsAura Track")
        val artist = obj.optString("artist", "MusicsAura")
        val thumb = obj.optString("thumbnail", "").trim()

        val metadataBuilder = MediaMetadata.Builder()
            .setTitle(title)
            .setArtist(artist)
            .setAlbumTitle(obj.optString("genre", "MusicsAura"))

        if (thumb.startsWith("https://") || thumb.startsWith("http://")) {
            metadataBuilder.setArtworkUri(Uri.parse(thumb))
        }

        return MediaItem.Builder()
            .setMediaId(id)
            .setUri(link)
            .setMediaMetadata(metadataBuilder.build())
            .build()
    }

    private fun pushPlayerStateToWeb() {
        val player = mediaController ?: return
        val current = player.currentMediaItem
        val durMs = player.duration.takeIf { it > 0 } ?: 0L
        val posMs = player.currentPosition.coerceAtLeast(0L)

        val state = JSONObject().apply {
            put("isPlaying", player.isPlaying)
            put("isBuffering", player.playbackState == Player.STATE_BUFFERING)
            put("currentTime", posMs / 1000.0)
            put("duration", durMs / 1000.0)
            put("currentIndex", player.currentMediaItemIndex.coerceAtLeast(0))
            put("currentId", current?.mediaId ?: "")
            put("title", current?.mediaMetadata?.title?.toString() ?: "")
            put("artist", current?.mediaMetadata?.artist?.toString() ?: "")
            put("volume", player.volume.toDouble())
            put("playbackRate", player.playbackParameters.speed.toDouble())
        }

        val escaped = JSONObject.quote(state.toString())
        mainHandler.post {
            webView.evaluateJavascript(
                "window.__onNativePlayerState && window.__onNativePlayerState($escaped);",
                null
            )
        }
    }

    inner class NativeAudioBridge {
        @JavascriptInterface
        fun isNative(): Boolean = true

        @JavascriptInterface
        fun setQueueAndPlay(queueJson: String, startIndex: Int, autoPlay: Boolean) {
            mainHandler.post {
                val player = mediaController ?: return@post
                try {
                    val arr = JSONArray(queueJson)
                    val items = ArrayList<MediaItem>(arr.length())
                    for (i in 0 until arr.length()) {
                        val obj = arr.optJSONObject(i) ?: continue
                        buildMediaItem(obj)?.let { items.add(it) }
                    }
                    if (items.isEmpty()) return@post
                    val safeIdx = startIndex.coerceIn(0, items.lastIndex)
                    player.setMediaItems(items, safeIdx, 0L)
                    player.prepare()
                    if (autoPlay) player.play()
                    pushPlayerStateToWeb()
                } catch (_: Exception) {
                }
            }
        }

        @JavascriptInterface
        fun play() {
            mainHandler.post {
                mediaController?.play()
                pushPlayerStateToWeb()
            }
        }

        @JavascriptInterface
        fun pause() {
            mainHandler.post {
                mediaController?.pause()
                pushPlayerStateToWeb()
            }
        }

        @JavascriptInterface
        fun next() {
            mainHandler.post {
                mediaController?.let {
                    if (it.hasNextMediaItem()) {
                        it.seekToNextMediaItem()
                        it.play()
                    }
                }
                pushPlayerStateToWeb()
            }
        }

        @JavascriptInterface
        fun prev() {
            mainHandler.post {
                mediaController?.let {
                    if (it.currentPosition > 3500L) {
                        it.seekTo(0L)
                    } else if (it.hasPreviousMediaItem()) {
                        it.seekToPreviousMediaItem()
                    } else {
                        it.seekTo(0L)
                    }
                    it.play()
                }
                pushPlayerStateToWeb()
            }
        }

        @JavascriptInterface
        fun seek(seconds: Double) {
            mainHandler.post {
                val ms = (seconds * 1000.0).toLong().coerceAtLeast(0L)
                mediaController?.seekTo(ms)
                pushPlayerStateToWeb()
            }
        }

        @JavascriptInterface
        fun setVolume(volume: Double) {
            mainHandler.post {
                mediaController?.volume = volume.toFloat().coerceIn(0f, 1f)
            }
        }

        @JavascriptInterface
        fun setPlaybackSpeed(speed: Double) {
            mainHandler.post {
                mediaController?.setPlaybackSpeed(speed.toFloat().coerceIn(0.5f, 2.0f))
            }
        }

        @JavascriptInterface
        fun setRepeatMode(mode: String) {
            mainHandler.post {
                mediaController?.repeatMode = when (mode.lowercase()) {
                    "one" -> Player.REPEAT_MODE_ONE
                    "all" -> Player.REPEAT_MODE_ALL
                    else -> Player.REPEAT_MODE_OFF
                }
            }
        }

        @JavascriptInterface
        fun setShuffle(enabled: Boolean) {
            mainHandler.post {
                mediaController?.shuffleModeEnabled = enabled
            }
        }
    }
}
