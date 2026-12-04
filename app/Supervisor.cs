using System.Diagnostics;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;

namespace Unibridge.App;

enum ChildState { Stopped, Starting, Running, Backoff, Failed }

/// <summary>1つの子プロセス（redis・backend・画面）。落ちたら間を空けて起こし直す。</summary>
sealed class Child
{
    public required string Name { get; init; }
    public required string Label { get; init; }
    public required int Port { get; set; }
    public required Func<ProcessStartInfo> MakeStart { get; init; }
    public Child? DependsOn { get; init; }
    public ChildState State { get; set; } = ChildState.Stopped;
    public string Detail { get; set; } = "";
    /// <summary>この子の口を、このアプリが起こしたのではないプロセスが使っている（旧い環境のサーバーなど）</summary>
    public bool Foreign { get; set; }
    /// <summary>先に立っていたものをそのまま使っている（このアプリは起こしていない。止めるときも触らない）</summary>
    public bool Adopted { get; set; }
    public Process? Process { get; set; }
    public DateTime Since { get; set; } = DateTime.Now;
    public int Restarts { get; set; }
    public CancellationTokenSource? Loop { get; set; }
    public Task? LoopTask { get; set; }
}

sealed class StopCheck
{
    public bool CanStop { get; init; } = true;
    public List<string> Blockers { get; init; } = new();
}

/// <summary>redis → backend → 画面の順に起こして見張り、止めるときは backend の /api/lifecycle を使う。</summary>
sealed class Supervisor : IDisposable
{
    readonly AppConfig cfg;
    readonly JobObject job = new();
    readonly HttpClient http = new() { Timeout = TimeSpan.FromSeconds(10) };
    readonly object gate = new();
    /// <summary>backend に渡す Redis の接続先（同梱のを起こすなら 127.0.0.1、先に立っているものを使うならその場所）</summary>
    public string RedisHost { get; private set; } = "127.0.0.1";
    public Child Redis { get; }
    public Child Backend { get; }
    public Child Front { get; }
    public IReadOnlyList<Child> All { get; }
    public event Action? Changed;
    /// <summary>止めている最中（落ちても起こし直さない）</summary>
    volatile bool stopping;

    public Supervisor(AppConfig cfg)
    {
        this.cfg = cfg;
        Directory.CreateDirectory(cfg.LogDir);
        Redis = new Child { Name = "redis", Label = "Redis", Port = cfg.RedisPort, MakeStart = RedisStart };
        Backend = new Child { Name = "backend", Label = L.T("サーバー", "Server"), Port = cfg.BackendPort, MakeStart = BackendStart, DependsOn = Redis };
        Front = new Child { Name = "frontend", Label = L.T("画面", "Web UI"), Port = cfg.FrontPort, MakeStart = FrontStart, DependsOn = Backend };
        All = new[] { Redis, Backend, Front };
    }

    // ---- 起動の組み立て ----

    static string Cyg(string p)
    {
        // Redis（msys2 ビルド）の引数は Cygwin の形。C:\a\b → /cygdrive/c/a/b
        var full = Path.GetFullPath(p).Replace('\\', '/');
        return full.Length > 2 && full[1] == ':' ? "/cygdrive/" + char.ToLowerInvariant(full[0]) + full[2..] : full;
    }

