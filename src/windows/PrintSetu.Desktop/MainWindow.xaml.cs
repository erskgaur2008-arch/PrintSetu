using System.Diagnostics;
using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;
using PrintSetu.Contracts;

namespace PrintSetu.Desktop;

public partial class MainWindow : Window
{
    private readonly LocalServiceIpcClient _ipcClient = new();
    private readonly DispatcherTimer _pollTimer;
    private bool _settingsLoaded;
    private int _currentBindPort = 5140;

    public MainWindow()
    {
        InitializeComponent();

        _pollTimer = new DispatcherTimer
        {
            Interval = TimeSpan.FromSeconds(5),
        };
        _pollTimer.Tick += async (_, _) => await RefreshAsync(loadSettingsIntoForm: false);

        Loaded += async (_, _) =>
        {
            await RefreshAsync(loadSettingsIntoForm: true);
            _pollTimer.Start();
        };
        Closed += (_, _) => _pollTimer.Stop();
    }

    private async void RefreshButton_Click(object sender, RoutedEventArgs e)
    {
        await RefreshAsync(loadSettingsIntoForm: true);
    }

    private async Task RefreshAsync(bool loadSettingsIntoForm)
    {
        try
        {
            IpcResponse healthResponse = await _ipcClient.GetHealthAsync();
            IpcResponse diagnosticsResponse = await _ipcClient.GetDiagnosticsAsync();

            if (!healthResponse.Ok || !diagnosticsResponse.Ok)
            {
                string error = healthResponse.Error?.Message ?? diagnosticsResponse.Error?.Message ?? "Unknown IPC error.";
                SetDisconnected($"Service error: {error}");
                return;
            }

            ServiceHealthSnapshot? health = LocalServiceIpcClient.DeserializePayload<ServiceHealthSnapshot>(healthResponse);
            DiagnosticsReport? diag = LocalServiceIpcClient.DeserializePayload<DiagnosticsReport>(diagnosticsResponse);

            if (health is null || diag is null)
            {
                SetDisconnected("Malformed diagnostics response from local service.");
                return;
            }

            SetConnected();
            ModeText.Text = $"{health.Mode} (Cloud: {(health.CloudEnabled ? "Enabled" : "Disabled")})";
            DatabaseStatusText.Text = health.DatabaseStatus;
            VaultStatusText.Text = health.VaultStatus;
            VersionPidText.Text = $"{diag.ServiceVersion} (PID {diag.ProcessId})";
            UptimeText.Text = FormatUptime(diag.UptimeSeconds);
            EndpointText.Text = diag.BindEndpoint;
            PipeText.Text = diag.PipeName;
            DataDirText.Text = diag.DataDirectory;
            DiskSpaceText.Text = diag.FreeDiskBytes >= 0 && diag.TotalDiskBytes > 0
                ? $"{diag.FreeDiskBytes / (1024d * 1024 * 1024):F1} GiB free of {diag.TotalDiskBytes / (1024d * 1024 * 1024):F1} GiB"
                : "Unavailable";
            RuntimeText.Text = $"{diag.OsDescription} • {diag.FrameworkDescription}";
            WarningsText.Text = diag.Warnings.Count > 0
                ? string.Join(Environment.NewLine, diag.Warnings)
                : "None";

            if (loadSettingsIntoForm || !_settingsLoaded)
            {
                IpcResponse settingsResponse = await _ipcClient.GetSettingsAsync();
                LocalServiceSettings? settings = LocalServiceIpcClient.DeserializePayload<LocalServiceSettings>(settingsResponse);
                if (settings is not null)
                {
                    _currentBindPort = settings.BindPort is >= 1024 and <= 65535 ? settings.BindPort : 5140;
                    ShopNameBox.Text = settings.ShopName;
                    BindPortBox.Text = settings.BindPort.ToString(CultureInfo.InvariantCulture);
                    RetentionHoursBox.Text = settings.DocumentRetentionHours.ToString(CultureInfo.InvariantCulture);
                    MaxUploadMiBBox.Text = (settings.MaxUploadBytes / (1024L * 1024)).ToString(CultureInfo.InvariantCulture);
                    _settingsLoaded = true;
                }
            }

            FooterText.Text = $"Last refreshed at {DateTime.Now:HH:mm:ss} • Named Pipe IPC only — zero unauthenticated LAN exposure.";
        }
        catch (Exception ex)
        {
            SetDisconnected($"Cannot reach PrintSetu.LocalService ({ex.Message}).");
        }
    }

