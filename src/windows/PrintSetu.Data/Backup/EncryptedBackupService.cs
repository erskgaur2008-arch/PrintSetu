using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Data.Sqlite;
using PrintSetu.Data.Audit;
using PrintSetu.Data.Entities;

namespace PrintSetu.Data.Backup;

public sealed record BackupResult(
    string BackupId,
    string FilePath,
    string Sha256Hex,
    long SizeBytes,
    DateTimeOffset VerifiedAtUtc);

public sealed record RestoreResult(
    string RestoredDatabasePath,
    bool IntegrityCheckPassed,
    string IntegrityMessage);

/// <summary>
/// Creates and verifies AES-256-GCM encrypted SQLite backups using the SQLite Online Backup API
/// (safe during active WAL writes) and PBKDF2-SHA256 passphrase key derivation (ADR 0008).
/// </summary>
public sealed class EncryptedBackupService(
    PrintSetuDbContext dbContext,
    AuditLogger auditLogger,
    TimeProvider? timeProvider = null)
{
    private const int Pbkdf2Iterations = 600_000;
    private const int SaltLength = 16;
    private const int NonceLength = 12;
    private const int TagLength = 16;
    private const int KeyLength = 32; // AES-256
    private const int HeaderLength = 6 + 4 + SaltLength + NonceLength; // Magic(6) + Iter(4) + Salt(16) + Nonce(12)

    private static readonly byte[] MagicBytes = "PSBK01"u8.ToArray();

    private readonly PrintSetuDbContext _dbContext = dbContext;
    private readonly AuditLogger _auditLogger = auditLogger;
    private readonly TimeProvider _timeProvider = timeProvider ?? TimeProvider.System;

    public async Task<BackupResult> CreateAndVerifyBackupAsync(
        string sourceDatabasePath,
        string backupDirectory,
        string passphrase,
        string actorId = "system",
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(sourceDatabasePath);
        ArgumentException.ThrowIfNullOrWhiteSpace(backupDirectory);
        ValidatePassphrase(passphrase);

        string fullSource = Path.GetFullPath(sourceDatabasePath);
        string fullBackupDir = Path.GetFullPath(backupDirectory);
        Directory.CreateDirectory(fullBackupDir);

        DateTimeOffset now = _timeProvider.GetUtcNow();
        string backupId = Guid.NewGuid().ToString("N");
        string fileName = $"printsetu-backup-{now:yyyyMMdd-HHmmss}-{backupId[..8]}.psbak";
        string outputPath = Path.Combine(fullBackupDir, fileName);
        string tempSnapshotPath = Path.Combine(fullBackupDir, $".snapshot-{backupId}.db.tmp");
        string tempArchivePath = Path.Combine(fullBackupDir, $".archive-{backupId}.psbak.tmp");

        try
        {
            // 1. Consistent live SQLite Online Backup snapshot (safe under WAL mode).
            await CreateOnlineSqliteSnapshotAsync(fullSource, tempSnapshotPath, cancellationToken).ConfigureAwait(false);
            byte[] plaintextDb = await File.ReadAllBytesAsync(tempSnapshotPath, cancellationToken).ConfigureAwait(false);

            // 2. Encrypt with AES-256-GCM + PBKDF2-SHA256.
            byte[] salt = RandomNumberGenerator.GetBytes(SaltLength);
            byte[] nonce = RandomNumberGenerator.GetBytes(NonceLength);
            byte[] key = DeriveKey(passphrase, salt, Pbkdf2Iterations);
            byte[] header = BuildHeader(Pbkdf2Iterations, salt, nonce);
            byte[] ciphertext = new byte[plaintextDb.Length];
            byte[] tag = new byte[TagLength];

            try
            {
                using AesGcm aes = new(key, TagLength);
                aes.Encrypt(nonce, plaintextDb, ciphertext, tag, associatedData: header);

                // 3. Write header + tag + ciphertext atomically.
                await using (FileStream fs = new(
                    tempArchivePath,
                    FileMode.CreateNew,
                    FileAccess.Write,
                    FileShare.None,
                    bufferSize: 81920,
                    useAsync: true))
                {
                    await fs.WriteAsync(header, cancellationToken).ConfigureAwait(false);
                    await fs.WriteAsync(tag, cancellationToken).ConfigureAwait(false);
                    await fs.WriteAsync(ciphertext, cancellationToken).ConfigureAwait(false);
                    await fs.FlushAsync(cancellationToken).ConfigureAwait(false);
                    fs.Flush(flushToDisk: true);
                }

                // 4. Verify immediately by decrypting tag and computing SHA-256 before reporting success.
                byte[] archiveBytes = await File.ReadAllBytesAsync(tempArchivePath, cancellationToken).ConfigureAwait(false);
                VerifyArchiveBytes(archiveBytes, passphrase);
                string sha256Hex = Convert.ToHexStringLower(SHA256.HashData(archiveBytes));

                File.Move(tempArchivePath, outputPath, overwrite: false);

                DateTimeOffset verifiedAt = _timeProvider.GetUtcNow();
                BackupRecord record = new()
                {
                    Id = backupId,
                    FileName = fileName,
                    Sha256Hex = sha256Hex,
                    SizeBytes = archiveBytes.LongLength,
                    Status = "verified",
                    EncryptedWithPassphrase = true,
                    VerifiedAtMs = verifiedAt.ToUnixTimeMilliseconds(),
                    CreatedAtMs = now.ToUnixTimeMilliseconds(),
                };
                _dbContext.BackupRecords.Add(record);
                _auditLogger.Add(
                    shopId: null,
                    actorType: "system",
                    actorId: actorId,
                    action: "backup_verified",
                    targetType: "backup_record",
                    targetId: backupId,
                    details: new Dictionary<string, object?>
                    {
                        ["fileName"] = fileName,
                        ["sizeBytes"] = archiveBytes.LongLength,
                    });
                await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

                return new BackupResult(backupId, outputPath, sha256Hex, archiveBytes.LongLength, verifiedAt);
            }
            finally
            {
                CryptographicOperations.ZeroMemory(key);
                CryptographicOperations.ZeroMemory(plaintextDb);
            }
        }
        finally
        {
            TryDeleteFile(tempSnapshotPath);
            TryDeleteFile(tempArchivePath);
        }
    }

    public static async Task<RestoreResult> RestoreToIsolatedPathAsync(
        string archivePath,
        string targetDatabasePath,
        string passphrase,
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(archivePath);
        ArgumentException.ThrowIfNullOrWhiteSpace(targetDatabasePath);
        ValidatePassphrase(passphrase);

        string fullTarget = Path.GetFullPath(targetDatabasePath);
        if (File.Exists(fullTarget))
        {
            throw new IOException($"Target restore path already exists: '{fullTarget}'. Refuse to overwrite.");
        }

        byte[] archiveBytes = await File.ReadAllBytesAsync(archivePath, cancellationToken).ConfigureAwait(false);
        byte[] plaintextDb = DecryptArchiveBytes(archiveBytes, passphrase);

        string targetDir = Path.GetDirectoryName(fullTarget)!;
        Directory.CreateDirectory(targetDir);
        string tempPath = $"{fullTarget}.restore.tmp";

        try
        {
            await File.WriteAllBytesAsync(tempPath, plaintextDb, cancellationToken).ConfigureAwait(false);
            var (ok, message) = await RunStandaloneIntegrityCheckAsync(tempPath, cancellationToken).ConfigureAwait(false);
            if (!ok)
            {
                throw new CryptographicException($"Restored SQLite database failed integrity check: {message}");
            }

            File.Move(tempPath, fullTarget, overwrite: false);
            return new RestoreResult(fullTarget, IntegrityCheckPassed: true, message);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plaintextDb);
            TryDeleteFile(tempPath);
        }
    }

    private static void VerifyArchiveBytes(byte[] archiveBytes, string passphrase)
    {
        byte[] decrypted = DecryptArchiveBytes(archiveBytes, passphrase);
        try
        {
            // Confirm SQLite file header ("SQLite format 3\0").
            ReadOnlySpan<byte> sqliteHeader = "SQLite format 3\0"u8;
            if (decrypted.Length < sqliteHeader.Length || !decrypted.AsSpan(0, sqliteHeader.Length).SequenceEqual(sqliteHeader))
            {
                throw new CryptographicException("Decrypted backup payload is not a valid SQLite database.");
            }
        }
        finally
        {
            CryptographicOperations.ZeroMemory(decrypted);
        }
    }

    private static byte[] DecryptArchiveBytes(byte[] archiveBytes, string passphrase)
    {
        if (archiveBytes.Length < HeaderLength + TagLength)
        {
            throw new CryptographicException("Backup archive is truncated or invalid.");
        }

        ReadOnlySpan<byte> header = archiveBytes.AsSpan(0, HeaderLength);
        if (!header[..MagicBytes.Length].SequenceEqual(MagicBytes))
        {
            throw new CryptographicException("Backup archive magic header is invalid.");
        }

        int iterations = BinaryPrimitives.ReadInt32LittleEndian(header.Slice(MagicBytes.Length, 4));
        if (iterations is < 100_000 or > 5_000_000)
        {
            throw new CryptographicException("Backup archive KDF iteration count is outside allowed bounds.");
        }

        ReadOnlySpan<byte> salt = header.Slice(MagicBytes.Length + 4, SaltLength);
        ReadOnlySpan<byte> nonce = header.Slice(MagicBytes.Length + 4 + SaltLength, NonceLength);
        ReadOnlySpan<byte> tag = archiveBytes.AsSpan(HeaderLength, TagLength);
        ReadOnlySpan<byte> ciphertext = archiveBytes.AsSpan(HeaderLength + TagLength);

        byte[] key = DeriveKey(passphrase, salt, iterations);
        byte[] plaintext = new byte[ciphertext.Length];

        try
        {
            using AesGcm aes = new(key, TagLength);
            aes.Decrypt(nonce, ciphertext, tag, plaintext, associatedData: header);
            return plaintext;
        }
        catch (AuthenticationTagMismatchException ex)
        {
            CryptographicOperations.ZeroMemory(plaintext);
            throw new CryptographicException("Backup decryption failed: wrong passphrase or tampered archive.", ex);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(key);
        }
    }

    private static byte[] BuildHeader(int iterations, ReadOnlySpan<byte> salt, ReadOnlySpan<byte> nonce)
    {
        byte[] header = new byte[HeaderLength];
        MagicBytes.CopyTo(header);
        BinaryPrimitives.WriteInt32LittleEndian(header.AsSpan(MagicBytes.Length, 4), iterations);
        salt.CopyTo(header.AsSpan(MagicBytes.Length + 4, SaltLength));
        nonce.CopyTo(header.AsSpan(MagicBytes.Length + 4 + SaltLength, NonceLength));
        return header;
    }

    private static byte[] DeriveKey(string passphrase, ReadOnlySpan<byte> salt, int iterations) =>
        Rfc2898DeriveBytes.Pbkdf2(
            Encoding.UTF8.GetBytes(passphrase),
            salt,
            iterations,
            HashAlgorithmName.SHA256,
            KeyLength);

    private static void ValidatePassphrase(string passphrase)
    {
        if (string.IsNullOrWhiteSpace(passphrase) || passphrase.Length < 12)
        {
            throw new ArgumentException("Backup passphrase must be at least 12 characters.", nameof(passphrase));
        }
    }

    private static async Task CreateOnlineSqliteSnapshotAsync(
        string sourcePath,
        string destinationPath,
        CancellationToken cancellationToken)
    {
        string sourceCs = new SqliteConnectionStringBuilder { DataSource = sourcePath, Mode = SqliteOpenMode.ReadOnly, Pooling = false }.ToString();
        string destCs = new SqliteConnectionStringBuilder { DataSource = destinationPath, Mode = SqliteOpenMode.ReadWriteCreate, Pooling = false }.ToString();

        await using SqliteConnection source = new(sourceCs);
        await using SqliteConnection destination = new(destCs);
        await source.OpenAsync(cancellationToken).ConfigureAwait(false);
        await destination.OpenAsync(cancellationToken).ConfigureAwait(false);

        source.BackupDatabase(destination);
    }

    private static async Task<(bool Ok, string Message)> RunStandaloneIntegrityCheckAsync(
        string databasePath,
        CancellationToken cancellationToken)
    {
        string cs = new SqliteConnectionStringBuilder { DataSource = databasePath, Mode = SqliteOpenMode.ReadOnly, Pooling = false }.ToString();
        await using SqliteConnection conn = new(cs);
        await conn.OpenAsync(cancellationToken).ConfigureAwait(false);

        await using SqliteCommand cmd = conn.CreateCommand();
        cmd.CommandText = "PRAGMA integrity_check;";
        object? result = await cmd.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false);
        string text = result?.ToString() ?? string.Empty;
        return (string.Equals(text, "ok", StringComparison.OrdinalIgnoreCase), text);
    }

    private static void TryDeleteFile(string path)
    {
        try
        {
            if (File.Exists(path))
            {
                File.Delete(path);
            }
        }
        catch
        {
            // Best-effort cleanup of temp snapshot/archive.
        }
    }
}
