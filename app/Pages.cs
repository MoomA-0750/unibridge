using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Ellipse = Microsoft.UI.Xaml.Shapes.Ellipse;

namespace Unibridge.App;

/// <summary>設定の各ページの土台（縦に並べて、はみ出したらスクロール）</summary>
abstract class PageBase : UserControl
{
    protected readonly StackPanel Body = new() { Spacing = 14, Padding = new Thickness(32, 20, 32, 28), HorizontalAlignment = HorizontalAlignment.Center };
    protected PageBase(string title)
    {
        Body.Children.Add(Ui.Text(title, 28, bold: true));
        var sv = new ScrollViewer { Content = Body, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, HorizontalScrollMode = ScrollMode.Disabled };
        Content = sv;
        // 幅は自分で決めて中央に置く（Stretch＋MaxWidth のままだと、窓の幅より外へずれて右にはみ出した）
        sv.SizeChanged += (_, e) => Body.Width = Math.Max(0, Math.Min(900, e.NewSize.Width));
    }

    protected static Border Card(UIElement inner) => new()
    {
        Child = inner, Padding = new Thickness(16, 12, 16, 12), CornerRadius = new CornerRadius(6), BorderThickness = new Thickness(1),
        Background = (Microsoft.UI.Xaml.Media.Brush)Application.Current.Resources["CardBackgroundFillColorDefaultBrush"],
        BorderBrush = (Microsoft.UI.Xaml.Media.Brush)Application.Current.Resources["CardStrokeColorDefaultBrush"],
    };

    protected static TextBox LogBox() => new()
    {
        IsReadOnly = true, AcceptsReturn = true, TextWrapping = TextWrapping.NoWrap, Height = 140, Visibility = Visibility.Collapsed,
        FontFamily = new Microsoft.UI.Xaml.Media.FontFamily("Cascadia Mono, Consolas"), FontSize = 12,
    };

    protected static void Append(TextBox box, string line)
    {
        box.Visibility = Visibility.Visible;
        box.Text += line + "\n";
        box.SelectionStart = box.Text.Length;
    }

    protected static Button Btn(string text, Action click, bool accent = false)
    {
        var b = new Button { Content = text };
        if (accent) b.Style = (Style)Application.Current.Resources["AccentButtonStyle"];
        b.Click += (_, _) => click();
        return b;
    }

    /// <summary>設定を変えたあと「反映するには再起動」と出す帯</summary>
    protected InfoBar RestartBar(App app) => new()
    {
        Severity = InfoBarSeverity.Informational, IsOpen = false, IsClosable = true,
        Title = L.T("サーバーを再起動すると反映されます", "Restart the server to apply"),
        ActionButton = Btn(L.T("今すぐ再起動", "Restart now"), () => _ = app.StopOrRestart(true, true, false)),
    };
}

/// <summary>動いているサーバー（backend）に実際に聞いた中身。アプリ自身の設定（config.json）ではなく、サーバーが今使っている値</summary>
sealed record ServerInfo(string ProjectsRoot, string RootOrigin, bool RootExists, string UnityEditor, string[] Projects);

static class ServerProbe
{
    static readonly System.Net.Http.HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(4) };

    public static async Task<ServerInfo?> Fetch(AppConfig cfg)
    {
        try
        {
            var b = $"http://127.0.0.1:{cfg.BackendPort}";
            using var st = System.Text.Json.JsonDocument.Parse(await Http.GetStringAsync(b + "/api/settings"));
            using var pr = System.Text.Json.JsonDocument.Parse(await Http.GetStringAsync(b + "/api/projects"));
            string root = "", origin = "", unity = ""; bool exists = false;
            foreach (var it in st.RootElement.GetProperty("projects").EnumerateArray())
            {
                var key = it.GetProperty("key").GetString();
                if (key == "projectsRoot") { root = it.GetProperty("value").GetString() ?? ""; origin = it.GetProperty("origin").GetString() ?? ""; exists = it.GetProperty("exists").GetBoolean(); }
                else if (key == "unityEditorPath") unity = it.GetProperty("value").GetString() ?? "";
            }
            var names = pr.RootElement.GetProperty("projects").EnumerateArray().Select(p => p.GetProperty("name").GetString() ?? "").ToArray();
            return new ServerInfo(root, origin, exists, unity, names);
        }
        catch { return null; }
    }

    public static string OriginText(string origin) => origin switch
    {
        "env" => L.T("環境変数・.env で指定", "set by environment / .env"),
        "default" => L.T("既定値", "default"),
        _ => origin,
    };

    public static bool SamePath(string a, string b) =>
        string.Equals(a.TrimEnd('\\', '/'), b.TrimEnd('\\', '/'), StringComparison.OrdinalIgnoreCase);
}