    private async void GeneratePairingCodeButton_Click(object sender, RoutedEventArgs e)
    {
        PairingStatusText.Foreground = Brushes.DimGray;
        PairingStatusText.Text = "Generating one-time code...";
        PairingCodeOutputBox.Visibility = Visibility.Collapsed;

        string shopId = PairingShopIdBox.Text.Trim();
        string roleCode = (PairingRoleBox.SelectedItem as System.Windows.Controls.ComboBoxItem)?.Content?.ToString() ?? "counter";
        string? counterId = string.IsNullOrWhiteSpace(PairingCounterIdBox.Text) ? null : PairingCounterIdBox.Text.Trim();

        try
        {
            IpcResponse response = await _ipcClient.CreatePairingCodeAsync(
                new CreatePairingCodeRequest(shopId, roleCode, counterId, TtlMinutes: 5));
            if (!response.Ok)
            {
                PairingStatusText.Foreground = new SolidColorBrush(Color.FromRgb(180, 35, 24));
                PairingStatusText.Text = response.Error?.Message ?? "Failed to create pairing code.";
                return;
            }

            PairingCodeResponse? created = LocalServiceIpcClient.DeserializePayload<PairingCodeResponse>(response);
            if (created is null)
            {
                PairingStatusText.Foreground = new SolidColorBrush(Color.FromRgb(180, 35, 24));
                PairingStatusText.Text = "Service returned an unreadable pairing code response.";
                return;
            }

            DateTimeOffset expiresLocal = DateTimeOffset.FromUnixTimeMilliseconds(created.ExpiresAtMs).ToLocalTime();
            PairingCodeOutputBox.Text = created.Code;
            PairingCodeOutputBox.Visibility = Visibility.Visible;
            PairingStatusText.Foreground = new SolidColorBrush(Color.FromRgb(15, 81, 50));
            PairingStatusText.Text = $"Role: {created.RoleCode} • Single-use code expires at {expiresLocal:HH:mm:ss} (5-attempt lockout).";
        }
        catch (Exception ex)
        {
            PairingStatusText.Foreground = new SolidColorBrush(Color.FromRgb(180, 35, 24));
            PairingStatusText.Text = $"Failed to reach local service: {ex.Message}";
        }
    }

    private async void SaveSettingsButton_Click(object sender, RoutedEventArgs e)
    {
        SettingsMessageText.Foreground = Brushes.DimGray;
        SettingsMessageText.Text = "Saving...";

        if (!int.TryParse(BindPortBox.Text.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out int port))
        {
            ShowSettingsError("Port must be a whole number.");
            return;
        }

        if (!int.TryParse(RetentionHoursBox.Text.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out int retentionHours))
        {
            ShowSettingsError("Retention hours must be a whole number.");
            return;
        }

        if (!long.TryParse(MaxUploadMiBBox.Text.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out long maxUploadMiB))
        {
            ShowSettingsError("Max upload size (MiB) must be a whole number.");
            return;
        }

        UpdateLocalServiceSettingsRequest update = new(
            ShopName: ShopNameBox.Text,
            BindPort: port,
            DocumentRetentionHours: retentionHours,
            MaxUploadBytes: maxUploadMiB * 1024L * 1024L);

        try
        {
            IpcResponse response = await _ipcClient.UpdateSettingsAsync(update);
            if (!response.Ok)
            {
                string detailText = response.Error?.Details is { Count: > 0 }
                    ? Environment.NewLine + string.Join(Environment.NewLine, response.Error.Details.Values)
                    : string.Empty;
                ShowSettingsError((response.Error?.Message ?? "Update failed.") + detailText);
                return;
            }

            SettingsMessageText.Foreground = new SolidColorBrush(Color.FromRgb(25, 135, 84));
            SettingsMessageText.Text = "Settings saved atomically. Port changes apply after service restart.";
            await RefreshAsync(loadSettingsIntoForm: true);
        }
        catch (Exception ex)
        {
            ShowSettingsError($"Failed to reach local service: {ex.Message}");
        }
    }

    private void LaunchToolButton_Click(object sender, RoutedEventArgs e)
    {
        string tag = (sender as Button)?.Tag?.ToString() ?? "site";
        string baseUrl = $"http://127.0.0.1:{_currentBindPort}";
        string targetUrl = tag switch
        {
            "customer" => $"{baseUrl}/?shop=demo",
            "site" => $"{baseUrl}/site/",
            "pdf" => $"{baseUrl}/site/?tool=pdf",
            "scan" => $"{baseUrl}/site/?tool=scan",
            "enhance" => $"{baseUrl}/site/?tool=enhance",
            "resume" => $"{baseUrl}/site/?tool=resume",
            "passport" => $"{baseUrl}/site/?tool=passport",
            "idcard" => $"{baseUrl}/site/?tool=idcard",
            _ => $"{baseUrl}/site/",
        };

        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = targetUrl,
                UseShellExecute = true,
            });
            ToolLaunchStatusText.Foreground = new SolidColorBrush(Color.FromRgb(15, 81, 50));
            ToolLaunchStatusText.Text = $"Opened {targetUrl} in your default browser.";
        }
        catch (Exception ex)
        {
            ToolLaunchStatusText.Foreground = new SolidColorBrush(Color.FromRgb(180, 35, 24));
            ToolLaunchStatusText.Text = $"Could not open browser ({ex.Message}). Visit {targetUrl} manually.";
        }
    }

    private void SetConnected()
    {
        StatusBadge.Background = new SolidColorBrush(Color.FromRgb(209, 231, 221));
        StatusBadgeText.Foreground = new SolidColorBrush(Color.FromRgb(15, 81, 50));
        StatusBadgeText.Text = "Connected";
    }

    private void SetDisconnected(string reason)
    {
        StatusBadge.Background = new SolidColorBrush(Color.FromRgb(248, 215, 218));
        StatusBadgeText.Foreground = new SolidColorBrush(Color.FromRgb(132, 32, 41));
        StatusBadgeText.Text = "Disconnected";
        WarningsText.Text = reason;
    }

    private void ShowSettingsError(string message)
    {
        SettingsMessageText.Foreground = new SolidColorBrush(Color.FromRgb(180, 35, 24));
        SettingsMessageText.Text = message;
    }

    private static string FormatUptime(long uptimeSeconds)
    {
        TimeSpan span = TimeSpan.FromSeconds(Math.Max(0, uptimeSeconds));
        return $"{(int)span.TotalHours:D2}h {span.Minutes:D2}m {span.Seconds:D2}s";
    }
}
