using Microsoft.EntityFrameworkCore;
using PrintSetu.Contracts;
using PrintSetu.Core;
using PrintSetu.Data;
using PrintSetu.Data.Entities;
using PrintSetu.Data.Jobs;
using PrintSetu.Data.Operations;
using PrintSetu.Data.Storage;
using PrintSetu.LocalService.Cloud;
using PrintSetu.LocalService.Security;
using PrintSetu.Printing;

namespace PrintSetu.LocalService.Endpoints;

public sealed record PhotocopyJobRequest(
    string DocumentId,
    string IdempotencyKey,
    string PaperSize = "A4",
    string ColorMode = "bw",
    string DuplexMode = "simplex",
    string ScalingMode = "fit",
    int Copies = 1,
    string? CounterId = null);

public sealed record RecordPaymentRequest(
    string JobId,
    string Method,
    string ReferenceId,
    long AmountPaise,
    string IdempotencyKey);

public sealed record RecordRefundRequest(
    long AmountPaise,
    string Reason,
    string IdempotencyKey);

public sealed record BuildUpiQrRequest(string Vpa, string PayeeName, string JobId);

public sealed record LoyaltyAccountRequest(string AnonymousHandle);

public sealed record LoyaltyAwardRequest(string AccountId, string JobId, long Points, string IdempotencyKey);

public sealed record LoyaltyIssueTokenRequest(string AccountId, int TtlHours = 24);

public sealed record LoyaltyRedeemRequest(string AccountId, string Token, string JobId, long PointsCost);

public static class OperationsEndpoints
{
    public static WebApplication MapPrintSetuOperationsV1(this WebApplication app)
    {
        RouteGroupBuilder staff = app.MapGroup("/api/v1/staff");

        // -------- Phase 13: Public/Staff Passport Photo Presets (pure local geometry) --------
        app.MapGet("/api/v1/public/photo-presets", () => Results.Ok(PassportAndIdLayoutEngine.BuiltInPresets));

        // -------- Phase 14: Photocopy mode --------
        staff.MapPost("/photocopy/jobs", async (
            PhotocopyJobRequest req, HttpContext http, PrintSetuDbContext db,
            PairingAndTokenService auth, JobEngine jobEngine, CancellationToken ct) =>
        {
            var (device, err) = await RequireAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter);
            if (err is not null || device is null)
            {
                return err!;
            }

            JobCreationResult created = await jobEngine.CreateOrGetQuotedJobAsync(new CreateQuotedJobRequest(
                ShopId: device.ShopId,
                CounterId: req.CounterId ?? device.CounterId,
                ClientScope: $"photocopy:{device.DeviceId}",
                IdempotencyKey: req.IdempotencyKey,
                SourceChannel: "counter_photocopy",
                Items:
                [
                    new SubmitJobItemRequest(
                        req.DocumentId, "photocopy", req.PaperSize, req.ColorMode,
                        "portrait", req.DuplexMode, req.ScalingMode, req.Copies, "all"),
                ],
                ActorType: "device",
                ActorId: device.DeviceId), ct);

            if (!created.Ok || created.Job is null)
            {
                return Results.BadRequest(new ApiError(created.ErrorCode ?? "photocopy_failed", created.ErrorMessage ?? "Failed."));
            }

            return Results.Created($"/api/v1/staff/jobs", new
            {
                jobId = created.Job.Id,
                jobNumber = created.Job.JobNumber,
                isDuplicate = created.IsDuplicate,
                status = created.Job.Status,
                quotedAmountPaise = created.Job.QuotedAmountPaise,
                currencyCode = created.Job.CurrencyCode,
                quoteVersion = created.Job.QuoteVersion,
            });
        });