    ProcessStartInfo Base(string exe, string cwd)
    {
        var psi = new ProcessStartInfo(exe)
        {
            WorkingDirectory = cwd,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        psi.Environment["PATH"] = Path.Combine(cfg.Root, "node") + ";" + Environment.GetEnvironmentVariable("PATH");
        return psi;
    }

    ProcessStartInfo RedisStart()
    {
        var dir = Path.Combine(cfg.Data, "redis");
        Directory.CreateDirectory(dir);
        var conf = Path.Combine(cfg.Data, "redis.conf");
        // BullMQ の仕事の列だけ。落ちて消えてよいので保存しない
        File.WriteAllText(conf,
            $"bind 127.0.0.1\nport {cfg.RedisPort}\ndir {dir.Replace('\\', '/')}\nappendonly no\nsave \"\"\n");
        var psi = Base(Path.Combine(cfg.Root, "redis", "redis-server.exe"), dir);
        psi.ArgumentList.Add(Cyg(conf));
        return psi;
    }

    ProcessStartInfo BackendStart()
    {
        var psi = Base(Path.Combine(cfg.Root, "node", "node.exe"), Path.Combine(cfg.Root, "packages", "backend"));
        psi.ArgumentList.Add("dist/index.js");
        psi.Environment["PORT"] = cfg.BackendPort.ToString();
        psi.Environment["REDIS_HOST"] = RedisHost;
        psi.Environment["REDIS_PORT"] = Redis.Port.ToString();
        if (cfg.Settings.RedisPassword is { Length: > 0 } rpw) psi.Environment["REDIS_PASSWORD"] = rpw;
        psi.Environment["UV_THREADPOOL_SIZE"] = "16";
        if (cfg.Settings.ProjectsRoot is { Length: > 0 } pr) psi.Environment["PROJECTS_ROOT"] = pr;
        if (cfg.Settings.UnityEditorPath is { Length: > 0 } ue) psi.Environment["UNITY_EDITOR_PATH"] = ue;
        if (cfg.IsolatedConfig)
        {
            psi.Environment["UNIBRIDGE_CONFIG_DIR"] = Path.Combine(cfg.Data, "config");
            psi.Environment["SCREENSHOT_DIR"] = Path.Combine(cfg.Data, "shots");
        }
        return psi;
    }

    ProcessStartInfo FrontStart()
    {
        var psi = Base(Path.Combine(cfg.Root, "node", "node.exe"), Path.Combine(cfg.Root, "frontend"));
        psi.ArgumentList.Add("server.js");
        psi.Environment["PORT"] = cfg.FrontPort.ToString();
        psi.Environment["HOSTNAME"] = "127.0.0.1";
        return psi;
    }

    // ---- 見張り ----

    void Notify() => Changed?.Invoke();

    void SetState(Child c, ChildState s, string detail = "")
    {
        c.State = s; c.Detail = detail; c.Since = DateTime.Now;
        Notify();
    }

    public void StartAll()
    {
        stopping = false;
        foreach (var c in All) StartLoop(c);
    }

    void StartLoop(Child c)
    {
        lock (gate)
        {
            if (c.LoopTask is { IsCompleted: false }) return;
            c.Loop = new CancellationTokenSource();
            var ct = c.Loop.Token;
            c.LoopTask = Task.Run(() => Run(c, ct));
        }
    }

    async Task Run(Child c, CancellationToken ct)
    {
        int delay = 1;
        try
        {
            while (!ct.IsCancellationRequested && !stopping)
            {
                if (c.DependsOn != null)
                {
                    while (c.DependsOn.State != ChildState.Running)
                    {
                        SetState(c, ChildState.Starting, L.T($"{c.DependsOn.Label}を待っています", $"waiting for {c.DependsOn.Label}"));
                        await Task.Delay(500, ct);
                    }
                }
                // 先に立っているものがあればそれを使う（Redis を事前に立てている場合・旧い環境のサーバーなど）。
                // 口が開いていても中身が違うもの（別のアプリ）なら、起こさずにそう言う（前は口が開いていれば「動いている」と見て、
                // 自分の子がすぐ落ちても緑のままだった）
                var ex = await Existing(c);
                if (ex == Existence.Verified)
                {
                    c.Foreign = false; c.Adopted = true;
                    var where = c == Redis ? $"{RedisHost}:{c.Port}" : $"127.0.0.1:{c.Port}";
                    SetState(c, ChildState.Running, L.T($"起動済みのものを使用: {where}", $"using the existing one: {where}"));
                    while (!ct.IsCancellationRequested && !stopping && await StillThere(c)) await Task.Delay(3000, ct);
                    c.Adopted = false;
                    if (ct.IsCancellationRequested || stopping) break;
                    SetState(c, ChildState.Starting, L.T("使用中のものが停止しました。再確認しています", "the one in use is gone; checking again"));
                    continue;
                }
                c.Adopted = false;
                if (ex == Existence.Conflict || ex == Existence.Unreachable)
                {
                    c.Foreign = ex == Existence.Conflict;
                    SetState(c, ChildState.Failed, ex == Existence.Conflict
                        ? L.T($"ポート {c.Port} は別のプロセスが使用中のため使えません", $"port {c.Port} is used by something else (not usable)")
                        : L.T($"設定した Redis（{RedisHost}:{c.Port}）に接続できません", $"cannot reach the configured Redis ({RedisHost}:{c.Port})"));
                    await Task.Delay(TimeSpan.FromSeconds(5), ct);
                    continue;
                }
                c.Foreign = false;
                var started = DateTime.Now;
                var log = Path.Combine(cfg.LogDir, c.Name + ".log");
                RotateLog(log);
                using var w = new StreamWriter(new FileStream(log, FileMode.Append, FileAccess.Write, FileShare.ReadWrite), new UTF8Encoding(false)) { AutoFlush = true };
                var wlock = new object();
                void Line(string? s) { if (s == null) return; lock (wlock) { try { w.WriteLine(s); } catch { } } }
                lock (wlock) w.WriteLine($"=== {DateTime.Now:yyyy-MM-dd HH:mm:ss} 起動 ===");

                Process p;
                try
                {
                    SetState(c, ChildState.Starting, L.T("起動中", "starting"));
                    p = new Process { StartInfo = c.MakeStart(), EnableRaisingEvents = true };
                    p.OutputDataReceived += (_, e) => Line(e.Data);
                    p.ErrorDataReceived += (_, e) => Line(e.Data);
                    p.Start();
                    if (!job.Assign(p)) Line("[tray] Job Object に入れられませんでした（トレイが落ちたとき子が残ります）");
                    p.BeginOutputReadLine();
                    p.BeginErrorReadLine();
                }
                catch (Exception e)
                {
                    Line("[tray] 起動できません: " + e.Message);
                    SetState(c, ChildState.Failed, e.Message);
                    await Task.Delay(TimeSpan.FromSeconds(Math.Min(delay, 30)), ct);
                    delay = Math.Min(delay * 2, 30);
                    continue;
                }
                c.Process = p;
                var exited = new TaskCompletionSource();
                p.Exited += (_, _) => exited.TrySetResult();
                if (p.HasExited) exited.TrySetResult();

                // 口が開くまで待つ（60 秒）
                var ready = false;
                var deadline = DateTime.Now.AddSeconds(60);
                while (!exited.Task.IsCompleted && DateTime.Now < deadline && !ct.IsCancellationRequested)
                {
                    if (await PortOpen(c.Port) && !p.HasExited) { ready = true; break; }
                    await Task.Delay(300, ct).ConfigureAwait(false);
                }
                if (ready) SetState(c, ChildState.Running, $"pid {p.Id}");
                else if (!exited.Task.IsCompleted && !ct.IsCancellationRequested)
                {
                    Line("[tray] 60 秒たっても口が開かないので起こし直します");
                    try { p.Kill(true); } catch { }
                }

                await Task.WhenAny(exited.Task, Task.Delay(Timeout.Infinite, ct)).ConfigureAwait(false);
                if (ct.IsCancellationRequested || stopping) break;
                int code = -1; try { code = p.ExitCode; } catch { }
                Line($"[tray] 終了しました（exit {code}）");
                // backend の exit 0 は「止まる口で閉じて終わった」。起こし直さない（更新のインストーラーと争わない）
                if (c == Backend && code == 0)
                {
                    SetState(c, ChildState.Stopped, L.T("外部から停止されました（「再起動」で起動できます）", "stopped from outside (use Restart to start it again)"));
                    break;
                }
                if (DateTime.Now - started > TimeSpan.FromSeconds(60)) delay = 1;
                c.Restarts++;
                SetState(c, ChildState.Backoff, L.T($"異常終了しました（exit {code}）。{delay} 秒後に再起動します", $"crashed (exit {code}); restarting in {delay}s"));
                await Task.Delay(TimeSpan.FromSeconds(delay), ct);
                delay = Math.Min(delay * 2, 30);
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception e) { SetState(c, ChildState.Failed, e.Message); }
    }

    static void RotateLog(string path)
    {
        try
        {
            var fi = new FileInfo(path);
            if (fi.Exists && fi.Length > 5_000_000)
            {
                var old = path + ".1";
                if (File.Exists(old)) File.Delete(old);
                File.Move(path, old);
            }
        }
        catch { }
    }

    enum Existence { None, Verified, Conflict, Unreachable }

    /// <summary>この子の口に、先に立っているものがあるか。Verified＝中身が合っていて使える／Conflict＝口は使われているが別物／Unreachable＝external の Redis に届かない</summary>
    async Task<Existence> Existing(Child c)
    {
        var s = cfg.Settings;
        if (c == Redis)
        {
            var pw = s.RedisPassword;
            if (s.RedisMode == "external")
            {
                RedisHost = string.IsNullOrWhiteSpace(s.RedisHost) ? "127.0.0.1" : s.RedisHost.Trim();
                c.Port = cfg.RedisPort;
                return await RedisPing(RedisHost, c.Port, pw) ? Existence.Verified : Existence.Unreachable;
            }
            // auto: 設定の口 → 既定の 6379 の順に、立っている Redis を探す
            RedisHost = "127.0.0.1";
            var ports = new List<int> { cfg.RedisPort };
            if (cfg.RedisPort != 6379 && s.RedisPort == null) ports.Add(6379);
            foreach (var p in ports)
            {
                if (!await PortOpen(p)) continue;
                if (await RedisPing("127.0.0.1", p, pw)) { c.Port = p; return Existence.Verified; }
                if (p == cfg.RedisPort) { c.Port = p; return Existence.Conflict; }
            }
            c.Port = cfg.RedisPort;
            return Existence.None;
        }
        if (!await PortOpen(c.Port)) return Existence.None;
        return await HttpAlive(c) ? Existence.Verified : Existence.Conflict;
    }

    async Task<bool> StillThere(Child c) => c == Redis ? await RedisPing(RedisHost, c.Port, cfg.Settings.RedisPassword) : await HttpAlive(c);

    async Task<bool> HttpAlive(Child c)
    {
        try
        {
            using var res = await http.GetAsync($"http://127.0.0.1:{c.Port}" + (c == Backend ? "/health" : "/"));
            // backend は /health が ok のものだけ。画面は何かが答えれば（Next の 404 でも）使えるものとみなす
            return c == Backend ? res.IsSuccessStatusCode : true;
        }
        catch { return false; }
    }

    static async Task<bool> RedisPing(string host, int port, string? password)
    {
        try
        {
            using var t = new TcpClient();
            using var cts = new CancellationTokenSource(1500);
            await t.ConnectAsync(host, port, cts.Token);
            var st = t.GetStream();
            async Task<string> Cmd(params string[] a)
            {
                var sb = new StringBuilder($"*{a.Length}\r\n");
                foreach (var x in a) sb.Append($"${Encoding.UTF8.GetByteCount(x)}\r\n{x}\r\n");
                await st.WriteAsync(Encoding.UTF8.GetBytes(sb.ToString()), cts.Token);
                var buf = new byte[256];
                var n = await st.ReadAsync(buf, cts.Token);
                return Encoding.ASCII.GetString(buf, 0, n);
            }
            if (!string.IsNullOrEmpty(password) && !(await Cmd("AUTH", password)).StartsWith("+OK")) return false;
            return (await Cmd("PING")).StartsWith("+PONG");
        }
        catch { return false; }
    }

    static async Task<bool> PortOpen(int port)
    {
        try
        {
            using var t = new TcpClient();
            using var cts = new CancellationTokenSource(500);
            await t.ConnectAsync(IPAddress.Loopback, port, cts.Token);
            return true;
        }
        catch { return false; }
    }

    // ---- 止める ----

    readonly object tlock = new();
    /// <summary>トレイ自身の記録（logs\tray.log）</summary>
    void TrayLog(string s)
    {
        lock (tlock)
        {
            try
            {
                var f = Path.Combine(cfg.LogDir, "tray.log");
                RotateLog(f);
                File.AppendAllText(f, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {s}\n", new UTF8Encoding(false));
            }
            catch { }
        }
    }

    HttpRequestMessage Lifecycle(HttpMethod m, string path, string? body = null)
    {
        var req = new HttpRequestMessage(m, $"http://127.0.0.1:{cfg.BackendPort}/api/lifecycle/{path}");
        req.Headers.Add("X-Unibridge-Lifecycle", "1");
        if (body != null) req.Content = new StringContent(body, Encoding.UTF8, "application/json");
        return req;
    }

    /// <summary>今止めてよいか。backend が動いていなければ止めてよい。</summary>
    public async Task<StopCheck> CanStop()
    {
        // 先に立っていたサーバーを使っているときは、止めるのは自分の子だけ。サーバーの仕事は確かめない
        if (Backend.State != ChildState.Running || Backend.Adopted) return new StopCheck();
        try
        {
            using var res = await http.SendAsync(Lifecycle(HttpMethod.Get, "can-stop"));
            var json = JsonDocument.Parse(await res.Content.ReadAsStringAsync());
            var sc = new StopCheck { CanStop = json.RootElement.TryGetProperty("canStop", out var cs) && cs.GetBoolean() };
            if (json.RootElement.TryGetProperty("blockers", out var bl) && bl.ValueKind == JsonValueKind.Array)
                foreach (var b in bl.EnumerateArray())
                    sc.Blockers.Add(b.ValueKind == JsonValueKind.String ? b.GetString()! : b.ToString());
            return sc;
        }
        catch (Exception e)
        {
            // 聞けないときは止めてよいとは言えないが、止める道は塞がない（backend が固まっていても終われるように）
            return new StopCheck { CanStop = false, Blockers = { L.T("サーバーに問い合わせできませんでした: ", "Could not ask the server: ") + e.Message } };
        }
    }

    /// <summary>
    /// 全部止める。backend には /stop を頼んで（Unity の常駐を閉じてから終わる）消えるのを待ち、待ちきれなければ落とす。
    /// 最後に redis。force のときは仕事中でも止める。
    /// </summary>
    public async Task StopAll(bool force)
    {
        stopping = true;
        TrayLog($"止めます（force={force}）");
        foreach (var c in All) c.Loop?.Cancel();
        // 画面は閉じるだけ
        Kill(Front);
        if (Backend.Process is { HasExited: false } bp)
        {
            try
            {
                using var res = await http.SendAsync(Lifecycle(HttpMethod.Post, "stop", force ? "{\"force\":true}" : "{}"));
                if (!res.IsSuccessStatusCode) throw new Exception("stop " + (int)res.StatusCode);
                // Unity を閉じる間（数秒〜）待つ。長く待っても消えなければ落とす
                var sw = Stopwatch.StartNew();
                await Task.WhenAny(bp.WaitForExitAsync(), Task.Delay(TimeSpan.FromSeconds(90)));
                TrayLog(bp.HasExited ? $"サーバーが自分で終わりました（{sw.Elapsed.TotalSeconds:0.0} 秒、exit {bp.ExitCode}）" : "サーバーが 90 秒たっても終わらないので落とします");
            }
            catch (Exception e) { TrayLog("サーバーの /stop が通りませんでした: " + e.Message); }
            Kill(Backend);
        }
        if (Redis.Process is { HasExited: false } rp)
        {
            await RedisShutdown();
            await Task.WhenAny(rp.WaitForExitAsync(), Task.Delay(TimeSpan.FromSeconds(10)));
            TrayLog(rp.HasExited ? "Redis が終わりました" : "Redis が 10 秒たっても終わらないので落とします");
            Kill(Redis);
        }
        foreach (var c in All) { if (c.LoopTask != null) await Task.WhenAny(c.LoopTask, Task.Delay(3000)); SetState(c, ChildState.Stopped); }
    }

    async Task RedisShutdown()
    {
        try
        {
            using var t = new TcpClient();
            await t.ConnectAsync(IPAddress.Loopback, cfg.RedisPort);
            var b = Encoding.ASCII.GetBytes("*2\r\n$8\r\nSHUTDOWN\r\n$6\r\nNOSAVE\r\n");
            await t.GetStream().WriteAsync(b);
            await Task.Delay(500);
        }
        catch { }
    }

    static void Kill(Child c)
    {
        try { if (c.Process is { HasExited: false } p) p.Kill(true); } catch { }
    }

    /// <summary>止めてから起こし直す</summary>
    public async Task Restart(bool force)
    {
        await StopAll(force);
        StartAll();
    }

    public void Dispose()
    {
        stopping = true;
        foreach (var c in All) c.Loop?.Cancel();
        job.Dispose(); // Job Object が閉じ、残っている子は全部終わる
    }
}
