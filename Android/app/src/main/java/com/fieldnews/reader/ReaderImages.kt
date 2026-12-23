package com.fieldnews.reader

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

// Validate each candidate before caching or presenting it. Corrupt cached bytes, a
// wrong HTTP 200 payload or an undecodable response must not hide a good alternative.
internal suspend fun <T : Any> loadImage(
    safeKey: String?, cached: ByteArray?, primary: () -> ByteArray?,
    fallback: (() -> ByteArray?)?, decode: (ByteArray) -> T?
): Pair<ByteArray, T>? {
    for (fetch in listOfNotNull(cached?.let { { it } }, primary, fallback)) {
        currentCoroutineContext().ensureActive()
        try {
            val bytes = fetch() ?: continue
            if (safeKey != null && safeKey != "safe-" + bytes.libraryHash()) continue
            val image = decode(bytes) ?: continue
            return bytes to image
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: ServiceError) {
            if (!error.unavailable() && error.code != 404) return null
        } catch (_: Exception) {
            // A failed candidate cannot invalidate the next independently verified source.
        }
    }
    return null
}

internal fun decodeImage(bytes: ByteArray): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth !in 1..20000 || bounds.outHeight !in 1..20000) return null
    val options = BitmapFactory.Options().apply {
        inSampleSize = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / inSampleSize > 1800) inSampleSize *= 2
    }
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
}
