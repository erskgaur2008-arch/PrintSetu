package com.printsetu.core.common

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class SuperAdminLogicTest {

    @Test
    fun licenseSigner_roundTripAndTamperRejectionWork() {
        val key = SubscriptionLicenseSigner.generateKeyBundle()
        val otherKey = SubscriptionLicenseSigner.generateKeyBundle()
        val now = Instant.parse("2026-12-26T12:00:00Z").toEpochMilli()
        val expires = now + 20L * 86_400_000L

        val payload = OfflineLicensePayload(
            version = 1,
            licenseId = "LIC-20261226-DEMO-101",
            shopId = "shop-demo1",
            shopSlug = "sharma-prints",
            shopName = "Sharma Digital Prints",
            planCode = "pro",
            planName = "Pro",
            maxCounters = 3,
            maxPrinters = 8,
            features = listOf("customer_qr", "id_card", "pdf_editor"),
            issuedAtMs = now - 60_000L,
            expiresAtMs = expires,
            graceDays = 5,
            issuerKeyId = "",
        )

        val token = SubscriptionLicenseSigner.signToken(payload, key)
        assertTrue(token.startsWith("PSETU1."))
        assertEquals(3, token.split('.').size)

        val ok = SubscriptionLicenseSigner.verifyToken(token, key.publicKeySpkiBase64, now)
        assertEquals(OfflineLicenseStatus.VALID, ok.status)
        assertNotNull(ok.payload)
        assertEquals("Sharma Digital Prints", ok.payload?.shopName)
        assertEquals(20L, ok.daysRemaining)

        // Grace period & expired evaluation
        val grace = SubscriptionLicenseSigner.verifyToken(token, key.publicKeySpkiBase64, expires + 2L * 86_400_000L)
        assertEquals(OfflineLicenseStatus.IN_GRACE_PERIOD, grace.status)

        val expired = SubscriptionLicenseSigner.verifyToken(token, key.publicKeySpkiBase64, expires + 10L * 86_400_000L)
        assertEquals(OfflineLicenseStatus.EXPIRED, expired.status)

        // Wrong issuer key
        val wrongKey = SubscriptionLicenseSigner.verifyToken(token, otherKey.publicKeySpkiBase64, now)
        assertEquals(OfflineLicenseStatus.UNTRUSTED_ISSUER, wrongKey.status)

        // Tampered signature (flip index 0 — the final base64url char of a 64-byte value has 4 unused padding bits).
        val parts = token.split('.')
        val flippedChar = if (parts[2].first() == 'A') 'B' else 'A'
        val tampered = "${parts[0]}.${parts[1]}.$flippedChar${parts[2].drop(1)}"
        val badSig = SubscriptionLicenseSigner.verifyToken(tampered, key.publicKeySpkiBase64, now)
        assertEquals(OfflineLicenseStatus.INVALID_SIGNATURE, badSig.status)
    }

    @Test
    fun calculator_computesStatusesAndMrrAccurately() {
        val now = Instant.parse("2026-12-26T00:00:00Z").toEpochMilli()
        val shops = listOf(
            ManagedShopDto("shop-1", "s1", "Active Shop", planCode = "pro", startedAtIso = "2026-12-01", expiresAtIso = "2027-01-20", graceDays = 7),
            ManagedShopDto("shop-2", "s2", "Expiring Shop", planCode = "basic", startedAtIso = "2026-12-01", expiresAtIso = "2026-12-30", graceDays = 5),
            ManagedShopDto("shop-3", "s3", "Grace Shop", planCode = "enterprise", startedAtIso = "2026-11-01", expiresAtIso = "2026-12-23", graceDays = 7),
            ManagedShopDto("shop-4", "s4", "Expired Shop", planCode = "basic", startedAtIso = "2026-10-01", expiresAtIso = "2026-12-01", graceDays = 5),
            ManagedShopDto("shop-5", "s5", "Suspended Shop", planCode = "pro", startedAtIso = "2026-12-01", expiresAtIso = "2027-03-01", suspended = true),
        )

        val stats = SuperAdminCalculator.computeStats(shops, DEFAULT_SUBSCRIPTION_PLANS, now)
        assertEquals(5, stats.total)
        assertEquals(1, stats.active)
        assertEquals(1, stats.expiringSoon)
        assertEquals(1, stats.grace)
        assertEquals(1, stats.expired)
        assertEquals(1, stats.suspended)
        assertEquals(699 + 299, stats.estimatedMrrInr)
    }

    @Test
    fun cloudUrlValidation_enforcesHttpsAndDetectsShopIdVsSlug() {
        val byId = SuperAdminCalculator.buildCloudStatusUrl(DEFAULT_SUPER_ADMIN_CLOUD_URL, "shop-abc123")
        assertTrue(byId.contains("?shopId=shop-abc123"))

        val bySlug = SuperAdminCalculator.buildCloudStatusUrl("https://example.com/", "metro-xerox")
        assertEquals("https://example.com/api/v1/public/license-status?slug=metro-xerox", bySlug)

        var rejected = false
        try {
            SuperAdminCalculator.validateHttpsCloudUrl("http://insecure.example.com")
        } catch (_: IllegalArgumentException) {
            rejected = true
        }
        assertTrue(rejected)
        assertFalse(SuperAdminCalculator.slugify("Sharma Digital & Photos!").contains(' '))
    }

    @Test
    fun pairingCodeHelpers_normalizeFormatAndValidate() {
        assertEquals("ABCD2345", SuperAdminCalculator.normalizePairingCode("abcd-2345"))
        assertEquals("ABCD2345", SuperAdminCalculator.normalizePairingCode("  ab cd 23-45 "))
        assertEquals("ABCD-2345", SuperAdminCalculator.formatPairingCode("abcd2345"))
        assertEquals("AB", SuperAdminCalculator.formatPairingCode("ab"))
        assertTrue(SuperAdminCalculator.isValidPairingCode("ab2c-9k7m"))
        assertFalse(SuperAdminCalculator.isValidPairingCode("AB01-OILS")) // 0, 1, O, I excluded
        assertFalse(SuperAdminCalculator.isValidPairingCode("SHORT"))
        assertFalse(SuperAdminCalculator.isValidPairingCode("ABCD-2345-EXTRA"))
    }

    @Test
    fun formatIstTimestamp_convertsUtcToKolkataIst() {
        assertEquals(
            "27 Dec 2026, 04:38 AM",
            SuperAdminCalculator.formatIstTimestamp("2026-12-26T23:08:00Z"),
        )
        assertEquals(
            "27 Dec 2026, 04:38:45 AM",
            SuperAdminCalculator.formatIstTimestamp("2026-12-26T23:08:45.123Z", includeSeconds = true),
        )
        assertEquals("", SuperAdminCalculator.formatIstTimestamp(""))
    }
}
