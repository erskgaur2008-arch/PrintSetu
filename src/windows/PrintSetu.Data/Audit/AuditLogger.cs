using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PrintSetu.Data.Entities;

namespace PrintSetu.Data.Audit;

/// <summary>
/// Append-only audit writer that redacts common sensitive keys before persisting JSON details.
/// </summary>
public sealed class AuditLogger(PrintSetuDbContext dbContext, TimeProvider? timeProvider = null)
{
    private static readonly string[] SensitiveSubstrings =
    [
        "password",
        "secret",
        "token",
        "authorization",
        "apikey",
        "api_key",
        "cvv",
        "cardnumber",
        "passphrase",
    ];

    private readonly PrintSetuDbContext _dbContext = dbContext;
    private readonly TimeProvider _timeProvider = timeProvider ?? TimeProvider.System;

    public AuditEvent Add(
        string? shopId,
        string actorType,
        string actorId,
        string action,
        string targetType,
        string targetId,
        IReadOnlyDictionary<string, object?>? details = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(actorType);
        ArgumentException.ThrowIfNullOrWhiteSpace(actorId);
        ArgumentException.ThrowIfNullOrWhiteSpace(action);
        ArgumentException.ThrowIfNullOrWhiteSpace(targetType);
        ArgumentException.ThrowIfNullOrWhiteSpace(targetId);

        Dictionary<string, object?> redacted = RedactDetails(details);
        AuditEvent entry = new()
        {
            ShopId = shopId,
            ActorType = actorType,
            ActorId = actorId,
            Action = action,
            TargetType = targetType,
            TargetId = targetId,
            DetailsJson = JsonSerializer.Serialize(redacted),
            OccurredAtMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds(),
        };

        _dbContext.AuditEvents.Add(entry);
        return entry;
    }

    public async Task WriteAsync(
        string? shopId,
        string actorType,
        string actorId,
        string action,
        string targetType,
        string targetId,
        IReadOnlyDictionary<string, object?>? details = null,
        CancellationToken cancellationToken = default)
    {
        Add(shopId, actorType, actorId, action, targetType, targetId, details);
        await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<AuditEvent>> ListRecentAsync(
        string? shopId,
        int take = 50,
        CancellationToken cancellationToken = default)
    {
        int capped = Math.Clamp(take, 1, 500);
        IQueryable<AuditEvent> query = _dbContext.AuditEvents.AsNoTracking();
        if (!string.IsNullOrWhiteSpace(shopId))
        {
            query = query.Where(e => e.ShopId == shopId);
        }

        return await query
            .OrderByDescending(e => e.OccurredAtMs)
            .ThenByDescending(e => e.Id)
            .Take(capped)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    private static Dictionary<string, object?> RedactDetails(IReadOnlyDictionary<string, object?>? details)
    {
        Dictionary<string, object?> result = new(StringComparer.Ordinal);
        if (details is null)
        {
            return result;
        }

        foreach (var (key, value) in details)
        {
            bool isSensitive = SensitiveSubstrings.Any(s => key.Contains(s, StringComparison.OrdinalIgnoreCase));
            result[key] = isSensitive ? "[REDACTED]" : value;
        }

        return result;
    }
}
