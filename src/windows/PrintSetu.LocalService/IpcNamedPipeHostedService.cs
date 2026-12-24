using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;

namespace PrintSetu.LocalService;

/// <summary>
/// Hosts the local Named Pipe IPC listener used by PrintSetu.Desktop.
/// On Windows, applies explicit ACLs restricting access to the current user and local Administrators.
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

        while (!stoppingToken.IsCancellationRequested)
        {
            NamedPipeServerStream? server = null;
            try
            {
                server = CreateServerStream(pipeName);
                await server.WaitForConnectionAsync(stoppingToken).ConfigureAwait(false);

                // Handle one request/response connection cleanly without stalling shutdown.
                await HandleClientAsync(server, stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (IOException ex)
            {
                LogClientDisconnected(_logger, ex);
            }
            catch (Exception ex)
            {
                LogUnexpectedLoopError(_logger, ex);
                await Task.Delay(TimeSpan.FromMilliseconds(250), stoppingToken).ConfigureAwait(false);
            }
            finally
            {
                if (server is not null)
                {
                    await server.DisposeAsync().ConfigureAwait(false);
                }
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
                    PipeAccessRights.ReadWrite,
                    AccessControlType.Allow));
            }

            SecurityIdentifier admins = new(WellKnownSidType.BuiltinAdministratorsSid, null);
            security.AddAccessRule(new PipeAccessRule(
                admins,
                PipeAccessRights.FullControl,
                AccessControlType.Allow));

            return NamedPipeServerStreamAcl.Create(
                pipeName,
                PipeDirection.InOut,
                NamedPipeServerStream.MaxAllowedServerInstances,
                PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly,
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
