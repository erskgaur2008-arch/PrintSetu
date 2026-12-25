using System.Text.Json;

namespace PrintSetu.Core;

public sealed record PricingRuleCandidate(
    string RuleId,
    string ServiceCode,
    string? CounterId,
    string PaperSize,
    bool IsColour,
    bool IsDuplex,
    long UnitPricePaise,
    long MinChargePaise,
    string CurrencyCode,
    int RuleVersion,
    long EffectiveFromMs,
    bool IsActive);

public sealed record TaxRuleInput(
    string TaxRuleId,
    string Name,
    int RateBasisPoints,
    bool IsInclusive,
    bool IsActive);

public sealed record QuoteItemInput(
    string ServiceCode,
    string PaperSize,
    bool IsColour,
    bool IsDuplex,
    int SelectedPageCount,
    int Copies,
    string? CounterId = null);

public sealed record QuoteLineResult(
    string RuleId,
    int RuleVersion,
    string ServiceCode,
    string PaperSize,
    bool IsColour,
    bool IsDuplex,
    int SelectedPageCount,
    int Copies,
    long UnitPricePaise,
    long RawAmountPaise,
    long MinChargeAppliedPaise,
    long LineTotalPaise);

public sealed record QuoteCalculationResult(
    bool IsSuccess,
    string CurrencyCode,
    long SubtotalPaise,
    long DiscountPaise,
    long TaxPaise,
    long TotalPaise,
    int MaxRuleVersion,
    IReadOnlyList<QuoteLineResult> Lines,
    string BreakdownJson,
    string? ErrorCode,
    string? ErrorMessage)
{
    public static QuoteCalculationResult Failed(string currencyCode, string code, string message) =>
        new(false, currencyCode, 0, 0, 0, 0, 0, [], "{}", code, message);
}

/// <summary>
/// Authoritative server-side pricing calculator using strictly integer arithmetic
/// (paise for money, basis points for tax, half-away-from-zero rounding).
/// Never trusts client-supplied amounts.
/// </summary>
public static class PricingEngine
{
    public const int BasisPointsDenominator = 10_000;

