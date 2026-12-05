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

    public ProjectsPage(App app, Window win) : base(L.S("Projects"))
    {
        this.app = app; this.win = win;
        restartBar = RestartBar(app);

        // 置き場
        var rootRow = new StackPanel { Spacing = 8 };
        rootRow.Children.Add(Ui.Text(L.S("ProjectsFolder"), 14, bold: true));
        rootRow.Children.Add(rootText);
        rootRow.Children.Add(actualText);
        rootRow.Children.Add(Ui.Text(L.S("UnityProjectsDirectlyUnderThisFolder"), 12, dim: true));
        rootRow.Children.Add(new StackPanel
        {
            Orientation = Orientation.Horizontal, Spacing = 8,
            Children =
            {
                Btn(L.S("Change"), () => _ = ChangeRoot()),
                Btn(L.S("OpenFolder"), () => { Directory.CreateDirectory(app.Cfg.ProjectsRoot); App.Launch(app.Cfg.ProjectsRoot); }),
            },
        });
        Body.Children.Add(Card(rootRow));
        Body.Children.Add(restartBar);

        // クローン
        var url = new TextBox { PlaceholderText = "https://github.com/…/….git", HorizontalAlignment = HorizontalAlignment.Stretch };
        var clone = Btn(L.S("Clone"), () => _ = Clone(url.Text.Trim()), true);
        var cloneRow = new Grid { ColumnSpacing = 8 };
        cloneRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        cloneRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(clone, 1);
        cloneRow.Children.Add(url); cloneRow.Children.Add(clone);
        var cloneBox = new StackPanel { Spacing = 8 };
        cloneBox.Children.Add(Ui.Text(L.S("AddAProjectFromARepository"), 14, bold: true));
        cloneBox.Children.Add(cloneRow);
        Body.Children.Add(Card(cloneBox));

        Body.Children.Add(Ui.Text(L.S("ProjectsInTheFolder"), 18, bold: true));
        Body.Children.Add(projects);
        Body.Children.Add(Btn(L.S("Refresh"), () => _ = Load()));

        // VPM リポジトリ
        Body.Children.Add(Ui.Text(L.S("VPMRepositories"), 18, bold: true));
        var repoUrl = new TextBox { PlaceholderText = "https://vpm.example.com/index.json", HorizontalAlignment = HorizontalAlignment.Stretch };
        var add = Btn(L.S("Add"), () => _ = RepoCmd("add", repoUrl.Text.Trim(), true));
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
            ? L.S("TheServerIsNotReachableSo")
            : ServerProbe.SamePath(info.ProjectsRoot, app.Cfg.ProjectsRoot)
                ? L.P("TheServerReadsTheSameFolder", info.Projects.Length, info.Projects.Length)
                : L.P("ServerReadsOtherFolder", info.Projects.Length, info.ProjectsRoot, ServerProbe.OriginText(info.RootOrigin), info.Projects.Length)
                  + " " + L.S(app.Sup.Backend.Adopted ? "OtherServerNotStartedByApp" : "OtherServerFollowsAfterRestart");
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
        if (items.Count == 0) projects.Children.Add(Ui.Text(Directory.Exists(root) ? L.S("NoUnityProjectsFound") : L.S("TheFolderDoesNotExistYet"), 13, dim: true));
        foreach (var (name, path, ver, branch) in items)
        {
            var info = new StackPanel { Spacing = 2 };
            info.Children.Add(Ui.Text(name, 14, bold: true));
            info.Children.Add(Ui.Text($"Unity {ver}" + (branch != null ? $"　git: {branch}" : L.S("NoGit")), 12, dim: true));
            var btns = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
            btns.Children.Add(Btn(L.S("Folder"), () => App.Launch(path)));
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
        Append(log, code == 0 ? "OK" : L.F("FailedExitCode", code));
        await Load();
    }

    async Task Clone(string url)
    {
        if (url.Length == 0) return;
        Directory.CreateDirectory(app.Cfg.ProjectsRoot);
        Append(log, $"> git clone {url}");
        var code = await Ui.Run(Git(), $"clone \"{url}\"", s => Append(log, s), app.Cfg.ProjectsRoot);
        Append(log, code == 0 ? L.S("Cloned") : L.F("FailedExitCodeCheckThatGit", code));
        await Load();
    }

    // ---- VPM リポジトリ（vrc-get に任せる。ALCOM・VCC と同じ設定を共有する） ----

    static string? VrcGet() => new[] { Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".cargo", "bin"), Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "WinGet", "Links") }
        .Concat((Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')).Select(d => { try { return Path.Combine(d.Trim('"'), "vrc-get.exe"); } catch { return ""; } }).FirstOrDefault(File.Exists);

    async Task LoadRepos()
    {
        repos.Children.Clear();
        var exe = VrcGet();
        if (exe == null) { repos.Children.Add(Ui.Text(L.S("VrcGetWasNotFoundYou"), 13, dim: true)); return; }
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
            var del = Btn(L.S("Remove"), () => _ = RepoCmd("remove", u, false));
            Grid.SetColumn(del, 1);
            row.Children.Add(t); row.Children.Add(del);
            repos.Children.Add(row);
        }
        if (shown == 0) repos.Children.Add(Ui.Text(L.S("NoRepositoriesRegistered"), 13, dim: true));
    }

    async Task RepoCmd(string verb, string url, bool clear)
    {
        var exe = VrcGet();
        if (exe == null || url.Length == 0) return;
        Append(log, $"> vrc-get repo {verb} {url}");
        var code = await Ui.Run(exe, $"repo {verb} \"{url}\"", s => Append(log, s));
        Append(log, code == 0 ? "OK" : L.F("FailedExitCode", code));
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

    public DownloadsPage(App app) : base(L.S("Downloads"))
    {
        this.app = app;
        Body.Children.Add(Ui.Text(L.S("FilesDownloadedByTheInApp"), 13, dim: true));
        Body.Children.Add(Ui.Text(app.Cfg.DownloadsDir, 12, dim: true));
        deleteBtn = Btn(L.S("DeleteSelected"), () => _ = Delete(), false);
        deleteBtn.IsEnabled = false;
        Body.Children.Add(new StackPanel
        {
            Orientation = Orientation.Horizontal, Spacing = 8,
            Children =
            {
                Btn(L.S("OpenFolder"), () => { Directory.CreateDirectory(app.Cfg.DownloadsDir); App.Launch(app.Cfg.DownloadsDir); }),
                Btn(L.S("Refresh"), () => _ = Load()),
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
            var t = Ui.Text(it.Time.ToString("g", System.Globalization.CultureInfo.CurrentCulture), 13, dim: true); Grid.SetColumn(t, 2);
            row.Children.Add(n); row.Children.Add(s); row.Children.Add(t);
            listView.Items.Add(row);
        }
        summary.Text = items.Count == 0 ? L.S("NoDownloadedFiles")
            : L.P("ItemsInTotal", items.Count, items.Count, Ui.Size(items.Sum(i => i.Size)));
    }

    async Task Delete()
    {
        var sel = listView.SelectedItems.Cast<Grid>().Select(g => (Item)g.Tag).ToList();
        if (sel.Count == 0) return;
        // ContentDialog は押しても出なかった（実機 12-01）。ほかの確認と同じ ConfirmWindow（別窓）にする
        var ok = await ConfirmWindow.Ask(
            L.P("DeleteItems", sel.Count, sel.Count),
            L.S("TheyWillNotGoToThe") + string.Join("\n", sel.Take(8).Select(i => "・" + Path.GetFileName(i.Path))) + (sel.Count > 8 ? "\n…" : ""),
            L.S("Delete"), L.S("Cancel"));
        if (!ok) return;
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
    public GeneralPage(App app, SettingsWindow win) : base(L.S("General"))
    {
        var s = app.Cfg.Settings;
        var bar = RestartBar(app);

        var auto = new ToggleSwitch { IsOn = AppSettings.GetAutoStart(), OnContent = L.S("On"), OffContent = L.S("Off") };
        auto.Toggled += (_, _) => { try { AppSettings.SetAutoStart(auto.IsOn); } catch { } };

        var unity = new TextBox { Text = s.UnityEditorPath ?? "", PlaceholderText = @"C:\Program Files\Unity\Hub\Editor\2022.3.22f1\Editor\Unity.exe", HorizontalAlignment = HorizontalAlignment.Stretch };
        var pick = Btn(L.S("Browse"), async () => { var p = await Ui.PickFile(win, ".exe"); if (p != null) unity.Text = p; });
        var unityRow = new Grid { ColumnSpacing = 8 };
        unityRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        unityRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(pick, 1);
        unityRow.Children.Add(unity); unityRow.Children.Add(pick);

        NumberBox Port(int v) => new() { Value = v, Minimum = 1024, Maximum = 65535, SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Hidden, Width = 120 };
        var pFront = Port(app.Cfg.FrontPort); var pBack = Port(app.Cfg.BackendPort); var pRedis = Port(app.Cfg.RedisPort);
        var ports = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 16 };
        ports.Children.Add(new StackPanel { Spacing = 4, Children = { Ui.Text(L.S("WebUI"), 12, dim: true), pFront } });
        ports.Children.Add(new StackPanel { Spacing = 4, Children = { Ui.Text(L.S("Server"), 12, dim: true), pBack } });
        ports.Children.Add(new StackPanel { Spacing = 4, Children = { Ui.Text("Redis", 12, dim: true), pRedis } });

        var rMode = new ComboBox { MinWidth = 260 };
        rMode.Items.Add(new ComboBoxItem { Content = L.S("AutoUseARunningOneOtherwise"), Tag = "auto" });
        rMode.Items.Add(new ComboBoxItem { Content = L.S("UseOnlyTheRedisBelowNever"), Tag = "external" });
        rMode.SelectedIndex = s.RedisMode == "external" ? 1 : 0;
        var rHost = new TextBox { Text = s.RedisHost ?? "", PlaceholderText = "127.0.0.1", Width = 220 };
        var rPass = new PasswordBox { Password = s.RedisPassword ?? "", Width = 220 };
        var redisBox = new StackPanel { Spacing = 8 };
        redisBox.Children.Add(rMode);
        redisBox.Children.Add(new StackPanel { Orientation = Orientation.Horizontal, Spacing = 16, Children = {
            new StackPanel { Spacing = 4, Children = { Ui.Text(L.S("HostForTheFixedRedis"), 12, dim: true), rHost } },
            new StackPanel { Spacing = 4, Children = { Ui.Text(L.S("PasswordIfAny"), 12, dim: true), rPass } } } });

        var save = Btn(L.S("Save"), () =>
        {
            s.RedisMode = (string)((ComboBoxItem)rMode.SelectedItem).Tag;
            s.RedisHost = string.IsNullOrWhiteSpace(rHost.Text) ? null : rHost.Text.Trim();
            s.RedisPassword = rPass.Password.Length == 0 ? null : rPass.Password;
            s.UnityEditorPath = string.IsNullOrWhiteSpace(unity.Text) ? null : unity.Text.Trim();
            s.FrontPort = (int)pFront.Value; s.BackendPort = (int)pBack.Value; s.RedisPort = (int)pRedis.Value;
            s.Save(app.Cfg.SettingsPath);
            bar.IsOpen = true;
        }, true);

        Section(L.S("StartWhenISignIn"), auto);
        Section(L.S("UnityEditor"), unityRow, L.S("IfEmptyTheDefaultLocation2022"));
        Section(L.S("Ports"), ports, L.S("UsedOnlyOnThisPCA"));
        Section("Redis", redisBox, L.S("ThePortIsTheRedisOne"));
        Body.Children.Add(save);
        Body.Children.Add(bar);
        Body.Children.Add(Ui.Text(L.F("SettingsFile", app.Cfg.SettingsPath), 12, dim: true));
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
