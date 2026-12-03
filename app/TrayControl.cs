using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;

namespace Unibridge.App;

/// <summary>
/// 動いているトレイへの頼み口（名前付きパイプ。同じユーザーだけ）。
///   unibridge-tray.exe --quit [--force] / --restart [--force]
/// 戻り値: 0 = 頼みが通った　2 = 仕事中で止めなかった　1 = トレイが見つからない・失敗
///         3 = 同じ口のトレイは動いているが、別の場所に入ったもの（--only-this-root のとき。止めない）
/// --only-this-root: 頼む側と同じ場所（--root）から動いているトレイにだけ頼む。インストーラーが使う
///   （別の場所に入った unibridge が同じ口で動いていても、入れ替えるファイルとは関係ないので止めない）
/// </summary>
static class TrayControl
{
    public static string PipeName(AppConfig cfg) => $"unibridge-tray-{cfg.BackendPort}";

    public static void Serve(AppConfig cfg, Func<string, Task<string>> handler)
    {
        _ = Task.Run(async () =>
        {
            while (true)
            {
                try
                {
                    // 同じユーザーの SID だけに許す（CurrentUserOnly は、管理者の昇格したセッション＝ssh やインストーラーからだと所有者が違って弾かれる）
                    var acl = new PipeSecurity();
                    acl.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User!, PipeAccessRights.ReadWrite, AccessControlType.Allow));
                    using var s = NamedPipeServerStreamAcl.Create(PipeName(cfg), PipeDirection.InOut, 1,
                        PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 0, 0, acl);
                    await s.WaitForConnectionAsync();
                    using var r = new StreamReader(s, Encoding.UTF8, false, 256, true);
                    var line = (await r.ReadLineAsync())?.Trim() ?? "";
                    // 「命令\t場所」なら、その場所から動いているときだけ受ける
                    var tab = line.IndexOf('\t');
                    var cmd = tab < 0 ? line : line[..tab];
                    var onlyRoot = tab < 0 ? null : line[(tab + 1)..];
                    string res = onlyRoot != null && !SameDir(onlyRoot, cfg.Root) ? "other-root " + cfg.Root : cmd is "quit" or "quit-force" or "restart" or "restart-force" || cmd.StartsWith("settings") ? await handler(cmd) : "unknown command";
                    var b = Encoding.UTF8.GetBytes(res + "\n");
                    await s.WriteAsync(b);
                    await s.FlushAsync();
                }
                catch { await Task.Delay(500); }
            }
        });
    }

    static bool SameDir(string a, string b) =>
        string.Equals(Path.GetFullPath(a).TrimEnd('\\'), Path.GetFullPath(b).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);

    public static int Send(AppConfig cfg, string cmd, bool onlyThisRoot = false)
    {
        if (onlyThisRoot) cmd += "\t" + cfg.Root;
        try
        {
            using var c = new NamedPipeClientStream(".", PipeName(cfg), PipeDirection.InOut);
            c.Connect(3000);
            var b = Encoding.UTF8.GetBytes(cmd + "\n");
            c.Write(b); c.Flush();
            using var r = new StreamReader(c, Encoding.UTF8);
            var res = r.ReadLine() ?? "";
            Console.Error.WriteLine(res);
            return res == "ok" ? 0 : res.StartsWith("blocked") ? 2 : res.StartsWith("other-root") ? 3 : 1;
        }
        catch { return 1; }
    }
}
