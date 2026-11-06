# Unity を Windows の見えないデスクトップで起動する（Linux の xvfb-run の代わり）。
# ★BOM 付きの UTF-8 で保存する。Windows PowerShell 5.1 は BOM の無いファイルを ANSI として読み、
#   日本語の注釈が化けて中の C# が壊れた
#
# 使い方: powershell -NoProfile -ExecutionPolicy Bypass -File windows-hidden-desktop.ps1 <exe> [引数...]
#
# ★窓ありの Unity（アップロードなど）は、主窓を隠しても起動画面・進捗の窓・ツールの窓
#   （NDMF Console など）が本人の画面に出ていた。別のデスクトップに作った窓は、そのデスクトップに
#   切り替えない限りどこにも映らない。子のプロセス（シェーダーのコンパイラ等）も同じデスクトップに入る。
# - 標準入出力はこのスクリプトのものをそのまま渡す（backend は今までどおり読める）
# - このスクリプトが止められたら Unity も止まる（ジョブオブジェクトの KILL_ON_JOB_CLOSE）。常駐は除く（UNIBRIDGE_HIDDEN_RESIDENT=1）
# - ★Node から切り離して（detached）起動すると、コンソールの無い PowerShell は1行目も動かずに 0 で終わる。
#   常駐も切り離さずに起動する（GUI モードの常駐が「起動の途中で終わった」になっていた）
# - 終了コードは Unity のものを返す

# ★param() で受けない。受けると "-batchmode" のような Unity の引数を PowerShell が自分の引数として読もうとする
if ($args.Count -lt 1) { Write-Error "usage: windows-hidden-desktop.ps1 <exe> [args...]"; exit 2 }
$Exe = [string]$args[0]
$ArgList = @($args | Select-Object -Skip 1 | ForEach-Object { [string]$_ })

