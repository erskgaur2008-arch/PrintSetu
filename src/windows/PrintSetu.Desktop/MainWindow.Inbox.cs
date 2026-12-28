using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using PrintSetu.Contracts;
using PrintSetu.Printing;
using PrintSetu.Printing.Windows;

namespace PrintSetu.Desktop;

/// <summary>
/// Received Files list on the 4G/5G tab. Printing runs in the operator's own Windows session,
/// so the printer list and driver settings are that user's.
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

    private readonly WindowsSpoolerPrintProvider _printProvider = new(new WindowsDataPdfRasterPrintAdapter());
    private string? _optionsFilledFor;
    private bool _printing;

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
        InboxRow? row = InboxGrid.SelectedItem as InboxRow;
        OpenInboxFileButton.IsEnabled = row is not null;
        DeleteInboxFileButton.IsEnabled = row is not null;
        PrintInboxFileButton.IsEnabled = row is not null && !_printing;

        // Fill once per file, so the periodic refresh never overwrites the operator's changes.
        if (row is null || row.Id == _optionsFilledFor)
        {
            return;
        }

        _optionsFilledFor = row.Id;
        CopiesBox.Text = row.Copies.ToString(CultureInfo.InvariantCulture);
        ColourBox.SelectedIndex = row.Colour == "Colour" ? 1 : 0;
        SidesBox.SelectedIndex = row.Sides == "Double-sided" ? 1 : 0;
        OrientationBox.SelectedIndex = 0;
        ScalingBox.SelectedIndex = 0;
        PagesBox.Text = "all";
        InboxMessageText.Text = string.Empty;

        if (PrinterBox.Items.Count == 0)
        {
            _ = LoadPrintersAsync();
        }
    }

    private async void RefreshPrintersButton_Click(object sender, RoutedEventArgs e) => await LoadPrintersAsync();

    private async Task LoadPrintersAsync()
    {
        try
        {
            string? current = (PrinterBox.SelectedItem as PrinterInfo)?.SystemName;
            IReadOnlyList<PrinterInfo> printers = await Task.Run(() => _printProvider.DiscoverPrintersAsync());
            PrinterBox.ItemsSource = printers;
            PrinterBox.SelectedItem = printers.FirstOrDefault(p => p.SystemName == current)
                ?? printers.FirstOrDefault(p => p.IsDefault)
                ?? (printers.Count > 0 ? printers[0] : null);
            if (printers.Count == 0)
            {
                InboxMessageText.Text = "No printers found. Add a printer in Windows, then click Refresh Printers.";
            }
        }
        catch (Exception ex)
        {
            InboxMessageText.Text = $"Could not list printers ({ex.Message}).";
        }
    }

    private void PrinterBox_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        string? current = PaperBox.SelectedItem as string;
        IReadOnlyList<string> papers = (PrinterBox.SelectedItem as PrinterInfo)?.SupportedPaperSizes ?? [];
        PaperBox.ItemsSource = papers;
        PaperBox.SelectedItem = papers.FirstOrDefault(p => p == current)
            ?? papers.FirstOrDefault(p => VendorPrinterProfileResolver.NormalizePaperSize(p) == "A4")
            ?? (papers.Count > 0 ? papers[0] : null);
    }

    private static string SelectedTag(ComboBox box) => (string)((ComboBoxItem)box.SelectedItem).Tag;

    private async void PrintInboxFileButton_Click(object sender, RoutedEventArgs e)
    {
        if (InboxGrid.SelectedItem is not InboxRow row)
        {
            return;
        }

        if (PrinterBox.SelectedItem is not PrinterInfo printer)
        {
            InboxMessageText.Text = "Select a printer first.";
            return;
        }

        if (!int.TryParse(CopiesBox.Text.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out int copies) ||
            copies is < 1 or > PrinterCapabilityMatcher.MaxCopiesPerJob)
        {
            InboxMessageText.Text = $"Copies must be between 1 and {PrinterCapabilityMatcher.MaxCopiesPerJob}.";
            return;
        }

        _printing = true;
        PrintInboxFileButton.IsEnabled = false;
        InboxMessageText.Text = "Sending to printer...";
        try
        {
            string? path = await SaveInboxFileAsync(row.Id);
            if (path is null)
            {
                return;
            }

            string? contentType = Path.GetExtension(path).ToLowerInvariant() switch
            {
                ".pdf" => "application/pdf",
                ".jpg" or ".jpeg" => "image/jpeg",
                ".png" => "image/png",
                _ => null,
            };
            if (contentType is null)
            {
                InboxMessageText.Text = "This file type cannot be printed from here. Click Open and print from the viewer.";
                return;
            }

            PrintJobRequest request = new(
                JobId: row.Id,
                DocumentPath: path,
                ContentType: contentType,
                ColorMode: SelectedTag(ColourBox),
                PaperSize: PaperBox.SelectedItem as string ?? string.Empty,
                Orientation: SelectedTag(OrientationBox),
                DuplexMode: SelectedTag(SidesBox),
                ScalingMode: SelectedTag(ScalingBox),
                Copies: copies,
                PageRange: PagesBox.Text.Trim(),
                DocumentName: $"PrintSetu {row.FileName}");

            // Rendering and spooling are blocking, so keep them off the UI thread.
            SpoolerDispatchResult result = await Task.Run(() => _printProvider.SubmitJobAsync(printer, request));
            InboxMessageText.Text = result.Status == SpoolerDispatchStatus.AcceptedBySpooler
                ? $"Sent to {printer.DisplayName}. Check the printed pages before deleting the file."
                : result.Message;
        }
        catch (Exception ex)
        {
            InboxMessageText.Text = $"Printing failed ({ex.Message}). Check the printer before trying again.";
        }
        finally
        {
            _printing = false;
            PrintInboxFileButton.IsEnabled = InboxGrid.SelectedItem is InboxRow;
        }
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
            string? path = await SaveInboxFileAsync(row.Id);
            if (path is not null)
            {
                Process.Start(new ProcessStartInfo { FileName = path, UseShellExecute = true });
            }
        }
        catch (Exception ex)
        {
            InboxMessageText.Text = $"Could not open the file ({ex.Message}).";
        }
    }

    /// <summary>Copies a received file to this user's temp folder; reports why and returns null if it cannot.</summary>
    private async Task<string?> SaveInboxFileAsync(string id)
    {
        IpcResponse response = await _ipcClient.GetRemoteInboxFileAsync(id);
        RemoteInboxFileContent? content = LocalServiceIpcClient.DeserializePayload<RemoteInboxFileContent>(response);
        if (content is null)
        {
            InboxMessageText.Text = response.Error?.Message ?? "Could not read the file.";
            return null;
        }

        string fileName = Path.GetFileName(content.FileName);
        if (!OpenableExtensions.Contains(Path.GetExtension(fileName), StringComparer.OrdinalIgnoreCase))
        {
            InboxMessageText.Text = "Only PDF and image files can be opened.";
            return null;
        }

        string folder = InboxTempFolder(id);
        Directory.CreateDirectory(folder);
        string path = Path.Combine(folder, fileName);
        if (!File.Exists(path))
        {
            await File.WriteAllBytesAsync(path, Convert.FromBase64String(content.FileBase64));
        }

        return path;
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
