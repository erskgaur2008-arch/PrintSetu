using Microsoft.EntityFrameworkCore;
using PrintSetu.Data.Audit;
using PrintSetu.Data.Entities;

namespace PrintSetu.Data.Storage;

public sealed record RetentionSweepResult(int DocumentsDeleted, int DocumentsSkippedActiveOrHeld);

/// <summary>
/// Safely purges expired customer document binaries while strictly preserving files
/// referenced by active, queued, uncertain, failed, or operator-held jobs.
/// </summary>
public sealed class RetentionService(
    PrintSetuDbContext dbContext,
    DocumentVault vault,
    AuditLogger auditLogger,
    TimeProvider? timeProvider = null)
{
    private readonly PrintSetuDbContext _dbContext = dbContext;
    private readonly DocumentVault _vault = vault;
    private readonly AuditLogger _auditLogger = auditLogger;
    private readonly TimeProvider _timeProvider = timeProvider ?? TimeProvider.System;

    public async Task<RetentionSweepResult> PurgeExpiredDocumentsAsync(CancellationToken cancellationToken = default)
    {
        long nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();

        List<JobDocument> candidateDocs = await _dbContext.JobDocuments
            .Where(d => !d.IsDeleted)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        int deleted = 0;
        int skipped = 0;

        foreach (JobDocument doc in candidateDocs)
        {
            List<PrintJob> referencingJobs = await _dbContext.PrintJobItems
                .Where(i => i.DocumentId == doc.Id)
                .Select(i => i.Job)
                .Distinct()
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);

            // Never delete unlinked documents automatically unless explicitly expired in a later workflow.
            if (referencingJobs.Count == 0)
            {
                skipped++;
                continue;
            }

            bool allEligible = referencingJobs.All(j =>
                !j.IsHoldEnabled &&
                JobStatuses.RetentionDeletableStates.Contains(j.Status) &&
                j.RetentionExpiresAtMs.HasValue &&
                j.RetentionExpiresAtMs.Value <= nowMs);

            if (!allEligible)
            {
                skipped++;
                continue;
            }

            _vault.DeleteIfExists(doc.StorageKey);
            doc.IsDeleted = true;
            doc.DeletedAtMs = nowMs;

            _auditLogger.Add(
                shopId: doc.ShopId,
                actorType: "system",
                actorId: "retention_service",
                action: "document_purged",
                targetType: "job_document",
                targetId: doc.Id,
                details: new Dictionary<string, object?>
                {
                    ["sizeBytes"] = doc.SizeBytes,
                    ["referencingJobCount"] = referencingJobs.Count,
                });

            deleted++;
        }

        if (deleted > 0)
        {
            await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }

        return new RetentionSweepResult(deleted, skipped);
    }
}
