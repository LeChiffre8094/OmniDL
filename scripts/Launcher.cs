using System;
using System.Diagnostics;
using System.IO;

class OmniDLLauncher
{
    [STAThread]
    static void Main(string[] args)
    {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        string targetExe = Path.Combine(baseDir, "app", "OmniDL.exe");
        if (!File.Exists(targetExe))
        {
            return;
        }
        var psi = new ProcessStartInfo
        {
            FileName = targetExe,
            WorkingDirectory = baseDir,
            UseShellExecute = false
        };
        if (args != null && args.Length > 0)
        {
            psi.Arguments = string.Join(" ", args);
        }
        Process.Start(psi);
    }
}
