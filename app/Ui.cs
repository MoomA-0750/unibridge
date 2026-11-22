using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using System.Runtime.InteropServices;
using WinRT.Interop;

namespace Unibridge.App;

/// <summary>窓まわりの小さな道具</summary>
static class Ui
{
    public static SolidColorBrush Brush(Windows.UI.Color c) => new(c);
    public static readonly SolidColorBrush Transparent = new(Colors.Transparent);

    public static TextBlock Text(string s, double size = 14, bool bold = false, bool dim = false)
    {
        var t = new TextBlock { Text = s, FontSize = size, TextWrapping = TextWrapping.Wrap };
        if (bold) t.FontWeight = Microsoft.UI.Text.FontWeights.SemiBold;
        if (dim) t.Opacity = 0.7;
        return t;
    }

    public static double Scale(Window w) => GetDpiForWindow(WindowNative.GetWindowHandle(w)) / 96.0;

    public static void Foreground(Window w) => SetForegroundWindow(WindowNative.GetWindowHandle(w));

    /// <summary>フォルダを選ぶ</summary>
    public static async Task<string?> PickFolder(Window w)
    {
        var p = new Windows.Storage.Pickers.FolderPicker();
        InitializeWithWindow.Initialize(p, WindowNative.GetWindowHandle(w));
        p.FileTypeFilter.Add("*");
        var f = await p.PickSingleFolderAsync();
        return f?.Path;
    }

    public static async Task<string?> PickFile(Window w, params string[] exts)
    {
        var p = new Windows.Storage.Pickers.FileOpenPicker();
        InitializeWithWindow.Initialize(p, WindowNative.GetWindowHandle(w));
        foreach (var e in exts) p.FileTypeFilter.Add(e);
        var f = await p.PickSingleFileAsync();
        return f?.Path;
    }

    public static string Size(long b) =>
        b >= 1L << 30 ? $"{b / (double)(1L << 30):0.0} GB" :
        b >= 1L << 20 ? $"{b / (double)(1L << 20):0.0} MB" :
        b >= 1L << 10 ? $"{b / (double)(1L << 10):0} KB" : $"{b} B";

    /// <summary>外のコマンドを隠れて走らせ、出力を1行ずつ返す（終わりまで待つ）</summary>
    public static async Task<int> Run(string exe, string args, Action<string> line, string? cwd = null)
    {
        var psi = new System.Diagnostics.ProcessStartInfo(exe, args)
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = System.Text.Encoding.UTF8, StandardErrorEncoding = System.Text.Encoding.UTF8,
        };
        if (cwd != null) psi.WorkingDirectory = cwd;
        using var p = new System.Diagnostics.Process { StartInfo = psi, EnableRaisingEvents = true };
        var dq = Microsoft.UI.Dispatching.DispatcherQueue.GetForCurrentThread();
        void Emit(string? s) { if (s != null) dq.TryEnqueue(() => line(s)); }
        p.OutputDataReceived += (_, e) => Emit(e.Data);
        p.ErrorDataReceived += (_, e) => Emit(e.Data);
        try { p.Start(); } catch (Exception e) { line(e.Message); return -1; }
        p.BeginOutputReadLine(); p.BeginErrorReadLine();
        await p.WaitForExitAsync();
        return p.ExitCode;
    }

    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
}
