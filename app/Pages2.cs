using System.Text.RegularExpressions;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Unibridge.App;

// ===== プロジェクト・リポジトリ =====
sealed class ProjectsPage : PageBase
{
    readonly App app;
    readonly Window win;
    readonly TextBlock rootText = new() { TextWrapping = TextWrapping.Wrap };
    readonly TextBlock actualText = new() { TextWrapping = TextWrapping.Wrap, FontSize = 12, Opacity = 0.7 };
    readonly StackPanel projects = new() { Spacing = 8 };
    readonly StackPanel repos = new() { Spacing = 6 };
    readonly TextBox log = LogBox();
    readonly InfoBar restartBar;

    public ProjectsPage(App app, Window win) : base(L.T("プロジェクト", "Projects"))
    {
        this.app = app; this.win = win;
        restartBar = RestartBar(app);

        // 置き場
        var rootRow = new StackPanel { Spacing = 8 };
        rootRow.Children.Add(Ui.Text(L.T("プロジェクトの置き場", "Projects folder"), 14, bold: true));
        rootRow.Children.Add(rootText);
        rootRow.Children.Add(actualText);
        rootRow.Children.Add(Ui.Text(L.T("この直下の Unity プロジェクトが unibridge の一覧に出ます。", "Unity projects directly under this folder appear in unibridge."), 12, dim: true));
        rootRow.Children.Add(new StackPanel
        {
            Orientation = Orientation.Horizontal, Spacing = 8,
            Children =
            {
                Btn(L.T("変更…", "Change…"), () => _ = ChangeRoot()),
                Btn(L.T("フォルダを開く", "Open folder"), () => { Directory.CreateDirectory(app.Cfg.ProjectsRoot); App.Launch(app.Cfg.ProjectsRoot); }),
            },
        });
        Body.Children.Add(Card(rootRow));
        Body.Children.Add(restartBar);

        // クローン
        var url = new TextBox { PlaceholderText = "https://github.com/…/….git", HorizontalAlignment = HorizontalAlignment.Stretch };
        var clone = Btn(L.T("クローン", "Clone"), () => _ = Clone(url.Text.Trim()), true);
        var cloneRow = new Grid { ColumnSpacing = 8 };
        cloneRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        cloneRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(clone, 1);
        cloneRow.Children.Add(url); cloneRow.Children.Add(clone);
        var cloneBox = new StackPanel { Spacing = 8 };
        cloneBox.Children.Add(Ui.Text(L.T("リポジトリからプロジェクトを足す", "Add a project from a repository"), 14, bold: true));
        cloneBox.Children.Add(cloneRow);
        Body.Children.Add(Card(cloneBox));

        Body.Children.Add(Ui.Text(L.T("置き場にあるプロジェクト", "Projects in the folder"), 18, bold: true));
        Body.Children.Add(projects);
        Body.Children.Add(Btn(L.T("更新", "Refresh"), () => _ = Load()));

        // VPM リポジトリ
        Body.Children.Add(Ui.Text(L.T("VPM リポジトリ", "VPM repositories"), 18, bold: true));
        var repoUrl = new TextBox { PlaceholderText = "https://vpm.example.com/index.json", HorizontalAlignment = HorizontalAlignment.Stretch };
        var add = Btn(L.T("追加", "Add"), () => _ = RepoCmd("add", repoUrl.Text.Trim(), true));
        var addRow = new Grid { ColumnSpacing = 8 };
        addRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        addRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(add, 1);
        addRow.Children.Add(repoUrl); addRow.Children.Add(add);
        Body.Children.Add(Card(new StackPanel { Spacing = 8, Children = { repos, addRow } }));
        Body.Children.Add(log);
        Loaded += (_, _) => { ShowRoot(); _ = Load(); _ = LoadRepos(); };
    }

    void ShowRoot()
    {
        rootText.Text = app.Cfg.ProjectsRoot;
        _ = ShowActual();
    }

