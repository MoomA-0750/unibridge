using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.Graphics;
using WinRT.Interop;

namespace Unibridge.App;

/// <summary>はい／いいえの小さな窓（Mica）。ContentDialog は窓が見えていないと出せないので、常駐アプリ用に別の窓にした。</summary>
sealed class ConfirmWindow : Window
{
    readonly TaskCompletionSource<bool> result = new();

    public static Task<bool> Ask(string title, string body, string yes, string no)
    {
        var w = new ConfirmWindow(title, body, yes, no);
        w.Present();
        return w.result.Task;
    }

    ConfirmWindow(string title, string body, string yes, string no)
    {
        SystemBackdrop = new MicaBackdrop();
        Title = title;
        var yesBtn = new Button { Content = yes, Style = (Style)Application.Current.Resources["AccentButtonStyle"], MinWidth = 96 };
        var noBtn = new Button { Content = no, MinWidth = 96 };
        yesBtn.Click += (_, _) => { result.TrySetResult(true); Close(); };
        noBtn.Click += (_, _) => { result.TrySetResult(false); Close(); };
        Content = new StackPanel
        {
            Width = 420, Padding = new Thickness(24), Spacing = 14,
            Children =
            {
                Ui.Text(title, 20, bold: true),
                Ui.Text(body),
                new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right, Children = { yesBtn, noBtn } },
            },
        };
        Closed += (_, _) => result.TrySetResult(false);
    }

    void Present()
    {
        var s = Ui.Scale(this);
        ((FrameworkElement)Content).Measure(new Windows.Foundation.Size(420, double.PositiveInfinity));
        int w = (int)(460 * s), h = (int)((((FrameworkElement)Content).DesiredSize.Height + 48) * s);
        var area = DisplayArea.Primary.WorkArea;
        AppWindow.MoveAndResize(new RectInt32(area.X + (area.Width - w) / 2, area.Y + (area.Height - h) / 2, w, h));
        if (AppWindow.Presenter is OverlappedPresenter p) { p.IsMaximizable = false; p.IsMinimizable = false; p.IsResizable = false; p.IsAlwaysOnTop = true; }
        Activate();
        Ui.Foreground(this);
    }
}
