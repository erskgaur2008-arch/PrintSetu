using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using PrintSetu.Core;
using PrintSetu.Data.Audit;
using PrintSetu.Data.Entities;
using PrintSetu.Data.Storage;
using PrintSetu.Printing;

namespace PrintSetu.Data.Jobs;

public sealed record SubmitJobItemRequest(
    string DocumentId,
    string ServiceCode,
    string PaperSize,
    string ColorMode,
    string Orientation,
    string DuplexMode,
    string ScalingMode,
    int Copies,
    string PageRange);

public sealed record CreateQuotedJobRequest(
    string ShopId,
    string? CounterId,
    string ClientScope,
    string IdempotencyKey,
    string SourceChannel,
    IReadOnlyList<SubmitJobItemRequest> Items,
    string ActorType,
    string ActorId,
    long DiscountPaise = 0,
    int QuoteTtlMinutes = 15,
    int StatusTokenTtlHours = 48);

public sealed record JobCreationResult(
    bool Ok,
    bool IsDuplicate,
    PrintJob? Job,
    string? PlaintextAccessToken,
    string? ErrorCode,
    string? ErrorMessage)
{
    public static JobCreationResult Failed(string code, string message) =>
        new(false, false, null, null, code, message);
}

public sealed record JobActionResult(
    bool Ok,
    PrintJob? Job,
    string? ErrorCode,
    string? ErrorMessage)
{
    public static JobActionResult Failed(string code, string message) =>
        new(false, null, code, message);
}

public sealed record DispatchResult(
    bool Attempted,
    PrintJob? Job,
    PrinterInfo? Printer,
    SpoolerDispatchResult? SpoolerResult,
    string? ErrorCode,
    string? ErrorMessage);

public sealed record CrashRecoveryResult(int JobsMovedToUncertain);

