using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;
using PrintSetu.Data.Entities;

namespace PrintSetu.Data;

public sealed class PrintSetuDbContext(DbContextOptions<PrintSetuDbContext> options) : DbContext(options)
{
    public DbSet<Shop> Shops => Set<Shop>();
    public DbSet<Counter> Counters => Set<Counter>();
    public DbSet<User> Users => Set<User>();
    public DbSet<DevicePairing> DevicePairings => Set<DevicePairing>();
    public DbSet<ServiceDefinition> Services => Set<ServiceDefinition>();
    public DbSet<PriceRule> PriceRules => Set<PriceRule>();
    public DbSet<TaxRule> TaxRules => Set<TaxRule>();
    public DbSet<PrinterRecord> Printers => Set<PrinterRecord>();
    public DbSet<PrinterStatusSnapshot> PrinterStatusSnapshots => Set<PrinterStatusSnapshot>();

    public DbSet<JobDocument> JobDocuments => Set<JobDocument>();
    public DbSet<PrintJob> PrintJobs => Set<PrintJob>();
    public DbSet<PrintJobItem> PrintJobItems => Set<PrintJobItem>();
    public DbSet<JobStateEvent> JobStateEvents => Set<JobStateEvent>();
    public DbSet<Quote> Quotes => Set<Quote>();
    public DbSet<PaymentRecord> PaymentRecords => Set<PaymentRecord>();
    public DbSet<RefundRecord> RefundRecords => Set<RefundRecord>();

    public DbSet<LoyaltyAccount> LoyaltyAccounts => Set<LoyaltyAccount>();
    public DbSet<LoyaltyLedgerEntry> LoyaltyLedgerEntries => Set<LoyaltyLedgerEntry>();
    public DbSet<RewardToken> RewardTokens => Set<RewardToken>();
    public DbSet<AuditEvent> AuditEvents => Set<AuditEvent>();
    public DbSet<BackupRecord> BackupRecords => Set<BackupRecord>();
    public DbSet<CloudSyncOutboxItem> CloudSyncOutbox => Set<CloudSyncOutboxItem>();
    public DbSet<AppSetting> AppSettings => Set<AppSetting>();