    public static QuoteCalculationResult Calculate(
        IReadOnlyList<QuoteItemInput> items,
        IReadOnlyList<PricingRuleCandidate> rules,
        TaxRuleInput? taxRule,
        long discountPaise,
        long nowMs,
        string currencyCode = "INR")
    {
        ArgumentNullException.ThrowIfNull(items);
        ArgumentNullException.ThrowIfNull(rules);

        if (items.Count == 0)
        {
            return QuoteCalculationResult.Failed(currencyCode, "no_items", "At least one print item is required for quoting.");
        }

        if (discountPaise < 0)
        {
            return QuoteCalculationResult.Failed(currencyCode, "invalid_discount", "Discount cannot be negative.");
        }

        List<QuoteLineResult> lines = new(items.Count);
        long subtotal = 0;
        int maxRuleVersion = 0;

        foreach (QuoteItemInput item in items)
        {
            if (item.SelectedPageCount <= 0)
            {
                return QuoteCalculationResult.Failed(currencyCode, "invalid_page_count", "Selected page count must be positive.");
            }

            if (item.Copies <= 0)
            {
                return QuoteCalculationResult.Failed(currencyCode, "invalid_copies", "Copy count must be positive.");
            }

            PricingRuleCandidate? rule = SelectBestRule(rules, item, nowMs, currencyCode);
            if (rule is null)
            {
                return QuoteCalculationResult.Failed(
                    currencyCode,
                    "pricing_rule_not_found",
                    $"No active pricing rule matches service '{item.ServiceCode}', paper '{item.PaperSize}', colour={item.IsColour}, duplex={item.IsDuplex}.");
            }

            if (rule.UnitPricePaise < 0 || rule.MinChargePaise < 0)
            {
                return QuoteCalculationResult.Failed(
                    currencyCode,
                    "invalid_pricing_rule",
                    $"Pricing rule '{rule.RuleId}' contains negative monetary values.");
            }

            long billableUnits = checked((long)item.SelectedPageCount * item.Copies);
            long rawAmount = checked(billableUnits * rule.UnitPricePaise);
            long lineTotal = Math.Max(rawAmount, rule.MinChargePaise);
            long minChargeDelta = lineTotal - rawAmount;

            subtotal = checked(subtotal + lineTotal);
            maxRuleVersion = Math.Max(maxRuleVersion, rule.RuleVersion);

            lines.Add(new QuoteLineResult(
                RuleId: rule.RuleId,
                RuleVersion: rule.RuleVersion,
                ServiceCode: item.ServiceCode,
                PaperSize: item.PaperSize,
                IsColour: item.IsColour,
                IsDuplex: item.IsDuplex,
                SelectedPageCount: item.SelectedPageCount,
                Copies: item.Copies,
                UnitPricePaise: rule.UnitPricePaise,
                RawAmountPaise: rawAmount,
                MinChargeAppliedPaise: minChargeDelta,
                LineTotalPaise: lineTotal));
        }

        // Discount is capped at subtotal — totals can never go negative.
        long appliedDiscount = Math.Min(discountPaise, subtotal);
        long taxableBase = subtotal - appliedDiscount;
        long taxPaise = 0;
        long totalPaise = taxableBase;

        if (taxRule is { IsActive: true, RateBasisPoints: > 0 })
        {
            if (taxRule.IsInclusive)
            {
                // Extract embedded tax: tax = base - round(base * 10000 / (10000 + bps))
                long net = DivideRoundHalfAwayFromZero(
                    checked(taxableBase * BasisPointsDenominator),
                    BasisPointsDenominator + taxRule.RateBasisPoints);
                taxPaise = taxableBase - net;
                totalPaise = taxableBase;
            }
            else
            {
                taxPaise = DivideRoundHalfAwayFromZero(
                    checked(taxableBase * taxRule.RateBasisPoints),
                    BasisPointsDenominator);
                totalPaise = checked(taxableBase + taxPaise);
            }
        }

        var snapshot = new
        {
            currencyCode,
            subtotalPaise = subtotal,
            discountPaise = appliedDiscount,
            taxPaise,
            taxRuleId = taxRule is { IsActive: true } ? taxRule.TaxRuleId : null,
            taxRateBasisPoints = taxRule is { IsActive: true } ? taxRule.RateBasisPoints : 0,
            taxInclusive = taxRule is { IsActive: true } && taxRule.IsInclusive,
            totalPaise,
            maxRuleVersion,
            lines,
        };

        return new QuoteCalculationResult(
            IsSuccess: true,
            CurrencyCode: currencyCode,
            SubtotalPaise: subtotal,
            DiscountPaise: appliedDiscount,
            TaxPaise: taxPaise,
            TotalPaise: totalPaise,
            MaxRuleVersion: maxRuleVersion,
            Lines: lines,
            BreakdownJson: JsonSerializer.Serialize(snapshot),
            ErrorCode: null,
            ErrorMessage: null);
    }

    private static PricingRuleCandidate? SelectBestRule(
        IReadOnlyList<PricingRuleCandidate> rules,
        QuoteItemInput item,
        long nowMs,
        string currencyCode)
    {
        return rules
            .Where(r =>
                r.IsActive &&
                r.EffectiveFromMs <= nowMs &&
                string.Equals(r.CurrencyCode, currencyCode, StringComparison.OrdinalIgnoreCase) &&
                string.Equals(r.ServiceCode, item.ServiceCode, StringComparison.OrdinalIgnoreCase) &&
                string.Equals(r.PaperSize, item.PaperSize, StringComparison.OrdinalIgnoreCase) &&
                r.IsColour == item.IsColour &&
                r.IsDuplex == item.IsDuplex &&
                (string.IsNullOrWhiteSpace(r.CounterId) ||
                 string.Equals(r.CounterId, item.CounterId, StringComparison.OrdinalIgnoreCase)))
            .OrderByDescending(r => !string.IsNullOrWhiteSpace(r.CounterId) &&
                                    string.Equals(r.CounterId, item.CounterId, StringComparison.OrdinalIgnoreCase))
            .ThenByDescending(r => r.RuleVersion)
            .ThenByDescending(r => r.EffectiveFromMs)
            .FirstOrDefault();
    }

    private static long DivideRoundHalfAwayFromZero(long numerator, long denominator)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(denominator);

        long quotient = numerator / denominator;
        long remainder = Math.Abs(numerator % denominator);
        if (remainder * 2 >= denominator)
        {
            quotient += numerator >= 0 ? 1 : -1;
        }

        return quotient;
    }
}