$ErrorActionPreference = "Stop"

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class UnibridgeHiddenDesktop {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct STARTUPINFO {
    public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public int LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public int ActiveProcessLimit;
    public UIntPtr Affinity; public int PriorityClass, SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct IO_COUNTERS { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation; public IO_COUNTERS IoInfo;
    public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
  }

  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr devmode, int flags, uint access, IntPtr sa);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags,
    IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int len);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumDesktopWindows(IntPtr desk, EnumProc proc, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc proc, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, StringBuilder l);

  const uint GENERIC_ALL = 0x10000000;
  const uint CREATE_SUSPENDED = 0x4;
  const uint CREATE_UNICODE_ENVIRONMENT = 0x400;
  const uint BELOW_NORMAL_PRIORITY_CLASS = 0x4000;
  const int STARTF_USESTDHANDLES = 0x100;
  const int JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;

  // 引数をコマンドラインの1語にする（Windows の CommandLineToArgvW と同じ規則で囲む）
  static string Quote(string a) {
    if (a.Length > 0 && a.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return a;
    var sb = new StringBuilder("\"");
    int bs = 0;
    foreach (char ch in a) {
      if (ch == '\\') { bs++; continue; }
      if (ch == '"') { sb.Append('\\', bs * 2 + 1); sb.Append('"'); bs = 0; continue; }
      sb.Append('\\', bs); bs = 0; sb.Append(ch);
    }
    sb.Append('\\', bs * 2); sb.Append('"');
    return sb.ToString();
  }

  const uint WM_GETTEXT = 0x000D;
  const uint BM_CLICK = 0x00F5;
  static string TextOf(IntPtr h) { var sb = new StringBuilder(4096); SendMessage(h, WM_GETTEXT, (IntPtr)4096, sb); return sb.ToString(); }

  // ★Input System のパッケージが入っていて Player Settings の入力が古いままのプロジェクトでは、窓ありの Unity が
  //   起動の途中で「native platform backends ... を有効にして再起動しますか」（Yes/No）を出して止まる。見えない
  //   デスクトップでは誰も押せず、アップロードが時間切れまで進まなかった（GUI モードの常駐も起動しなかった）。
  //   Yes は設定を書き換えて Unity を再起動するので、No（今のまま続ける）を押す。ほかの確認の窓には触らない
  static void AnswerKnownDialogs(IntPtr desk) {
    EnumDesktopWindows(desk, (h, l) => {
      var cls = new StringBuilder(64);
      GetClassName(h, cls, 64);
      if (cls.ToString() != "#32770") return true;
      bool inputBackends = false;
      IntPtr no = IntPtr.Zero;
      EnumChildWindows(h, (ch, l2) => {
        string t = TextOf(ch);
        if (t.Contains("native platform backends for the new input system")) inputBackends = true;
        if (t == "&No") no = ch;
        return true;
      }, IntPtr.Zero);
      if (inputBackends && no != IntPtr.Zero) {
        SendMessage(no, BM_CLICK, IntPtr.Zero, null);
        // 標準エラーは OEM のコードページで読まれ、日本語が化けたので英語で書く
        Console.Error.WriteLine("[unibridge] Answered No to the Input System dialog (enable native backends and restart)");
      }
      return true;
    }, IntPtr.Zero);
  }

  public static int Run(string desktop, string exe, string[] args) {
    // 同じ名前のデスクトップがあれば開き直す（CreateDesktop は既存なら開く）
    IntPtr hDesk = CreateDesktop(desktop, IntPtr.Zero, IntPtr.Zero, 0, GENERIC_ALL, IntPtr.Zero);
    if (hDesk == IntPtr.Zero) throw new Exception("CreateDesktop failed: " + Marshal.GetLastWin32Error());

    var cmd = new StringBuilder(Quote(exe));
    foreach (var a in args) { cmd.Append(' '); cmd.Append(Quote(a)); }

    var si = new STARTUPINFO();
    si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
    si.lpDesktop = desktop;
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = GetStdHandle(-10);
    si.hStdOutput = GetStdHandle(-11);
    si.hStdError = GetStdHandle(-12);

    PROCESS_INFORMATION pi;
    // アップロード・取り込みの Unity は「通常より下」で起こす（backend が UNIBRIDGE_UNITY_BELOW_NORMAL=1 を渡す）。
    // ビルドが全部のコアを使っても、同じ PC の backend・画面が CPU を取れるように。子（シェーダーのコンパイラなど）も受け継ぐ
    uint flags = CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT;
    if (Environment.GetEnvironmentVariable("UNIBRIDGE_UNITY_BELOW_NORMAL") == "1") flags |= BELOW_NORMAL_PRIORITY_CLASS;
    if (!CreateProcess(null, cmd, IntPtr.Zero, IntPtr.Zero, true, flags,
        IntPtr.Zero, null, ref si, out pi))
      throw new Exception("CreateProcess failed: " + Marshal.GetLastWin32Error());

    // このスクリプトが止められたら、Unity とその子も一緒に止める。
    // ★常駐（UNIBRIDGE_HIDDEN_RESIDENT=1）は止めない。backend が起動し直しても常駐の Unity は引き継ぐので、
    //   このスクリプトが backend と一緒に止まっても Unity は残す（Node のジョブは子の子を持たない）
    IntPtr job = IntPtr.Zero;
    if (Environment.GetEnvironmentVariable("UNIBRIDGE_HIDDEN_RESIDENT") != "1") {
      job = CreateJobObject(IntPtr.Zero, null);
      var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
      info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
      SetInformationJobObject(job, 9, ref info, Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)));
      AssignProcessToJobObject(job, pi.hProcess);
    }
    ResumeThread(pi.hThread);

    // 終わるまで待ちながら、見えないデスクトップに出た既知の確認の窓に答える
    while (WaitForSingleObject(pi.hProcess, 2000) != 0) {
      try { AnswerKnownDialogs(hDesk); } catch (Exception) { /* 窓が消えた途中など */ }
    }
    uint code;
    GetExitCodeProcess(pi.hProcess, out code);
    GC.KeepAlive(hDesk);
    GC.KeepAlive(job);
    return (int)code;
  }
}
"@

$code = [UnibridgeHiddenDesktop]::Run("unibridge-hidden", $Exe, $ArgList)
exit $code
