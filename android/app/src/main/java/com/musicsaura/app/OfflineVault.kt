package com.musicsaura.app

import android.content.Context
import android.net.Uri
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import java.io.EOFException
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.IvParameterSpec

/**
 * Private app-internal encrypted offline audio vault.
 * - Stored strictly inside context.filesDir/offline_tracks/ (never public phone storage).
 * - Filenames are SHA-256 hashed with .maenc extension (no track names leaked).
 * - Encrypted on the fly with AndroidKeyStore-backed AES-256-CTR (non-exportable key).
 * - Random-access CTR block counter seeking lets ExoPlayer seek offline with zero plaintext on disk.
 */
object OfflineVault {

    const val OFFLINE_SCHEME = "musicsaura-offline"
    private const val KEY_ALIAS = "MusicsAuraOfflineAesKeyV1"
    private const val PREFS_NAME = "musicsaura_offline_vault"
    private const val KEY_IDS = "downloaded_ids"
    private const val DIR_NAME = "offline_tracks"
    private const val HEADER_SIZE = 20 // 4-byte magic ("MAV1") + 16-byte random IV
    private val MAGIC = byteArrayOf(0x4D, 0x41, 0x56, 0x31) // "MAV1"
    private const val CIPHER_TRANSFORM = "AES/CTR/NoPadding"

    private fun vaultDir(context: Context): File {
        val dir = File(context.applicationContext.filesDir, DIR_NAME)
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    private fun hashId(trackId: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(trackId.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    fun getEncryptedFile(context: Context, trackId: String): File {
        return File(vaultDir(context), "${hashId(trackId)}.maenc")
    }

    fun hasTrack(context: Context, trackId: String): Boolean {
        if (trackId.isBlank()) return false
        val f = getEncryptedFile(context, trackId)
        return f.exists() && f.length() > HEADER_SIZE
    }

    fun buildOfflineUri(trackId: String): Uri {
        return Uri.Builder()
            .scheme(OFFLINE_SCHEME)
            .authority("track")
            .appendQueryParameter("id", trackId)
            .build()
    }

    private fun extractTrackId(uri: Uri): String {
        return uri.getQueryParameter("id").orEmpty()
    }

    fun getDownloadedIds(context: Context): Set<String> {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val stored = prefs.getStringSet(KEY_IDS, emptySet()) ?: emptySet()
        // Verify files still exist on disk
        return stored.filter { hasTrack(context, it) }.toSet()
    }

    private fun markId(context: Context, trackId: String, present: Boolean) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val next = (prefs.getStringSet(KEY_IDS, emptySet()) ?: emptySet()).toMutableSet()
        if (present) next.add(trackId) else next.remove(trackId)
        prefs.edit().putStringSet(KEY_IDS, next).apply()
    }

    fun deleteTrack(context: Context, trackId: String): Boolean {
        val f = getEncryptedFile(context, trackId)
        val tmp = File(vaultDir(context), "${hashId(trackId)}.tmp")
        if (tmp.exists()) tmp.delete()
        val deleted = if (f.exists()) f.delete() else true
        markId(context, trackId, false)
        return deleted
    }

    @Synchronized
    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = ks.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing

        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_CTR)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(false)
            .build()
        gen.init(spec)
        return gen.generateKey()
    }

    fun computeCounterIv(baseIv: ByteArray, blockIndex: Long): ByteArray {
        val out = baseIv.copyOf(16)
        var carry = blockIndex
        var i = 15
        while (i >= 0 && carry > 0L) {
            val sum = (out[i].toLong() and 0xFFL) + (carry and 0xFFL)
            out[i] = (sum and 0xFFL).toByte()
            carry = (carry ushr 8) + (sum ushr 8)
            i--
        }
        return out
    }

