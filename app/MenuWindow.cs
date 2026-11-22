using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Shapes;
using Windows.Graphics;
using WinRT.Interop;

namespace Unibridge.App;

/// <summary>通知領域のアイコンを押したときに出るメニュー。WinUI の窓（Mica）で、枠なし・どこかを押すと消える。</summary>
sealed class MenuWindow : Window
{
    readonly App app;
    readonly StackPanel root = new() { Spacing = 1, Width = 256, VerticalAlignment = VerticalAlignment.Top };
    readonly Border frame = new() { Padding = new Thickness(4) };

    public MenuWindow(App app)
    {
        this.app = app;
        SystemBackdrop = new Microsoft.UI.Xaml.Media.MicaBackdrop();
        frame.Child = root;
        Content = frame;
        var p = OverlappedPresenter.Create();
        p.IsResizable = false; p.IsMaximizable = false; p.IsMinimizable = false; p.IsAlwaysOnTop = true;
        p.SetBorderAndTitleBar(true, false);
        AppWindow.SetPresenter(p);
        AppWindow.IsShownInSwitchers = false;
        Activated += (_, e) => { if (e.WindowActivationState == WindowActivationState.Deactivated) AppWindow.Hide(); };
    }

    int ax, ay;

    public void ShowAt(int x, int y)
    {
        ax = x; ay = y;
        Build();
        Place();
        AppWindow.Show();
        Activate();
        Ui.Foreground(this);
        // ボタンの見た目（テンプレート）は窓に載ってから決まるので、載ったあとで高さを測り直す
        DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () => { root.UpdateLayout(); Place(); });
    }

    void Place()
    {
        frame.Measure(new Windows.Foundation.Size(264, double.PositiveInfinity));
        var s = Ui.Scale(this);
        // 載ったあとは実際の高さ（ボタンのテンプレートが決まる前の見積もりは低い・高いことがあり、下に余白が出た）
        int w = (int)(264 * s), h = (int)((root.ActualHeight > 0 ? root.ActualHeight + 8 : frame.DesiredSize.Height) * s);
        var area = DisplayArea.GetFromPoint(new PointInt32(ax, ay), DisplayAreaFallback.Nearest).WorkArea;
        int gap = (int)(10 * s);
        int px = Math.Clamp(ax - w / 2, area.X + gap, area.X + area.Width - w - gap);
        int py = ay > area.Y + area.Height / 2 ? ay - h - gap : ay + gap;
        py = Math.Clamp(py, area.Y + gap, area.Y + area.Height - h - gap);
        // 枠・影の分を除いた「中の大きさ」で決める（外の大きさで決めると中が広がり、押したときの背景が右へはみ出した）
        AppWindow.Move(new PointInt32(px, py));
        AppWindow.ResizeClient(new SizeInt32(w, h));
        // 枠なしでも、窓が中の高さに見えない分（約 38px）を足して返してくる。余った分だけ縮める
        var extra = AppWindow.ClientSize.Height - h;
        if (extra > 0) AppWindow.ResizeClient(new SizeInt32(w, h - extra));
    }

    void Build()
    {
        root.Children.Clear();
        root.Children.Add(Item("", L.T("ブラウザで開く", "Open in browser"), app.OpenBrowser, bold: true));

        // 子の状態（押せない）
        var status = new StackPanel { Spacing = 2, Padding = new Thickness(12, 6, 12, 6) };
        status.Children.Add(Ui.Text(L.T("状態", "Status"), 12, dim: true));
        foreach (var c in app.Sup.All)
        {
            var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
            row.Children.Add(new Ellipse { Width = 8, Height = 8, Fill = Ui.Brush(App.StateColor(c)), VerticalAlignment = VerticalAlignment.Center });
            var t = Ui.Text($"{c.Label}: {App.StateText(c)}", 12);
            t.MaxWidth = 220;
            row.Children.Add(t);
            status.Children.Add(row);
        }
        root.Children.Add(Sep());
        root.Children.Add(status);
        root.Children.Add(Sep());
        root.Children.Add(Item("", L.T("ログを開く", "Open logs"), app.OpenLogs));
        root.Children.Add(Item("", L.T("設定…", "Settings…"), () => app.OpenSettings()));
        root.Children.Add(Sep());
        root.Children.Add(Item("", L.T("再起動", "Restart"), () => _ = app.StopOrRestart(true, true, false)));
        root.Children.Add(Item("", L.T("終了", "Quit"), () => _ = app.StopOrRestart(false, true, false)));
    }

    static UIElement Sep() => new Rectangle
    {
        Height = 1, Margin = new Thickness(8, 3, 8, 3),
        Fill = (Microsoft.UI.Xaml.Media.Brush)Application.Current.Resources["DividerStrokeColorDefaultBrush"],
    };

    Button Item(string glyph, string text, Action act, bool bold = false)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 12 };
        row.Children.Add(new FontIcon { Glyph = glyph, FontSize = 14 });
        row.Children.Add(Ui.Text(text, 14, bold));
        var b = new Button
        {
            Content = row, HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left,
            Background = Ui.Transparent, BorderThickness = new Thickness(0), Padding = new Thickness(10, 7, 10, 7), CornerRadius = new CornerRadius(4),
        };
        b.Click += (_, _) => { AppWindow.Hide(); act(); };
        return b;
    }
}
