namespace PrintSetu.Contracts;

/// <summary>
/// Canonical job lifecycle state identifiers shared across all PrintSetu components.
/// </summary>
public static class JobStatusCodes
{
    public const string Received = "received";
    public const string Validating = "validating";
    public const string Quoted = "quoted";
    public const string AwaitingConfirmation = "awaiting_confirmation";
    public const string Accepted = "accepted";
    public const string Queued = "queued";
    public const string Processing = "processing";
    public const string SpoolerSubmitted = "spooler_submitted";
    public const string SpoolerUncertain = "spooler_uncertain";
    public const string AwaitingOperatorConfirmation = "awaiting_operator_confirmation";
    public const string Completed = "completed";
    public const string Failed = "failed";
    public const string Cancelled = "cancelled";
    public const string Expired = "expired";
}