    /// <summary>動いているサーバーが実際に使っている置き場（アプリの設定と違えば知らせる）</summary>
    async Task ShowActual()
    {
        var info = await ServerProbe.Fetch(app.Cfg);
        actualText.Text = info == null
            ? L.T("サーバーに届かないので、実際の置き場は分かりません。", "The server is not reachable, so the actual folder is unknown.")
            : ServerProbe.SamePath(info.ProjectsRoot, app.Cfg.ProjectsRoot)
                ? L.T($"サーバーも同じ場所を読んでいます（{info.Projects.Length} 件）。", $"The server reads the same folder ({info.Projects.Length} projects).")
                : L.T($"動いているサーバーは別の場所を読んでいます: {info.ProjectsRoot}（{ServerProbe.OriginText(info.RootOrigin)}・{info.Projects.Length} 件）。{(app.Sup.Backend.Adopted ? "そのサーバーは先に立っていたもの（このアプリが起こしたものではない）なので、ここでの変更は効きません。" : "再起動すると、ここの設定に合わせて読み直します。")}",
                      $"The running server reads another folder: {info.ProjectsRoot} ({ServerProbe.OriginText(info.RootOrigin)}, {info.Projects.Length} projects). {(app.Sup.Backend.Adopted ? "It was not started by this app, so changing it here has no effect." : "It will follow this setting after a restart.")}");
    }

    async Task ChangeRoot()
    {
        var p = await Ui.PickFolder(win);
        if (p == null) return;
        app.Cfg.Settings.ProjectsRoot = p;
        app.Cfg.Settings.Save(app.Cfg.SettingsPath);
        // 画面の中で使う値は Cfg の初期化時の Settings を見ているので、Settings を書き換えれば ProjectsRoot にも出る
        ShowRoot();
        restartBar.IsOpen = true;
        await Load();
    }

    async Task Load()
    {
        var root = app.Cfg.ProjectsRoot;
        var items = await Task.Run(() =>
        {
            var l = new List<(string name, string path, string ver, string? branch)>();
            if (!Directory.Exists(root)) return l;
            foreach (var d in Directory.GetDirectories(root).OrderBy(x => x, StringComparer.OrdinalIgnoreCase))
            {
                var vf = Path.Combine(d, "ProjectSettings", "ProjectVersion.txt");
                if (!File.Exists(vf)) continue;
                var ver = File.ReadLines(vf).FirstOrDefault(x => x.StartsWith("m_EditorVersion:"))?.Split(':')[1].Trim() ?? "?";
                string? br = null;
                try
                {
                    var head = Path.Combine(d, ".git", "HEAD");
                    if (File.Exists(head)) { var h = File.ReadAllText(head).Trim(); br = h.StartsWith("ref: refs/heads/") ? h[16..] : h[..Math.Min(7, h.Length)]; }
                }
                catch { }
                l.Add((Path.GetFileName(d), d, ver, br));
            }
            return l;
        });
        projects.Children.Clear();
        if (items.Count == 0) projects.Children.Add(Ui.Text(Directory.Exists(root) ? L.T("Unity プロジェクトが見つかりません。", "No Unity projects found.") : L.T("置き場のフォルダがまだありません。", "The folder does not exist yet."), 13, dim: true));
        foreach (var (name, path, ver, branch) in items)
        {
            var info = new StackPanel { Spacing = 2 };
            info.Children.Add(Ui.Text(name, 14, bold: true));
            info.Children.Add(Ui.Text($"Unity {ver}" + (branch != null ? $"　git: {branch}" : L.T("　git なし", "  no git")), 12, dim: true));
            var btns = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
            btns.Children.Add(Btn(L.T("フォルダ", "Folder"), () => App.Launch(path)));
            if (branch != null) btns.Children.Add(Btn("git pull", () => _ = Pull(path)));
            var row = new Grid { ColumnSpacing = 12 };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            Grid.SetColumn(btns, 1);
            row.Children.Add(info); row.Children.Add(btns);
            projects.Children.Add(Card(row));
        }
    }

    static string Git() => (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';').Select(d => { try { return Path.Combine(d.Trim('"'), "git.exe"); } catch { return ""; } }).FirstOrDefault(File.Exists)
        ?? @"C:\Program Files\Git\cmd\git.exe";

    async Task Pull(string path)
    {
        Append(log, $"> git -C {path} pull --ff-only");
        var code = await Ui.Run(Git(), $"-C \"{path}\" pull --ff-only", s => Append(log, s));
        Append(log, code == 0 ? "OK" : L.T($"失敗（終了コード {code}）", $"Failed (exit code {code})"));
        await Load();
    }

    async Task Clone(string url)
    {
        if (url.Length == 0) return;
        Directory.CreateDirectory(app.Cfg.ProjectsRoot);
        Append(log, $"> git clone {url}");
        var code = await Ui.Run(Git(), $"clone \"{url}\"", s => Append(log, s), app.Cfg.ProjectsRoot);
        Append(log, code == 0 ? L.T("クローンしました。", "Cloned.") : L.T($"失敗（終了コード {code}）。Git が入っているか確かめてください（セットアップ）。", $"Failed (exit code {code}). Check that Git is installed (Setup)."));
        await Load();
    }