/// <summary>
/// Authoritative transactional job engine implementing:
/// - Idempotent job creation with server-side document inspection &amp; integer-paise quoting
/// - Hashed short-lived CSPRNG per-job customer access tokens
/// - Stale-quote protection (no silent price drift or client tampering)
/// - Controlled state transitions recorded in job_state_events &amp; audit_events
/// - Safe spooler dispatch (never marks completed from spooler acceptance alone; never auto-retries uncertain jobs)
/// - Crash/restart recovery moving stuck "processing" jobs safely into spooler_uncertain with hold enabled.
/// </summary>
public sealed class JobEngine(
    PrintSetuDbContext dbContext,
    DocumentVault vault,
    AuditLogger auditLogger,
    IPrintProvider printProvider,
    TimeProvider? timeProvider = null)
{
    private readonly PrintSetuDbContext _dbContext = dbContext;
    private readonly DocumentVault _vault = vault;
    private readonly AuditLogger _auditLogger = auditLogger;
    private readonly IPrintProvider _printProvider = printProvider;
    private readonly TimeProvider _timeProvider = timeProvider ?? TimeProvider.System;

    public async Task<JobCreationResult> CreateOrGetQuotedJobAsync(
        CreateQuotedJobRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (string.IsNullOrWhiteSpace(request.ShopId) ||
            string.IsNullOrWhiteSpace(request.ClientScope) ||
            string.IsNullOrWhiteSpace(request.IdempotencyKey))
        {
            return JobCreationResult.Failed("invalid_request", "ShopId, ClientScope, and IdempotencyKey are required.");
        }

        if (request.Items.Count == 0)
        {
            return JobCreationResult.Failed("no_items", "At least one print item is required.");
        }

        // 1. Idempotency check — return existing job without creating duplicates.
        PrintJob? existing = await _dbContext.PrintJobs
            .Include(j => j.Items)
            .FirstOrDefaultAsync(
                j => j.ShopId == request.ShopId &&
                     j.ClientScope == request.ClientScope &&
                     j.IdempotencyKey == request.IdempotencyKey,
                cancellationToken)
            .ConfigureAwait(false);

        if (existing is not null)
        {
            // Never re-issue plaintext token on duplicate replay.
            return new JobCreationResult(true, IsDuplicate: true, existing, PlaintextAccessToken: null, null, null);
        }

        Shop? shop = await _dbContext.Shops
            .FirstOrDefaultAsync(s => s.Id == request.ShopId && s.IsActive, cancellationToken)
            .ConfigureAwait(false);
        if (shop is null)
        {
            return JobCreationResult.Failed("shop_not_found", $"Active shop '{request.ShopId}' was not found.");
        }

        long nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();

        // 2. Inspect actual documents from the vault and validate page ranges server-side.
        List<(SubmitJobItemRequest Req, JobDocument Doc, int SelectedPages)> inspectedItems = [];
        List<QuoteItemInput> quoteInputs = [];

        foreach (SubmitJobItemRequest item in request.Items)
        {
            if (item.Copies is < 1 or > PrinterCapabilityMatcher.MaxCopiesPerJob)
            {
                return JobCreationResult.Failed("invalid_copies", $"Copy count must be between 1 and {PrinterCapabilityMatcher.MaxCopiesPerJob}.");
            }

            JobDocument? doc = await _dbContext.JobDocuments
                .FirstOrDefaultAsync(d => d.Id == item.DocumentId && d.ShopId == request.ShopId && !d.IsDeleted, cancellationToken)
                .ConfigureAwait(false);
            if (doc is null)
            {
                return JobCreationResult.Failed("document_not_found", $"Document '{item.DocumentId}' was not found.");
            }

            DocumentInspectionResult inspection;
            await using (Stream docStream = _vault.OpenRead(doc.StorageKey))
            {
                inspection = DocumentInspector.Inspect(docStream, doc.ContentType);
            }

            if (!inspection.IsValid)
            {
                return JobCreationResult.Failed(
                    inspection.ErrorCode ?? "invalid_document",
                    inspection.ErrorMessage ?? "Document failed server inspection.");
            }

            doc.PageCount = inspection.PageCount;

            PageRangeParseResult pageRange = PageRangeParser.Parse(item.PageRange, inspection.PageCount);
            if (!pageRange.IsValid)
            {
                return JobCreationResult.Failed("invalid_page_range", pageRange.ErrorMessage ?? "Invalid page range.");
            }

            inspectedItems.Add((item, doc, pageRange.SelectedPageCount));
            quoteInputs.Add(new QuoteItemInput(
                ServiceCode: item.ServiceCode,
                PaperSize: item.PaperSize,
                IsColour: string.Equals(item.ColorMode, "colour", StringComparison.OrdinalIgnoreCase),
                IsDuplex: item.DuplexMode.StartsWith("duplex", StringComparison.OrdinalIgnoreCase),
                SelectedPageCount: pageRange.SelectedPageCount,
                Copies: item.Copies,
                CounterId: request.CounterId));
        }

        // 3. Authoritative server-side quote calculation (integer paise).
        List<PriceRule> dbRules = await _dbContext.PriceRules
            .Include(r => r.Service)
            .Where(r => r.ShopId == request.ShopId && r.IsActive)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        List<PricingRuleCandidate> ruleCandidates = dbRules
            .Select(r => new PricingRuleCandidate(
                r.Id, r.Service.Code, r.CounterId, r.PaperSize,
                r.IsColour, r.IsDuplex, r.UnitPricePaise, r.MinChargePaise,
                r.CurrencyCode, r.RuleVersion, r.EffectiveFromMs, r.IsActive))
            .ToList();

        TaxRule? activeTax = await _dbContext.TaxRules
            .Where(t => t.ShopId == request.ShopId && t.IsActive)
            .OrderByDescending(t => t.RateBasisPoints)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        TaxRuleInput? taxInput = activeTax is null
            ? null
            : new TaxRuleInput(activeTax.Id, activeTax.Name, activeTax.RateBasisPoints, activeTax.IsInclusive, activeTax.IsActive);

        QuoteCalculationResult quoteCalc = PricingEngine.Calculate(
            quoteInputs, ruleCandidates, taxInput, request.DiscountPaise, nowMs, shop.CurrencyCode);

        if (!quoteCalc.IsSuccess)
        {
            return JobCreationResult.Failed(quoteCalc.ErrorCode ?? "pricing_failed", quoteCalc.ErrorMessage ?? "Quote calculation failed.");
        }

        // 4. Generate short-lived CSPRNG access token — store ONLY its SHA-256 hash.
        string plaintextToken = GenerateOpaqueToken();
        string tokenHash = HashToken(plaintextToken);

        string jobId = Guid.NewGuid().ToString("N");
        string jobNumber = $"PS-{nowMs % 1_000_000:D6}-{jobId[..4].ToUpperInvariant()}";

        PrintJob job = new()
        {
            Id = jobId,
            ShopId = shop.Id,
            CounterId = request.CounterId,
            JobNumber = jobNumber,
            ClientScope = request.ClientScope,
            IdempotencyKey = request.IdempotencyKey,
            SourceChannel = request.SourceChannel,
            Status = JobStatuses.Quoted,
            QuotedAmountPaise = quoteCalc.TotalPaise,
            CurrencyCode = quoteCalc.CurrencyCode,
            QuoteVersion = quoteCalc.MaxRuleVersion,
            PricingSnapshotJson = quoteCalc.BreakdownJson,
            PaymentStatus = "unpaid",
            AccessTokenHash = tokenHash,
            AccessTokenExpiresAtMs = nowMs + (Math.Max(1, request.StatusTokenTtlHours) * 3_600_000L),
            CreatedAtMs = nowMs,
            UpdatedAtMs = nowMs,
        };

        for (int i = 0; i < inspectedItems.Count; i++)
        {
            var (req, doc, selectedPages) = inspectedItems[i];
            QuoteLineResult line = quoteCalc.Lines[i];
            job.Items.Add(new PrintJobItem
            {
                Id = Guid.NewGuid().ToString("N"),
                JobId = job.Id,
                DocumentId = doc.Id,
                Copies = req.Copies,
                PageRange = string.IsNullOrWhiteSpace(req.PageRange) ? "all" : req.PageRange.Trim(),
                ColorMode = req.ColorMode,
                PaperSize = req.PaperSize,
                Orientation = req.Orientation,
                DuplexMode = req.DuplexMode,
                ScalingMode = req.ScalingMode,
                PageCount = selectedPages,
                LineAmountPaise = line.LineTotalPaise,
            });
        }

        Quote quoteRow = new()
        {
            Id = Guid.NewGuid().ToString("N"),
            ShopId = shop.Id,
            JobId = job.Id,
            QuoteVersion = quoteCalc.MaxRuleVersion,
            AmountPaise = quoteCalc.TotalPaise,
            TaxPaise = quoteCalc.TaxPaise,
            DiscountPaise = quoteCalc.DiscountPaise,
            CurrencyCode = quoteCalc.CurrencyCode,
            BreakdownJson = quoteCalc.BreakdownJson,
            ExpiresAtMs = nowMs + (Math.Max(1, request.QuoteTtlMinutes) * 60_000L),
            CreatedAtMs = nowMs,
        };

        await using var tx = await _dbContext.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);
        _dbContext.PrintJobs.Add(job);
        _dbContext.Quotes.Add(quoteRow);
        RecordTransition(job, JobStatuses.Received, JobStatuses.Quoted, request.ActorType, request.ActorId, "Server validated document and computed authoritative quote.", nowMs);
        _auditLogger.Add(shop.Id, request.ActorType, request.ActorId, "job_quoted", "print_job", job.Id, new Dictionary<string, object?>
        {
            ["jobNumber"] = job.JobNumber,
            ["totalPaise"] = job.QuotedAmountPaise,
            ["currency"] = job.CurrencyCode,
            ["quoteVersion"] = job.QuoteVersion,
        });

        await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        await tx.CommitAsync(cancellationToken).ConfigureAwait(false);

        return new JobCreationResult(true, IsDuplicate: false, job, plaintextToken, null, null);
    }

    public async Task<JobActionResult> AcceptQuoteAndQueueAsync(
        string jobId,
        int expectedQuoteVersion,
        long expectedTotalPaise,
        string actorType,
        string actorId,
        CancellationToken cancellationToken = default)
    {
        PrintJob? job = await _dbContext.PrintJobs
            .FirstOrDefaultAsync(j => j.Id == jobId, cancellationToken)
            .ConfigureAwait(false);

        if (job is null)
        {
            return JobActionResult.Failed("job_not_found", $"Job '{jobId}' was not found.");
        }

        if (job.Status is JobStatuses.Accepted or JobStatuses.Queued)
        {
            return new JobActionResult(true, job, null, null);
        }

        if (!JobStateMachine.CanTransition(job.Status, JobStatuses.Accepted))
        {
            return JobActionResult.Failed("invalid_state", $"Job in state '{job.Status}' cannot accept a quote.");
        }

        long nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        Quote? latestQuote = await _dbContext.Quotes
            .Where(q => q.JobId == job.Id)
            .OrderByDescending(q => q.CreatedAtMs)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        if (latestQuote is null || latestQuote.ExpiresAtMs <= nowMs)
        {
            return JobActionResult.Failed("quote_expired", "Quote has expired. Please request a fresh quote before confirming.");
        }

        if (job.QuoteVersion != expectedQuoteVersion || job.QuotedAmountPaise != expectedTotalPaise)
        {
            return JobActionResult.Failed(
                "quote_stale",
                "Quote price or rule version does not match the authoritative server quote. Re-confirmation required.");
        }

        latestQuote.AcceptedAtMs = nowMs;
        string prev = job.Status;
        job.Status = JobStatuses.Accepted;
        job.UpdatedAtMs = nowMs;
        RecordTransition(job, prev, JobStatuses.Accepted, actorType, actorId, "Confirmed authoritative server quote.", nowMs);

        JobStateMachine.EnsureCanTransition(job.Status, JobStatuses.Queued);
        job.Status = JobStatuses.Queued;
        RecordTransition(job, JobStatuses.Accepted, JobStatuses.Queued, "system", "job_engine", "Enqueued for printer dispatch.", nowMs);

        _auditLogger.Add(job.ShopId, actorType, actorId, "job_accepted_and_queued", "print_job", job.Id, new Dictionary<string, object?>
        {
            ["totalPaise"] = job.QuotedAmountPaise,
            ["quoteVersion"] = job.QuoteVersion,
        });

        await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        return new JobActionResult(true, job, null, null);
    }

    public async Task<DispatchResult> DispatchNextQueuedJobAsync(
        string? explicitPrinterName = null,
        string actorId = "dispatcher",
        CancellationToken cancellationToken = default)
    {
        PrintJob? job = await _dbContext.PrintJobs
            .Include(j => j.Items)
            .ThenInclude(i => i.Document)
            .Where(j => j.Status == JobStatuses.Queued)
            .OrderBy(j => j.CreatedAtMs)
            .ThenBy(j => j.Id)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        if (job is null)
        {
            return new DispatchResult(false, null, null, null, null, "No queued jobs awaiting dispatch.");
        }

        if (job.Items.Count == 0)
        {
            long errNow = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
            ApplyTransition(job, JobStatuses.Failed, "system", actorId, "Job has no printable items.", errNow);
            await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
            return new DispatchResult(true, job, null, null, "no_items", "Job has no printable items.");
        }

        PrintJobItem firstItem = job.Items.First();
        string safeDocPath = _vault.ResolveSafePath(firstItem.Document.StorageKey);
        PrintJobRequest printRequest = new(
            JobId: job.Id,
            DocumentPath: safeDocPath,
            ContentType: firstItem.Document.ContentType,
            ColorMode: firstItem.ColorMode,
            PaperSize: firstItem.PaperSize,
            Orientation: firstItem.Orientation,
            DuplexMode: firstItem.DuplexMode,
            ScalingMode: firstItem.ScalingMode,
            Copies: firstItem.Copies,
            PageRange: firstItem.PageRange,
            DocumentName: $"PrintSetu {job.JobNumber}");

        IReadOnlyList<PrinterInfo> printers = await _printProvider.DiscoverPrintersAsync(cancellationToken).ConfigureAwait(false);
        PrinterSelectionResult selection = PrinterCapabilityMatcher.SelectBestPrinter(printers, printRequest, explicitPrinterName);
        if (selection.SelectedPrinter is null)
        {
            return new DispatchResult(
                Attempted: false,
                job,
                null,
                null,
                "no_compatible_printer",
                string.Join("; ", selection.Reasons));
        }

        // Persist "processing" BEFORE calling the spooler so crashes mid-dispatch are recoverable to spooler_uncertain.
        long startMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        ApplyTransition(job, JobStatuses.Processing, "system", actorId, $"Dispatching to '{selection.SelectedPrinter.DisplayName}'.", startMs);
        await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        SpoolerDispatchResult spoolerResult = await _printProvider
            .SubmitJobAsync(selection.SelectedPrinter, printRequest, cancellationToken)
            .ConfigureAwait(false);

        long doneMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        switch (spoolerResult.Status)
        {
            case SpoolerDispatchStatus.AcceptedBySpooler:
                ApplyTransition(job, JobStatuses.SpoolerSubmitted, "system", actorId, $"Spooler job {spoolerResult.SpoolerJobId}: {spoolerResult.Message}", doneMs);
                // Never claim physical completion solely from spooler acceptance!
                ApplyTransition(job, JobStatuses.AwaitingOperatorConfirmation, "system", actorId, "Awaiting physical print verification by operator.", doneMs);
                break;

            case SpoolerDispatchStatus.UncertainAfterTimeout:
                job.IsHoldEnabled = true; // Protect document from retention deletion until reconciled.
                ApplyTransition(job, JobStatuses.SpoolerUncertain, "system", actorId, $"Uncertain dispatch (no auto-retry): {spoolerResult.Message}", doneMs);
                break;

            case SpoolerDispatchStatus.PrinterUnavailable:
                ApplyTransition(job, JobStatuses.Queued, "system", actorId, $"Printer unavailable before dispatch: {spoolerResult.Message}", doneMs);
                break;

            default:
                ApplyTransition(job, JobStatuses.Failed, "system", actorId, $"Dispatch rejected/failed before spooling: {spoolerResult.Message}", doneMs);
                break;
        }

        _auditLogger.Add(job.ShopId, "system", actorId, "job_dispatch_outcome", "print_job", job.Id, new Dictionary<string, object?>
        {
            ["printer"] = selection.SelectedPrinter.SystemName,
            ["spoolerStatus"] = spoolerResult.Status.ToString(),
            ["spoolerJobId"] = spoolerResult.SpoolerJobId,
            ["newStatus"] = job.Status,
        });

        await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        return new DispatchResult(true, job, selection.SelectedPrinter, spoolerResult, null, spoolerResult.Message);
    }

    public async Task<JobActionResult> ConfirmPhysicalCompletionAsync(
        string jobId,
        string actorType,
        string actorId,
        string note = "Physical output verified by operator.",
        CancellationToken cancellationToken = default)
    {
        PrintJob? job = await _dbContext.PrintJobs
            .Include(j => j.Shop)
            .FirstOrDefaultAsync(j => j.Id == jobId, cancellationToken)
            .ConfigureAwait(false);

        if (job is null)
        {
            return JobActionResult.Failed("job_not_found", $"Job '{jobId}' was not found.");
        }

        if (!JobStateMachine.CanTransition(job.Status, JobStatuses.Completed))
        {
            return JobActionResult.Failed("invalid_state", $"Job in state '{job.Status}' cannot be marked completed.");
        }

        long nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        job.CompletedAtMs = nowMs;
        job.IsHoldEnabled = false;
        job.RetentionExpiresAtMs = nowMs + (Math.Max(1, job.Shop.RetentionHours) * 3_600_000L);
        ApplyTransition(job, JobStatuses.Completed, actorType, actorId, note, nowMs);
        _auditLogger.Add(job.ShopId, actorType, actorId, "job_completed_confirmed", "print_job", job.Id, new Dictionary<string, object?>
        {
            ["retentionExpiresAtMs"] = job.RetentionExpiresAtMs,
        });

        await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        return new JobActionResult(true, job, null, null);
    }

    public async Task<JobActionResult> CancelJobAsync(
        string jobId,
        string actorType,
        string actorId,
        string reason,
        CancellationToken cancellationToken = default)
    {
        PrintJob? job = await _dbContext.PrintJobs
            .Include(j => j.Shop)
            .FirstOrDefaultAsync(j => j.Id == jobId, cancellationToken)
            .ConfigureAwait(false);

        if (job is null)
        {
            return JobActionResult.Failed("job_not_found", $"Job '{jobId}' was not found.");
        }

        if (!JobStateMachine.CanTransition(job.Status, JobStatuses.Cancelled))
        {
            return JobActionResult.Failed("invalid_state", $"Job in state '{job.Status}' cannot be cancelled.");
        }

        long nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        job.IsHoldEnabled = false;
        job.RetentionExpiresAtMs = nowMs + (Math.Max(1, job.Shop.RetentionHours) * 3_600_000L);
        ApplyTransition(job, JobStatuses.Cancelled, actorType, actorId, reason, nowMs);
        _auditLogger.Add(job.ShopId, actorType, actorId, "job_cancelled", "print_job", job.Id, new Dictionary<string, object?>
        {
            ["reason"] = reason,
        });

        await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        return new JobActionResult(true, job, null, null);
    }

    /// <summary>
    /// Recovers jobs interrupted mid-dispatch during an unexpected crash or power loss.
    /// Stuck "processing" jobs are moved to spooler_uncertain with hold enabled — NEVER auto-retried.
    /// </summary>
    public async Task<CrashRecoveryResult> RecoverAfterRestartAsync(
        string actorId = "startup_recovery",
        CancellationToken cancellationToken = default)
    {
        List<PrintJob> stuckJobs = await _dbContext.PrintJobs
            .Where(j => j.Status == JobStatuses.Processing)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        if (stuckJobs.Count == 0)
        {
            return new CrashRecoveryResult(0);
        }

        long nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        foreach (PrintJob job in stuckJobs)
        {
            job.IsHoldEnabled = true;
            ApplyTransition(
                job,
                JobStatuses.SpoolerUncertain,
                "system",
                actorId,
                "Service restarted while job was mid-dispatch. Operator review required to avoid duplicate print.",
                nowMs);

            _auditLogger.Add(job.ShopId, "system", actorId, "job_recovered_uncertain", "print_job", job.Id);
        }

        await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        return new CrashRecoveryResult(stuckJobs.Count);
    }

    public static string HashToken(string plaintextToken)
    {
        byte[] digest = SHA256.HashData(Encoding.UTF8.GetBytes(plaintextToken));
        return Convert.ToHexStringLower(digest);
    }

    private static string GenerateOpaqueToken()
    {
        byte[] bytes = RandomNumberGenerator.GetBytes(32);
        return Convert.ToBase64String(bytes)
            .Replace('+', '-')
            .Replace('/', '_')
            .TrimEnd('=');
    }

    private void ApplyTransition(
        PrintJob job,
        string toStatus,
        string actorType,
        string actorId,
        string reason,
        long nowMs)
    {
        string fromStatus = job.Status;
        JobStateMachine.EnsureCanTransition(fromStatus, toStatus);
        job.Status = toStatus;
        job.UpdatedAtMs = nowMs;
        RecordTransition(job, fromStatus, toStatus, actorType, actorId, reason, nowMs);
    }

    private void RecordTransition(
        PrintJob job,
        string fromStatus,
        string toStatus,
        string actorType,
        string actorId,
        string reason,
        long nowMs)
    {
        _dbContext.JobStateEvents.Add(new JobStateEvent
        {
            JobId = job.Id,
            FromStatus = fromStatus,
            ToStatus = toStatus,
            ActorType = actorType,
            ActorId = actorId,
            Reason = reason,
            OccurredAtMs = nowMs,
        });
    }
}
