using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Windows.Graphics;

namespace Unibridge.App;

/// <summary>設定の窓（WinUI 3・Mica）。状態・セットアップ・プロジェクト・ダウンロード・一般。</summary>
sealed class SettingsWindow : Window
{
    readonly App app;
    readonly NavigationView nav = new() { PaneDisplayMode = NavigationViewPaneDisplayMode.Left, IsSettingsVisible = false, IsBackButtonVisible = NavigationViewBackButtonVisible.Collapsed, OpenPaneLength = 200 };
    readonly (string tag, string glyph)[] pages = { ("status", "\uE9D9"), ("setup", "\uE90F"), ("projects", "\uE8B7"), ("downloads", "\uE896"), ("general", "\uE713") };
    string current = "status";

    public SettingsWindow(App app)
    {
        this.app = app;
        SystemBackdrop = new Microsoft.UI.Xaml.Media.MicaBackdrop();
        Content = nav;
        nav.SelectionChanged += (_, e) => { if (e.SelectedItemContainer?.Tag is string t) Navigate(t); };
        Build();
        var s = Ui.Scale(this);
        var area = DisplayArea.Primary.WorkArea;
        int w = (int)Math.Min(1180 * s, area.Width - 40), h = (int)Math.Min(820 * s, area.Height - 40);
        AppWindow.MoveAndResize(new RectInt32(area.X + (area.Width - w) / 2, area.Y + (area.Height - h) / 2, w, h));
    }

    string Label(string tag) => tag switch
    {
        "status" => L.T("状態", "Status"),
        "setup" => L.T("セットアップ", "Setup"),
        "projects" => L.T("プロジェクト", "Projects"),
        "downloads" => L.T("ダウンロード", "Downloads"),
        _ => L.T("一般", "General"),
    };

    void Build()
    {
        Title = "unibridge " + L.T("設定", "Settings");
        nav.MenuItems.Clear();
        foreach (var (tag, glyph) in pages)
            nav.MenuItems.Add(new NavigationViewItem { Content = Label(tag), Tag = tag, Icon = new FontIcon { Glyph = glyph } });
        nav.SelectedItem = nav.MenuItems.Cast<NavigationViewItem>().First(i => (string)i.Tag == current);
        Navigate(current);
    }

    /// <summary>言語を替えたあとに文字を入れ替える</summary>
    public void Rebuild() => Build();

    void Navigate(string tag)
    {
        current = tag;
        nav.Content = tag switch
        {
            "status" => new StatusPage(app),
            "setup" => new SetupPage(app, this),
            "projects" => new ProjectsPage(app, this),
            "downloads" => new DownloadsPage(app),
            _ => new GeneralPage(app, this),
        };
    }

    public void Show(string? page)
    {
        if (page != null && pages.Any(p => p.tag == page)) { current = page; Build(); }
        AppWindow.Show();
        Activate();
        Ui.Foreground(this);
    }
}
