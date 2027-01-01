using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;
using PrintSetu.Contracts;
using PrintSetu.Core;

namespace PrintSetu.Desktop;

public partial class MainWindow : Window
{
    private readonly LocalServiceIpcClient _ipcClient = new();
    private readonly AppUpdateService _updateService = new();
    private readonly DispatcherTimer _pollTimer;
    private bool _settingsLoaded;
    private bool _startupUpdateChecked;
    private int _currentBindPort = 5140;
    private string _currentVersion = "0.1.0";
    private AppUpdateInfo? _latestUpdate;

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
            if (!_startupUpdateChecked)
            {
                _startupUpdateChecked = true;
                await CheckForUpdatesAsync(silentOnError: true);
            }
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
            if (!string.IsNullOrWhiteSpace(diag.ServiceVersion))
            {
                _currentVersion = diag.ServiceVersion;
                UpdateCurrentVersionText.Text = $"v{_currentVersion}";
            }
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

            IpcResponse licenseResponse = await _ipcClient.GetLicenseStatusAsync();
            ShopActivationSnapshot? licenseSnapshot = LocalServiceIpcClient.DeserializePayload<ShopActivationSnapshot>(licenseResponse);
            if (licenseSnapshot is not null)
            {
                RenderLicenseSnapshot(licenseSnapshot, fillInputs: loadSettingsIntoForm);
            }

            IpcResponse syncResponse = await _ipcClient.GetPcSyncStatusAsync();
            PcSyncStatusSnapshot? syncSnapshot = LocalServiceIpcClient.DeserializePayload<PcSyncStatusSnapshot>(syncResponse);
            if (syncSnapshot is not null)
            {
                RenderSyncSnapshot(syncSnapshot, fillInputs: loadSettingsIntoForm);
            }

