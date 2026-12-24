namespace PrintSetu.Data.Entities;

public sealed class LoyaltyAccount
{
    public string Id { get; set; } = string.Empty;
    public string ShopId { get; set; } = string.Empty;
    public Shop Shop { get; set; } = null!;
    public string AnonymousHandle { get; set; } = string.Empty;
    public bool IsOptIn { get; set; }
    public long PointsBalance { get; set; }
    public long CreatedAtMs { get; set; }
    public long UpdatedAtMs { get; set; }
}

public sealed class LoyaltyLedgerEntry
{
    public long Id { get; set; }
    public string AccountId { get; set; } = string.Empty;
    public LoyaltyAccount Account { get; set; } = null!;
    public string? JobId { get; set; }
    public string EntryType { get; set; } = string.Empty;
    public long PointsDelta { get; set; }
    public string IdempotencyKey { get; set; } = string.Empty;
    public string ActorId { get; set; } = string.Empty;
    public long OccurredAtMs { get; set; }
}

public sealed class RewardToken
{
    public string Id { get; set; } = string.Empty;
    public string AccountId { get; set; } = string.Empty;
    public LoyaltyAccount Account { get; set; } = null!;
    public string TokenHash { get; set; } = string.Empty;
    public string Status { get; set; } = "issued";
    public long ExpiresAtMs { get; set; }
    public long? RedeemedAtMs { get; set; }
    public string? RedeemedJobId { get; set; }
}

public sealed class AuditEvent
{
    public long Id { get; set; }
    public string? ShopId { get; set; }
    public string ActorType { get; set; } = string.Empty;
    public string ActorId { get; set; } = string.Empty;
    public string Action { get; set; } = string.Empty;
    public string TargetType { get; set; } = string.Empty;
    public string TargetId { get; set; } = string.Empty;
    public string DetailsJson { get; set; } = "{}";
    public long OccurredAtMs { get; set; }
}

public sealed class BackupRecord
{
    public string Id { get; set; } = string.Empty;
    public string FileName { get; set; } = string.Empty;
    public string Sha256Hex { get; set; } = string.Empty;
    public long SizeBytes { get; set; }
    public string Status { get; set; } = "pending";
    public bool EncryptedWithPassphrase { get; set; }
    public long? VerifiedAtMs { get; set; }
    public string? ErrorMessage { get; set; }
    public long CreatedAtMs { get; set; }
}

public sealed class CloudSyncOutboxItem
{
    public long Id { get; set; }
    public string ShopId { get; set; } = string.Empty;
    public Shop Shop { get; set; } = null!;
    public string EventType { get; set; } = string.Empty;
    public string PayloadJson { get; set; } = "{}";
    public string Status { get; set; } = "pending";
    public int Attempts { get; set; }
    public long CreatedAtMs { get; set; }
    public long? LastAttemptAtMs { get; set; }
}

public sealed class AppSetting
{
    public string Key { get; set; } = string.Empty;
    public string Value { get; set; } = string.Empty;
    public long UpdatedAtMs { get; set; }
}
