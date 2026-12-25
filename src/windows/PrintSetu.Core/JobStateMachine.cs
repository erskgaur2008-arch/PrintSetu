using PrintSetu.Contracts;

namespace PrintSetu.Core;

public sealed class InvalidJobTransitionException(string fromStatus, string toStatus, string? reason = null)
    : InvalidOperationException(
        reason ?? $"Job state transition from '{fromStatus}' to '{toStatus}' is not allowed.")
{
    public string FromStatus { get; } = fromStatus;
    public string ToStatus { get; } = toStatus;
}

/// <summary>
/// Enforces the canonical PrintSetu print-job state machine (ARCHITECTURE.md §4).
/// Key invariants:
/// - Cannot claim completed directly from queued/processing or without spooler/operator flow.
/// - Terminal states (completed, cancelled, expired) are immutable.
/// - spooler_uncertain CANNOT automatically re-queue without explicit operator reconciliation.
/// </summary>
public static class JobStateMachine
{
    private static readonly Dictionary<string, IReadOnlySet<string>> AllowedTransitions =
        new(StringComparer.Ordinal)
        {
            [JobStatusCodes.Received] = Set(JobStatusCodes.Validating, JobStatusCodes.Failed, JobStatusCodes.Cancelled, JobStatusCodes.Expired),
            [JobStatusCodes.Validating] = Set(JobStatusCodes.Quoted, JobStatusCodes.Failed, JobStatusCodes.Cancelled, JobStatusCodes.Expired),
            [JobStatusCodes.Quoted] = Set(JobStatusCodes.AwaitingConfirmation, JobStatusCodes.Accepted, JobStatusCodes.Cancelled, JobStatusCodes.Expired),
            [JobStatusCodes.AwaitingConfirmation] = Set(JobStatusCodes.Accepted, JobStatusCodes.Quoted, JobStatusCodes.Cancelled, JobStatusCodes.Expired),
            [JobStatusCodes.Accepted] = Set(JobStatusCodes.Queued, JobStatusCodes.Cancelled),
            [JobStatusCodes.Queued] = Set(JobStatusCodes.Processing, JobStatusCodes.Cancelled, JobStatusCodes.Expired),
            [JobStatusCodes.Processing] = Set(
                JobStatusCodes.SpoolerSubmitted,
                JobStatusCodes.SpoolerUncertain,
                JobStatusCodes.Queued, // Safe ONLY when printer was unavailable before dispatch.
                JobStatusCodes.Failed,
                JobStatusCodes.Cancelled),
            [JobStatusCodes.SpoolerSubmitted] = Set(
                JobStatusCodes.AwaitingOperatorConfirmation,
                JobStatusCodes.SpoolerUncertain,
                JobStatusCodes.Completed,
                JobStatusCodes.Failed),
            [JobStatusCodes.AwaitingOperatorConfirmation] = Set(
                JobStatusCodes.Completed,
                JobStatusCodes.Failed,
                JobStatusCodes.Cancelled),
            [JobStatusCodes.SpoolerUncertain] = Set(
                JobStatusCodes.AwaitingOperatorConfirmation,
                JobStatusCodes.Completed,
                JobStatusCodes.Failed,
                JobStatusCodes.Cancelled),
            [JobStatusCodes.Failed] = Set(JobStatusCodes.Cancelled),
            [JobStatusCodes.Completed] = Set(),
            [JobStatusCodes.Cancelled] = Set(),
            [JobStatusCodes.Expired] = Set(),
        };

    public static IReadOnlySet<string> TerminalStates { get; } = Set(
        JobStatusCodes.Completed,
        JobStatusCodes.Cancelled,
        JobStatusCodes.Expired);

    public static bool CanTransition(string fromStatus, string toStatus)
    {
        if (string.IsNullOrWhiteSpace(fromStatus) || string.IsNullOrWhiteSpace(toStatus))
        {
            return false;
        }

        return AllowedTransitions.TryGetValue(fromStatus, out IReadOnlySet<string>? next) &&
               next.Contains(toStatus);
    }

    public static void EnsureCanTransition(string fromStatus, string toStatus)
    {
        if (!CanTransition(fromStatus, toStatus))
        {
            throw new InvalidJobTransitionException(fromStatus, toStatus);
        }
    }

    public static bool IsTerminal(string status) => TerminalStates.Contains(status);

    private static HashSet<string> Set(params string[] values) => new(values, StringComparer.Ordinal);
}