// ===== 状態 =====
sealed class StatusPage : PageBase
{
    readonly App app;
    readonly StackPanel rows = new() { Spacing = 8 };
    readonly StackPanel actual = new() { Spacing = 6 };
    int probing;
    DateTime lastProbe = DateTime.MinValue;
    readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromSeconds(1) };

    public StatusPage(App app) : base(L.T("状態", "Status"))
    {
        this.app = app;
        Body.Children.Add(Card(rows));
        Body.Children.Add(Ui.Text(L.T("サーバーが実際に読み込んでいるもの", "What the running server actually uses"), 18, bold: true));
        Body.Children.Add(Card(actual));
        Body.Children.Add(new StackPanel
        {
            Orientation = Orientation.Horizontal, Spacing = 8,
            Children =
            {
                Btn(L.T("ブラウザで開く", "Open in browser"), app.OpenBrowser, true),
                Btn(L.T("ログを開く", "Open logs"), app.OpenLogs),
                Btn(L.T("再起動", "Restart"), () => _ = app.StopOrRestart(true, true, false)),
            },
        });
        Body.Children.Add(Ui.Text(L.T($"画面: {app.Cfg.Url}　サーバー: 127.0.0.1:{app.Cfg.BackendPort}　Redis: {app.Sup.RedisHost}:{app.Sup.Redis.Port}", $"Web UI: {app.Cfg.Url}  Server: 127.0.0.1:{app.Cfg.BackendPort}  Redis: {app.Sup.RedisHost}:{app.Sup.Redis.Port}"), 12, dim: true));
        Loaded += (_, _) => { Refresh(); timer.Start(); };
        Unloaded += (_, _) => timer.Stop();
        timer.Tick += (_, _) => Refresh();
    }

    async Task Probe()
    {
        if (Interlocked.Exchange(ref probing, 1) == 1) return;
        try
        {
            var info = await ServerProbe.Fetch(app.Cfg);
            actual.Children.Clear();
            if (info == null)
            {
                actual.Children.Add(Ui.Text(L.T($"サーバー（127.0.0.1:{app.Cfg.BackendPort}）に接続できません。", $"Cannot reach the server (127.0.0.1:{app.Cfg.BackendPort})."), 13, dim: true));
                return;
            }
            actual.Children.Add(Ui.Text(L.T("プロジェクトの保存先", "Projects folder"), 13, bold: true));
            actual.Children.Add(Ui.Text($"{info.ProjectsRoot}　({ServerProbe.OriginText(info.RootOrigin)}{(info.RootExists ? "" : L.T("・フォルダがありません", ", folder missing"))})", 13));
            var mine = app.Cfg.ProjectsRoot;
            if (!ServerProbe.SamePath(mine, info.ProjectsRoot))
                actual.Children.Add(new InfoBar
                {
                    Severity = InfoBarSeverity.Warning, IsOpen = true, IsClosable = false,
                    Title = L.T("このアプリの設定と違います", "Differs from this app's setting"),
                    Message = L.T($"アプリの設定（プロジェクト）は {mine} です。", $"The app setting (Projects) is {mine}.") + " "
                        + (app.Sup.Backend.Adopted ? L.T("使用中のサーバーはこのアプリが起動したものではないため、アプリの設定は反映されません。そのサーバーの .env で変更してください。", "The server in use was already running (not started by this app), so the app setting has no effect (change that server's .env).")
                                                   : L.T("サーバーを再起動すると反映されます。", "Restart the server to apply.")),
                });
            actual.Children.Add(Ui.Text(L.T($"読み込んでいるプロジェクト（{info.Projects.Length}）", $"Loaded projects ({info.Projects.Length})"), 13, bold: true));
            actual.Children.Add(Ui.Text(info.Projects.Length == 0 ? L.T("なし", "none") : string.Join(L.T("、", ", "), info.Projects), 13));
        }
        finally { Interlocked.Exchange(ref probing, 0); lastProbe = DateTime.Now; }
    }

    void Refresh()
    {
        if ((DateTime.Now - lastProbe).TotalSeconds >= 5) _ = Probe();
        rows.Children.Clear();
        foreach (var c in app.Sup.All)
        {
            var row = new Grid { ColumnSpacing = 12 };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(120) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            var dot = new Ellipse { Width = 10, Height = 10, Fill = Ui.Brush(App.StateColor(c)), VerticalAlignment = VerticalAlignment.Center };
            var name = Ui.Text(c.Label, 14, bold: true); Grid.SetColumn(name, 1);
            var st = Ui.Text(App.StateText(c)); Grid.SetColumn(st, 2);
            if (c.Foreign) st.Foreground = Ui.Brush(App.Red);
            row.Children.Add(dot); row.Children.Add(name); row.Children.Add(st);
            rows.Children.Add(row);
        }
    }
}

