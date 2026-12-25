package com.printsetu.core.common

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PrintSetuCommonTest {
    @Test
    fun formatPaise_formatsInrAccurately() {
        assertEquals("\u20B912.50", PrintSetuFormatters.formatPaise(1250, "INR"))
        assertEquals("\u20B90.05", PrintSetuFormatters.formatPaise(5, "INR"))
    }

    @Test
    fun parsePageRangeCount_handlesValidAndInvalidRanges() {
        assertEquals(6, PrintSetuFormatters.parsePageRangeCount("all", 6).getOrNull())
        assertEquals(4, PrintSetuFormatters.parsePageRangeCount("1, 3-5, 4", 6).getOrNull())
        assertTrue(PrintSetuFormatters.parsePageRangeCount("7", 6).isFailure)
        assertTrue(PrintSetuFormatters.parsePageRangeCount("5-2", 6).isFailure)
    }

    @Test
    fun parseShopQrLink_rejectsSecretParams() {
        assertEquals(Pair("shakti-prints", "C2"), PrintSetuFormatters.parseShopQrLink("https://shop.local/?shop=shakti-prints&counter=C2"))
        assertNull(PrintSetuFormatters.parseShopQrLink("https://shop.local/?shop=demo&token=leaked-secret"))
    }
}
