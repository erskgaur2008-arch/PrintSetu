using System.ComponentModel;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace PrintSetu.Desktop;

/// <summary>
/// Opens the local service pipe asking only for the rights the service grants to desktop users.
/// <see cref="NamedPipeClientStream"/> requests GENERIC_WRITE, which includes the right to create
/// new pipe instances; the service withholds that right, so the stock connect is denied.
/// </summary>
internal static class LocalPipeConnector
{
    private const uint FileReadData = 0x0001;
    private const uint FileWriteData = 0x0002;
    private const uint FileReadAttributes = 0x0080;
    private const uint FileWriteAttributes = 0x0100;
    private const uint ReadControl = 0x00020000;
    private const uint Synchronize = 0x00100000;

    private const uint OpenExisting = 3;
    private const uint FileFlagOverlapped = 0x40000000;
    private const uint SecuritySqosPresent = 0x00100000;
    private const uint SecurityIdentification = 0x00010000;

    private const int ErrorFileNotFound = 2;
    private const int ErrorAccessDenied = 5;
    private const int ErrorPipeBusy = 231;

    public static async Task<NamedPipeClientStream> ConnectAsync(string pipeName, CancellationToken cancellationToken)
    {
        while (true)
        {
            cancellationToken.ThrowIfCancellationRequested();

            SafePipeHandle handle = CreateFile(
                $@"\\.\pipe\{pipeName}",
                FileReadData | FileWriteData | FileReadAttributes | FileWriteAttributes | ReadControl | Synchronize,
                shareMode: 0,
                securityAttributes: IntPtr.Zero,
                OpenExisting,
                FileFlagOverlapped | SecuritySqosPresent | SecurityIdentification,
                templateFile: IntPtr.Zero);
            int error = Marshal.GetLastPInvokeError();

            if (!handle.IsInvalid)
            {
                return new NamedPipeClientStream(PipeDirection.InOut, isAsync: true, isConnected: true, handle);
            }

            handle.Dispose();

            if (error == ErrorAccessDenied)
            {
                throw new UnauthorizedAccessException("Access to the local service pipe is denied.");
            }

            if (error is not (ErrorFileNotFound or ErrorPipeBusy))
            {
                throw new IOException(new Win32Exception(error).Message);
            }

            // Service not listening yet, or every instance is in use: retry until the caller's timeout.
            await Task.Delay(TimeSpan.FromMilliseconds(50), cancellationToken).ConfigureAwait(false);
        }
    }

    [DllImport("kernel32.dll", EntryPoint = "CreateFileW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafePipeHandle CreateFile(
        string fileName,
        uint desiredAccess,
        uint shareMode,
        IntPtr securityAttributes,
        uint creationDisposition,
        uint flagsAndAttributes,
        IntPtr templateFile);
}
