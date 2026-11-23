using System.Runtime.InteropServices;
using SD = System.Drawing;
using SDD = System.Drawing.Drawing2D;

namespace Unibridge.App;

/// <summary>
/// 通知領域のアイコン（Shell_NotifyIcon を直に呼ぶ。WinForms は WinUI と同じプロジェクトに入れられない）。
/// メニューは WinUI の窓 MenuWindow が出す。
/// </summary>
sealed class TrayIcon : IDisposable
{
    const uint WM_APP_TRAY = 0x8001, WM_LBUTTONUP = 0x202, WM_RBUTTONUP = 0x205, WM_LBUTTONDBLCLK = 0x203;
    const uint NIM_ADD = 0, NIM_MODIFY = 1, NIM_DELETE = 2, NIF_MESSAGE = 1, NIF_ICON = 2, NIF_TIP = 4;
    static readonly IntPtr HWND_MESSAGE = new(-3);

    readonly Dictionary<int, IntPtr> icons = new();
    readonly WndProc proc;
    readonly IntPtr hwnd;
    readonly uint taskbarCreated;
    NOTIFYICONDATA data;
    SD.Color current = SD.Color.Gray;
    string tip = "unibridge";

    /// <summary>右クリック・左クリック（物理ピクセルのカーソル位置）</summary>
    public event Action<int, int>? Menu;
    public event Action? Open;

    public TrayIcon()
    {
        proc = Proc;
        var cls = new WNDCLASS { lpfnWndProc = Marshal.GetFunctionPointerForDelegate(proc), hInstance = GetModuleHandle(null), lpszClassName = "UnibridgeTrayWnd" };
        RegisterClass(ref cls);
        // ★メッセージ専用の窓（HWND_MESSAGE）は「TaskbarCreated」の一斉送信を受け取れない。エクスプローラーが作り直されたあと
        //   アイコンが消えたままになっていた。見えない普通の窓（WS_POPUP）にする
        hwnd = CreateWindowEx(0, cls.lpszClassName, "unibridge-tray", 0x80000000, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, cls.hInstance, IntPtr.Zero);
        taskbarCreated = RegisterWindowMessage("TaskbarCreated");
        data = new NOTIFYICONDATA
        {
            cbSize = (uint)Marshal.SizeOf<NOTIFYICONDATA>(), hWnd = hwnd, uID = 1, uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP,
            uCallbackMessage = WM_APP_TRAY, hIcon = IconFor(SD.Color.Gray), szTip = tip, szInfo = "", szInfoTitle = "",
        };
        Shell_NotifyIcon(NIM_ADD, ref data);
    }

    IntPtr Proc(IntPtr h, uint msg, IntPtr w, IntPtr l)
    {
        if (msg == WM_APP_TRAY)
        {
            uint m = (uint)(l.ToInt64() & 0xFFFF);
            if (m is WM_LBUTTONUP or WM_RBUTTONUP) { GetCursorPos(out var pt); Menu?.Invoke(pt.x, pt.y); }
            else if (m == WM_LBUTTONDBLCLK) Open?.Invoke();
            return IntPtr.Zero;
        }
        if (msg == taskbarCreated) { Shell_NotifyIcon(NIM_ADD, ref data); return IntPtr.Zero; } // エクスプローラーが作り直されたとき
        return DefWindowProc(h, msg, w, l);
    }

    DateTime lastEnsure = DateTime.MinValue;

    /// <summary>アイコンが消えていたら付け直す（TaskbarCreated を取りこぼしたときの保険。10 秒に 1 回確かめる）</summary>
    public void Ensure()
    {
        if ((DateTime.Now - lastEnsure).TotalSeconds < 10) return;
        lastEnsure = DateTime.Now;
        if (!Shell_NotifyIcon(NIM_MODIFY, ref data)) Shell_NotifyIcon(NIM_ADD, ref data);
    }

    public void Set(SD.Color color, string tooltip)
    {
        tooltip = tooltip.Length > 120 ? tooltip[..120] : tooltip;
        if (color == current && tooltip == tip) return;
        current = color; tip = tooltip;
        data.hIcon = IconFor(color);
        data.szTip = tooltip;
        Shell_NotifyIcon(NIM_MODIFY, ref data);
    }

    IntPtr IconFor(SD.Color c)
    {
        if (icons.TryGetValue(c.ToArgb(), out var ic)) return ic;
        using var bmp = new SD.Bitmap(32, 32);
        using (var g = SD.Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SDD.SmoothingMode.AntiAlias;
            using var back = new SD.SolidBrush(SD.Color.FromArgb(30, 34, 44));
            g.FillEllipse(back, 1, 1, 30, 30);
            using var pen = new SD.Pen(SD.Color.White, 3f);
            g.DrawArc(pen, 6, 9, 20, 18, 180, 180); // 橋のアーチ
            using var dot = new SD.SolidBrush(c);
            g.FillEllipse(dot, 19, 1, 12, 12);
        }
        ic = bmp.GetHicon();
        icons[c.ToArgb()] = ic;
        return ic;
    }

    public void Dispose()
    {
        Shell_NotifyIcon(NIM_DELETE, ref data);
        if (hwnd != IntPtr.Zero) DestroyWindow(hwnd);
    }

    delegate IntPtr WndProc(IntPtr h, uint msg, IntPtr w, IntPtr l);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WNDCLASS
    {
        public uint style; public IntPtr lpfnWndProc; public int cbClsExtra, cbWndExtra; public IntPtr hInstance, hIcon, hCursor, hbrBackground;
        public string? lpszMenuName; public string lpszClassName;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct NOTIFYICONDATA
    {
        public uint cbSize; public IntPtr hWnd; public uint uID, uFlags, uCallbackMessage; public IntPtr hIcon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string szTip;
        public uint dwState, dwStateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string szInfo;
        public uint uVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string szInfoTitle;
        public uint dwInfoFlags; public Guid guidItem; public IntPtr hBalloonIcon;
    }

    [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern bool Shell_NotifyIcon(uint msg, ref NOTIFYICONDATA d);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClass(ref WNDCLASS c);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowEx(uint ex, string cls, string name, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
    [DllImport("user32.dll")] static extern IntPtr DefWindowProc(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterWindowMessage(string s);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string? name);
}
