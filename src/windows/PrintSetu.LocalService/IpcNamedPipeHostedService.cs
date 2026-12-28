using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;

namespace PrintSetu.LocalService;

/// <summary>
/// Hosts the local Named Pipe IPC listener used by PrintSetu.Desktop.
/// On Windows, applies explicit ACLs restricting access to the service account and local Administrators (full control),
/// plus interactively signed-in users (read/write only) so the unelevated desktop app can connect.
/// </summary>
public sealed partial class IpcNamedPipeHostedService : BackgroundService
{
    private readonly LocalServiceState _state;
    private readonly IpcCommandDispatcher _dispatcher;
    private readonly ILogger<IpcNamedPipeHostedService> _logger;

    public IpcNamedPipeHostedService(
        LocalServiceState state,
        IpcCommandDispatcher dispatcher,
        ILogger<IpcNamedPipeHostedService> logger)
    {
        _state = state;
        _dispatcher = dispatcher;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        string pipeName = _state.CurrentSettings.PipeName;
        LogListenerStarting(_logger, pipeName);

        NamedPipeServerStream? listener = CreateServerStream(pipeName);
        try
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                NamedPipeServerStream accepted = listener!;
                listener = null;

                try
                {
                    await accepted.WaitForConnectionAsync(stoppingToken).ConfigureAwait(false);

                    // Pre-create the next listener BEFORE handling/disposing the accepted stream so the
                    // underlying OS pipe/socket listener refcount never drops to 0 between requests.
                    listener = CreateServerStream(pipeName);

                    await HandleClientAsync(accepted, stoppingToken).ConfigureAwait(false);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    await accepted.DisposeAsync().ConfigureAwait(false);
                    break;
                }
                catch (IOException ex)
                {
                    LogClientDisconnected(_logger, ex);
                }
                catch (Exception ex)
                {
                    LogUnexpectedLoopError(_logger, ex);
                    await Task.Delay(TimeSpan.FromMilliseconds(100), stoppingToken).ConfigureAwait(false);
                }
                finally
                {
                    await accepted.DisposeAsync().ConfigureAwait(false);
                    listener ??= CreateServerStream(pipeName);
                }
            }
        }
        finally
        {
            if (listener is not null)
            {
                await listener.DisposeAsync().ConfigureAwait(false);
            }
        }

        LogListenerStopped(_logger);
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "Starting Named Pipe IPC listener on '{PipeName}'.")]
    private static partial void LogListenerStarting(ILogger logger, string pipeName);

    [LoggerMessage(Level = LogLevel.Debug, Message = "IPC client disconnected or pipe I/O error occurred.")]
    private static partial void LogClientDisconnected(ILogger logger, Exception ex);

    [LoggerMessage(Level = LogLevel.Error, Message = "Unexpected error in IPC listener loop.")]
    private static partial void LogUnexpectedLoopError(ILogger logger, Exception ex);

    [LoggerMessage(Level = LogLevel.Information, Message = "Named Pipe IPC listener stopped.")]
    private static partial void LogListenerStopped(ILogger logger);

    private async Task HandleClientAsync(NamedPipeServerStream server, CancellationToken stoppingToken)
    {
        using CancellationTokenSource timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
        timeoutCts.CancelAfter(TimeSpan.FromSeconds(10));

        using StreamReader reader = new(server, Encoding.UTF8, detectEncodingFromByteOrderMarks: false, leaveOpen: true);
        string? line = await reader.ReadLineAsync(timeoutCts.Token).ConfigureAwait(false);
        if (line is null)
        {
            return;
        }

        var response = await _dispatcher.HandleRawLineAsync(line, timeoutCts.Token).ConfigureAwait(false);
        byte[] responseBytes = Encoding.UTF8.GetBytes(IpcCommandDispatcher.SerializeResponse(response) + "\n");
        await server.WriteAsync(responseBytes, timeoutCts.Token).ConfigureAwait(false);
        await server.FlushAsync(timeoutCts.Token).ConfigureAwait(false);
        await WaitForClientDrainAsync(server, timeoutCts.Token).ConfigureAwait(false);
    }

    private static async Task WaitForClientDrainAsync(NamedPipeServerStream server, CancellationToken cancellationToken)
    {
        if (OperatingSystem.IsWindows())
        {
            server.WaitForPipeDrain();
            return;
        }

        // On Linux (Unix Domain Sockets), closing immediately after WriteAsync can trigger ECONNRESET
        // before the client reads the response. Wait briefly for client EOF after reading the reply.
        using CancellationTokenSource drainCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        drainCts.CancelAfter(TimeSpan.FromMilliseconds(500));
        byte[] dummy = new byte[1];
        try
        {
            _ = await server.ReadAsync(dummy, drainCts.Token).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is OperationCanceledException or IOException)
        {
            // Client finished or timed out; safe to close server side.
        }
    }

    private static NamedPipeServerStream CreateServerStream(string pipeName)
    {
        if (OperatingSystem.IsWindows())
        {
            PipeSecurity security = new();
            SecurityIdentifier? currentUser = WindowsIdentity.GetCurrent().User;
            if (currentUser is not null)
            {
                security.AddAccessRule(new PipeAccessRule(
                    currentUser,
                    PipeAccessRights.FullControl,
                    AccessControlType.Allow));
            }

            SecurityIdentifier admins = new(WellKnownSidType.BuiltinAdministratorsSid, null);
            security.AddAccessRule(new PipeAccessRule(
                admins,
                PipeAccessRights.FullControl,
                AccessControlType.Allow));

            // The service runs under its own virtual account, and UAC strips the Administrators
            // group from unelevated processes, so the desktop app needs its own rule.
            // CreateNewInstance is deliberately withheld: it would let a user process serve this pipe.
            SecurityIdentifier interactive = new(WellKnownSidType.InteractiveSid, null);
            security.AddAccessRule(new PipeAccessRule(
                interactive,
                PipeAccessRights.ReadWrite | PipeAccessRights.Synchronize,
                AccessControlType.Allow));

            return NamedPipeServerStreamAcl.Create(
                pipeName,
                PipeDirection.InOut,
                NamedPipeServerStream.MaxAllowedServerInstances,
                PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous,
                inBufferSize: 0,
                outBufferSize: 0,
                security);
        }

        return new NamedPipeServerStream(
            pipeName,
            PipeDirection.InOut,
            NamedPipeServerStream.MaxAllowedServerInstances,
            PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
    }
}
