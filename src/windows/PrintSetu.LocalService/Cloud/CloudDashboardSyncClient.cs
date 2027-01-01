using System.Globalization;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Reflection;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PrintSetu.Contracts;
using PrintSetu.Core;
using PrintSetu.Data;
using PrintSetu.Data.Entities;
using PrintSetu.Printing;

namespace PrintSetu.LocalService.Cloud;

/// <summary>
/// Handles linking this Windows PC to a Shop's Cloud Dashboard and pushing periodic
/// anonymized operational snapshots (queue counts, today's revenue, printer status,
/// DB/vault health). Zero customer files, names, or phone numbers ever leave the PC.
/// </summary>
public sealed class CloudDashboardSyncClient
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
    };

    private readonly HttpClient _httpClient;
    private readonly PcSyncStore _syncStore;
    private readonly LocalServiceState _state;
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly IPrintProvider _printProvider;
    private readonly string _serviceVersion;

    public CloudDashboardSyncClient(
        HttpClient httpClient,
        PcSyncStore syncStore,
        LocalServiceState state,
        IServiceScopeFactory scopeFactory,
        IPrintProvider printProvider)
    {
        _httpClient = httpClient;
        _syncStore = syncStore;
        _state = state;
        _scopeFactory = scopeFactory;
        _printProvider = printProvider;
        _serviceVersion = typeof(CloudDashboardSyncClient).Assembly
            .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion
            ?? "0.1.0";
    }

    public async Task<(bool Ok, PcSyncStatusSnapshot Snapshot, ApiError? Error)> LinkAsync(
        LinkPcSyncRequest request,
        CancellationToken cancellationToken = default)
    {
        if (request is null || string.IsNullOrWhiteSpace(request.LoginId) || string.IsNullOrWhiteSpace(request.Password))
        {
            return (false, _syncStore.GetStatusSnapshot(), new ApiError("invalid_request", "Shop Login ID and password are required."));
        }

        string baseUrl;
        try
        {
            baseUrl = ShopLicenseStore.ValidateAndNormalizeCloudBaseUrl(request.CloudBaseUrl);
        }
        catch (ArgumentException ex)
        {
            return (false, _syncStore.GetStatusSnapshot(), new ApiError("invalid_url", ex.Message));
        }

        string machineName = string.IsNullOrWhiteSpace(request.MachineName)
            ? Environment.MachineName
            : request.MachineName.Trim();

        try
        {
            Uri uri = new($"{baseUrl}/api/v1/shop/pc-link");
            using HttpResponseMessage response = await _httpClient
                .PostAsJsonAsync(
                    uri,
                    new { loginId = request.LoginId.Trim().ToLowerInvariant(), password = request.Password, machineName },
                    JsonOptions,
                    cancellationToken)
                .ConfigureAwait(false);

            if (!response.IsSuccessStatusCode)
            {
                string errText = await ReadErrorMessageAsync(response, cancellationToken).ConfigureAwait(false);
                return (false, _syncStore.GetStatusSnapshot(), new ApiError("link_failed", errText));
            }

            PcSyncLinkResponse? linked = await response.Content
                .ReadFromJsonAsync<PcSyncLinkResponse>(JsonOptions, cancellationToken)
                .ConfigureAwait(false);

            if (linked is null || string.IsNullOrWhiteSpace(linked.SyncToken) || string.IsNullOrWhiteSpace(linked.ShopId))
            {
                return (false, _syncStore.GetStatusSnapshot(), new ApiError("invalid_response", "Server returned an invalid link response."));
            }

            PcSyncStatusSnapshot saved = await _syncStore.SaveLinkAsync(
                baseUrl,
                linked.SyncToken,
                linked.ShopId,
                linked.ShopSlug,
                linked.ShopName,
                linked.LoginId,
                machineName,
                cancellationToken).ConfigureAwait(false);

            // Trigger an immediate initial snapshot so the dashboard lights up online right away.
            _ = await PushSnapshotAsync(cancellationToken).ConfigureAwait(false);
            return (true, _syncStore.GetStatusSnapshot(), null);
        }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return (false, _syncStore.GetStatusSnapshot(), new ApiError("timeout", "Cloud link request timed out."));
        }
        catch (HttpRequestException ex)
        {
            return (false, _syncStore.GetStatusSnapshot(), new ApiError("unreachable", $"Could not reach PrintSetu Cloud ({ex.Message})."));
        }
    }

    public async Task<PcSyncStatusSnapshot> UnlinkAsync(CancellationToken cancellationToken = default)
    {
        var active = _syncStore.GetActiveLink();
        if (active is not null)
        {
            try
            {
                using HttpRequestMessage req = new(HttpMethod.Post, $"{active.Value.CloudBaseUrl}/api/v1/shop/sync/unlink");
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", active.Value.SyncToken);
                using HttpResponseMessage _ = await _httpClient.SendAsync(req, cancellationToken).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
            {
                // Still clear locally so the user can always disconnect cleanly while offline.
            }
        }

        return await _syncStore.ClearAsync(cancellationToken).ConfigureAwait(false);
    }

    public async Task<bool> PushSnapshotAsync(CancellationToken cancellationToken = default)
    {
        var active = _syncStore.GetActiveLink();
        if (active is null)
        {
            return false;
        }

        try
        {
            PcSyncPushPayload payload = await BuildSnapshotAsync(active.Value.MachineName, cancellationToken).ConfigureAwait(false);
            using HttpRequestMessage req = new(HttpMethod.Post, $"{active.Value.CloudBaseUrl}/api/v1/shop/sync/push")
            {
                Content = JsonContent.Create(payload, options: JsonOptions),
            };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", active.Value.SyncToken);

            using HttpResponseMessage response = await _httpClient.SendAsync(req, cancellationToken).ConfigureAwait(false);
            if (!response.IsSuccessStatusCode)
            {
                string errText = await ReadErrorMessageAsync(response, cancellationToken).ConfigureAwait(false);
                await _syncStore.RecordSyncResultAsync(false, null, errText, cancellationToken).ConfigureAwait(false);
                return false;
            }

            SyncPushResponse? okBody = await response.Content
                .ReadFromJsonAsync<SyncPushResponse>(JsonOptions, cancellationToken)
                .ConfigureAwait(false);

            string syncedAt = okBody?.SyncedAtIso ?? DateTimeOffset.UtcNow.UtcDateTime.ToString("O", CultureInfo.InvariantCulture);
            await _syncStore.RecordSyncResultAsync(true, syncedAt, null, cancellationToken).ConfigureAwait(false);
            return true;
        }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            await _syncStore.RecordSyncResultAsync(false, null, "Sync request timed out.", cancellationToken).ConfigureAwait(false);
            return false;
        }
        catch (Exception ex) when (ex is HttpRequestException or InvalidOperationException)
        {
            await _syncStore.RecordSyncResultAsync(false, null, ex.Message, cancellationToken).ConfigureAwait(false);
            return false;
        }
    }

    private async Task<PcSyncPushPayload> BuildSnapshotAsync(string machineName, CancellationToken cancellationToken)
    {
        using IServiceScope scope = _scopeFactory.CreateScope();
        PrintSetuDbContext db = scope.ServiceProvider.GetRequiredService<PrintSetuDbContext>();

        long startOfDayMs = new DateTimeOffset(DateTimeOffset.UtcNow.Date, TimeSpan.Zero).ToUnixTimeMilliseconds();

        string[] pendingStates =
        [
            JobStatuses.Received,
            JobStatuses.Validating,
            JobStatuses.Quoted,
            JobStatuses.AwaitingConfirmation,
            JobStatuses.Accepted,
            JobStatuses.Queued,
            JobStatuses.AwaitingOperatorConfirmation,
        ];
        string[] printingStates = [JobStatuses.Processing, JobStatuses.SpoolerSubmitted];
        string[] failedStates = [JobStatuses.Failed, JobStatuses.SpoolerUncertain];

        int pendingCount = await db.PrintJobs.AsNoTracking()
            .CountAsync(j => pendingStates.Contains(j.Status), cancellationToken)
            .ConfigureAwait(false);
        int printingCount = await db.PrintJobs.AsNoTracking()
            .CountAsync(j => printingStates.Contains(j.Status), cancellationToken)
            .ConfigureAwait(false);
        int completedTodayCount = await db.PrintJobs.AsNoTracking()
            .CountAsync(j => j.Status == JobStatuses.Completed && (j.CompletedAtMs ?? j.CreatedAtMs) >= startOfDayMs, cancellationToken)
            .ConfigureAwait(false);
        int failedCount = await db.PrintJobs.AsNoTracking()
            .CountAsync(j => failedStates.Contains(j.Status), cancellationToken)
            .ConfigureAwait(false);

        long revenueTodayPaise = await db.PaymentRecords.AsNoTracking()
            .Where(p => p.CreatedAtMs >= startOfDayMs && p.Status != "failed")
            .SumAsync(p => (long?)p.AmountPaise, cancellationToken)
            .ConfigureAwait(false) ?? 0L;

        List<PcSyncJobDto> recentJobs = await db.PrintJobs.AsNoTracking()
            .OrderByDescending(j => j.CreatedAtMs)
            .Take(15)
            .Select(j => new PcSyncJobDto(
                j.JobNumber,
                j.Status,
                j.SourceChannel,
                j.QuotedAmountPaise,
                j.PaymentStatus,
                DateTimeOffset.FromUnixTimeMilliseconds(j.CreatedAtMs).UtcDateTime.ToString("O", CultureInfo.InvariantCulture)))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        IReadOnlyList<PcSyncPrinterDto> printers = [];
        try
        {
            IReadOnlyList<PrinterInfo> discovered = await _printProvider.DiscoverPrintersAsync(cancellationToken).ConfigureAwait(false);
            printers = VirtualPrinterFilter.FilterPhysicalPrinters(discovered)
                .Take(30)
                .Select(p => new PcSyncPrinterDto(
                    string.IsNullOrWhiteSpace(p.DisplayName) ? p.SystemName : p.DisplayName,
                    p.Availability.ToString().ToLowerInvariant(),
                    p.IsDefault))
                .ToList();
        }
        catch (Exception)
        {
            // Printer enumeration failure should not block job/revenue sync.
        }

        return new PcSyncPushPayload(
            MachineName: machineName,
            ServiceVersion: _serviceVersion,
            DatabaseStatus: _state.DatabaseStatus,
            VaultStatus: _state.VaultStatus,
            PendingJobsCount: pendingCount,
            PrintingJobsCount: printingCount,
            CompletedTodayCount: completedTodayCount,
            FailedJobsCount: failedCount,
            RevenueTodayPaise: Math.Max(0, revenueTodayPaise),
            Printers: printers,
            RecentJobs: recentJobs);
    }

    private static async Task<string> ReadErrorMessageAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        try
        {
            ErrorBody? body = await response.Content.ReadFromJsonAsync<ErrorBody>(JsonOptions, cancellationToken).ConfigureAwait(false);
            if (!string.IsNullOrWhiteSpace(body?.Error))
            {
                return body.Error;
            }
        }
        catch (Exception)
        {
            // Fall through to status code description.
        }

        return $"Cloud returned HTTP {(int)response.StatusCode}.";
    }

    private sealed record ErrorBody(string? Error);
    private sealed record SyncPushResponse(bool Ok, string? SyncedAtIso);
}
