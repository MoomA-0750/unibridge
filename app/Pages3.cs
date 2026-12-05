using System.Text.Json;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Unibridge.App;

// ===== Tailscale serve（tailnet の中へ出す設定） =====
sealed class ServePage : PageBase
{
    readonly App app;
    readonly Window win;
    readonly StackPanel list = new() { Spacing = 8 };
    readonly TextBox log = LogBox();
    readonly ComboBox scheme = new() { MinWidth = 90 };
    readonly NumberBox port = new() { Value = 443, Minimum = 1, Maximum = 65535, SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Hidden, Width = 100 };
    readonly TextBox path = new() { Text = "/", Width = 140 };
    readonly TextBox target = new() { HorizontalAlignment = HorizontalAlignment.Stretch, PlaceholderText = "3000   /   http://127.0.0.1:3000" };
    readonly Button addBtn;

    sealed record Entry(string Host, int Port, bool Https, string Path, string Kind, string Target, bool Funnel);

    public ServePage(App app, Window win) : base("Tailscale serve")
    {
        this.app = app; this.win = win;
        Body.Children.Add(Ui.Text(L.S("PublishesALocalPortInsideYour"), 13, dim: true));
        Body.Children.Add(Ui.Text(L.S("CurrentlyServed"), 18, bold: true));
        Body.Children.Add(Card(list));
        Body.Children.Add(Btn(L.S("Refresh"), () => _ = Load()));

        scheme.Items.Add("https"); scheme.Items.Add("http"); scheme.SelectedIndex = 0;
        var row1 = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 12 };
        row1.Children.Add(new StackPanel { Spacing = 4, Children = { Ui.Text(L.S("Scheme"), 12, dim: true), scheme } });
        row1.Children.Add(new StackPanel { Spacing = 4, Children = { Ui.Text(L.S("Port"), 12, dim: true), port } });
        row1.Children.Add(new StackPanel { Spacing = 4, Children = { Ui.Text(L.S("Path"), 12, dim: true), path } });
        addBtn = Btn(L.S("Add"), () => _ = Add(), true);
        var row2 = new Grid { ColumnSpacing = 8 };
        row2.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row2.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var addCol = new StackPanel { VerticalAlignment = VerticalAlignment.Bottom, Children = { addBtn } };
        Grid.SetColumn(addCol, 1);
        row2.Children.Add(new StackPanel { Spacing = 4, Children = { Ui.Text(L.S("TargetPortURLOrFolder"), 12, dim: true), target } });
        row2.Children.Add(addCol);
        var preset = Btn(L.F("ServeTheUnibridgeUIOn443", app.Cfg.FrontPort), () =>
        {
            scheme.SelectedIndex = 0; port.Value = 443; path.Text = "/"; target.Text = app.Cfg.FrontPort.ToString();
        });
        var form = new StackPanel { Spacing = 10 };
        form.Children.Add(Ui.Text(L.S("Add"), 14, bold: true));
        form.Children.Add(row1); form.Children.Add(row2); form.Children.Add(preset);
        form.Children.Add(Ui.Text(L.S("AnExistingEntryOnTheSame"), 12, dim: true));
        Body.Children.Add(Card(form));
        Body.Children.Add(log);
        Loaded += (_, _) => _ = Load();
    }

    static string? Exe() => (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')
        .Concat(new[] { @"C:\Program Files\Tailscale", @"C:\Program Files (x86)\Tailscale" })
        .Select(d => { try { return Path.Combine(d.Trim('"'), "tailscale.exe"); } catch { return ""; } }).FirstOrDefault(File.Exists);

    async Task Load()
    {
        list.Children.Clear();
        var exe = Exe();
        addBtn.IsEnabled = exe != null;
        if (exe == null)
        {
            list.Children.Add(Ui.Text(L.S("TailscaleWasNotFoundYouCan"), 13, dim: true));
            return;
        }
        var lines = new List<string>();
        var code = await Ui.Run(exe, "serve status --json", s => lines.Add(s));
        var text = string.Join("\n", lines);
        if (code != 0) { list.Children.Add(Ui.Text(L.S("CouldNotReadTheStatus") + text, 13)); return; }
        List<Entry> entries;
        try { entries = Parse(text); }
        catch (Exception e) { list.Children.Add(Ui.Text(L.S("CouldNotReadTheStatus") + e.Message, 13)); return; }
        if (entries.Count == 0) { list.Children.Add(Ui.Text(L.S("NothingIsBeingServed"), 13, dim: true)); return; }
        foreach (var en in entries)
        {
            var url = $"{(en.Https ? "https" : "http")}://{en.Host}{(en.Port == (en.Https ? 443 : 80) ? "" : ":" + en.Port)}{en.Path}";
            var info = new StackPanel { Spacing = 2 };
            info.Children.Add(Ui.Text(url, 14, bold: true));
            info.Children.Add(Ui.Text("→ " + en.Target + (en.Funnel ? L.S("PublicOnTheInternetFunnel") : ""), 12, dim: !en.Funnel));
            var btns = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
            if (en.Kind != "tcp") btns.Children.Add(Btn(L.S("Open"), () => App.Launch(url)));
            btns.Children.Add(Btn(L.S("Remove"), () => _ = Remove(en)));
            var g = new Grid { ColumnSpacing = 12 };
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            Grid.SetColumn(btns, 1);
            g.Children.Add(info); g.Children.Add(btns);
            list.Children.Add(g);
        }
    }

    /// <summary>`tailscale serve status --json` を一覧にする（Web の取っ手・TCP の転送）</summary>
    static List<Entry> Parse(string json)
    {
        var l = new List<Entry>();
        if (string.IsNullOrWhiteSpace(json)) return l;
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        var funnel = new HashSet<string>();
        if (root.TryGetProperty("AllowFunnel", out var af) && af.ValueKind == JsonValueKind.Object)
            foreach (var p in af.EnumerateObject()) if (p.Value.ValueKind == JsonValueKind.True) funnel.Add(p.Name);
        var https = new HashSet<int>();
        if (root.TryGetProperty("TCP", out var tcp) && tcp.ValueKind == JsonValueKind.Object)
            foreach (var p in tcp.EnumerateObject())
            {
                if (!int.TryParse(p.Name, out var pn)) continue;
                if (p.Value.TryGetProperty("HTTPS", out var h) && h.ValueKind == JsonValueKind.True) https.Add(pn);
                else if (p.Value.TryGetProperty("TCPForward", out var f)) l.Add(new Entry("", pn, false, "", "tcp", "tcp → " + f.GetString(), false));
            }
        if (root.TryGetProperty("Web", out var web) && web.ValueKind == JsonValueKind.Object)
            foreach (var hp in web.EnumerateObject())
            {
                var i = hp.Name.LastIndexOf(':');
                if (i < 0 || !int.TryParse(hp.Name[(i + 1)..], out var pn)) continue;
                var host = hp.Name[..i];
                if (!hp.Value.TryGetProperty("Handlers", out var hs)) continue;
                foreach (var h in hs.EnumerateObject())
                {
                    var v = h.Value;
                    string kind, tgt;
                    if (v.TryGetProperty("Proxy", out var px)) { kind = "proxy"; tgt = px.GetString() ?? ""; }
                    else if (v.TryGetProperty("Path", out var pa)) { kind = "path"; tgt = L.S("FileFolder") + pa.GetString(); }
                    else if (v.TryGetProperty("ListSeparator", out var tx)) { kind = "text"; tgt = L.S("TextTargetPrefix") + tx.GetString(); }
                    else if (v.TryGetProperty("Redirect", out var rd)) { kind = "redirect"; tgt = "redirect " + rd.GetString(); }
                    else { kind = "?"; tgt = v.ToString(); }
                    l.Add(new Entry(host, pn, https.Contains(pn), h.Name, kind, tgt, funnel.Contains(hp.Name)));
                }
            }
        return l.OrderBy(e => e.Port).ThenBy(e => e.Path).ToList();
    }

    static string Flag(Entry e) => e.Kind == "tcp" ? $"--tcp={e.Port}" : e.Https ? $"--https={e.Port}" : $"--http={e.Port}";

    async Task Run(string args)
    {
        var exe = Exe();
        if (exe == null) return;
        Append(log, "> tailscale " + args);
        var code = await Ui.Run(exe, args, s => Append(log, s));
        Append(log, code == 0 ? "OK" : L.F("FailedExitCode", code));
        await Load();
    }

    async Task Add()
    {
        var t = target.Text.Trim();
        if (t.Length == 0) { Append(log, L.S("EnterATarget")); return; }
        if (t.Contains('"')) { Append(log, L.S("TheTargetCannotContainQuotes")); return; }
        var p = (int)port.Value;
        var pth = path.Text.Trim();
        if (pth.Length == 0) pth = "/";
        if (!pth.StartsWith('/')) pth = "/" + pth;
        var flag = (string)scheme.SelectedItem == "http" ? $"--http={p}" : $"--https={p}";
        var setPath = pth == "/" ? "" : $" --set-path={pth}";
        await Run($"serve --bg {flag}{setPath} \"{t}\"");
    }

    async Task Remove(Entry e)
    {
        var url = $"{e.Host}:{e.Port}{e.Path}";
        var ok = await ConfirmWindow.Ask(L.S("RemoveThisEntry"), url + "\n→ " + e.Target, L.S("Remove"), L.S("Cancel"));
        if (!ok) return;
        var setPath = e.Kind == "tcp" || e.Path == "/" ? "" : $" --set-path={e.Path}";
        await Run($"serve {Flag(e)}{setPath} off");
    }
}