// ===== セットアップ（足りない道具） =====
sealed class SetupPage : PageBase
{
    readonly App app;
    readonly Window win;
    readonly StackPanel list = new() { Spacing = 10 };
    readonly TextBox log = LogBox();

    sealed record Tool(string Name, string Why, Func<string?> Find, string? Winget, string? Url, bool Optional = false);

    readonly Tool[] tools;

    public SetupPage(App app, Window win) : base(L.T("セットアップ", "Setup"))
    {
        this.app = app; this.win = win;
        tools = new[]
        {
            new Tool("Git", L.T("プロジェクトのクローンと更新", "Clone and update projects"), () => Which("git.exe", @"C:\Program Files\Git\cmd"), "Git.Git", "https://git-scm.com/download/win"),
            new Tool("Unity Hub", L.T("Unity のバージョン管理", "Manages Unity versions"), () => FirstExisting(@"C:\Program Files\Unity Hub\Unity Hub.exe"), "Unity.UnityHub", "https://unity.com/download"),
            new Tool("Unity Editor", L.T("アバター・ワールドを開く本体（バージョンは Unity Hub でインストール）", "Opens avatars/worlds (install the version in Unity Hub)"), FindUnity, null, "unityhub://2022.3.22f1/887be4894c44"),
            new Tool("vrc-get", L.T("VPM パッケージの管理", "Manages VPM packages"), () => Which("vrc-get.exe", Path.Combine(Env(Environment.SpecialFolder.UserProfile), ".cargo", "bin"), Path.Combine(Env(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "WinGet", "Links")), "anatawa12.vrc-get", "https://github.com/vrc-get/vrc-get/releases"),
            new Tool("Claude Code", L.T("Claude パネル（AI で編集）", "Claude panel (AI editing)"), () => Which("claude.exe", Path.Combine(Env(Environment.SpecialFolder.UserProfile), ".local", "bin")) ?? Which("claude.cmd", Path.Combine(Env(Environment.SpecialFolder.ApplicationData), "npm")), "Anthropic.ClaudeCode", "https://claude.com/claude-code"),
            new Tool("Chrome / Edge", L.T("画面の中のブラウザ（BOOTH など）", "In-app browser (BOOTH etc.)"), FindBrowser, "Google.Chrome", "https://www.google.com/chrome/"),
            new Tool("Tailscale", L.T("スマホなど別の端末から開く（無くても使えます）", "Open from other devices (optional)"), () => Which("tailscale.exe", @"C:\Program Files\Tailscale"), "Tailscale.Tailscale", "https://tailscale.com/download", true),
        };
        Body.Children.Add(Ui.Text(L.T("unibridge が使うツールがインストールされているかを確認します。無いものは winget でインストールできます。", "Checks the tools unibridge uses. Missing ones can be installed with winget."), 13, dim: true));
        Body.Children.Add(list);
        Body.Children.Add(Btn(L.T("再確認", "Check again"), () => _ = Refresh()));
        Body.Children.Add(log);
        Loaded += (_, _) => _ = Refresh();
    }

    static string Env(Environment.SpecialFolder f) => Environment.GetFolderPath(f);

    static string? FirstExisting(params string[] paths) => paths.FirstOrDefault(File.Exists);

    static string? Which(string exe, params string[] extra)
    {
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';').Concat(extra))
        {
            try { var p = Path.Combine(dir.Trim('"'), exe); if (File.Exists(p)) return p; } catch { }
        }
        return null;
    }

    string? FindUnity()
    {
        var set = app.Cfg.Settings.UnityEditorPath;
        if (set is { Length: > 0 } && File.Exists(set)) return set;
        var def = @"C:\Program Files\Unity\Hub\Editor\2022.3.22f1\Editor\Unity.exe";
        if (File.Exists(def)) return def;
        var root = @"C:\Program Files\Unity\Hub\Editor";
        if (Directory.Exists(root))
            foreach (var d in Directory.GetDirectories(root).OrderByDescending(x => x))
            {
                var e = Path.Combine(d, "Editor", "Unity.exe");
                if (File.Exists(e)) return e;
            }
        return null;
    }

    static string? FindBrowser() => FirstExisting(
        @"C:\Program Files\Google\Chrome\Application\chrome.exe", @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", @"C:\Program Files\Microsoft\Edge\Application\msedge.exe");

    async Task Refresh()
    {
        var found = await Task.Run(() => tools.Select(t => (t, path: t.Find())).ToArray());
        list.Children.Clear();
        foreach (var (t, path) in found)
        {
            var ok = path != null;
            var info = new StackPanel { Spacing = 2 };
            info.Children.Add(Ui.Text(t.Name + (t.Optional ? L.T("（任意）", " (optional)") : ""), 14, bold: true));
            info.Children.Add(Ui.Text(ok ? path! : t.Why, 12, dim: true));
            if (ok) info.Children.Add(Ui.Text(t.Why, 12, dim: true));
            var buttons = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
            if (!ok && t.Winget != null) buttons.Children.Add(Btn(L.T("インストール", "Install"), () => _ = Install(t), true));
            if (!ok && t.Url != null) buttons.Children.Add(Btn(t.Url.StartsWith("unityhub") ? L.T("Unity Hub でインストール", "Install in Unity Hub") : L.T("入手ページ", "Download page"), () => App.Launch(t.Url)));
            var row = new Grid { ColumnSpacing = 12 };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            var mark = new FontIcon
            {
                Glyph = ok ? "\uE73E" : (t.Optional ? "\uE738" : "\uE711"), FontSize = 16, VerticalAlignment = VerticalAlignment.Center,
                Foreground = Ui.Brush(ok ? App.Green : (t.Optional ? App.Gray : App.Red)),
            };
            Grid.SetColumn(info, 1); Grid.SetColumn(buttons, 2);
            row.Children.Add(mark); row.Children.Add(info); row.Children.Add(buttons);
            list.Children.Add(Card(row));
        }
    }

    async Task Install(Tool t)
    {
        var winget = Which("winget.exe", Path.Combine(Env(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "WindowsApps"));
        if (winget == null) { Append(log, L.T("winget が見つかりません。入手ページからインストールしてください。", "winget was not found. Please use the download page.")); return; }
        Append(log, $"> winget install {t.Winget}");
        var code = await Ui.Run(winget, $"install --id {t.Winget} -e --accept-package-agreements --accept-source-agreements --disable-interactivity", s => Append(log, s));
        Append(log, code == 0 ? L.T("インストールしました。", "Installed.") : L.T($"インストールできませんでした（終了コード {code}）。入手ページからインストールしてください。", $"Failed (exit code {code}). Please use the download page."));
        await Refresh();
    }
}
