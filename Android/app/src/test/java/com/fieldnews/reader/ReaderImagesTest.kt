package com.fieldnews.reader

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException

class ReaderImagesTest {
    private val photo = byteArrayOf(1, 2, 3)
    private val safeKey = "safe-" + photo.libraryHash()

    @Test fun cacheAndPrimaryCannotSubstituteDifferentPhoto() = runBlocking {
        val wrong = byteArrayOf(2, 3, 4)
        val actual = loadImage(safeKey, wrong, { wrong }, { photo }) { it }
        assertSame(photo, actual?.second)
        assertNull(loadImage(safeKey, wrong, { wrong }, { wrong }) { it })
    }

    @Test fun unavailableMediaAndInvalidDecodesCanRecover() = runBlocking {
        val first = loadImage(safeKey, null, { throw IOException() }, { photo }) { it }
        assertSame(photo, first?.second)
        var calls = 0
        val second = loadImage(safeKey, photo, { photo }, { photo }) {
            calls++
            if (calls == 3) it else null
        }
        assertSame(photo, second?.second)
        assertEquals(3, calls)
    }

    @Test fun validCacheWinsAndPrivateImagesDoNotUseCloudFallback() = runBlocking {
        assertSame(photo, loadImage(safeKey, photo, { fail(); null }, { fail(); null }) { it }?.second)
        assertNull(loadImage(null, null, { throw IOException() }, null) { it })
    }
}