        // -------- Phase 15: Billing, UPI QR & Refunds --------
        staff.MapPost("/payments/upi-qr", async (
            BuildUpiQrRequest req, HttpContext http, PrintSetuDbContext db,
            PairingAndTokenService auth, CancellationToken ct) =>
        {
            var (device, err) = await RequireAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter);
            if (err is not null || device is null)
            {
                return err!;
            }

            PrintJob? job = await db.PrintJobs.AsNoTracking()
                .FirstOrDefaultAsync(j => j.Id == req.JobId && j.ShopId == device.ShopId, ct);
            if (job is null)
            {
                return Results.NotFound(new ApiError("job_not_found", "Job was not found."));
            }

            // Strictly uses server-authoritative QuotedAmountPaise!
            var (ok, uri, error) = UpiQrPayloadBuilder.Build(
                req.Vpa, req.PayeeName, job.QuotedAmountPaise, job.JobNumber, $"PrintSetu {job.JobNumber}");
            return ok
                ? Results.Ok(new { jobId = job.Id, amountPaise = job.QuotedAmountPaise, upiUri = uri })
                : Results.BadRequest(new ApiError("invalid_upi_request", error ?? "Invalid UPI details."));
        });

        staff.MapPost("/payments", async (
            RecordPaymentRequest req, HttpContext http, PrintSetuDbContext db,
            PairingAndTokenService auth, BillingService billing, CancellationToken ct) =>
        {
            var (device, err) = await RequireAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter);
            if (err is not null || device is null)
            {
                return err!;
            }

            var res = await billing.RecordPaymentAsync(
                device.ShopId, req.JobId, req.Method, req.ReferenceId,
                req.AmountPaise, req.IdempotencyKey, device.DeviceId, ct);
            return res.Ok && res.Data is not null
                ? Results.Ok(new
                {
                    paymentId = res.Data.Id,
                    isDuplicate = res.IsDuplicate,
                    amountPaise = res.Data.AmountPaise,
                    method = res.Data.Method,
                })
                : Results.BadRequest(new ApiError(res.ErrorCode ?? "payment_failed", res.ErrorMessage ?? "Failed."));
        });

        staff.MapPost("/payments/{paymentId}/refunds", async (
            string paymentId, RecordRefundRequest req, HttpContext http, PrintSetuDbContext db,
            PairingAndTokenService auth, BillingService billing, CancellationToken ct) =>
        {
            var (device, err) = await RequireAsync(http, db, auth, ct, StaffRoles.Admin);
            if (err is not null || device is null)
            {
                return err!;
            }

            var res = await billing.RecordRefundAsync(
                device.ShopId, paymentId, req.AmountPaise, req.Reason, req.IdempotencyKey, device.DeviceId, ct);
            return res.Ok && res.Data is not null
                ? Results.Ok(new { refundId = res.Data.Id, isDuplicate = res.IsDuplicate, amountPaise = res.Data.AmountPaise })
                : Results.BadRequest(new ApiError(res.ErrorCode ?? "refund_failed", res.ErrorMessage ?? "Failed."));
        });

        // -------- Phase 15: Loyalty Ledger & Single-Use Reward Tokens --------
        staff.MapPost("/loyalty/accounts", async (
            LoyaltyAccountRequest req, HttpContext http, PrintSetuDbContext db,
            PairingAndTokenService auth, LoyaltyService loyalty, CancellationToken ct) =>
        {
            var (device, err) = await RequireAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter);
            if (err is not null || device is null)
            {
                return err!;
            }

            LoyaltyAccount account = await loyalty.GetOrCreateOptInAccountAsync(device.ShopId, req.AnonymousHandle, ct);
            return Results.Ok(new { account.Id, account.AnonymousHandle, account.PointsBalance });
        });

        staff.MapPost("/loyalty/award", async (
            LoyaltyAwardRequest req, HttpContext http, PrintSetuDbContext db,
            PairingAndTokenService auth, LoyaltyService loyalty, CancellationToken ct) =>
        {
            var (device, err) = await RequireAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter);
            if (err is not null || device is null)
            {
                return err!;
            }

            var res = await loyalty.AwardForCompletedPaidJobAsync(
                device.ShopId, req.AccountId, req.JobId, req.Points, req.IdempotencyKey, device.DeviceId, ct);
            return res.Ok && res.Data is not null
                ? Results.Ok(new { ledgerId = res.Data.Id, isDuplicate = res.IsDuplicate, pointsDelta = res.Data.PointsDelta })
                : Results.Json(new ApiError(res.ErrorCode ?? "award_failed", res.ErrorMessage ?? "Failed."), statusCode: StatusCodes.Status409Conflict);
        });

        staff.MapPost("/loyalty/tokens/issue", async (
            LoyaltyIssueTokenRequest req, HttpContext http, PrintSetuDbContext db,
            PairingAndTokenService auth, LoyaltyService loyalty, CancellationToken ct) =>
        {
            var (device, err) = await RequireAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter);
            if (err is not null || device is null)
            {
                return err!;
            }

            var (ok, token, exp, msg) = await loyalty.IssueOneTimeRewardTokenAsync(device.ShopId, req.AccountId, req.TtlHours, ct);
            return ok
                ? Results.Ok(new { rewardToken = token, expiresAtMs = exp })
                : Results.BadRequest(new ApiError("issue_failed", msg ?? "Failed."));
        });

        staff.MapPost("/loyalty/tokens/redeem", async (
            LoyaltyRedeemRequest req, HttpContext http, PrintSetuDbContext db,
            PairingAndTokenService auth, LoyaltyService loyalty, CancellationToken ct) =>
        {
            var (device, err) = await RequireAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter);
            if (err is not null || device is null)
            {
                return err!;
            }

            var res = await loyalty.RedeemRewardTokenAsync(
                device.ShopId, req.AccountId, req.Token, req.JobId, req.PointsCost, device.DeviceId, ct);
            return res.Ok && res.Data is not null
                ? Results.Ok(new { ledgerId = res.Data.Id, pointsDelta = res.Data.PointsDelta })
                : Results.Json(new ApiError(res.ErrorCode ?? "redeem_failed", res.ErrorMessage ?? "Failed."), statusCode: StatusCodes.Status409Conflict);
        });

        // -------- Phase 15: Daily Reports (100% offline SQLite) --------
        staff.MapGet("/reports/daily", async (
            string? date, HttpContext http, PrintSetuDbContext db,
            PairingAndTokenService auth, ReportsService reports, TimeProvider timeProvider, CancellationToken ct) =>
        {
            var (device, err) = await RequireAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter, StaffRoles.ReadOnly);
            if (err is not null || device is null)
            {
                return err!;
            }

            DateOnly utcDate = DateOnly.FromDateTime(timeProvider.GetUtcNow().UtcDateTime);
            if (!string.IsNullOrWhiteSpace(date) && !DateOnly.TryParse(date, System.Globalization.CultureInfo.InvariantCulture, out utcDate))
            {
                return Results.BadRequest(new ApiError("invalid_date", "Date must be formatted as YYYY-MM-DD."));
            }

            return Results.Ok(await reports.BuildDailySummaryAsync(device.ShopId, utcDate, ct));
        });

        // -------- Phase 16: Optional Cloud Status (disabled by default) --------
        staff.MapGet("/cloud/status", async (
            HttpContext http, PrintSetuDbContext db, PairingAndTokenService auth,
            ICloudSyncAdapter cloud, CancellationToken ct) =>
        {
            var (device, err) = await RequireAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter, StaffRoles.ReadOnly);
            if (err is not null || device is null)
            {
                return err!;
            }

            return Results.Ok(cloud.GetStatus());
        });

        return app;
    }

    private static async Task<(AuthenticatedDevice? Device, IResult? Error)> RequireAsync(
        HttpContext http,
        PrintSetuDbContext db,
        PairingAndTokenService auth,
        CancellationToken ct,
        params string[] allowedRoles)
    {
        string? header = http.Request.Headers.Authorization.FirstOrDefault();
        if (string.IsNullOrWhiteSpace(header) || !header.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
        {
            return (null, Results.Json(new ApiError("unauthorized", "Bearer device token is required."), statusCode: StatusCodes.Status401Unauthorized));
        }

        AuthenticatedDevice? device = await auth.AuthenticateStaffTokenAsync(db, header["Bearer ".Length..].Trim(), ct);
        if (device is null)
        {
            return (null, Results.Json(new ApiError("unauthorized", "Device token is invalid, expired, or revoked."), statusCode: StatusCodes.Status401Unauthorized));
        }

        if (!allowedRoles.Any(r => string.Equals(r, device.RoleCode, StringComparison.OrdinalIgnoreCase)))
        {
            return (null, Results.Json(new ApiError("forbidden", "Device role is not authorized for this action."), statusCode: StatusCodes.Status403Forbidden));
        }

        return (device, null);
    }
}