    public async Task<(bool Ok, string Message)> RunIntegrityCheckAsync(CancellationToken cancellationToken = default)
    {
        DbConnection connection = Database.GetDbConnection();
        bool wasClosed = connection.State != System.Data.ConnectionState.Open;
        if (wasClosed)
        {
            await connection.OpenAsync(cancellationToken).ConfigureAwait(false);
        }

        try
        {
            await using DbCommand cmd = connection.CreateCommand();
            cmd.CommandText = "PRAGMA integrity_check;";
            object? result = await cmd.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false);
            string text = result?.ToString() ?? string.Empty;
            bool ok = string.Equals(text, "ok", StringComparison.OrdinalIgnoreCase);
            return (ok, ok ? "ok" : text);
        }
        finally
        {
            if (wasClosed)
            {
                await connection.CloseAsync().ConfigureAwait(false);
            }
        }
    }

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);

        modelBuilder.Entity<Shop>(b =>
        {
            b.ToTable("shops");
            b.HasKey(x => x.Id);
            b.HasIndex(x => x.Slug).IsUnique();
        });

        modelBuilder.Entity<Counter>(b =>
        {
            b.ToTable("counters");
            b.HasKey(x => x.Id);
            b.HasIndex(x => new { x.ShopId, x.Code }).IsUnique();
            b.HasOne(x => x.Shop).WithMany().HasForeignKey(x => x.ShopId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<User>(b =>
        {
            b.ToTable("users");
            b.HasKey(x => x.Id);
            b.HasIndex(x => new { x.ShopId, x.Username }).IsUnique();
            b.HasOne(x => x.Shop).WithMany().HasForeignKey(x => x.ShopId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<DevicePairing>(b =>
        {
            b.ToTable("device_pairings");
            b.HasKey(x => x.Id);
            b.HasIndex(x => x.TokenHash).IsUnique();
            b.HasOne(x => x.Shop).WithMany().HasForeignKey(x => x.ShopId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<ServiceDefinition>(b =>
        {
            b.ToTable("services");
            b.HasKey(x => x.Id);
            b.HasIndex(x => new { x.ShopId, x.Code }).IsUnique();
            b.HasOne(x => x.Shop).WithMany().HasForeignKey(x => x.ShopId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<PriceRule>(b =>
        {
            b.ToTable("price_rules");
            b.HasKey(x => x.Id);
            b.HasIndex(x => new { x.ShopId, x.ServiceId, x.PaperSize, x.IsColour, x.IsDuplex, x.IsActive });
            b.HasOne(x => x.Shop).WithMany().HasForeignKey(x => x.ShopId).OnDelete(DeleteBehavior.Restrict);
            b.HasOne(x => x.Service).WithMany().HasForeignKey(x => x.ServiceId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<TaxRule>(b =>
        {
            b.ToTable("tax_rules");
            b.HasKey(x => x.Id);
            b.HasOne(x => x.Shop).WithMany().HasForeignKey(x => x.ShopId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<PrinterRecord>(b =>
        {
            b.ToTable("printers");
            b.HasKey(x => x.Id);
            b.HasIndex(x => new { x.ShopId, x.SystemName }).IsUnique();
            b.HasOne(x => x.Shop).WithMany().HasForeignKey(x => x.ShopId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<PrinterStatusSnapshot>(b =>
        {
            b.ToTable("printer_status_snapshots");
            b.HasKey(x => x.Id);
            b.HasIndex(x => new { x.PrinterId, x.CapturedAtMs });
            b.HasOne(x => x.Printer).WithMany().HasForeignKey(x => x.PrinterId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<JobDocument>(b =>
        {
            b.ToTable("job_documents");
            b.HasKey(x => x.Id);
            b.HasIndex(x => x.StorageKey).IsUnique();
            b.HasIndex(x => new { x.ShopId, x.IsDeleted });
            b.HasOne(x => x.Shop).WithMany().HasForeignKey(x => x.ShopId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<PrintJob>(b =>
        {
            b.ToTable("print_jobs");
            b.HasKey(x => x.Id);
            b.HasIndex(x => new { x.ShopId, x.ClientScope, x.IdempotencyKey }).IsUnique();
            b.HasIndex(x => new { x.ShopId, x.JobNumber }).IsUnique();
            b.HasIndex(x => new { x.ShopId, x.Status, x.CreatedAtMs });
            b.HasIndex(x => new { x.Status, x.RetentionExpiresAtMs });
            b.HasIndex(x => x.AccessTokenHash);
            b.HasOne(x => x.Shop).WithMany().HasForeignKey(x => x.ShopId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<PrintJobItem>(b =>
        {
            b.ToTable("print_job_items");
            b.HasKey(x => x.Id);
            b.HasOne(x => x.Job).WithMany(j => j.Items).HasForeignKey(x => x.JobId).OnDelete(DeleteBehavior.Cascade);
            b.HasOne(x => x.Document).WithMany().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<JobStateEvent>(b =>
        {
            b.ToTable("job_state_events");
            b.HasKey(x => x.Id);
            b.HasIndex(x => new { x.JobId, x.OccurredAtMs });
            b.HasOne(x => x.Job).WithMany(j => j.StateEvents).HasForeignKey(x => x.JobId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<Quote>(b =>
        {
            b.ToTable("quotes");
            b.HasKey(x => x.Id);
            b.HasIndex(x => new { x.ShopId, x.ExpiresAtMs });
            b.HasOne(x => x.Shop).WithMany().HasForeignKey(x => x.ShopId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<PaymentRecord>(b =>
        {
            b.ToTable("payment_records");
            b.HasKey(x => x.Id);
            b.HasIndex(x => new { x.ShopId, x.IdempotencyKey }).IsUnique();
            b.HasIndex(x => x.JobId);
            b.HasOne(x => x.Shop).WithMany().HasForeignKey(x => x.ShopId).OnDelete(DeleteBehavior.Restrict);
            b.HasOne(x => x.Job).WithMany().HasForeignKey(x => x.JobId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<RefundRecord>(b =>
        {
            b.ToTable("refund_records");
            b.HasKey(x => x.Id);
            b.HasIndex(x => new { x.ShopId, x.IdempotencyKey }).IsUnique();
            b.HasOne(x => x.Shop).WithMany().HasForeignKey(x => x.ShopId).OnDelete(DeleteBehavior.Restrict);
            b.HasOne(x => x.PaymentRecord).WithMany().HasForeignKey(x => x.PaymentRecordId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<LoyaltyAccount>(b =>
        {
            b.ToTable("loyalty_accounts");
            b.HasKey(x => x.Id);
            b.HasIndex(x => new { x.ShopId, x.AnonymousHandle }).IsUnique();
            b.HasOne(x => x.Shop).WithMany().HasForeignKey(x => x.ShopId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<LoyaltyLedgerEntry>(b =>
        {
            b.ToTable("loyalty_ledger_entries");
            b.HasKey(x => x.Id);
            b.HasIndex(x => new { x.AccountId, x.IdempotencyKey }).IsUnique();
            b.HasOne(x => x.Account).WithMany().HasForeignKey(x => x.AccountId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<RewardToken>(b =>
        {
            b.ToTable("reward_tokens");
            b.HasKey(x => x.Id);
            b.HasIndex(x => x.TokenHash).IsUnique();
            b.HasOne(x => x.Account).WithMany().HasForeignKey(x => x.AccountId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<AuditEvent>(b =>
        {
            b.ToTable("audit_events");
            b.HasKey(x => x.Id);
            b.HasIndex(x => new { x.ShopId, x.OccurredAtMs });
            b.HasIndex(x => new { x.TargetType, x.TargetId });
        });

        modelBuilder.Entity<BackupRecord>(b =>
        {
            b.ToTable("backup_records");
            b.HasKey(x => x.Id);
            b.HasIndex(x => x.CreatedAtMs);
        });

        modelBuilder.Entity<CloudSyncOutboxItem>(b =>
        {
            b.ToTable("cloud_sync_outbox");
            b.HasKey(x => x.Id);
            b.HasIndex(x => new { x.Status, x.CreatedAtMs });
            b.HasOne(x => x.Shop).WithMany().HasForeignKey(x => x.ShopId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<AppSetting>(b =>
        {
            b.ToTable("app_settings");
            b.HasKey(x => x.Key);
        });
    }
}

/// <summary>
/// Design-time factory for EF Core migration tooling (`dotnet ef migrations add`).
/// </summary>
public sealed class PrintSetuDesignTimeDbContextFactory : IDesignTimeDbContextFactory<PrintSetuDbContext>
{
    public PrintSetuDbContext CreateDbContext(string[] args)
    {
        DbContextOptionsBuilder<PrintSetuDbContext> builder = new();
        builder.UseSqlite("Data Source=printsetu-design-time.db")
            .AddInterceptors(new SqlitePragmaInterceptor());
        return new PrintSetuDbContext(builder.Options);
    }
}
