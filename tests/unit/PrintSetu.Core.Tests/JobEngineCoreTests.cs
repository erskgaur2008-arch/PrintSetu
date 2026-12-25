using PrintSetu.Contracts;

namespace PrintSetu.Core.Tests;

public sealed class JobEngineCoreTests
{
    [Theory]
    [InlineData(JobStatusCodes.Received, JobStatusCodes.Validating)]
    [InlineData(JobStatusCodes.Validating, JobStatusCodes.Quoted)]
    [InlineData(JobStatusCodes.Quoted, JobStatusCodes.Accepted)]
    [InlineData(JobStatusCodes.Accepted, JobStatusCodes.Queued)]
    [InlineData(JobStatusCodes.Queued, JobStatusCodes.Processing)]
    [InlineData(JobStatusCodes.Processing, JobStatusCodes.SpoolerSubmitted)]
    [InlineData(JobStatusCodes.Processing, JobStatusCodes.SpoolerUncertain)]
    [InlineData(JobStatusCodes.Processing, JobStatusCodes.Queued)]
    [InlineData(JobStatusCodes.SpoolerSubmitted, JobStatusCodes.AwaitingOperatorConfirmation)]
    [InlineData(JobStatusCodes.AwaitingOperatorConfirmation, JobStatusCodes.Completed)]
    [InlineData(JobStatusCodes.SpoolerUncertain, JobStatusCodes.Completed)]
    public void JobStateMachine_AllowsValidTransitions(string from, string to)
    {
        Assert.True(JobStateMachine.CanTransition(from, to));
    }

    [Theory]
    [InlineData(JobStatusCodes.Received, JobStatusCodes.Completed)]
    [InlineData(JobStatusCodes.Quoted, JobStatusCodes.Queued)]
    [InlineData(JobStatusCodes.Queued, JobStatusCodes.Completed)]
    [InlineData(JobStatusCodes.Processing, JobStatusCodes.Completed)]
    [InlineData(JobStatusCodes.SpoolerUncertain, JobStatusCodes.Queued)] // Never blind auto-retry!
    [InlineData(JobStatusCodes.SpoolerSubmitted, JobStatusCodes.Queued)]
    [InlineData(JobStatusCodes.Completed, JobStatusCodes.Cancelled)]
    [InlineData(JobStatusCodes.Completed, JobStatusCodes.Queued)]
    [InlineData(JobStatusCodes.Cancelled, JobStatusCodes.Accepted)]
    [InlineData(JobStatusCodes.Expired, JobStatusCodes.Accepted)]
    public void JobStateMachine_BlocksForbiddenTransitions(string from, string to)
    {
        Assert.False(JobStateMachine.CanTransition(from, to));
        Assert.Throws<InvalidJobTransitionException>(() => JobStateMachine.EnsureCanTransition(from, to));
    }

    [Fact]
    public void PricingEngine_ComputesExactIntegerPaiseWithCounterOverrideMinChargeDiscountAndTax()
    {
        long now = 1_766_600_000_000L;
        PricingRuleCandidate[] rules =
        [
            new("r-shop-bw", "print", null, "A4", IsColour: false, IsDuplex: false, UnitPricePaise: 200, MinChargePaise: 500, "INR", RuleVersion: 1, EffectiveFromMs: now - 10_000, IsActive: true),
            new("r-ctr2-bw", "print", "c2", "A4", IsColour: false, IsDuplex: false, UnitPricePaise: 150, MinChargePaise: 0, "INR", RuleVersion: 2, EffectiveFromMs: now - 5_000, IsActive: true),
            new("r-col", "print", null, "A4", IsColour: true, IsDuplex: false, UnitPricePaise: 1000, MinChargePaise: 0, "INR", RuleVersion: 1, EffectiveFromMs: now - 10_000, IsActive: true),
        ];

        // Shop-wide B&W: 2 pages * 1 copy = 400 paise -> min charge raises to 500 paise.
        QuoteCalculationResult minCharge = PricingEngine.Calculate(
            [new("print", "A4", IsColour: false, IsDuplex: false, SelectedPageCount: 2, Copies: 1)],
            rules,
            taxRule: null,
            discountPaise: 0,
            nowMs: now);
        Assert.True(minCharge.IsSuccess);
        Assert.Equal(500, minCharge.TotalPaise);
        Assert.Equal(100, minCharge.Lines[0].MinChargeAppliedPaise);

        // Counter c2 override beats shop rule: 10 pages * 2 copies * 150 paise = 3000 paise,
        // minus 500 paise discount = 2500 paise, plus 18% exclusive GST (450 paise) = 2950 paise.
        TaxRuleInput gst18 = new("t1", "GST 18%", RateBasisPoints: 1800, IsInclusive: false, IsActive: true);
        QuoteCalculationResult counterGst = PricingEngine.Calculate(
            [new("print", "A4", IsColour: false, IsDuplex: false, SelectedPageCount: 10, Copies: 2, CounterId: "c2")],
            rules,
            taxRule: gst18,
            discountPaise: 500,
            nowMs: now);
        Assert.True(counterGst.IsSuccess);
        Assert.Equal(3000, counterGst.SubtotalPaise);
        Assert.Equal(500, counterGst.DiscountPaise);
        Assert.Equal(450, counterGst.TaxPaise);
        Assert.Equal(2950, counterGst.TotalPaise);
        Assert.Equal("r-ctr2-bw", counterGst.Lines[0].RuleId);

        // Discount exceeding subtotal caps safely at zero total.
        QuoteCalculationResult capped = PricingEngine.Calculate(
            [new("print", "A4", IsColour: true, IsDuplex: false, SelectedPageCount: 1, Copies: 1)],
            rules,
            taxRule: gst18,
            discountPaise: 99_999,
            nowMs: now);
        Assert.True(capped.IsSuccess);
        Assert.Equal(1000, capped.DiscountPaise);
        Assert.Equal(0, capped.TaxPaise);
        Assert.Equal(0, capped.TotalPaise);
    }

    [Fact]
    public void PricingEngine_ExtractsInclusiveTaxAccuratelyAndRejectsMissingRules()
    {
        long now = 1_766_600_000_000L;
        PricingRuleCandidate[] rules =
        [
            new("r-bw", "print", null, "A4", IsColour: false, IsDuplex: false, UnitPricePaise: 1180, MinChargePaise: 0, "INR", RuleVersion: 1, EffectiveFromMs: now - 1000, IsActive: true),
        ];

        TaxRuleInput inclusiveGst18 = new("t-inc", "GST 18% Incl", RateBasisPoints: 1800, IsInclusive: true, IsActive: true);
        QuoteCalculationResult incl = PricingEngine.Calculate(
            [new("print", "A4", IsColour: false, IsDuplex: false, SelectedPageCount: 1, Copies: 1)],
            rules,
            taxRule: inclusiveGst18,
            discountPaise: 0,
            nowMs: now);
        Assert.True(incl.IsSuccess);
        Assert.Equal(1180, incl.TotalPaise);
        Assert.Equal(180, incl.TaxPaise); // 1000 net + 180 tax = 1180 inclusive

        QuoteCalculationResult missing = PricingEngine.Calculate(
            [new("print", "A3", IsColour: true, IsDuplex: true, SelectedPageCount: 1, Copies: 1)],
            rules,
            taxRule: null,
            discountPaise: 0,
            nowMs: now);
        Assert.False(missing.IsSuccess);
        Assert.Equal("pricing_rule_not_found", missing.ErrorCode);
    }
}
