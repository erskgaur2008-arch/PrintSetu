using System.Data.Common;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using PrintSetu.Data.Audit;
using PrintSetu.Data.Backup;
using PrintSetu.Data.Entities;
using PrintSetu.Data.Storage;

namespace PrintSetu.Data.Tests;

public sealed class LocalDataLayerTests : IDisposable
{
    private static readonly byte[] MinimalPdfBytes = Encoding.ASCII.GetBytes("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
    private static readonly byte[] MinimalJpegBytes = [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01];
    private static readonly byte[] MinimalPngBytes = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D];

    private readonly string _tempDir;
    private readonly string _dbPath;
    private readonly string _vaultDir;
    private readonly string _backupDir;

    public LocalDataLayerTests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"printsetu-data-tests-{Guid.NewGuid():N}");
        Directory.CreateDirectory(_tempDir);
        _dbPath = Path.Combine(_tempDir, "data", "printsetu.db");
        _vaultDir = Path.Combine(_tempDir, "vault");
        _backupDir = Path.Combine(_tempDir, "backups");
        Directory.CreateDirectory(Path.GetDirectoryName(_dbPath)!);
    }

    [Fact]
    public async Task MigrateAndPragmas_EnableWalFullSyncForeignKeysAndPassIntegrityCheck()
    {
        await using PrintSetuDbContext db = CreateDbContext(_dbPath);
        await db.Database.MigrateAsync();

        var (ok, message) = await db.RunIntegrityCheckAsync();
        Assert.True(ok);
        Assert.Equal("ok", message);

        DbConnection conn = db.Database.GetDbConnection();
        await conn.OpenAsync();
        Assert.Equal("wal", await ReadPragmaStringAsync(conn, "PRAGMA journal_mode;"));
        Assert.Equal("2", await ReadPragmaStringAsync(conn, "PRAGMA synchronous;")); // 2 == FULL
        Assert.Equal("1", await ReadPragmaStringAsync(conn, "PRAGMA foreign_keys;"));
    }

    [Fact]
    public async Task UniqueIdempotencyAndForeignKeys_AreEnforcedBySqlite()
    {
        await using PrintSetuDbContext db = CreateDbContext(_dbPath);
        await db.Database.MigrateAsync();

        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        Shop shop = new() { Id = "shop-1", Slug = "demo-shop", Name = "Demo Shop", CreatedAtMs = now, UpdatedAtMs = now };
        db.Shops.Add(shop);
        db.PrintJobs.Add(new PrintJob
        {
            Id = "job-1",
            ShopId = shop.Id,
            JobNumber = "J-0001",
            ClientScope = "client-a",
            IdempotencyKey = "idem-1",
            QuotedAmountPaise = 2500,
            CurrencyCode = "INR",
            CreatedAtMs = now,
            UpdatedAtMs = now,
        });
        await db.SaveChangesAsync();

        // Duplicate (ShopId, ClientScope, IdempotencyKey) must fail.
        db.PrintJobs.Add(new PrintJob
        {
            Id = "job-2",
            ShopId = shop.Id,
            JobNumber = "J-0002",
            ClientScope = "client-a",
            IdempotencyKey = "idem-1",
            QuotedAmountPaise = 2500,
            CurrencyCode = "INR",
            CreatedAtMs = now,
            UpdatedAtMs = now,
        });
        await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
        db.ChangeTracker.Clear();

        // Foreign key pointing to non-existent shop must fail.
        db.PrintJobs.Add(new PrintJob
        {
            Id = "job-bad-fk",
            ShopId = "does-not-exist",
            JobNumber = "J-0003",
            ClientScope = "client-b",
            IdempotencyKey = "idem-3",
            CreatedAtMs = now,
            UpdatedAtMs = now,
        });
        await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
    }

    [Fact]
    public async Task DocumentVault_ValidatesTypesMagicBytesSizeAndBlocksTraversal()
    {
        DocumentVault vault = new(_vaultDir);

        // Valid PDF, JPEG, PNG accepted with opaque UUID keys and SHA-256 checksums.
        using MemoryStream pdfStream = new(MinimalPdfBytes);
        StoredDocumentResult pdf = await vault.StoreAsync(pdfStream, "../../secret/invoice.pdf", maxBytes: 1024 * 1024);
        Assert.Equal("application/pdf", pdf.ContentType);
        Assert.Equal("invoice.pdf", pdf.SanitizedFileName);
        Assert.DoesNotContain("invoice", pdf.StorageKey, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("..", pdf.StorageKey, StringComparison.Ordinal);
        Assert.Equal(Convert.ToHexStringLower(SHA256.HashData(MinimalPdfBytes)), pdf.Sha256Hex);
        Assert.True(vault.Exists(pdf.StorageKey));

        using MemoryStream jpgStream = new(MinimalJpegBytes);
        StoredDocumentResult jpg = await vault.StoreAsync(jpgStream, "photo.JPG", maxBytes: 1024 * 1024);
        Assert.Equal("image/jpeg", jpg.ContentType);

        using MemoryStream pngStream = new(MinimalPngBytes);
        StoredDocumentResult png = await vault.StoreAsync(pngStream, "scan.png", maxBytes: 1024 * 1024);
        Assert.Equal("image/png", png.ContentType);

        // Spoofed PDF containing fake executable bytes rejected.
        using MemoryStream spoofStream = new(Encoding.ASCII.GetBytes("MZ-NOT-A-PDF-EXECUTABLE"));
        DocumentValidationException spoofEx = await Assert.ThrowsAsync<DocumentValidationException>(
            () => vault.StoreAsync(spoofStream, "resume.pdf", maxBytes: 1024 * 1024));
        Assert.Equal("invalid_file_signature", spoofEx.Code);

        // MIME mismatch: valid PNG bytes renamed to .pdf rejected.
        using MemoryStream mismatchStream = new(MinimalPngBytes);
        DocumentValidationException mismatchEx = await Assert.ThrowsAsync<DocumentValidationException>(
            () => vault.StoreAsync(mismatchStream, "fake.pdf", maxBytes: 1024 * 1024));
        Assert.Equal("mime_mismatch", mismatchEx.Code);

        // Unsupported extension rejected.
        using MemoryStream exeStream = new(MinimalPdfBytes);
        DocumentValidationException extEx = await Assert.ThrowsAsync<DocumentValidationException>(
            () => vault.StoreAsync(exeStream, "payload.exe", maxBytes: 1024 * 1024));
        Assert.Equal("unsupported_file_type", extEx.Code);

        // Oversized upload rejected without leaving file behind.
        using MemoryStream hugeStream = new(new byte[2048]);
        DocumentValidationException sizeEx = await Assert.ThrowsAsync<DocumentValidationException>(
            () => vault.StoreAsync(hugeStream, "big.pdf", maxBytes: 100));
        Assert.Equal("file_too_large", sizeEx.Code);

        // Empty upload rejected.
        using MemoryStream emptyStream = new([]);
        DocumentValidationException emptyEx = await Assert.ThrowsAsync<DocumentValidationException>(
            () => vault.StoreAsync(emptyStream, "empty.pdf", maxBytes: 1024));
        Assert.Equal("empty_file", emptyEx.Code);

        // Path traversal keys rejected.
        Assert.Throws<UnauthorizedAccessException>(() => vault.ResolveSafePath("../outside.bin"));
        Assert.Throws<UnauthorizedAccessException>(() => vault.ResolveSafePath("aa\\..\\evil.bin"));
        Assert.Throws<UnauthorizedAccessException>(() => vault.ResolveSafePath("/etc/passwd"));
    }

    [Fact]
    public async Task RetentionService_PurgesOnlyExpiredCompletedUnheldDocuments()
    {
        FixedTimeProvider clock = new(new DateTimeOffset(2026, 12, 25, 12, 0, 0, TimeSpan.Zero));
        long nowMs = clock.GetUtcNow().ToUnixTimeMilliseconds();

        await using PrintSetuDbContext db = CreateDbContext(_dbPath);
        await db.Database.MigrateAsync();
        DocumentVault vault = new(_vaultDir);
        AuditLogger audit = new(db, clock);
        RetentionService retention = new(db, vault, audit, clock);

        Shop shop = new() { Id = "s1", Slug = "shop", Name = "Shop", CreatedAtMs = nowMs, UpdatedAtMs = nowMs };
        db.Shops.Add(shop);

        StoredDocumentResult dExpired = await vault.StoreAsync(new MemoryStream(MinimalPdfBytes), "expired.pdf", 1024 * 1024);
        StoredDocumentResult dActive = await vault.StoreAsync(new MemoryStream(MinimalPdfBytes), "active.pdf", 1024 * 1024);
        StoredDocumentResult dUncertain = await vault.StoreAsync(new MemoryStream(MinimalPdfBytes), "uncertain.pdf", 1024 * 1024);
        StoredDocumentResult dHeld = await vault.StoreAsync(new MemoryStream(MinimalPdfBytes), "held.pdf", 1024 * 1024);

        AddJobWithDoc(db, shop.Id, "d-exp", dExpired, "j-exp", "J1", JobStatuses.Completed, isHold: false, expiresAtMs: nowMs - 1000, nowMs);
        AddJobWithDoc(db, shop.Id, "d-act", dActive, "j-act", "J2", JobStatuses.Queued, isHold: false, expiresAtMs: nowMs - 1000, nowMs);
        AddJobWithDoc(db, shop.Id, "d-unc", dUncertain, "j-unc", "J3", JobStatuses.SpoolerUncertain, isHold: false, expiresAtMs: nowMs - 1000, nowMs);
        AddJobWithDoc(db, shop.Id, "d-hld", dHeld, "j-hld", "J4", JobStatuses.Completed, isHold: true, expiresAtMs: nowMs - 1000, nowMs);
        await db.SaveChangesAsync();

        RetentionSweepResult result = await retention.PurgeExpiredDocumentsAsync();

        Assert.Equal(1, result.DocumentsDeleted);
        Assert.Equal(3, result.DocumentsSkippedActiveOrHeld);
        Assert.False(vault.Exists(dExpired.StorageKey));
        Assert.True(vault.Exists(dActive.StorageKey));
        Assert.True(vault.Exists(dUncertain.StorageKey));
        Assert.True(vault.Exists(dHeld.StorageKey));

        JobDocument expiredRow = await db.JobDocuments.SingleAsync(d => d.Id == "d-exp");
        Assert.True(expiredRow.IsDeleted);
        Assert.NotNull(expiredRow.DeletedAtMs);

        IReadOnlyList<AuditEvent> audits = await audit.ListRecentAsync(shop.Id);
        Assert.Single(audits);
        Assert.Equal("document_purged", audits[0].Action);
    }

    [Fact]
    public async Task AuditLogger_RedactsSensitiveKeys()
    {
        await using PrintSetuDbContext db = CreateDbContext(_dbPath);
        await db.Database.MigrateAsync();
        AuditLogger audit = new(db);

        await audit.WriteAsync(
            shopId: "s1",
            actorType: "admin",
            actorId: "u1",
            action: "device_paired",
            targetType: "device_pairing",
            targetId: "dev1",
            details: new Dictionary<string, object?>
            {
                ["deviceName"] = "Counter Phone 1",
                ["pairingToken"] = "super-secret-token",
                ["adminPassword"] = "hunter2",
                ["apiKey"] = "sk_live_123",
                ["passphrase"] = "my-backup-phrase",
            });

        AuditEvent saved = await db.AuditEvents.SingleAsync();
        Assert.Contains("Counter Phone 1", saved.DetailsJson, StringComparison.Ordinal);
        Assert.DoesNotContain("super-secret-token", saved.DetailsJson, StringComparison.Ordinal);
        Assert.DoesNotContain("hunter2", saved.DetailsJson, StringComparison.Ordinal);
        Assert.DoesNotContain("sk_live_123", saved.DetailsJson, StringComparison.Ordinal);
        Assert.DoesNotContain("my-backup-phrase", saved.DetailsJson, StringComparison.Ordinal);
        Assert.Contains("[REDACTED]", saved.DetailsJson, StringComparison.Ordinal);
    }

    [Fact]
    public async Task EncryptedBackupAndRestore_RoundTripsDetectsTamperingAndWrongPassphrase()
    {
        const string passphrase = "correct-horse-battery-staple";
        await using PrintSetuDbContext db = CreateDbContext(_dbPath);
        await db.Database.MigrateAsync();

        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        db.Shops.Add(new Shop { Id = "shop-bk", Slug = "bk-shop", Name = "Backup Verified Shop", CreatedAtMs = now, UpdatedAtMs = now });
        await db.SaveChangesAsync();

        AuditLogger audit = new(db);
        EncryptedBackupService backupService = new(db, audit);

        // Short passphrase rejected.
        await Assert.ThrowsAsync<ArgumentException>(
            () => backupService.CreateAndVerifyBackupAsync(_dbPath, _backupDir, "too-short"));

        BackupResult backup = await backupService.CreateAndVerifyBackupAsync(_dbPath, _backupDir, passphrase, actorId: "admin-1");
        Assert.True(File.Exists(backup.FilePath));
        Assert.True(backup.SizeBytes > 0);
        BackupRecord dbRecord = await db.BackupRecords.SingleAsync(r => r.Id == backup.BackupId);
        Assert.Equal("verified", dbRecord.Status);

        // Wrong passphrase rejected.
        string wrongTarget = Path.Combine(_tempDir, "restore-wrong", "printsetu.db");
        await Assert.ThrowsAsync<CryptographicException>(
            () => EncryptedBackupService.RestoreToIsolatedPathAsync(backup.FilePath, wrongTarget, "wrong-passphrase-value"));
        Assert.False(File.Exists(wrongTarget));

        // Tampered ciphertext rejected.
        byte[] tampered = await File.ReadAllBytesAsync(backup.FilePath);
        tampered[^1] ^= 0xFF;
        string tamperedPath = Path.Combine(_backupDir, "tampered.psbak");
        await File.WriteAllBytesAsync(tamperedPath, tampered);
        string tamperedTarget = Path.Combine(_tempDir, "restore-tampered", "printsetu.db");
        await Assert.ThrowsAsync<CryptographicException>(
            () => EncryptedBackupService.RestoreToIsolatedPathAsync(tamperedPath, tamperedTarget, passphrase));
        Assert.False(File.Exists(tamperedTarget));

        // Valid isolated restore matches source row data & passes integrity check.
        string restorePath = Path.Combine(_tempDir, "restore-ok", "printsetu.db");
        RestoreResult restore = await EncryptedBackupService.RestoreToIsolatedPathAsync(backup.FilePath, restorePath, passphrase);
        Assert.True(restore.IntegrityCheckPassed);
        Assert.Equal("ok", restore.IntegrityMessage);

        // Refuse overwriting existing target file.
        await Assert.ThrowsAsync<IOException>(
            () => EncryptedBackupService.RestoreToIsolatedPathAsync(backup.FilePath, restorePath, passphrase));

        await using PrintSetuDbContext restoredDb = CreateDbContext(restorePath);
        Shop restoredShop = await restoredDb.Shops.SingleAsync(s => s.Id == "shop-bk");
        Assert.Equal("Backup Verified Shop", restoredShop.Name);
    }

    private static PrintSetuDbContext CreateDbContext(string dbPath)
    {
        DbContextOptionsBuilder<PrintSetuDbContext> builder = new();
        builder.UseSqlite($"Data Source={dbPath}")
            .AddInterceptors(new SqlitePragmaInterceptor());
        return new PrintSetuDbContext(builder.Options);
    }

    private static void AddJobWithDoc(
        PrintSetuDbContext db,
        string shopId,
        string docId,
        StoredDocumentResult stored,
        string jobId,
        string jobNumber,
        string status,
        bool isHold,
        long expiresAtMs,
        long nowMs)
    {
        db.JobDocuments.Add(new JobDocument
        {
            Id = docId,
            ShopId = shopId,
            StorageKey = stored.StorageKey,
            OriginalFileName = stored.SanitizedFileName,
            ContentType = stored.ContentType,
            SizeBytes = stored.SizeBytes,
            Sha256Hex = stored.Sha256Hex,
            CreatedAtMs = nowMs,
        });

        db.PrintJobs.Add(new PrintJob
        {
            Id = jobId,
            ShopId = shopId,
            JobNumber = jobNumber,
            ClientScope = "test",
            IdempotencyKey = jobId,
            Status = status,
            IsHoldEnabled = isHold,
            RetentionExpiresAtMs = expiresAtMs,
            CreatedAtMs = nowMs,
            UpdatedAtMs = nowMs,
            Items =
            [
                new PrintJobItem
                {
                    Id = $"item-{jobId}",
                    DocumentId = docId,
                    Copies = 1,
                    PageCount = 1,
                    LineAmountPaise = 200,
                },
            ],
        });
    }

    private static async Task<string> ReadPragmaStringAsync(DbConnection conn, string sql)
    {
        await using DbCommand cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        object? value = await cmd.ExecuteScalarAsync();
        return value?.ToString() ?? string.Empty;
    }

    public void Dispose()
    {
        SqliteConnection.ClearAllPools();
        if (Directory.Exists(_tempDir))
        {
            Directory.Delete(_tempDir, recursive: true);
        }
    }

    private sealed class FixedTimeProvider(DateTimeOffset startUtc) : TimeProvider
    {
        private readonly DateTimeOffset _now = startUtc;

        public override DateTimeOffset GetUtcNow() => _now;
    }
}
