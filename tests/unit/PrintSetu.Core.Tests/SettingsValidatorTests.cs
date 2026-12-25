using PrintSetu.Contracts;

namespace PrintSetu.Core.Tests;

public sealed class SettingsValidatorTests
{
    [Fact]
    public void Defaults_AreValid()
    {
        LocalServiceSettings settings = new();

        ValidationResult result = SettingsValidator.Validate(settings);

        Assert.True(result.IsValid);
        Assert.Empty(result.Errors);
    }

    [Theory]
    [InlineData("0.0.0.0")]
    [InlineData("::")]
    [InlineData("192.168.1.10")]
    [InlineData("not-an-ip")]
    public void NonLoopbackOrWildcardBindHost_IsRejected(string bindHost)
    {
        LocalServiceSettings settings = new() { BindHost = bindHost };

        ValidationResult result = SettingsValidator.Validate(settings);

        Assert.False(result.IsValid);
        Assert.Contains("bindHost", result.Errors.Keys);
    }

    [Theory]
    [InlineData("127.0.0.1")]
    [InlineData("::1")]
    public void LoopbackBindHost_IsAccepted(string bindHost)
    {
        LocalServiceSettings settings = new() { BindHost = bindHost };

        ValidationResult result = SettingsValidator.Validate(settings);

        Assert.True(result.IsValid);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(80)]
    [InlineData(1023)]
    [InlineData(65536)]
    public void InvalidPort_IsRejected(int port)
    {
        LocalServiceSettings settings = new() { BindPort = port };

        ValidationResult result = SettingsValidator.Validate(settings);

        Assert.False(result.IsValid);
        Assert.Contains("bindPort", result.Errors.Keys);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("../evil")]
    [InlineData("pipe\\name")]
    [InlineData("pipe/name")]
    public void UnsafePipeName_IsRejected(string pipeName)
    {
        LocalServiceSettings settings = new() { PipeName = pipeName };

        ValidationResult result = SettingsValidator.Validate(settings);

        Assert.False(result.IsValid);
        Assert.Contains("pipeName", result.Errors.Keys);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    [InlineData(721)]
    public void OutOfRangeRetention_IsRejected(int hours)
    {
        LocalServiceSettings settings = new() { DocumentRetentionHours = hours };

        ValidationResult result = SettingsValidator.Validate(settings);

        Assert.False(result.IsValid);
        Assert.Contains("documentRetentionHours", result.Errors.Keys);
    }

    [Fact]
    public void OutOfRangeUploadSize_IsRejected()
    {
        LocalServiceSettings tooSmall = new() { MaxUploadBytes = 1024 };
        LocalServiceSettings tooLarge = new() { MaxUploadBytes = 300L * 1024 * 1024 };

        Assert.False(SettingsValidator.Validate(tooSmall).IsValid);
        Assert.False(SettingsValidator.Validate(tooLarge).IsValid);
    }

    [Fact]
    public void ApplyUpdate_TrimsShopNameAndPreservesProtectedFields()
    {
        LocalServiceSettings current = new()
        {
            BindHost = "127.0.0.1",
            PipeName = "PrintSetu.CustomPipe",
            CloudEnabled = false,
        };

        UpdateLocalServiceSettingsRequest update = new(
            ShopName: "  Sharma Digital Prints  ",
            BindPort: 5200,
            DocumentRetentionHours: 48,
            MaxUploadBytes: 50L * 1024 * 1024);

        LocalServiceSettings updated = SettingsValidator.ApplyUpdate(current, update);

        Assert.Equal("Sharma Digital Prints", updated.ShopName);
        Assert.Equal(5200, updated.BindPort);
        Assert.Equal(48, updated.DocumentRetentionHours);
        Assert.Equal(50L * 1024 * 1024, updated.MaxUploadBytes);
        Assert.Equal("127.0.0.1", updated.BindHost);
        Assert.Equal("PrintSetu.CustomPipe", updated.PipeName);
        Assert.False(updated.CloudEnabled);
    }
}
