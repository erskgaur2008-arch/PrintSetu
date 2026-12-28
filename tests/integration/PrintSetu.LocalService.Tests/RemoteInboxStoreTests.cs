using System.Text.Json;
using PrintSetu.LocalService.Remote;

namespace PrintSetu.LocalService.Tests;

public sealed class RemoteInboxStoreTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), $"ps-inbox-{Guid.NewGuid():N}");

    public RemoteInboxStoreTests() => Directory.CreateDirectory(_dir);

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    [Fact]
    public void ListReadDelete_RoundTripsReceivedFile()
    {
        Save("env-1", "env-1_bill.pdf", "%PDF-1.7 test"u8.ToArray());
        RemoteInboxStore store = new(_dir);

        var item = Assert.Single(store.List());
        Assert.Equal("env-1", item.Id);
        Assert.Equal("bill.pdf", item.FileName);
        Assert.Equal(2, item.Copies);
        Assert.NotNull(store.Read("env-1"));

        Assert.True(store.Delete("env-1"));
        Assert.Empty(store.List());
        Assert.Empty(Directory.GetFiles(_dir));
    }

    [Fact]
    public void Read_RejectsMismatchedContentAndUnsafeIds()
    {
        Save("env-2", "env-2_bill.pdf", "MZ not a pdf"u8.ToArray());
        RemoteInboxStore store = new(_dir);

        Assert.Null(store.Read("env-2"));
        Assert.Null(store.Read("../env-2"));
        Assert.False(store.Delete("..\\env-2"));
    }

    private void Save(string id, string savedFile, byte[] bytes)
    {
        File.WriteAllBytes(Path.Combine(_dir, savedFile), bytes);
        File.WriteAllText(Path.Combine(_dir, $"{id}.json"), JsonSerializer.Serialize(new
        {
            savedFile,
            originalFileName = "bill.pdf",
            copies = 2,
            colorMode = "bw",
            duplex = "simplex",
            receivedAtUtc = "2026-12-28T07:00:00.0000000+00:00",
        }));
    }
}