    // ---- VPM リポジトリ（vrc-get に任せる。ALCOM・VCC と同じ設定を共有する） ----

    static string? VrcGet() => new[] { Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".cargo", "bin"), Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "WinGet", "Links") }
        .Concat((Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')).Select(d => { try { return Path.Combine(d.Trim('"'), "vrc-get.exe"); } catch { return ""; } }).FirstOrDefault(File.Exists);

    async Task LoadRepos()
    {
        repos.Children.Clear();
        var exe = VrcGet();
        if (exe == null) { repos.Children.Add(Ui.Text(L.T("vrc-get が見つかりません（セットアップで入れられます）。", "vrc-get was not found (you can install it in Setup)."), 13, dim: true)); return; }
        var lines = new List<string>();
        await Ui.Run(exe, "repo list", s => lines.Add(s));
        var shown = 0;
        foreach (var line in lines)
        {
            var m = Regex.Match(line, @"https?://\S+");
            if (!m.Success) continue;
            shown++;
            var u = m.Value.TrimEnd(')', ',');
            var row = new Grid { ColumnSpacing = 8 };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            var t = Ui.Text(line.Trim(), 13); t.IsTextSelectionEnabled = true;
            var del = Btn(L.T("削除", "Remove"), () => _ = RepoCmd("remove", u, false));
            Grid.SetColumn(del, 1);
            row.Children.Add(t); row.Children.Add(del);
            repos.Children.Add(row);
        }
        if (shown == 0) repos.Children.Add(Ui.Text(L.T("登録されたリポジトリはありません。", "No repositories registered."), 13, dim: true));
    }

    async Task RepoCmd(string verb, string url, bool clear)
    {
        var exe = VrcGet();
        if (exe == null || url.Length == 0) return;
        Append(log, $"> vrc-get repo {verb} {url}");
        var code = await Ui.Run(exe, $"repo {verb} \"{url}\"", s => Append(log, s));
        Append(log, code == 0 ? "OK" : L.T($"失敗（終了コード {code}）", $"Failed (exit code {code})"));
        await LoadRepos();
    }
}

// ===== ダウンロード（BOOTH などで落としたファイル） =====
sealed class DownloadsPage : PageBase
{
    readonly App app;
    readonly ListView listView = new() { SelectionMode = ListViewSelectionMode.Multiple, MaxHeight = 460 };
    readonly TextBlock summary = new() { Opacity = 0.7, FontSize = 13 };
    readonly Button deleteBtn;
    sealed record Item(string Path, bool Dir, long Size, DateTime Time);

    public DownloadsPage(App app) : base(L.T("ダウンロード", "Downloads"))
    {
        this.app = app;
        Body.Children.Add(Ui.Text(L.T("画面の中のブラウザ（BOOTH など）で落としたファイルです。", "Files downloaded by the in-app browser (BOOTH etc.)."), 13, dim: true));
        Body.Children.Add(Ui.Text(app.Cfg.DownloadsDir, 12, dim: true));
        deleteBtn = Btn(L.T("選んだものを削除", "Delete selected"), () => _ = Delete(), false);
        deleteBtn.IsEnabled = false;
        Body.Children.Add(new StackPanel
        {
            Orientation = Orientation.Horizontal, Spacing = 8,
            Children =
            {
                Btn(L.T("フォルダを開く", "Open folder"), () => { Directory.CreateDirectory(app.Cfg.DownloadsDir); App.Launch(app.Cfg.DownloadsDir); }),
                Btn(L.T("更新", "Refresh"), () => _ = Load()),
                deleteBtn,
            },
        });
        Body.Children.Add(summary);
        Body.Children.Add(Card(listView));
        listView.SelectionChanged += (_, _) => deleteBtn.IsEnabled = listView.SelectedItems.Count > 0;
        Loaded += (_, _) => _ = Load();
    }

    static long DirSize(string d)
    {
        long n = 0;
        try { foreach (var f in new DirectoryInfo(d).EnumerateFiles("*", SearchOption.AllDirectories)) n += f.Length; } catch { }
        return n;
    }

    async Task Load()
    {
        var dir = app.Cfg.DownloadsDir;
        var items = await Task.Run(() =>
        {
            var l = new List<Item>();
            if (!Directory.Exists(dir)) return l;
            foreach (var e in new DirectoryInfo(dir).EnumerateFileSystemInfos())
            {
                if (e.Name.StartsWith(".") || e.Name.EndsWith(".crdownload") || e.Name.EndsWith(".part")) continue;
                var isDir = e is DirectoryInfo;
                l.Add(new Item(e.FullName, isDir, isDir ? DirSize(e.FullName) : ((FileInfo)e).Length, e.LastWriteTime));
            }
            return l.OrderByDescending(i => i.Time).ToList();
        });
        listView.Items.Clear();
        foreach (var it in items)
        {
            var row = new Grid { ColumnSpacing = 12, Padding = new Thickness(0, 4, 0, 4), Tag = it };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(90) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(140) });
            var n = Ui.Text((it.Dir ? "📁 " : "") + Path.GetFileName(it.Path), 13); n.TextTrimming = TextTrimming.CharacterEllipsis; n.TextWrapping = TextWrapping.NoWrap;
            var s = Ui.Text(Ui.Size(it.Size), 13, dim: true); Grid.SetColumn(s, 1);
            var t = Ui.Text(it.Time.ToString("yyyy-MM-dd HH:mm"), 13, dim: true); Grid.SetColumn(t, 2);
            row.Children.Add(n); row.Children.Add(s); row.Children.Add(t);
            listView.Items.Add(row);
        }
        summary.Text = items.Count == 0 ? L.T("ダウンロードしたファイルはありません。", "No downloaded files.")
            : L.T($"{items.Count} 件・合計 {Ui.Size(items.Sum(i => i.Size))}", $"{items.Count} items, {Ui.Size(items.Sum(i => i.Size))} in total");
    }

    async Task Delete()
    {
        var sel = listView.SelectedItems.Cast<Grid>().Select(g => (Item)g.Tag).ToList();
        if (sel.Count == 0) return;
        var dlg = new ContentDialog
        {
            XamlRoot = XamlRoot, Title = L.T($"{sel.Count} 件を削除しますか？", $"Delete {sel.Count} item(s)?"),
            Content = L.T("ごみ箱には入りません。元に戻せません。\n\n", "They will not go to the Recycle Bin and cannot be restored.\n\n") + string.Join("\n", sel.Take(8).Select(i => "・" + Path.GetFileName(i.Path))) + (sel.Count > 8 ? "\n…" : ""),
            PrimaryButtonText = L.T("削除", "Delete"), CloseButtonText = L.T("やめる", "Cancel"), DefaultButton = ContentDialogButton.Close,
        };
        if (await dlg.ShowAsync() != ContentDialogResult.Primary) return;
        await Task.Run(() =>
        {
            foreach (var i in sel)
            {
                // 落としたものの置き場の中だけを消す（念のため）
                var full = Path.GetFullPath(i.Path);
                if (!full.StartsWith(Path.GetFullPath(app.Cfg.DownloadsDir) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) continue;
                try { if (i.Dir) Directory.Delete(full, true); else File.Delete(full); } catch { }
            }
        });
        await Load();
    }
}

