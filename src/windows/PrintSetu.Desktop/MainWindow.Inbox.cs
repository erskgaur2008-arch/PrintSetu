using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using PrintSetu.Contracts;

namespace PrintSetu.Desktop;

/// <summary>
/// Received Files list on the 4G/5G tab. Files are opened in the operator's own Windows session,
/// so printing uses that user's printers and the default PDF or photo viewer.
/// </summary>
public partial class MainWindow
{
    private sealed record InboxRow(
        string Id,
        string Received,
        string FileName,
        int Copies,
        string Colour,
        string Sides,
        string Notes);

    private static readonly string[] OpenableExtensions = [".pdf", ".jpg", ".jpeg", ".png", ".webp"];

    private async Task RefreshInboxAsync()
    {
        IpcResponse response = await _ipcClient.ListRemoteInboxAsync();
        List<RemoteInboxItem>? items = LocalServiceIpcClient.DeserializePayload<List<RemoteInboxItem>>(response);
        if (items is not null)
        {
            RenderInbox(items);
        }
    }

    private void RenderInbox(IReadOnlyList<RemoteInboxItem> items)
    {
        List<InboxRow> rows = items.Select(i => new InboxRow(
            i.Id,
            DateTimeOffset.TryParse(i.ReceivedAtUtc, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out DateTimeOffset at)
                ? at.ToLocalTime().ToString("dd MMM HH:mm", CultureInfo.CurrentCulture)
                : "—",
            i.FileName,
            i.Copies,
            i.ColorMode == "color" ? "Colour" : "Black & white",
            i.Duplex == "duplex" ? "Double-sided" : "Single-sided",
            i.Notes ?? string.Empty)).ToList();

        RelayTabItem.Header = rows.Count > 0 ? $"  4G/5G Relay ({rows.Count})  " : "  4G/5G Relay  ";

        // Only rebind on change, so the periodic refresh does not disturb the selection.
        if (InboxGrid.ItemsSource is IEnumerable<InboxRow> current && current.SequenceEqual(rows))
        {
            return;
        }

        string? selectedId = (InboxGrid.SelectedItem as InboxRow)?.Id;
        InboxGrid.ItemsSource = rows;
        InboxGrid.SelectedItem = rows.FirstOrDefault(r => r.Id == selectedId);
    }

    private void InboxGrid_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        bool hasSelection = InboxGrid.SelectedItem is InboxRow;
        OpenInboxFileButton.IsEnabled = hasSelection;
        DeleteInboxFileButton.IsEnabled = hasSelection;
    }

    private async void OpenInboxFileButton_Click(object sender, RoutedEventArgs e)
    {
        if (InboxGrid.SelectedItem is not InboxRow row)
        {
            return;
        }

        InboxMessageText.Text = string.Empty;
        try
        {
            IpcResponse response = await _ipcClient.GetRemoteInboxFileAsync(row.Id);
            RemoteInboxFileContent? content = LocalServiceIpcClient.DeserializePayload<RemoteInboxFileContent>(response);
            if (content is null)
            {
                InboxMessageText.Text = response.Error?.Message ?? "Could not open the file.";
                return;
            }

            string fileName = Path.GetFileName(content.FileName);
            if (!OpenableExtensions.Contains(Path.GetExtension(fileName), StringComparer.OrdinalIgnoreCase))
            {
                InboxMessageText.Text = "Only PDF and image files can be opened.";
                return;
            }

            string folder = InboxTempFolder(row.Id);
            Directory.CreateDirectory(folder);
            string path = Path.Combine(folder, fileName);
            if (!File.Exists(path))
            {
                await File.WriteAllBytesAsync(path, Convert.FromBase64String(content.FileBase64));
            }

            Process.Start(new ProcessStartInfo { FileName = path, UseShellExecute = true });
        }
        catch (Exception ex)
        {
            InboxMessageText.Text = $"Could not open the file ({ex.Message}).";
        }
    }

    private async void DeleteInboxFileButton_Click(object sender, RoutedEventArgs e)
    {
        if (InboxGrid.SelectedItem is not InboxRow row ||
            MessageBox.Show(
                $"Delete '{row.FileName}' from this PC?",
                "Delete Received File",
                MessageBoxButton.YesNo,
                MessageBoxImage.Question) != MessageBoxResult.Yes)
        {
            return;
        }

        InboxMessageText.Text = string.Empty;
        try
        {
            IpcResponse response = await _ipcClient.DeleteRemoteInboxFileAsync(row.Id);
            List<RemoteInboxItem>? items = LocalServiceIpcClient.DeserializePayload<List<RemoteInboxItem>>(response);
            if (items is null)
            {
                InboxMessageText.Text = response.Error?.Message ?? "Could not delete the file.";
                return;
            }

            RenderInbox(items);
        }
        catch (Exception ex)
        {
            InboxMessageText.Text = $"Could not delete the file ({ex.Message}).";
            return;
        }

        try
        {
            Directory.Delete(InboxTempFolder(row.Id), recursive: true);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Never opened, or still open in a viewer.
        }
    }

    private static string InboxTempFolder(string id) =>
        Path.Combine(Path.GetTempPath(), "PrintSetu", "received", Path.GetFileName(id));
}
