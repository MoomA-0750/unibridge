using System.Diagnostics;
using System.Drawing.Drawing2D;

namespace Unibridge.Tray;

/// <summary>通知領域のアイコンとメニュー。</summary>
sealed class TrayContext : ApplicationContext
{
    readonly AppConfig cfg;
    readonly Supervisor sup;
    readonly NotifyIcon icon;
    readonly ContextMenuStrip menu = new();
    readonly ToolStripMenuItem[] stateItems;
    readonly ToolStripMenuItem restartItem, exitItem;
    readonly System.Windows.Forms.Timer refresh = new() { Interval = 1000 };
    readonly Dictionary<Color, Icon> icons = new();
    bool busy;

    public TrayContext(AppConfig cfg)
    {
        this.cfg = cfg;
        sup = new Supervisor(cfg);

        var open = new ToolStripMenuItem("ブラウザで開く(&O)", null, (_, _) => OpenBrowser()) { Font = new Font(menu.Font, FontStyle.Bold) };
        var status = new ToolStripMenuItem("状態(&S)");
        stateItems = sup.All.Select(_ => new ToolStripMenuItem { Enabled = false }).ToArray();
        status.DropDownItems.AddRange(stateItems);
        var logs = new ToolStripMenuItem("ログを開く(&L)", null, (_, _) => OpenLogs());
        restartItem = new ToolStripMenuItem("再起動(&R)", null, async (_, _) => await Guarded(restart: true));
        exitItem = new ToolStripMenuItem("終了(&X)", null, async (_, _) => await Guarded(restart: false));
        menu.Items.AddRange(new ToolStripItem[] { open, status, logs, new ToolStripSeparator(), restartItem, exitItem });

        icon = new NotifyIcon { ContextMenuStrip = menu, Visible = true, Icon = IconFor(Color.Gray), Text = "unibridge" };
        icon.DoubleClick += (_, _) => OpenBrowser();
        menu.Opening += (_, _) => UpdateView();
        refresh.Tick += (_, _) => UpdateView();
        refresh.Start();

        sup.StartAll();
        UpdateView();
    }

    // ---- 表示 ----

    static string StateText(Child c) => c.State switch
    {
        ChildState.Running => $"{c.Label}: 動いています（{c.Detail}）",
        ChildState.Starting => $"{c.Label}: {c.Detail}",
        ChildState.Backoff => $"{c.Label}: {c.Detail}",
        ChildState.Failed => $"{c.Label}: 起動できません（{c.Detail}）",
        _ => $"{c.Label}: 止まっています" + (c.Detail != "" ? $"（{c.Detail}）" : ""),
    };

    void UpdateView()
    {
        for (int i = 0; i < stateItems.Length; i++) stateItems[i].Text = StateText(sup.All[i]);
        var all = sup.All;
        Color col =
            all.All(c => c.State == ChildState.Running) ? Color.FromArgb(46, 160, 67) :
            all.Any(c => c.State is ChildState.Backoff or ChildState.Failed) ? Color.FromArgb(218, 54, 51) :
            all.Any(c => c.State == ChildState.Starting) ? Color.FromArgb(210, 153, 34) : Color.Gray;
        icon.Icon = IconFor(col);
        var tip = busy ? "unibridge（止めています）" : col == Color.FromArgb(46, 160, 67) ? "unibridge（動いています）" :
            col == Color.FromArgb(218, 54, 51) ? "unibridge（問題があります）" : "unibridge（起動中・停止中）";
        icon.Text = tip; // 63 字まで
        restartItem.Enabled = exitItem.Enabled = !busy;
    }

    Icon IconFor(Color c)
    {
        if (icons.TryGetValue(c, out var ic)) return ic;
        using var bmp = new Bitmap(32, 32);
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using var back = new SolidBrush(Color.FromArgb(30, 34, 44));
            g.FillEllipse(back, 1, 1, 30, 30);
            // 橋のアーチ
            using var pen = new Pen(Color.White, 3f);
            g.DrawArc(pen, 6, 9, 20, 18, 180, 180);
            using var dot = new SolidBrush(c);
            g.FillEllipse(dot, 19, 1, 12, 12);
        }
        ic = Icon.FromHandle(bmp.GetHicon());
        icons[c] = ic;
        return ic;
    }

    // ---- 操作 ----

    void OpenBrowser() => Launch(cfg.Url);

    void OpenLogs()
    {
        Directory.CreateDirectory(cfg.LogDir);
        Launch(cfg.LogDir);
    }

    static void Launch(string target)
    {
        try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true }); } catch { }
    }

    /// <summary>止める前に「今止めてよいか」を聞く。仕事中なら本人に確かめる。</summary>
    async Task Guarded(bool restart)
    {
        if (busy) return;
        busy = true; UpdateView();
        try
        {
            var chk = await sup.CanStop();
            bool force = false;
            if (!chk.CanStop)
            {
                var list = string.Join("\n", chk.Blockers.Select(b => "・" + b));
                var r = MessageBox.Show(
                    $"いま仕事の途中です。{(restart ? "再起動" : "終了")}すると中断されます。\n\n{list}\n\nそれでも{(restart ? "再起動" : "終了")}しますか？",
                    "unibridge", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
                if (r != DialogResult.Yes) return;
                force = true;
            }
            if (restart) await sup.Restart(force);
            else
            {
                await sup.StopAll(force);
                Shutdown();
            }
        }
        finally { busy = false; UpdateView(); }
    }

    /// <summary>
    /// 外からの頼み（インストーラー・--quit/--restart）。ダイアログは出さない。
    /// 仕事中で force でなければ止めずに「blocked: …」を返す（呼んだ側が待つか force を付けるか決める）。
    /// </summary>
    public async Task<string> Remote(string cmd)
    {
        var tcs = new TaskCompletionSource<string>();
        // UI スレッドで動かす
        menu.BeginInvoke(async () =>
        {
            try
            {
                if (busy) { tcs.SetResult("busy"); return; }
                bool force = cmd.EndsWith("-force");
                bool restart = cmd.StartsWith("restart");
                busy = true; UpdateView();
                try
                {
                    var chk = await sup.CanStop();
                    if (!chk.CanStop && !force) { tcs.SetResult("blocked: " + string.Join(" / ", chk.Blockers)); return; }
                    if (restart) await sup.Restart(force);
                    else { await sup.StopAll(force); tcs.SetResult("ok"); Shutdown(); return; }
                    tcs.SetResult("ok");
                }
                finally { busy = false; if (!menu.IsDisposed) UpdateView(); }
            }
            catch (Exception e) { tcs.TrySetResult("error: " + e.Message); }
        });
        return await tcs.Task;
    }

    void Shutdown()
    {
        refresh.Stop();
        icon.Visible = false;
        icon.Dispose();
        sup.Dispose();
        ExitThread();
    }
}