// ===== 一般 =====
sealed class GeneralPage : PageBase
{
    public GeneralPage(App app, SettingsWindow win) : base(L.T("一般", "General"))
    {
        var s = app.Cfg.Settings;
        var bar = RestartBar(app);

        var lang = new ComboBox { MinWidth = 200 };
        lang.Items.Add(new ComboBoxItem { Content = L.T("自動（OS に合わせる）", "Auto (follow Windows)"), Tag = "auto" });
        lang.Items.Add(new ComboBoxItem { Content = "日本語", Tag = "ja" });
        lang.Items.Add(new ComboBoxItem { Content = "English", Tag = "en" });
        lang.SelectedIndex = s.Language switch { "ja" => 1, "en" => 2, _ => 0 };
        lang.SelectionChanged += (_, _) =>
        {
            s.Language = (string)((ComboBoxItem)lang.SelectedItem).Tag;
            s.Save(app.Cfg.SettingsPath);
            L.Set(s.Language);
            win.Rebuild();
        };

        var auto = new ToggleSwitch { IsOn = AppSettings.GetAutoStart(), OnContent = L.T("オン", "On"), OffContent = L.T("オフ", "Off") };
        auto.Toggled += (_, _) => { try { AppSettings.SetAutoStart(auto.IsOn); } catch { } };

        var unity = new TextBox { Text = s.UnityEditorPath ?? "", PlaceholderText = @"C:\Program Files\Unity\Hub\Editor\2022.3.22f1\Editor\Unity.exe", HorizontalAlignment = HorizontalAlignment.Stretch };
        var pick = Btn(L.T("選ぶ…", "Browse…"), async () => { var p = await Ui.PickFile(win, ".exe"); if (p != null) unity.Text = p; });
        var unityRow = new Grid { ColumnSpacing = 8 };
        unityRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        unityRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(pick, 1);
        unityRow.Children.Add(unity); unityRow.Children.Add(pick);

        NumberBox Port(int v) => new() { Value = v, Minimum = 1024, Maximum = 65535, SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Hidden, Width = 120 };
        var pFront = Port(app.Cfg.FrontPort); var pBack = Port(app.Cfg.BackendPort); var pRedis = Port(app.Cfg.RedisPort);
        var ports = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 16 };
        ports.Children.Add(new StackPanel { Spacing = 4, Children = { Ui.Text(L.T("画面", "Web UI"), 12, dim: true), pFront } });
        ports.Children.Add(new StackPanel { Spacing = 4, Children = { Ui.Text(L.T("サーバー", "Server"), 12, dim: true), pBack } });
        ports.Children.Add(new StackPanel { Spacing = 4, Children = { Ui.Text("Redis", 12, dim: true), pRedis } });