    /**
     * Streams audio directly from HTTP URL into an AES-256-CTR encrypted .maenc file.
     * Plaintext audio bytes are NEVER written to disk.
     */
    fun downloadAndEncrypt(context: Context, trackId: String, urlStr: String) {
        if (trackId.isBlank() || urlStr.isBlank()) {
            throw IOException("Invalid track ID or URL")
        }

        val target = getEncryptedFile(context, trackId)
        val tmp = File(vaultDir(context), "${hashId(trackId)}.tmp")
        if (tmp.exists()) tmp.delete()

        var conn: HttpURLConnection? = null
        try {
            var currentUrl = urlStr
            var redirects = 0
            while (true) {
                conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = true
                    connectTimeout = 15000
                    readTimeout = 30000
                    requestMethod = "GET"
                    setRequestProperty("Accept", "*/*")
                }
                val code = conn.responseCode
                if (code in 300..399 && redirects < 5) {
                    val location = conn.getHeaderField("Location") ?: break
                    conn.disconnect()
                    currentUrl = URL(URL(currentUrl), location).toString()
                    redirects++
                    continue
                }
                if (code !in 200..299) {
                    throw IOException("HTTP $code while downloading track")
                }
                break
            }

            val iv = ByteArray(16)
            SecureRandom().nextBytes(iv)

            val cipher = Cipher.getInstance(CIPHER_TRANSFORM).apply {
                init(Cipher.ENCRYPT_MODE, getOrCreateKey(), IvParameterSpec(iv))
            }

            val buffer = ByteArray(16 * 1024)
            var totalBytes = 0L

            conn!!.inputStream.use { input ->
                FileOutputStream(tmp).use { fos ->
                    fos.write(MAGIC)
                    fos.write(iv)
                    while (true) {
                        val read = input.read(buffer)
                        if (read == -1) break
                        val enc = cipher.update(buffer, 0, read)
                        if (enc != null && enc.isNotEmpty()) {
                            fos.write(enc)
                        }
                        totalBytes += read
                    }
                    val finalBytes = cipher.doFinal()
                    if (finalBytes != null && finalBytes.isNotEmpty()) {
                        fos.write(finalBytes)
                    }
                    fos.flush()
                }
            }

            if (totalBytes < 1024L) {
                tmp.delete()
                throw IOException("Downloaded file too small ($totalBytes bytes)")
            }

            if (target.exists()) target.delete()
            if (!tmp.renameTo(target)) {
                tmp.copyTo(target, overwrite = true)
                tmp.delete()
            }
            markId(context, trackId, true)
        } catch (e: Exception) {
            if (tmp.exists()) tmp.delete()
            throw e
        } finally {
            conn?.disconnect()
        }
    }

    /**
     * Media3 DataSource that decrypts AES-256-CTR .maenc files on the fly
     * with full random-access seeking support.
     */
    @OptIn(UnstableApi::class)
    class EncryptedOfflineDataSource(private val context: Context) : DataSource {
        private var uri: Uri? = null
        private var raf: RandomAccessFile? = null
        private var cipher: Cipher? = null
        private var baseIv: ByteArray = ByteArray(16)
        private var bytesRemaining: Long = C.LENGTH_UNSET.toLong()
        private var skipInCurrentBlock: Int = 0
        private var opened = false

        override fun addTransferListener(transferListener: TransferListener) {}

        override fun open(dataSpec: DataSpec): Long {
            val reqUri = dataSpec.uri
            uri = reqUri
            val trackId = extractTrackId(reqUri)
            val file = getEncryptedFile(context, trackId)
            if (!file.exists() || file.length() <= HEADER_SIZE) {
                throw IOException("Offline encrypted track not found")
            }

            val fileHandle = RandomAccessFile(file, "r")
            raf = fileHandle

            val magic = ByteArray(4)
            fileHandle.readFully(magic)
            if (!magic.contentEquals(MAGIC)) {
                close()
                throw IOException("Invalid offline vault file header")
            }

            fileHandle.readFully(baseIv)
            val plainSize = file.length() - HEADER_SIZE

            val pos = dataSpec.position
            if (pos > plainSize) {
                close()
                throw EOFException()
            }

            val blockIndex = pos / 16L
            skipInCurrentBlock = (pos % 16L).toInt()
            val alignedPlainOffset = blockIndex * 16L
            fileHandle.seek(HEADER_SIZE + alignedPlainOffset)

            cipher = Cipher.getInstance(CIPHER_TRANSFORM).apply {
                init(
                    Cipher.DECRYPT_MODE,
                    getOrCreateKey(),
                    IvParameterSpec(computeCounterIv(baseIv, blockIndex))
                )
            }

            bytesRemaining = if (dataSpec.length != C.LENGTH_UNSET.toLong()) {
                minOf(dataSpec.length, plainSize - pos)
            } else {
                plainSize - pos
            }

            opened = true
            return bytesRemaining
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (length == 0) return 0
            if (bytesRemaining == 0L) return C.RESULT_END_OF_INPUT

            val fileHandle = raf ?: return C.RESULT_END_OF_INPUT
            val activeCipher = cipher ?: return C.RESULT_END_OF_INPUT

            val want = if (bytesRemaining != C.LENGTH_UNSET.toLong()) {
                minOf(length.toLong(), bytesRemaining).toInt()
            } else {
                length
            }

            // If seeking mid-block, read & discard the leading bytes of the 16-byte CTR block first
            if (skipInCurrentBlock > 0) {
                val leadBuf = ByteArray(skipInCurrentBlock)
                val leadRead = fileHandle.read(leadBuf, 0, skipInCurrentBlock)
                if (leadRead <= 0) return C.RESULT_END_OF_INPUT
                activeCipher.update(leadBuf, 0, leadRead)
                skipInCurrentBlock -= leadRead
                if (skipInCurrentBlock > 0) return read(buffer, offset, length)
            }

            val encBuf = ByteArray(want)
            val bytesRead = fileHandle.read(encBuf, 0, want)
            if (bytesRead == -1) {
                return C.RESULT_END_OF_INPUT
            }

            val dec = activeCipher.update(encBuf, 0, bytesRead)
            if (dec == null || dec.isEmpty()) return 0

            val toCopy = minOf(dec.size, want)
            System.arraycopy(dec, 0, buffer, offset, toCopy)
            if (bytesRemaining != C.LENGTH_UNSET.toLong()) {
                bytesRemaining -= toCopy
            }
            return toCopy
        }

        override fun getUri(): Uri? = uri

        override fun close() {
            uri = null
            cipher = null
            if (opened) {
                opened = false
            }
            try {
                raf?.close()
            } catch (_: Exception) {
            }
            raf = null
        }
    }

    /**
     * Routes musicsaura-offline:// URIs to EncryptedOfflineDataSource and everything else
     * to the upstream CacheDataSource (file.garden + 500 MB LRU cache).
     */
    @OptIn(UnstableApi::class)
    class RoutingDataSourceFactory(
        private val context: Context,
        private val upstreamFactory: DataSource.Factory
    ) : DataSource.Factory {
        override fun createDataSource(): DataSource {
            return RoutingDataSource(
                EncryptedOfflineDataSource(context),
                upstreamFactory.createDataSource()
            )
        }
    }

    @OptIn(UnstableApi::class)
    private class RoutingDataSource(
        private val offlineDs: DataSource,
        private val remoteDs: DataSource
    ) : DataSource {
        private var activeDs: DataSource? = null

        override fun addTransferListener(transferListener: TransferListener) {
            offlineDs.addTransferListener(transferListener)
            remoteDs.addTransferListener(transferListener)
        }

        override fun open(dataSpec: DataSpec): Long {
            activeDs = if (dataSpec.uri.scheme == OFFLINE_SCHEME) offlineDs else remoteDs
            return activeDs!!.open(dataSpec)
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            return activeDs?.read(buffer, offset, length) ?: C.RESULT_END_OF_INPUT
        }

        override fun getUri(): Uri? = activeDs?.uri

        override fun close() {
            activeDs?.close()
            activeDs = null
        }
    }
}
