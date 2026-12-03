using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using WinRT;

namespace Unibridge.App;

static class Program
{
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);

    [STAThread]
    static int Main(string[] args)
    {
        var cfg = AppConfig.FromArgs(args);
        // 動いている常駐アプリへの頼み（コンソールが無い WinExe なので、結果は終了コードで返す）
        bool force = args.Contains("--force");
        bool onlyRoot = args.Contains("--only-this-root");
        if (args.Contains("--quit")) return TrayControl.Send(cfg, force ? "quit-force" : "quit", onlyRoot);
        if (args.Contains("--restart")) return TrayControl.Send(cfg, force ? "restart-force" : "restart");

        // --settings [page]: 動いているアプリの設定の窓を開く（なければ下で起こして開く）
        int si = Array.IndexOf(args, "--settings");
        string? openPage = null;
        if (si >= 0)
        {
            openPage = si + 1 < args.Length && !args[si + 1].StartsWith("--") ? args[si + 1] : "status";
            AllowSetForegroundWindow(-1); // 動いているほうが窓を前に出せるようにする
            if (TrayControl.Send(cfg, "settings:" + openPage) == 0) return 0;
        }

        // 同じ口のアプリは1つだけ（試験用の別の口とは並べられる）。Global は別セッション（ssh・インストーラー）からも同じ物が見える
        using var mutex = new Mutex(true, $"Global\\unibridge-tray-{cfg.BackendPort}", out var first);
        if (!first)
        {
            // すでに動いている。もう一度起こしたときは画面を開くだけ
            try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(cfg.Url) { UseShellExecute = true }); } catch { }
            return 0;
        }

        ComWrappersSupport.InitializeComWrappers();
        Application.Start(p =>
        {
            var ctx = new DispatcherQueueSynchronizationContext(DispatcherQueue.GetForCurrentThread());
            SynchronizationContext.SetSynchronizationContext(ctx);
            var app = new App(cfg, openPage); GC.KeepAlive(app);
        });
        return 0;
    }
}
