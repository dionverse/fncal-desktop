using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

// Tiny GUI launcher for the Electron runtime. Newer Electron sandbox startup can fail on
// some Windows configurations; passing --no-sandbox before Chromium initializes avoids
// that crash. The launcher keeps the user-facing FnCal Desktop.exe entry point simple.
internal static class Program
{
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr buffer, int length, out int returnLength);

    [DllImport("advapi32.dll")]
    private static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);

    [DllImport("advapi32.dll")]
    private static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    private const int TokenIntegrityLevel = 25;
    private const int SecurityMandatoryMediumRid = 0x2000;

    // Executables copied into a Low-integrity folder inherit that label, and Windows
    // starts them at Low integrity. Such a process cannot register a tray icon or
    // write to %APPDATA%. When that happens, hand off to the normal-integrity copy
    // installed under %LOCALAPPDATA%\Programs\FnCal Desktop.
    private static bool IsLowIntegrity()
    {
        IntPtr token = IntPtr.Zero;
        IntPtr buffer = IntPtr.Zero;
        try
        {
            if (!OpenProcessToken(Process.GetCurrentProcess().Handle, 0x0008, out token)) return false;
            int size = 0;
            GetTokenInformation(token, TokenIntegrityLevel, IntPtr.Zero, 0, out size);
            if (size <= 0) return false;
            buffer = Marshal.AllocHGlobal(size);
            int written;
            if (!GetTokenInformation(token, TokenIntegrityLevel, buffer, size, out written)) return false;
            IntPtr sid = Marshal.ReadIntPtr(buffer);
            byte count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
            if (count == 0) return false;
            int rid = Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)));
            return rid < SecurityMandatoryMediumRid;
        }
        catch
        {
            return false;
        }
        finally
        {
            if (token != IntPtr.Zero) CloseHandle(token);
            if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
        }
    }

    private static string InstalledLauncherPath()
    {
        string overrideDir = Environment.GetEnvironmentVariable("FNCAL_INSTALL_DIR");
        string installDir = !string.IsNullOrEmpty(overrideDir)
            ? overrideDir
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "FnCal Desktop");
        return Path.Combine(installDir, "FnCal Desktop.exe");
    }

    private static bool TryHandOffToInstalledCopy(string baseDir)
    {
        try
        {
            string installed = InstallLauncherPathNormalized();
            if (string.IsNullOrEmpty(installed) || !File.Exists(installed)) return false;
            string local = InstallLauncherPathNormalizedLocal(baseDir);
            if (string.Equals(installed, local, StringComparison.OrdinalIgnoreCase)) return false;
            // Explorer runs at Medium integrity; asking it to open the installed
            // launcher produces a normal-integrity process with a working tray.
            string explorer = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe");
            ProcessStartInfo startInfo = new ProcessStartInfo();
            startInfo.FileName = explorer;
            startInfo.Arguments = "\"" + installed + "\"";
            startInfo.UseShellExecute = false;
            startInfo.CreateNoWindow = true;
            Process.Start(startInfo);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static string InstallLauncherPathNormalized()
    {
        try { return Path.GetFullPath(InstalledLauncherPath()); } catch { return null; }
    }

    private static string InstallLauncherPathNormalizedLocal(string baseDir)
    {
        try { return Path.GetFullPath(Path.Combine(baseDir, "FnCal Desktop.exe")); } catch { return null; }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        if (args.Length == 0 && IsLowIntegrity() && TryHandOffToInstalledCopy(baseDir))
        {
            return 0;
        }

        string runtimeExe = Path.Combine(baseDir, "FnCal Desktop-bin.exe");
        if (!File.Exists(runtimeExe))
        {
            MessageBox.Show(
                "FnCal Desktop runtime is missing. Please extract the complete archive into a new folder before starting it.",
                "FnCal Desktop",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return 1;
        }

        ProcessStartInfo startInfo = new ProcessStartInfo();
        startInfo.FileName = runtimeExe;
        startInfo.Arguments = BuildArguments(args);
        startInfo.WorkingDirectory = baseDir;
        startInfo.UseShellExecute = false;
        startInfo.CreateNoWindow = true;

        try
        {
            Process.Start(startInfo);
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show(
                "FnCal Desktop could not start.\r\n\r\n" + error.Message,
                "FnCal Desktop",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return 1;
        }
    }

    private static string BuildArguments(string[] args)
    {
        StringBuilder result = new StringBuilder("--no-sandbox");
        foreach (string arg in args)
        {
            result.Append(' ');
            result.Append(QuoteArgument(arg));
        }
        return result.ToString();
    }

    private static string QuoteArgument(string arg)
    {
        if (arg.Length > 0 && arg.IndexOfAny(new char[] { ' ', '\t', '"' }) < 0)
        {
            return arg;
        }

        StringBuilder result = new StringBuilder("\"");
        int backslashes = 0;
        foreach (char character in arg)
        {
            if (character == '\\')
            {
                backslashes++;
                continue;
            }
            if (character == '"')
            {
                result.Append('\\', backslashes * 2 + 1);
                result.Append('"');
                backslashes = 0;
                continue;
            }
            if (backslashes > 0)
            {
                result.Append('\\', backslashes);
                backslashes = 0;
            }
            result.Append(character);
        }
        if (backslashes > 0)
        {
            result.Append('\\', backslashes * 2);
        }
        result.Append('"');
        return result.ToString();
    }
}