            IpcResponse relayResponse = await _ipcClient.GetRemoteRelayStatusAsync();
            RemoteAccessStatusResponse? relayStatus = LocalServiceIpcClient.DeserializePayload<RemoteAccessStatusResponse>(relayResponse);
            if (relayStatus is not null)
            {
                RenderRelayStatus(relayStatus);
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

    private async void CheckCloudButton_Click(object sender, RoutedEventArgs e)
    {
        LicenseMessageText.Foreground = Brushes.DimGray;
        LicenseMessageText.Text = "Checking subscription status from cloud...";

        string shopIdOrSlug = CloudShopIdBox.Text.Trim();
        string cloudUrl = CloudBaseUrlBox.Text.Trim();

        try
        {
            IpcResponse response = await _ipcClient.CheckCloudLicenseAsync(
                new CheckCloudLicenseRequest(shopIdOrSlug, cloudUrl));
            if (!response.Ok)
            {
                ShowLicenseError(response.Error?.Message ?? "Cloud activation check failed.");
                return;
            }

            ShopActivationSnapshot? snapshot = LocalServiceIpcClient.DeserializePayload<ShopActivationSnapshot>(response);
            if (snapshot is not null)
            {
                RenderLicenseSnapshot(snapshot, fillInputs: true);
            }
        }
        catch (Exception ex)
        {
            ShowLicenseError($"Could not reach local service: {ex.Message}");
        }
    }

    private async void ActivateOfflineButton_Click(object sender, RoutedEventArgs e)
    {
        LicenseMessageText.Foreground = Brushes.DimGray;
        LicenseMessageText.Text = "Verifying offline license signature...";

        ActivateOfflineLicenseRequest request = new(
            Token: OfflineTokenBox.Text.Trim(),
            TrustedPublicKeySpkiBase64: TrustedPublicKeyBox.Text.Trim());

        try
        {
            IpcResponse response = await _ipcClient.ActivateOfflineLicenseAsync(request);
            if (!response.Ok)
            {
                ShowLicenseError(response.Error?.Message ?? "Offline activation failed.");
                return;
            }

            ShopActivationSnapshot? snapshot = LocalServiceIpcClient.DeserializePayload<ShopActivationSnapshot>(response);
            if (snapshot is not null)
            {
                RenderLicenseSnapshot(snapshot, fillInputs: true);
                OfflineTokenBox.Text = string.Empty;
            }
        }
        catch (Exception ex)
        {
            ShowLicenseError($"Could not reach local service: {ex.Message}");
        }
    }

    private async void ClearLicenseButton_Click(object sender, RoutedEventArgs e)
    {
        if (MessageBox.Show(
                "Remove the saved shop activation from this computer?",
                "Clear Activation",
                MessageBoxButton.YesNo,
                MessageBoxImage.Question) != MessageBoxResult.Yes)
        {
            return;
        }

        try
        {
            IpcResponse response = await _ipcClient.ClearLicenseAsync();
            ShopActivationSnapshot? snapshot = LocalServiceIpcClient.DeserializePayload<ShopActivationSnapshot>(response);
            if (snapshot is not null)
            {
                RenderLicenseSnapshot(snapshot, fillInputs: false);
            }
        }
        catch (Exception ex)
        {
            ShowLicenseError($"Could not clear activation: {ex.Message}");
        }
    }

    private void RenderLicenseSnapshot(ShopActivationSnapshot snapshot, bool fillInputs)
    {
        LicenseShopText.Text = string.IsNullOrWhiteSpace(snapshot.ShopName) && string.IsNullOrWhiteSpace(snapshot.ShopId)
            ? "—"
            : $"{snapshot.ShopName} ({snapshot.ShopId})";
        LicensePlanText.Text = string.IsNullOrWhiteSpace(snapshot.PlanName) ? "—" : snapshot.PlanName;
        LicenseExpiryText.Text = string.IsNullOrWhiteSpace(snapshot.ExpiresAtIso)
            ? "—"
            : $"{snapshot.ExpiresAtIso} ({snapshot.DaysRemaining}d left, +{snapshot.GraceDays}d grace)";
        LicenseSourceText.Text = snapshot.Source switch
        {
            "offline_token" => "Offline PSETU1 Key",
            "cloud_status" => "Cloud Sync",
            _ => "None",
        };
        LicenseLimitsText.Text = snapshot.IsActivated
            ? $"{snapshot.MaxCounters} counter(s) • {snapshot.MaxPrinters} printer(s)"
            : "—";
        LicenseLastCheckedText.Text = string.IsNullOrWhiteSpace(snapshot.LastCheckedAtIso)
            ? "—"
            : snapshot.LastCheckedAtIso.Length >= 19
                ? snapshot.LastCheckedAtIso[..19].Replace('T', ' ') + " UTC"
                : snapshot.LastCheckedAtIso;
        LicenseFeaturesText.Text = snapshot.Features.Count > 0 ? string.Join(", ", snapshot.Features) : "—";

        (Color bg, Color fg, string label) = snapshot.Status switch
        {
            "active" => (Color.FromRgb(209, 231, 221), Color.FromRgb(15, 81, 50), "Active"),
            "expiring_soon" => (Color.FromRgb(255, 243, 205), Color.FromRgb(146, 64, 14), "Expiring Soon"),
            "grace_period" => (Color.FromRgb(255, 243, 205), Color.FromRgb(146, 64, 14), "Grace Period"),
            "expired" => (Color.FromRgb(248, 215, 218), Color.FromRgb(132, 32, 41), "Expired"),
            "suspended" => (Color.FromRgb(248, 215, 218), Color.FromRgb(132, 32, 41), "Suspended"),
            _ => (Color.FromRgb(233, 236, 239), Color.FromRgb(73, 80, 87), "Unlicensed"),
        };

        LicenseBadge.Background = new SolidColorBrush(bg);
        LicenseBadgeText.Foreground = new SolidColorBrush(fg);
        LicenseBadgeText.Text = label;

        LicenseMessageText.Foreground = new SolidColorBrush(fg);
        LicenseMessageText.Text = snapshot.Message;

        if (fillInputs)
        {
            if (!string.IsNullOrWhiteSpace(snapshot.CloudBaseUrl) && string.IsNullOrWhiteSpace(CloudBaseUrlBox.Text))
            {
                CloudBaseUrlBox.Text = snapshot.CloudBaseUrl;
            }
            if (!string.IsNullOrWhiteSpace(snapshot.ShopId) && string.IsNullOrWhiteSpace(CloudShopIdBox.Text))
            {
                CloudShopIdBox.Text = snapshot.ShopId;
            }
            if (!string.IsNullOrWhiteSpace(snapshot.TrustedPublicKeySpkiBase64) && string.IsNullOrWhiteSpace(TrustedPublicKeyBox.Text))
            {
                TrustedPublicKeyBox.Text = snapshot.TrustedPublicKeySpkiBase64;
            }
        }
    }

    private void ShowLicenseError(string message)
    {
        LicenseMessageText.Foreground = new SolidColorBrush(Color.FromRgb(180, 35, 24));
        LicenseMessageText.Text = message;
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

    private async void LinkSyncButton_Click(object sender, RoutedEventArgs e)
    {
        string loginId = SyncLoginIdBox.Text.Trim();
        string password = SyncPasswordBox.Password;
        string cloudUrl = SyncCloudUrlBox.Text.Trim();
        string machineName = SyncMachineNameBox.Text.Trim();

        if (string.IsNullOrWhiteSpace(loginId) || string.IsNullOrWhiteSpace(password))
        {
            ShowSyncError("Enter your Shop Login ID and password.");
            return;
        }

        SyncMessageText.Foreground = Brushes.DimGray;
        SyncMessageText.Text = "Connecting PC to Shop Dashboard...";
        try
        {
            IpcResponse response = await _ipcClient.LinkPcSyncAsync(new LinkPcSyncRequest(
                LoginId: loginId,
                Password: password,
                MachineName: string.IsNullOrWhiteSpace(machineName) ? null : machineName,
                CloudBaseUrl: string.IsNullOrWhiteSpace(cloudUrl) ? null : cloudUrl));

            // Clear password from memory/UI immediately regardless of outcome.
            SyncPasswordBox.Password = string.Empty;

            if (!response.Ok)
            {
                ShowSyncError(response.Error?.Message ?? "Could not connect PC software.");
                return;
            }

            PcSyncStatusSnapshot? snapshot = LocalServiceIpcClient.DeserializePayload<PcSyncStatusSnapshot>(response);
            if (snapshot is not null)
            {
                RenderSyncSnapshot(snapshot, fillInputs: true);
            }
        }
        catch (Exception ex)
        {
            SyncPasswordBox.Password = string.Empty;
            ShowSyncError($"Could not reach local service: {ex.Message}");
        }
    }

    private async void SyncNowButton_Click(object sender, RoutedEventArgs e)
    {
        SyncMessageText.Foreground = Brushes.DimGray;
        SyncMessageText.Text = "Pushing live dashboard snapshot...";
        try
        {
            IpcResponse response = await _ipcClient.SyncPcNowAsync();
            if (!response.Ok)
            {
                ShowSyncError(response.Error?.Message ?? "Manual sync failed.");
                return;
            }

            PcSyncStatusSnapshot? snapshot = LocalServiceIpcClient.DeserializePayload<PcSyncStatusSnapshot>(response);
            if (snapshot is not null)
            {
                RenderSyncSnapshot(snapshot, fillInputs: false);
            }
        }
        catch (Exception ex)
        {
            ShowSyncError($"Sync failed: {ex.Message}");
        }
    }

    private async void UnlinkSyncButton_Click(object sender, RoutedEventArgs e)
    {
        if (MessageBox.Show(
                "Disconnect this PC from the online Shop Dashboard? Local printing will continue normally.",
                "Disconnect Dashboard Sync",
                MessageBoxButton.YesNo,
                MessageBoxImage.Question) != MessageBoxResult.Yes)
        {
            return;
        }

        try
        {
            IpcResponse response = await _ipcClient.UnlinkPcSyncAsync();
            PcSyncStatusSnapshot? snapshot = LocalServiceIpcClient.DeserializePayload<PcSyncStatusSnapshot>(response);
            if (snapshot is not null)
            {
                RenderSyncSnapshot(snapshot, fillInputs: false);
            }
        }
        catch (Exception ex)
        {
            ShowSyncError($"Could not disconnect: {ex.Message}");
        }
    }

    private void RenderSyncSnapshot(PcSyncStatusSnapshot snapshot, bool fillInputs)
    {
        SyncShopText.Text = snapshot.IsLinked ? $"{snapshot.ShopName} ({snapshot.ShopId})" : "—";
        SyncLoginIdText.Text = string.IsNullOrWhiteSpace(snapshot.LoginId) ? "—" : snapshot.LoginId;
        SyncMachineText.Text = string.IsNullOrWhiteSpace(snapshot.MachineName) ? Environment.MachineName : snapshot.MachineName;
        SyncLastAtText.Text = string.IsNullOrWhiteSpace(snapshot.LastSyncedAtIso)
            ? "—"
            : snapshot.LastSyncedAtIso.Length >= 19
                ? snapshot.LastSyncedAtIso[..19].Replace('T', ' ') + " UTC"
                : snapshot.LastSyncedAtIso;

        if (!snapshot.IsLinked)
        {
            SyncBadge.Background = new SolidColorBrush(Color.FromRgb(233, 236, 239));
            SyncBadgeText.Foreground = new SolidColorBrush(Color.FromRgb(73, 80, 87));
            SyncBadgeText.Text = "Not Linked";
            SyncMessageText.Foreground = new SolidColorBrush(Color.FromRgb(73, 80, 87));
        }
        else if (!string.IsNullOrWhiteSpace(snapshot.LastError))
        {
            SyncBadge.Background = new SolidColorBrush(Color.FromRgb(255, 243, 205));
            SyncBadgeText.Foreground = new SolidColorBrush(Color.FromRgb(146, 64, 14));
            SyncBadgeText.Text = "Sync Warning";
            SyncMessageText.Foreground = new SolidColorBrush(Color.FromRgb(146, 64, 14));
        }
        else
        {
            SyncBadge.Background = new SolidColorBrush(Color.FromRgb(209, 231, 221));
            SyncBadgeText.Foreground = new SolidColorBrush(Color.FromRgb(15, 81, 50));
            SyncBadgeText.Text = "Synced";
            SyncMessageText.Foreground = new SolidColorBrush(Color.FromRgb(15, 81, 50));
        }

        SyncMessageText.Text = snapshot.Message;
        SyncNowButton.IsEnabled = snapshot.IsLinked;
        UnlinkSyncButton.IsEnabled = snapshot.IsLinked;

        if (fillInputs)
        {
            if (!string.IsNullOrWhiteSpace(snapshot.CloudBaseUrl) && string.IsNullOrWhiteSpace(SyncCloudUrlBox.Text))
            {
                SyncCloudUrlBox.Text = snapshot.CloudBaseUrl;
            }
            if (!string.IsNullOrWhiteSpace(snapshot.LoginId) && string.IsNullOrWhiteSpace(SyncLoginIdBox.Text))
            {
                SyncLoginIdBox.Text = snapshot.LoginId;
            }
            if (!string.IsNullOrWhiteSpace(snapshot.MachineName) && string.IsNullOrWhiteSpace(SyncMachineNameBox.Text))
            {
                SyncMachineNameBox.Text = snapshot.MachineName;
            }
        }
    }

    private void ShowSyncError(string message)
    {
        SyncMessageText.Foreground = new SolidColorBrush(Color.FromRgb(180, 35, 24));
        SyncMessageText.Text = message;
    }

    private async void EnableRelayButton_Click(object sender, RoutedEventArgs e)
    {
        string baseUrl = RelayBaseUrlBox.Text.Trim();
        string shopId = RelayShopIdBox.Text.Trim();
        string token = RelayTokenBox.Password.Trim();

        if (string.IsNullOrWhiteSpace(shopId) || string.IsNullOrWhiteSpace(token))
        {
            RelayStatusText.Foreground = new SolidColorBrush(Color.FromRgb(180, 35, 24));
            RelayStatusText.Text = "Enter both the Relay Shop ID and one-time PRLY_ token from your Admin Console.";
            return;
        }

        EnableRelayButton.IsEnabled = false;
        RelayStatusText.Foreground = new SolidColorBrush(Color.FromRgb(73, 80, 87));
        RelayStatusText.Text = "Generating local ECDH P-256 keypair and enabling 4G/5G relay…";
        try
        {
            IpcResponse response = await _ipcClient.EnableRemoteRelayAsync(
                new EnableRemoteRelayRequest(baseUrl, shopId, token));
            if (response.Ok)
            {
                RelayTokenBox.Clear();
                RemoteAccessStatusResponse? status = LocalServiceIpcClient.DeserializePayload<RemoteAccessStatusResponse>(response);
                if (status is not null)
                {
                    RenderRelayStatus(status);
                }
            }
            else
            {
                RelayStatusText.Foreground = new SolidColorBrush(Color.FromRgb(180, 35, 24));
                RelayStatusText.Text = response.Error?.Message ?? "Could not enable 4G/5G relay.";
            }
        }
        catch (Exception ex)
        {
            RelayStatusText.Foreground = new SolidColorBrush(Color.FromRgb(180, 35, 24));
            RelayStatusText.Text = $"Could not enable 4G/5G relay: {ex.Message}";
        }
        finally
        {
            EnableRelayButton.IsEnabled = true;
        }
    }

    private async void DisableRelayButton_Click(object sender, RoutedEventArgs e)
    {
        MessageBoxResult confirm = MessageBox.Show(
            "Disable 4G/5G E2EE remote relay on this PC? Local Wi-Fi QR printing will keep working normally.",
            "PrintSetu Remote Relay",
            MessageBoxButton.YesNo,
            MessageBoxImage.Question);
        if (confirm != MessageBoxResult.Yes)
        {
            return;
        }

        try
        {
            IpcResponse response = await _ipcClient.DisableRemoteRelayAsync();
            RemoteAccessStatusResponse? status = LocalServiceIpcClient.DeserializePayload<RemoteAccessStatusResponse>(response);
            if (status is not null)
            {
                RenderRelayStatus(status);
            }
        }
        catch (Exception ex)
        {
            RelayStatusText.Foreground = new SolidColorBrush(Color.FromRgb(180, 35, 24));
            RelayStatusText.Text = $"Could not disable 4G/5G relay: {ex.Message}";
        }
    }

    private void RenderRelayStatus(RemoteAccessStatusResponse status)
    {
        if (!status.Enabled)
        {
            RelayBadge.Background = new SolidColorBrush(Color.FromRgb(233, 236, 239));
            RelayBadgeText.Foreground = new SolidColorBrush(Color.FromRgb(73, 80, 87));
            RelayBadgeText.Text = "Disabled";
            RelayStatusText.Foreground = new SolidColorBrush(Color.FromRgb(73, 80, 87));
        }
        else if (string.Equals(status.State, "error", StringComparison.OrdinalIgnoreCase))
        {
            RelayBadge.Background = new SolidColorBrush(Color.FromRgb(255, 243, 205));
            RelayBadgeText.Foreground = new SolidColorBrush(Color.FromRgb(146, 64, 14));
            RelayBadgeText.Text = "Relay Warning";
            RelayStatusText.Foreground = new SolidColorBrush(Color.FromRgb(146, 64, 14));
        }
        else
        {
            RelayBadge.Background = new SolidColorBrush(Color.FromRgb(209, 231, 221));
            RelayBadgeText.Foreground = new SolidColorBrush(Color.FromRgb(15, 81, 50));
            RelayBadgeText.Text = "Enabled";
            RelayStatusText.Foreground = new SolidColorBrush(Color.FromRgb(15, 81, 50));
        }

        RelayStatusText.Text = status.Message;
        DisableRelayButton.IsEnabled = status.Enabled;
    }

    private void ShowSettingsError(string message)
    {
        SettingsMessageText.Foreground = new SolidColorBrush(Color.FromRgb(180, 35, 24));
        SettingsMessageText.Text = message;
    }

    private async void CheckUpdatesButton_Click(object sender, RoutedEventArgs e)
    {
        await CheckForUpdatesAsync(silentOnError: false);
    }

    private async Task CheckForUpdatesAsync(bool silentOnError)
    {
        CheckUpdatesButton.IsEnabled = false;
        UpdateStatusText.Foreground = Brushes.DimGray;
        UpdateStatusText.Text = "Checking official PrintSetu releases...";
        UpdateCurrentVersionText.Text = $"v{_currentVersion}";

        try
        {
            AppUpdateInfo info = await _updateService.CheckForUpdateAsync(_currentVersion);
            _latestUpdate = info;

            UpdateLatestVersionText.Text = info.TagName + (info.IsPreRelease ? " (preview)" : string.Empty);
            UpdateAssetSizeText.Text = info.AssetSizeBytes > 0
                ? $"{info.AssetSizeBytes / (1024d * 1024d):F1} MB"
                : "Unknown";
            UpdateSha256Text.Text = string.IsNullOrWhiteSpace(info.ExpectedSha256)
                ? "Unavailable"
                : info.ExpectedSha256;
            UpdateNotesText.Text = string.IsNullOrWhiteSpace(info.ReleaseNotes)
                ? "No release notes provided."
                : info.ReleaseNotes;
            OpenReleasePageButton.IsEnabled = AppUpdateService.ValidateHttpsDownloadUrl(info.ReleasePageUrl);

            if (info.IsUpdateAvailable)
            {
                HeaderUpdateBadge.Visibility = Visibility.Visible;
                HeaderUpdateBadgeText.Text = $"Update {info.TagName}";
                UpdateBadge.Background = new SolidColorBrush(Color.FromRgb(209, 231, 221));
                UpdateBadgeText.Foreground = new SolidColorBrush(Color.FromRgb(15, 81, 50));
                UpdateBadgeText.Text = "Update available";
                UpdateStatusText.Foreground = new SolidColorBrush(Color.FromRgb(15, 81, 50));
                UpdateStatusText.Text = info.StatusMessage;
                InstallUpdateButton.IsEnabled = !string.IsNullOrWhiteSpace(info.DownloadUrl) &&
                    !string.IsNullOrWhiteSpace(info.ExpectedSha256);
            }
            else
            {
                HeaderUpdateBadge.Visibility = Visibility.Collapsed;
                UpdateBadge.Background = new SolidColorBrush(Color.FromRgb(233, 236, 239));
                UpdateBadgeText.Foreground = new SolidColorBrush(Color.FromRgb(73, 80, 87));
                UpdateBadgeText.Text = "Up to date";
                UpdateStatusText.Foreground = new SolidColorBrush(Color.FromRgb(73, 80, 87));
                UpdateStatusText.Text = info.StatusMessage;
                InstallUpdateButton.IsEnabled = false;
            }
        }
        catch (Exception ex)
        {
            if (silentOnError)
            {
                UpdateStatusText.Text = "Offline — click Check for Updates when internet is available.";
            }
            else
            {
                UpdateBadge.Background = new SolidColorBrush(Color.FromRgb(255, 243, 205));
                UpdateBadgeText.Foreground = new SolidColorBrush(Color.FromRgb(146, 64, 14));
                UpdateBadgeText.Text = "Offline";
                UpdateStatusText.Foreground = new SolidColorBrush(Color.FromRgb(146, 64, 14));
                UpdateStatusText.Text = $"Could not check for updates ({ex.Message}).";
            }
        }
        finally
        {
            CheckUpdatesButton.IsEnabled = true;
        }
    }

    private async void InstallUpdateButton_Click(object sender, RoutedEventArgs e)
    {
        if (_latestUpdate is null || !_latestUpdate.IsUpdateAvailable)
        {
            return;
        }

        MessageBoxResult confirm = MessageBox.Show(
            this,
            $"Download and verify PrintSetu {_latestUpdate.TagName}?\n\n" +
            "Your SQLite database, printers, and document vault are preserved automatically during upgrade.",
            "Install PrintSetu Update",
            MessageBoxButton.YesNo,
            MessageBoxImage.Information);
        if (confirm != MessageBoxResult.Yes)
        {
            return;
        }

        CheckUpdatesButton.IsEnabled = false;
        InstallUpdateButton.IsEnabled = false;
        UpdateProgressBar.Value = 0;
        UpdateProgressBar.Visibility = Visibility.Visible;
        UpdateStatusText.Foreground = Brushes.DimGray;
        UpdateStatusText.Text = "Downloading and verifying SHA-256 checksum...";

        try
        {
            Progress<double> progress = new(p => UpdateProgressBar.Value = Math.Round(p * 100));
            string verifiedMsiPath = await _updateService.DownloadAndVerifyAsync(
                _latestUpdate,
                AppUpdateService.GetSafeUpdateDirectory(),
                progress);

            UpdateStatusText.Foreground = new SolidColorBrush(Color.FromRgb(15, 81, 50));
            UpdateStatusText.Text = $"SHA-256 verified! Launching Windows Installer ({Path.GetFileName(verifiedMsiPath)})...";

            Process.Start(new ProcessStartInfo
            {
                FileName = "msiexec.exe",
                Arguments = $"/i \"{verifiedMsiPath}\"",
                UseShellExecute = true,
            });
        }
        catch (Exception ex)
        {
            UpdateStatusText.Foreground = new SolidColorBrush(Color.FromRgb(180, 35, 24));
            UpdateStatusText.Text = $"Update failed: {ex.Message}";
            InstallUpdateButton.IsEnabled = true;
        }
        finally
        {
            CheckUpdatesButton.IsEnabled = true;
        }
    }

    private void OpenReleasePageButton_Click(object sender, RoutedEventArgs e)
    {
        string url = _latestUpdate?.ReleasePageUrl ?? "https://github.com/erskgaur2008-arch/PrintSetu/releases";
        if (!AppUpdateService.ValidateHttpsDownloadUrl(url))
        {
            return;
        }
        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = url,
                UseShellExecute = true,
            });
        }
        catch (Exception ex)
        {
            UpdateStatusText.Foreground = new SolidColorBrush(Color.FromRgb(180, 35, 24));
            UpdateStatusText.Text = $"Could not open browser ({ex.Message}).";
        }
    }

    private static string FormatUptime(long uptimeSeconds)
    {
        TimeSpan span = TimeSpan.FromSeconds(Math.Max(0, uptimeSeconds));
        return $"{(int)span.TotalHours:D2}h {span.Minutes:D2}m {span.Seconds:D2}s";
    }
}
