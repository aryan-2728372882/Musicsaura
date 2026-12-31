package com.musicsaura.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.animation.AccelerateInterpolator
import android.view.animation.OvershootInterpolator
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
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
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var splashOverlay: FrameLayout? = null
    private var splashDismissed = false
    private var splashStartMs = 0L
    private var controllerFuture: ListenableFuture<MediaController>? = null
    private var mediaController: MediaController? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private val downloadExecutor = Executors.newFixedThreadPool(2)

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
        splashOverlay = createFastSplashOverlay(root)
        root.addView(splashOverlay)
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

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                super.onProgressChanged(view, newProgress)
                if (newProgress >= 75) {
                    dismissSplashFast()
                }
            }
        }
        webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                pushPlayerStateToWeb()
                dismissSplashFast()
            }
        }

        mainHandler.postDelayed({ dismissSplashFast() }, 1800L)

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

    override fun onDestroy() {
        downloadExecutor.shutdownNow()
        super.onDestroy()
    }

    private fun dp(value: Int): Int {
        return (value * resources.displayMetrics.density).toInt()
    }

    private fun createFastSplashOverlay(parent: FrameLayout): FrameLayout {
        splashStartMs = SystemClock.elapsedRealtime()

        val overlay = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#07070E"))
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            isClickable = true
            isFocusable = true
        }

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            )
        }

        val logoWrap = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(dp(152), dp(152)).apply {
                gravity = Gravity.CENTER_HORIZONTAL
            }
        }

        val glowRing = View(this).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                colors = intArrayOf(
                    Color.parseColor("#667C3AED"),
                    Color.parseColor("#0007070E")
                )
                gradientType = GradientDrawable.RADIAL_GRADIENT
                gradientRadius = dp(76).toFloat()
            }
            layoutParams = FrameLayout.LayoutParams(dp(152), dp(152), Gravity.CENTER)
            scaleX = 0.7f
            scaleY = 0.7f
            alpha = 0f
        }

        val logoView = ImageView(this).apply {
            setImageResource(R.drawable.splash_logo)
            scaleType = ImageView.ScaleType.FIT_CENTER
            layoutParams = FrameLayout.LayoutParams(dp(116), dp(116), Gravity.CENTER)
            scaleX = 0.62f
            scaleY = 0.62f
            alpha = 0f
        }

        logoWrap.addView(glowRing)
        logoWrap.addView(logoView)

        val titleView = TextView(this).apply {
            text = "MusicsAura"
            setTextColor(Color.WHITE)
            textSize = 24f
            typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
            letterSpacing = 0.04f
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(10)
                gravity = Gravity.CENTER_HORIZONTAL
            }
            translationY = dp(16).toFloat()
            alpha = 0f
        }

        container.addView(logoWrap)
        container.addView(titleView)
        overlay.addView(container)

        // Fast-paced punchy entrance (0 -> 260ms)
        logoView.animate()
            .scaleX(1f)
            .scaleY(1f)
            .alpha(1f)
            .setDuration(240L)
            .setInterpolator(OvershootInterpolator(1.35f))
            .start()

        glowRing.animate()
            .scaleX(1.18f)
            .scaleY(1.18f)
            .alpha(0.95f)
            .setDuration(300L)
            .setInterpolator(OvershootInterpolator(1.1f))
            .start()

        titleView.animate()
            .translationY(0f)
            .alpha(1f)
            .setStartDelay(70L)
            .setDuration(210L)
            .setInterpolator(OvershootInterpolator(1.0f))
            .start()

        return overlay
    }

    private fun dismissSplashFast() {
        if (splashDismissed) return
        val overlay = splashOverlay ?: return

        val elapsed = SystemClock.elapsedRealtime() - splashStartMs
        val minHold = 420L
        if (elapsed < minHold) {
            mainHandler.postDelayed({ dismissSplashFast() }, minHold - elapsed)
            return
        }

        splashDismissed = true
        overlay.animate()
            .scaleX(1.16f)
            .scaleY(1.16f)
            .alpha(0f)
            .setDuration(220L)
            .setInterpolator(AccelerateInterpolator())
            .withEndAction {
                (overlay.parent as? ViewGroup)?.removeView(overlay)
                splashOverlay = null
            }
            .start()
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

        val mediaUri = if (OfflineVault.hasTrack(this, id)) {
            OfflineVault.buildOfflineUri(id)
        } else {
            Uri.parse(link)
        }

        return MediaItem.Builder()
            .setMediaId(id)
            .setUri(mediaUri)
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

        @JavascriptInterface
        fun downloadTrack(trackId: String, url: String) {
            if (trackId.isBlank() || url.isBlank()) return
            notifyDownloadState(trackId, "downloading", "")
            downloadExecutor.execute {
                try {
                    OfflineVault.downloadAndEncrypt(this@MainActivity, trackId, url)
                    notifyDownloadState(trackId, "done", "")
                } catch (e: Exception) {
                    notifyDownloadState(trackId, "error", e.message ?: "Download failed")
                }
            }
        }

        @JavascriptInterface
        fun removeDownloadedTrack(trackId: String): Boolean {
            return try {
                OfflineVault.deleteTrack(this@MainActivity, trackId)
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun isTrackDownloaded(trackId: String): Boolean {
            return OfflineVault.hasTrack(this@MainActivity, trackId)
        }

        @JavascriptInterface
        fun getDownloadedTrackIds(): String {
            val arr = JSONArray()
            OfflineVault.getDownloadedIds(this@MainActivity).forEach { arr.put(it) }
            return arr.toString()
        }
    }

    private fun notifyDownloadState(trackId: String, status: String, errorMsg: String) {
        val idJs = JSONObject.quote(trackId)
        val statusJs = JSONObject.quote(status)
        val errJs = JSONObject.quote(errorMsg)
        mainHandler.post {
            webView.evaluateJavascript(
                "window.__onNativeDownloadState && window.__onNativeDownloadState($idJs, $statusJs, $errJs);",
                null
            )
        }
    }
}