        var rMode = new ComboBox { MinWidth = 260 };
        rMode.Items.Add(new ComboBoxItem { Content = L.T("自動（立っていればそれを使い、無ければ同梱のを起こす）", "Auto (use a running one, otherwise start the bundled one)"), Tag = "auto" });
        rMode.Items.Add(new ComboBoxItem { Content = L.T("決めた Redis だけを使う（同梱のは起こさない）", "Use only the Redis below (never start the bundled one)"), Tag = "external" });
        rMode.SelectedIndex = s.RedisMode == "external" ? 1 : 0;
        var rHost = new TextBox { Text = s.RedisHost ?? "", PlaceholderText = "127.0.0.1", Width = 220 };
        var rPass = new PasswordBox { Password = s.RedisPassword ?? "", Width = 220 };
        var redisBox = new StackPanel { Spacing = 8 };
        redisBox.Children.Add(rMode);
        redisBox.Children.Add(new StackPanel { Orientation = Orientation.Horizontal, Spacing = 16, Children = {
            new StackPanel { Spacing = 4, Children = { Ui.Text(L.T("ホスト（決めた Redis のとき）", "Host (for the fixed Redis)"), 12, dim: true), rHost } },
            new StackPanel { Spacing = 4, Children = { Ui.Text(L.T("パスワード（あれば）", "Password (if any)"), 12, dim: true), rPass } } } });

        var save = Btn(L.T("保存", "Save"), () =>
        {
            s.RedisMode = (string)((ComboBoxItem)rMode.SelectedItem).Tag;
            s.RedisHost = string.IsNullOrWhiteSpace(rHost.Text) ? null : rHost.Text.Trim();
            s.RedisPassword = rPass.Password.Length == 0 ? null : rPass.Password;
            s.UnityEditorPath = string.IsNullOrWhiteSpace(unity.Text) ? null : unity.Text.Trim();
            s.FrontPort = (int)pFront.Value; s.BackendPort = (int)pBack.Value; s.RedisPort = (int)pRedis.Value;
            s.Save(app.Cfg.SettingsPath);
            bar.IsOpen = true;
        }, true);

        Section(L.T("表示の言葉", "Language"), lang);
        Section(L.T("ログオンしたとき自動で起こす", "Start when I sign in"), auto);
        Section(L.T("Unity Editor", "Unity Editor"), unityRow, L.T("空なら既定（2022.3.22f1）の場所を見ます。", "If empty, the default location (2022.3.22f1) is used."));
        Section(L.T("口（ポート）", "Ports"), ports, L.T("このパソコンの中だけで使います。変えたときは再起動が要ります。", "Used only on this PC. A restart is needed after changing."));
        Section("Redis", redisBox, L.T("Redis の口は上の「口」の Redis。事前に立てた Redis（Docker・WSL・別のマシン）があれば自動で使います。", "The port is the Redis one above. A Redis you started beforehand (Docker, WSL, another machine) is used automatically."));
        Body.Children.Add(save);
        Body.Children.Add(bar);
        Body.Children.Add(Ui.Text(L.T($"設定ファイル: {app.Cfg.SettingsPath}", $"Settings file: {app.Cfg.SettingsPath}"), 12, dim: true));
    }

    void Section(string title, UIElement ui, string? note = null)
    {
        var p = new StackPanel { Spacing = 8 };
        p.Children.Add(Ui.Text(title, 14, bold: true));
        p.Children.Add(ui);
        if (note != null) p.Children.Add(Ui.Text(note, 12, dim: true));
        Body.Children.Add(Card(p));
    }
}
