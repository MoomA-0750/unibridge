using System.Diagnostics;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Windows.UI;

namespace Unibridge.App;

public partial class App : Application
{
    internal AppConfig Cfg { get; }
    internal Supervisor Sup { get; }
    readonly DispatcherQueue dq = DispatcherQueue.GetForCurrentThread();
    readonly TrayIcon tray;
    readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromSeconds(1) };
    readonly Window anchor; // 見せない窓。窓が1つも無い間もアプリを生かしておく
    MenuWindow? menu;
    SettingsWindow? settings;
    bool busy;

    internal static readonly Color Green = Color.FromArgb(255, 46, 160, 67), Red = Color.FromArgb(255, 218, 54, 51),
        Yellow = Color.FromArgb(255, 210, 153, 34), Gray = Color.FromArgb(255, 128, 128, 128);

    internal App(AppConfig cfg, string? openPage = null)
    {
        Cfg = cfg;
        InitializeComponent();
        Sup = new Supervisor(cfg);
        anchor = new Window();
        tray = new TrayIcon();
        tray.Menu += (x, y) => { menu ??= new MenuWindow(this); menu.ShowAt(x, y); };
        tray.Open += OpenBrowser;
        timer.Tick += (_, _) => Refresh();
        timer.Start();
        TrayControl.Serve(cfg, Remote);
        Sup.StartAll();
        Refresh();
        // 初めて起こしたときは設定の窓を開く（置き場・足りない道具を埋める）
        if (openPage != null) OpenSettings(openPage);
        else if (!cfg.Settings.SetupShown && !cfg.IsolatedConfig) { cfg.Settings.SetupShown = true; cfg.Settings.Save(cfg.SettingsPath); OpenSettings("setup"); }
    }

    // ---- 表示 ----

    internal (Color color, string tip) Overall()
    {
        var all = Sup.All;
        var col =
            busy ? Yellow :
            all.All(c => c.State == ChildState.Running) ? Green :
            all.Any(c => c.State is ChildState.Backoff or ChildState.Failed) ? Red :
            all.Any(c => c.State == ChildState.Starting) ? Yellow : Gray;
        var tip = busy ? L.T("unibridge（止めています）", "unibridge (stopping)")
            : col == Green ? L.T("unibridge（動いています）", "unibridge (running)")
            : col == Red ? L.T("unibridge（問題があります）", "unibridge (problem)")
            : L.T("unibridge（起動中・停止中）", "unibridge (starting / stopped)");
        return (col, tip);
    }

    void Refresh()
    {
        var (col, tip) = Overall();
        tray.Set(System.Drawing.Color.FromArgb(col.R, col.G, col.B), tip);
        tray.Ensure();
    }

    internal static string StateText(Child c) => c.State switch
    {
        ChildState.Running => L.T($"動いています（{c.Detail}）", $"running ({c.Detail})"),
        ChildState.Starting or ChildState.Backoff => c.Detail,
        ChildState.Failed => L.T($"起動できません（{c.Detail}）", $"cannot start ({c.Detail})"),
        _ => L.T("止まっています", "stopped") + (c.Detail != "" ? $" ({c.Detail})" : ""),
    };

    internal static Color StateColor(Child c) => c.State switch
    {
        ChildState.Running => Green,
        ChildState.Starting => Yellow,
        ChildState.Backoff or ChildState.Failed => Red,
        _ => Gray,
    };

    // ---- 操作 ----

    internal void OpenBrowser() => Launch(Cfg.Url);

    internal void OpenLogs()
    {
        Directory.CreateDirectory(Cfg.LogDir);
        Launch(Cfg.LogDir);
    }

    internal static void Launch(string target)
    {
        try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true }); } catch { }
    }

    internal void OpenSettings(string? page = null)
    {
        if (settings == null)
        {
            settings = new SettingsWindow(this);
            settings.Closed += (_, _) => settings = null;
        }
        settings.Show(page);
    }

    /// <summary>止める・再起動する。interactive のときは、仕事中なら本人に確かめる（はい＝force）</summary>
    internal async Task<string> StopOrRestart(bool restart, bool interactive, bool force)
    {
        if (busy) return "busy";
        busy = true; Refresh();
        try
        {
            var chk = await Sup.CanStop();
            if (!chk.CanStop && !force)
            {
                if (!interactive) return "blocked: " + string.Join(" / ", chk.Blockers);
                var verb = restart ? L.T("再起動", "restart") : L.T("終了", "quit");
                var list = string.Join("\n", chk.Blockers.Select(b => "・" + b));
                var ok = await ConfirmWindow.Ask(
                    L.T($"{verb}しますか？", $"Really {verb}?"),
                    L.T($"処理中の作業があります。{verb}すると中断されます。", $"Work is in progress. It will be interrupted if you {verb}.") + "\n\n" + list,
                    L.T($"{verb}する", verb[..1].ToUpper() + verb[1..]), L.T("キャンセル", "Cancel"));
                if (!ok) return "cancelled";
                force = true;
            }
            if (restart) { await Sup.Restart(force); return "ok"; }
            await Sup.StopAll(force);
            Quit();
            return "ok";
        }
        finally { busy = false; Refresh(); }
    }

    /// <summary>外からの頼み（インストーラー・--quit/--restart）。ダイアログは出さず、仕事中なら止めずに blocked を返す。</summary>
    Task<string> Remote(string cmd)
    {
        var tcs = new TaskCompletionSource<string>();
        dq.TryEnqueue(async () =>
        {
            try
            {
                if (cmd.StartsWith("settings")) { OpenSettings(cmd.Length > 9 ? cmd[9..] : null); tcs.TrySetResult("ok"); return; } tcs.TrySetResult(await StopOrRestart(cmd.StartsWith("restart"), false, cmd.EndsWith("-force"))); }
            catch (Exception e) { tcs.TrySetResult("error: " + e.Message); }
        });
        return tcs.Task;
    }

    void Quit()
    {
        timer.Stop();
        tray.Dispose();
        Sup.Dispose();
        // 頼んだ側（--quit のパイプ）へ返事が届いてから終わる
        _ = Task.Run(async () => { await Task.Delay(500); Environment.Exit(0); });
    }
}
