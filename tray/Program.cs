using Unibridge.Tray;

static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        var cfg = AppConfig.FromArgs(args);
        // 動いているトレイへの頼み（コンソールが無い WinExe なので、結果は終了コードで返す）
        bool force = args.Contains("--force");
        if (args.Contains("--quit")) { Environment.Exit(TrayControl.Send(cfg, force ? "quit-force" : "quit")); }
        if (args.Contains("--restart")) { Environment.Exit(TrayControl.Send(cfg, force ? "restart-force" : "restart")); }
        // 同じ口のアプリは1つだけ（試験用の別の口とは並べられる）
        using var mutex = new Mutex(true, $"Global\\unibridge-tray-{cfg.BackendPort}", out var first);
        if (!first)
        {
            // すでに動いている。もう一度起こしたときは画面を開くだけ（ダイアログは出さない）
            try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(cfg.Url) { UseShellExecute = true }); } catch { }
            return;
        }
        ApplicationConfiguration.Initialize();
        var ctx = new TrayContext(cfg);
        TrayControl.Serve(cfg, ctx);
        Application.Run(ctx);
    }
}
