// L3（EditorWindowの配信）の判断材料を測るためのプローブ。**製品コードではない**。
//
// `plan.md` 5章の未検証5点と、`tasks.md` の「ShowModal / GUIモードのモーダル」を測る。
// UnibridgeProbe.cs と同じく、検証用プロジェクトの Assets/Editor/ に置いて
// -executeMethod で叩く使い捨てスクリプト。
//
// **ここだけは特定ツール名（NDMF / Modular Avatar / FaceEmo）を直接書いてよい。**
// 測る対象を名指しできなければ測定にならない。製品コードは plan.md 7章どおり書かない。
//
// 入口は3つ。**測りたいものの危険度で分けてある**:
//   RunStatic() … batchmodeで安全に測れるもの（列挙・静的な判別）。固まらない
//   RunGui()    … GUIモード。ウィンドウを実際に開いて入力を送る。EditorApplication.update で駒を進める
//   RunModal()  … ShowModal。**固まりうる**ので必ず別プロセスで、シェル側のタイムアウト付きで叩く
//
// 出力は UNIBRIDGE_PROBE_OUT へ1行ずつ追記する（途中で固まってもそこまでが残る）。

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using UnityEditor;
using UnityEditorInternal;
using UnityEngine;
using UnityEngine.UIElements;
using Debug = UnityEngine.Debug;

// ---------------------------------------------------------------- 測定用の自作ウィンドウ
//
// **他社ツールのウィンドウで入力の可否を測ると、届かなかった理由が
// 「仕組みが無い」のか「そのツール固有の事情」なのか分からない。**
// 押されたことを自分で数える最小のウィンドウを2つ用意して、
// IMGUI と UIToolkit の差だけを見る。

public class ProbeImguiWindow : EditorWindow
{
    public static int Clicks;
    public static int OnGuiCalls;
    public static readonly Rect ButtonRect = new Rect(20, 20, 200, 40);

    private void OnGUI()
    {
        OnGuiCalls++;
        if (GUI.Button(ButtonRect, "probe-imgui")) Clicks++;
    }
}

public class ProbeUiToolkitWindow : EditorWindow
{
    public static int Clicks;
    public static Button Btn;

    private void CreateGUI()
    {
        var b = new Button(() => { Clicks++; }) { text = "probe-uitk" };
        b.style.width = 200;
        b.style.height = 40;
        b.style.marginLeft = 20;
        b.style.marginTop = 20;
        rootVisualElement.Add(b);
        Btn = b;
    }
}


/// <summary>
/// ★インスペクタと**同じ構造**の対照。UIToolkitのパネルの中に IMGUIContainer を置き、
/// その中でIMGUIのボタンを描く。F22-5で測ったのは
/// 「HostView直下のOnGUI」と「純UIToolkit」の2つで、**この形は測っていなかった**。
/// </summary>
public class ProbeHybridWindow : EditorWindow
{
    public static int Clicks;
    public static int GuiCalls;
    public static readonly Rect ButtonRect = new Rect(20, 20, 200, 40);
    public static IMGUIContainer Container;

    private void CreateGUI()
    {
        var c = new IMGUIContainer(() =>
        {
            GuiCalls++;
            if (GUI.Button(ButtonRect, "probe-hybrid")) Clicks++;
        });
        c.style.flexGrow = 1;
        rootVisualElement.Add(c);
        Container = c;
    }
}

public static class UnibridgeProbeL3
{
    // 測る対象のパッケージ。**ここに名前を書いてよいのはプローブだけ**
    private static readonly string[] ToolAsmHints =
    {
        "nadena.dev.modular-avatar",
        "nadena.dev.ndmf",
        "face-emo", "suzuryg",
        "com.aoyon", "AvatarOptimizer", "anatawa12",
        "lilToon",
        "VRC.SDK3A", "VRC.SDK3", "VRCSDK",
    };

    private static string outPath;

    // ---------------------------------------------------------------- 基盤（UnibridgeProbe と同じ形）

    private static void W(string line)
    {
        try { File.AppendAllText(outPath, line + "\n", new UTF8Encoding(false)); }
        catch { }
        Debug.Log("[probeL3] " + line);
    }

    private static void Section(string name)
    {
        W("");
        W("################ " + name);
    }

    private static void Run(string name, Action body)
    {
        Section(name);
        var sw = Stopwatch.StartNew();
        try { body(); }
        catch (Exception e) { W("!! 例外: " + e.GetType().Name + ": " + e.Message); W("!! " + e.StackTrace); }
        sw.Stop();
        W("(所要 " + sw.ElapsedMilliseconds + "ms)");
    }

    private static void Open(string fallback)
    {
        var v = Environment.GetEnvironmentVariable("UNIBRIDGE_PROBE_OUT");
        outPath = string.IsNullOrEmpty(v) ? fallback : v;
    }

    private static bool IsToolAsm(string asmName)
    {
        return ToolAsmHints.Any(h => asmName.IndexOf(h, StringComparison.OrdinalIgnoreCase) >= 0);
    }

    // ================================================================ 入口1: 静的（batchmodeで安全）

    public static void RunStatic()
    {
        Open("/tmp/unibridge-probe-l3-static.txt");
        W("==== UnibridgeProbeL3.RunStatic " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " ====");
        W("isBatchMode = " + Application.isBatchMode + " / unity " + Application.unityVersion);

        Run("S15 EditorWindow の棚卸し", S15_WindowInventory);
        Run("S16 IMGUI か UIToolkit かを**静的に**判別する", S16_ImguiVsUiToolkit);
        Run("S17 ウィンドウを開く入口（MenuItem）と、引数を要求するもの", S17_HowWindowsOpen);

        W("");
        W("==== 完了 ====");
        EditorApplication.Exit(0);
    }

    // ---------------------------------------------------------------- S15

    private static List<Type> WindowTypes()
    {
        return TypeCache.GetTypesDerivedFrom<EditorWindow>()
            .Where(t => !t.IsAbstract && !t.IsGenericTypeDefinition)
            .OrderBy(t => t.Assembly.GetName().Name).ThenBy(t => t.FullName)
            .ToList();
    }

    private static void S15_WindowInventory()
    {
        var all = WindowTypes();
        W("  EditorWindow派生（abstract/generic除く） = " + all.Count + "件");

        var byAsm = all.GroupBy(t => t.Assembly.GetName().Name)
            .OrderByDescending(g => g.Count()).ToList();
        W("  アセンブリ別（上位12）:");
        foreach (var g in byAsm.Take(12)) W("    " + g.Count().ToString().PadLeft(4) + "  " + g.Key);

        var tool = all.Where(t => IsToolAsm(t.Assembly.GetName().Name)).ToList();
        W("  ★導入済みツール由来 = " + tool.Count + "件");
        foreach (var t in tool) W("      " + t.FullName + "   [" + t.Assembly.GetName().Name + "]");
    }

    // ---------------------------------------------------------------- S16

    private static void S16_ImguiVsUiToolkit()
    {
        // **OnGUI を自分で宣言していれば IMGUI、CreateGUI なら UIToolkit。**
        // 開かなくても分かるので、これは batchmode でも測れる
        const BindingFlags Decl = BindingFlags.Instance | BindingFlags.Public
                                  | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;

        var all = WindowTypes();
        int imgui = 0, uitk = 0, both = 0, neither = 0;
        var toolRows = new List<string>();

        foreach (var t in all)
        {
            Type onGuiOwner = OwnerOf(t, "OnGUI");
            Type createGuiOwner = OwnerOf(t, "CreateGUI");
            bool hasOnGui = onGuiOwner != null;
            bool hasCreateGui = createGuiOwner != null;
            if (hasOnGui && hasCreateGui) both++;
            else if (hasOnGui) imgui++;
            else if (hasCreateGui) uitk++;
            else neither++;

            if (IsToolAsm(t.Assembly.GetName().Name))
            {
                string kind = hasOnGui && hasCreateGui ? "両方"
                    : hasOnGui ? "IMGUI"
                    : hasCreateGui ? "UIToolkit" : "どちらも無し";
                string where = "";
                if (onGuiOwner != null && onGuiOwner != t) where += "  OnGUIは基底 " + onGuiOwner.Name;
                if (createGuiOwner != null && createGuiOwner != t) where += "  CreateGUIは基底 " + createGuiOwner.Name;
                toolRows.Add("      " + kind.PadRight(12) + t.FullName + where);
            }
        }

        W("  全体: IMGUIのみ=" + imgui + " / UIToolkitのみ=" + uitk
          + " / 両方=" + both + " / どちらも宣言なし=" + neither);
        W("  ★導入済みツール由来の内訳:");
        foreach (var r in toolRows) W(r);

        // plan.md 5章が根拠にしていた .uxml の数を数え直す
        var uxml = AssetDatabase.FindAssets("t:VisualTreeAsset")
            .Select(AssetDatabase.GUIDToAssetPath)
            .ToList();
        W("  .uxml（VisualTreeAsset）= " + uxml.Count + "件");
        foreach (var g in uxml.GroupBy(PackageOf).OrderByDescending(g => g.Count()).Take(10))
            W("      " + g.Count().ToString().PadLeft(4) + "  " + g.Key);
    }

    /// <summary>そのメソッドを**実際に宣言している型**を、基底を辿って返す（EditorWindow自身は除く）。</summary>
    private static Type OwnerOf(Type t, string method)
    {
        const BindingFlags Decl = BindingFlags.Instance | BindingFlags.Public
                                  | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
        for (Type c = t; c != null && c != typeof(EditorWindow); c = c.BaseType)
            if (c.GetMethod(method, Decl) != null) return c;
        return null;
    }

    private static string PackageOf(string path)
    {
        var parts = path.Split('/');
        if (parts.Length >= 2 && parts[0] == "Packages") return parts[1];
        if (parts.Length >= 2 && parts[0] == "Assets") return "Assets/" + parts[1];
        return path;
    }

    // ---------------------------------------------------------------- S17

    private static void S17_HowWindowsOpen()
    {
        // ウィンドウを開く MenuItem を探し、**その中身が引数を要求していないか**を見る。
        // plan.md が挙げた「FaceEmo の MainWindow.Initialize(launcherObjectPath) はDI前提」の裏取り。
        var opens = TypeCache.GetMethodsWithAttribute<MenuItem>()
            .Where(m => IsToolAsm(m.DeclaringType.Assembly.GetName().Name))
            .ToList();
        W("  導入済みツール由来の MenuItem = " + opens.Count + "件（うちウィンドウを開きそうなものを見る）");

        const BindingFlags Pub = BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly;
        foreach (var t in WindowTypes().Where(t => IsToolAsm(t.Assembly.GetName().Name)))
        {
            // 型自身が宣言している public インスタンスメソッドのうち、
            // 初期化っぽい名前で**引数を取るもの**を挙げる
            var init = t.GetMethods(Pub)
                .Where(m => m.Name.IndexOf("Init", StringComparison.OrdinalIgnoreCase) >= 0
                            || m.Name.IndexOf("Setup", StringComparison.OrdinalIgnoreCase) >= 0)
                .ToList();
            if (init.Count == 0) continue;
            W("    " + t.FullName);
            foreach (var m in init)
            {
                string ps = string.Join(", ", m.GetParameters().Select(p => p.ParameterType.Name + " " + p.Name));
                W("        " + m.Name + "(" + ps + ")"
                  + (m.GetParameters().Length > 0 ? "   ← ★引数が要る＝GetWindow だけでは足りない" : ""));
            }
        }

        // **.uxml が EditorWindow用なのか Inspector用なのか。**
        // plan.md 5章は .uxml の数を根拠に「主要ツールのUIはUIToolkit」と書いたが、
        // S16 の内訳と食い違う。誰が Load しているかを見る
        foreach (var asmName in new[] { "nadena.dev.modular-avatar.core.editor", "nadena.dev.ndmf" })
        {
            var asm = AppDomain.CurrentDomain.GetAssemblies()
                .FirstOrDefault(a => a.GetName().Name == asmName);
            if (asm == null) { W("    " + asmName + " が見つからない"); continue; }
            int editors = 0, windows = 0;
            foreach (var t in asm.GetTypes())
            {
                if (typeof(EditorWindow).IsAssignableFrom(t)) windows++;
                else if (typeof(Editor).IsAssignableFrom(t)) editors++;
            }
            W("    " + asmName + ": EditorWindow=" + windows + " / Editor(Inspector)=" + editors);
        }

        // コンストラクタに引数を要求する（＝ DI コンテナ経由でしか作れない）ものを探す
        W("  引数なしのコンストラクタを持たない EditorWindow:");
        int n = 0;
        foreach (var t in WindowTypes())
        {
            if (t.GetConstructor(Type.EmptyTypes) == null)
            {
                n++;
                if (n <= 20) W("      " + t.FullName + "   [" + t.Assembly.GetName().Name + "]");
            }
        }
        W("  = " + n + "件（0ならDIの心配は少なくとも**生成**の段では無い）");
    }

    // ================================================================ 入口2: GUIモード

    private static Queue<Action> plan;
    private static int guiTick;
    private static int waitTicks;
    private static int sentAtTick;
    private static readonly HashSet<string> reported = new HashSet<string>();
    private static ProbeImguiWindow imguiWin;
    private static ProbeUiToolkitWindow uitkWin;

    public static void RunGui()
    {
        Open("/tmp/unibridge-probe-l3-gui.txt");
        W("==== UnibridgeProbeL3.RunGui " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " ====");
        W("isBatchMode = " + Application.isBatchMode + "  ← Falseでなければこの測定は無意味");
        W("pixelsPerPoint = " + EditorGUIUtility.pixelsPerPoint);
        W("Screen.currentResolution = " + Screen.currentResolution);

        plan = new Queue<Action>();

        Step("G1 自作ウィンドウを2つ開く", () =>
        {
            ProbeImguiWindow.Clicks = 0; ProbeImguiWindow.OnGuiCalls = 0;
            ProbeUiToolkitWindow.Clicks = 0;
            imguiWin = EditorWindow.GetWindow<ProbeImguiWindow>(true, "probe-imgui", true);
            imguiWin.position = new Rect(100, 100, 400, 200);
            uitkWin = EditorWindow.GetWindow<ProbeUiToolkitWindow>(true, "probe-uitk", true);
            uitkWin.position = new Rect(560, 100, 400, 200);
            W("  開いた: imgui=" + (imguiWin != null) + " uitk=" + (uitkWin != null));
        });
        Wait(10);

        Step("G2 開いた直後の状態", () =>
        {
            Describe("imgui", imguiWin);
            Describe("uitk", uitkWin);
            W("  OnGUI 呼び出し回数（10tick後） = " + ProbeImguiWindow.OnGuiCalls);
            W("  UIToolkitのButton worldBound = "
              + (ProbeUiToolkitWindow.Btn != null ? ProbeUiToolkitWindow.Btn.worldBound.ToString() : "(null)"));
        });

        Step("G3 ★IMGUIウィンドウへ SendEvent（MouseDown+MouseUp）", () =>
        {
            sentAtTick = guiTick;
            SendClick(imguiWin, ProbeImguiWindow.ButtonRect.center);
            W("  送った直後の clicks = " + ProbeImguiWindow.Clicks
              + " / OnGUI回数 = " + ProbeImguiWindow.OnGuiCalls);
        });
        Watch("IMGUI", () => ProbeImguiWindow.Clicks);

        Step("G4 ★UIToolkitウィンドウへ SendEvent（MouseDown+MouseUp）", () =>
        {
            sentAtTick = guiTick;
            var b = ProbeUiToolkitWindow.Btn;
            Vector2 p = b != null ? b.worldBound.center : new Vector2(120, 40);
            W("  送り先（panel座標） = " + p);
            SendClick(uitkWin, p);
            W("  送った直後の clicks = " + ProbeUiToolkitWindow.Clicks);
        });
        Watch("UIToolkit", () => ProbeUiToolkitWindow.Clicks);

        Step("G5 UIToolkitへ Pointer系を直送する（SendEvent を通さないB案）", () =>
        {
            var b = ProbeUiToolkitWindow.Btn;
            if (b == null) { W("  Btnがnull。省略"); return; }
            int before = ProbeUiToolkitWindow.Clicks;

            // **GetPooled(Event) の可視性はバージョンで揺れる**ので反射で探す。
            // 見つからないこと自体も測定結果として書き出す
            foreach (var evtType in new[] { typeof(PointerDownEvent), typeof(PointerUpEvent) })
            {
                var mi = evtType.GetMethod("GetPooled",
                    BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static,
                    null, new[] { typeof(Event) }, null);
                if (mi == null) { W("  " + evtType.Name + ".GetPooled(Event) が無い"); continue; }
                var sysEvt = new Event
                {
                    type = evtType == typeof(PointerDownEvent) ? EventType.MouseDown : EventType.MouseUp,
                    mousePosition = b.worldBound.center,
                    button = 0,
                    clickCount = 1,
                };
                var evt = mi.Invoke(null, new object[] { sysEvt }) as EventBase;
                if (evt == null) { W("  " + evtType.Name + " を作れなかった"); continue; }
                evt.target = b;
                b.SendEvent(evt);
                W("  " + evtType.Name + " 直送（" + (mi.IsPublic ? "public" : "非public") + "）");
            }
            W("  ★VisualElement.SendEvent 直送の結果: " + before + " -> " + ProbeUiToolkitWindow.Clicks);
        });
        Wait(3);

        // ★plan.md の未検証点1そのもの。**メニューを探すのではなく GetWindow を直接試す**
        Step("G7 ツール由来の EditorWindow を GetWindow(type) で開けるか（32件全部）", G7_OpenAllToolWindows);
        Wait(20);
        Step("G7b 開いたものを測る（撮影はまだしない）", () =>
        {
            var open = Resources.FindObjectsOfTypeAll<EditorWindow>()
                .Where(w => IsToolAsm(w.GetType().Assembly.GetName().Name)).ToList();
            W("  実際に生きているツール由来のウィンドウ = " + open.Count + "件");
            foreach (var w in open.Take(8)) Describe("tool:" + w.GetType().Name, w);

            // **自作の最小ウィンドウで撮れても、本物で撮れなければ意味がない。**
            // IMGUI側とUIToolkit側を1つずつ実際に撮る
            foreach (var name in new[] { "SolverWindow", "ErrorReportWindow", "MainWindow" })
            {
                var w = open.FirstOrDefault(x => x.GetType().Name == name);
                if (w == null) { W("  " + name + " は開いていない"); continue; }
                W("  " + name + " は " + FiParent(w) + " に載っている（ドック中は撮ると落ちるので撮らない）");
            }
        });

        // **ここから先は abort しうる。** 一番小さい要求から試す
        // ドッキングしたウィンドウは**見えているタブしか描画面を持たない**。
        // 浮かせ直せば撮れるのかを確かめる
        Step("G7c ツールのウィンドウを閉じて、浮いた（utility）状態で開き直す", () =>
        {
            foreach (var w in Resources.FindObjectsOfTypeAll<EditorWindow>()
                         .Where(w => IsToolAsm(w.GetType().Assembly.GetName().Name)).ToList())
                try { w.Close(); } catch { }
        });
        Wait(10);
        Step("G7c2 2つだけ浮かせて開く", () =>
        {
            foreach (var name in new[] { "SolverWindow", "ErrorReportWindow" })
            {
                var t = WindowTypes().FirstOrDefault(x => x.Name == name);
                if (t == null) { W("  " + name + " の型が無い"); continue; }
                try
                {
                    var w = EditorWindow.GetWindow(t, true, name, true);   // utility = 浮いた窓
                    w.position = new Rect(200 + 420 * Array.IndexOf(new[] { "SolverWindow", "ErrorReportWindow" }, name),
                        150, 400, 300);
                    W("  " + name + " を浮かせて開いた: " + FiParent(w));
                }
                catch (Exception e) { W("  " + name + ": " + e.GetType().Name + ": " + Trim(e.Message)); }
            }
        });
        Wait(20);
        Step("G7d ★浮いたツールのウィンドウを GrabPixels で撮る", () =>
        {
            foreach (var w in Resources.FindObjectsOfTypeAll<EditorWindow>()
                         .Where(w => IsToolAsm(w.GetType().Assembly.GetName().Name)))
                GrabPixelsTest(w, "tool-" + w.GetType().Name);
        });

        // ★OSを通らない読み出しがあるか。**これがL3の生死を分ける**
        Step("G6y GUIView.GrabPixels（OSのキャプチャを通らない経路を探す）", () =>
        {
            GrabPixelsTest(uitkWin, "uitk");
            GrabPixelsTest(imguiWin, "imgui");
        });

        // ReadScreenPixel は**Unityごと落とす**ことが分かっている（F22-6）。
        // 既定では呼ばない。切り分けし直したいときだけ環境変数で有効にする
        Step("G6z ReadScreenPixel（既定では呼ばない）", () =>
        {
            if (Environment.GetEnvironmentVariable("UNIBRIDGE_PROBE_READSCREEN") != "1")
            {
                W("  UNIBRIDGE_PROBE_READSCREEN=1 でないので飛ばす（呼ぶとabortする）");
                return;
            }
            TryRead("tiny-0-0", new Vector2(0, 0), 4, 4);
        });

        Step("G6 ★ReadScreenPixel でウィンドウを読む（Retinaの対応を見る）", () => CaptureTest(uitkWin, "uitk"));
        Step("G6b IMGUI側も同じく", () => CaptureTest(imguiWin, "imgui"));

        Step("G8 後始末", () =>
        {
            foreach (var w in Resources.FindObjectsOfTypeAll<EditorWindow>()
                         .Where(w => IsToolAsm(w.GetType().Assembly.GetName().Name)
                                     || w is ProbeImguiWindow || w is ProbeUiToolkitWindow))
            {
                try { w.Close(); } catch (Exception e) { W("  閉じられず: " + w.GetType().Name + " " + e.Message); }
            }
        });
        Wait(5);

        EditorApplication.update += Pump;        EditorApplication.update += Pump;
        W("  （EditorApplication.update に乗せた。以降はtickごとに進む）");
    }

    private static void Step(string name, Action a)
    {
        plan.Enqueue(() => { Section(name + "  [tick " + guiTick + "]"); a(); });
    }

    private static void Wait(int ticks)
    {
        plan.Enqueue(() => { waitTicks = ticks; });
    }

    private static double waitUntil;

    /// <summary>tickの速さに依存しない待ち（外から観測する猶予を作るため）。</summary>
    private static void WaitSeconds(double sec)
    {
        plan.Enqueue(() => { waitUntil = EditorApplication.timeSinceStartup + sec; });
    }

    /// <summary>送ってから最大12tick、値が動くかを見る。**何tickかかったか**がL3の判断材料。</summary>
    private static void Watch(string label, Func<int> read)
    {
        for (int i = 1; i <= 12; i++)
        {
            int k = i;
            plan.Enqueue(() =>
            {
                int v = read();
                if (v > 0 && !reported.Contains(label))
                {
                    reported.Add(label);
                    W("  ★" + label + " が反応した: " + v + "（送信から " + (guiTick - sentAtTick) + " tick後）");
                }
                else if (k == 12 && !reported.Contains(label))
                    W("  ★" + label + " は12tick経っても反応しない（clicks=0）");
            });
        }
    }

    private static void Pump()
    {
        guiTick++;
        if (EditorApplication.timeSinceStartup < waitUntil) return;
        if (waitTicks > 0) { waitTicks--; return; }
        if (plan.Count == 0)
        {
            EditorApplication.update -= Pump;
            W("");
            W("==== 完了（tick " + guiTick + "） ====");
            EditorApplication.Exit(0);
            return;
        }
        var a = plan.Dequeue();
        try { a(); }
        catch (Exception e) { W("!! 例外: " + e.GetType().Name + ": " + e.Message); W("!! " + e.StackTrace); }
    }

    private static void Describe(string label, EditorWindow w)
    {
        if (w == null) { W("  " + label + " = null"); return; }
        W("  " + label + ": position=" + w.position
          + " hasFocus=" + w.hasFocus
          + " rootVisualElement.childCount=" + w.rootVisualElement.childCount
          + " layout=" + w.rootVisualElement.layout);
        var kids = w.rootVisualElement.Children().Select(c => c.GetType().Name).ToList();
        W("      root直下の要素: " + (kids.Count == 0 ? "(なし)" : string.Join(", ", kids)));
        var p = w.rootVisualElement.panel;
        W("      panel=" + (p == null ? "(null)" : p.contextType.ToString()));
    }

    private static void SendClick(EditorWindow w, Vector2 local)
    {
        if (w == null) { W("  ウィンドウがnull"); return; }
        w.Focus();
        var down = new Event { type = EventType.MouseDown, mousePosition = local, button = 0, clickCount = 1 };
        var up = new Event { type = EventType.MouseUp, mousePosition = local, button = 0, clickCount = 1 };
        W("  SendEvent(MouseDown@" + local + ") -> " + w.SendEvent(down));
        W("  SendEvent(MouseUp@" + local + ")   -> " + w.SendEvent(up));
    }

    private static void CaptureTest(EditorWindow w, string tag)
    {
        if (w == null) { W("  " + tag + ": null"); return; }
        w.Focus();
        w.Repaint();
        Rect r = w.position;                       // ポイント単位
        float ppp = EditorGUIUtility.pixelsPerPoint;
        int wp = Mathf.RoundToInt(r.width * ppp);
        int hp = Mathf.RoundToInt(r.height * ppp);
        W("  " + tag + ": position(点)=" + r + " ppp=" + ppp + " → ピクセル " + wp + "x" + hp);

        // **ポイントのまま渡した場合と、ピクセルに直した場合の両方を撮る。**
        // どちらが正しいかは撮れた絵を見ないと分からない
        if (Environment.GetEnvironmentVariable("UNIBRIDGE_PROBE_READSCREEN") == "1")
        {
            TryRead(tag + "-asis", new Vector2(r.x, r.y), Mathf.RoundToInt(r.width), Mathf.RoundToInt(r.height));
            TryRead(tag + "-scaled", new Vector2(r.x * ppp, r.y * ppp), wp, hp);
        }
        else W("      （ReadScreenPixel は abort するので飛ばす。F22-6）");
    }

    private static string FiParent(EditorWindow w)
    {
        var fi = typeof(EditorWindow).GetField("m_Parent", BindingFlags.Instance | BindingFlags.NonPublic);
        object p = fi == null ? null : fi.GetValue(w);
        return p == null ? "(m_Parent null)" : p.GetType().Name;
    }

    /// <summary>`EditorWindow.m_Parent`（GUIView）に、OSを通らずに読める口があるかを探す。</summary>
    private static void GrabPixelsTest(EditorWindow w, string tag)
    {
        if (w == null) { W("  " + tag + ": null"); return; }
        var fi = typeof(EditorWindow).GetField("m_Parent",
            BindingFlags.Instance | BindingFlags.NonPublic);
        if (fi == null) { W("  EditorWindow.m_Parent というフィールドが無い"); return; }
        object parent = fi.GetValue(w);
        if (parent == null) { W("  " + tag + ": m_Parent が null"); return; }
        Type pt = parent.GetType();
        W("  " + tag + ": m_Parent = " + pt.FullName);

        // どんな口があるのか、まず並べる
        var cands = pt.GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)
            .Where(m => m.Name.IndexOf("Grab", StringComparison.OrdinalIgnoreCase) >= 0
                        || m.Name.IndexOf("Capture", StringComparison.OrdinalIgnoreCase) >= 0
                        || m.Name.IndexOf("RepaintImmediately", StringComparison.OrdinalIgnoreCase) >= 0)
            .ToList();
        foreach (var m in cands)
            W("      候補: " + m.Name + "(" + string.Join(", ",
                m.GetParameters().Select(x => x.ParameterType.Name)) + ")");
        if (cands.Count == 0) W("      （Grab/Capture っぽいメソッドは無い）");

        var grab = pt.GetMethod("GrabPixels",
            BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic,
            null, new[] { typeof(RenderTexture), typeof(Rect) }, null);
        if (grab == null) { W("      ★GrabPixels(RenderTexture, Rect) は無い"); return; }

        Rect r = w.position;
        float ppp = EditorGUIUtility.pixelsPerPoint;
        int wp = Mathf.RoundToInt(r.width * ppp), hp = Mathf.RoundToInt(r.height * ppp);
        var rt = new RenderTexture(wp, hp, 0, RenderTextureFormat.ARGB32);
        try
        {
            // **Repaint() は予約するだけ。** 同じ呼び出しの中で読むなら即時描画が要る
            var now = pt.GetMethod("RepaintImmediately",
                BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic,
                null, Type.EmptyTypes, null);
            if (now != null) { now.Invoke(parent, null); W("      RepaintImmediately() を先に呼んだ"); }
            else w.Repaint();
            grab.Invoke(parent, new object[] { rt, new Rect(0, 0, r.width, r.height) });
            var prev = RenderTexture.active;
            RenderTexture.active = rt;
            var tex = new Texture2D(wp, hp, TextureFormat.RGBA32, false);
            tex.ReadPixels(new Rect(0, 0, wp, hp), 0, 0);
            tex.Apply();
            RenderTexture.active = prev;
            // **先頭2万画素だけ見るのは間違いだった**（GetPixelsは下から。空の下端を数えていた）
            int distinct = tex.GetPixels().Select(c => (c.r, c.g, c.b)).Distinct().Count();
            string dir = Environment.GetEnvironmentVariable("UNIBRIDGE_PROBE_SHOTS") ?? "/tmp";
            string path = Path.Combine(dir, "l3-grab-" + tag + ".png");
            File.WriteAllBytes(path, tex.EncodeToPNG());
            UnityEngine.Object.DestroyImmediate(tex);
            W("      ★GrabPixels 成功: " + wp + "x" + hp + " 色数(先頭2万)=" + distinct + " → " + path);
        }
        catch (Exception e)
        {
            var inner = e.InnerException ?? e;
            W("      ★GrabPixels 例外: " + inner.GetType().Name + ": " + Trim(inner.Message));
        }
        finally { UnityEngine.Object.DestroyImmediate(rt); }
    }

    private static void TryRead(string tag, Vector2 pos, int width, int height)
    {
        try
        {
            Color[] px = InternalEditorUtility.ReadScreenPixel(pos, width, height);
            if (px == null) { W("      " + tag + ": null が返った"); return; }
            int distinct = px.Take(20000).Select(c => (c.r, c.g, c.b)).Distinct().Count();
            var tex = new Texture2D(width, height, TextureFormat.RGBA32, false);
            tex.SetPixels(px);
            tex.Apply();
            string dir = Environment.GetEnvironmentVariable("UNIBRIDGE_PROBE_SHOTS") ?? "/tmp";
            string path = Path.Combine(dir, "l3-" + tag + ".png");
            File.WriteAllBytes(path, tex.EncodeToPNG());
            UnityEngine.Object.DestroyImmediate(tex);
            W("      " + tag + ": " + px.Length + "px 要求" + width + "x" + height
              + " 色数(先頭2万)=" + distinct + " → " + path);
        }
        catch (Exception e)
        {
            W("      " + tag + ": 例外 " + e.GetType().Name + ": " + e.Message);
        }
    }

    private static void G7_OpenAllToolWindows()
    {
        int ok = 0, failed = 0;
        foreach (var t in WindowTypes().Where(t => IsToolAsm(t.Assembly.GetName().Name)))
        {
            try
            {
                var w = EditorWindow.GetWindow(t, false, t.Name, false);
                if (w == null) { W("    × " + t.Name + ": null が返った"); failed++; continue; }
                ok++;
                W("    ○ " + t.Name);
            }
            catch (Exception e)
            {
                failed++;
                string msg = e.InnerException != null ? e.InnerException.Message : e.Message;
                string kind = (e.InnerException ?? e).GetType().Name;
                W("    × " + t.Name + ": " + kind + ": " + Trim(msg));
            }
        }
        W("  ★GetWindow(type) だけで開けた = " + ok + " / 失敗 = " + failed);
    }

    private static string Trim(string s)
    {
        if (string.IsNullOrEmpty(s)) return "";
        s = s.Replace("\n", " / ");
        return s.Length > 140 ? s.Substring(0, 140) + "…" : s;
    }

    // ================================================================ 入口4: メニュー経由で開くとどうなるか

    // ★L2（メニュー実行）とL3（ウィンドウ配信）が噛み合うかの確認。
    // 型から GetWindow すると FaceEmo の MainWindow は Initialize(引数) が要る（F22-2）。
    // **ツール自身のメニュー項目こそ、その引数を組み立てている本人**のはず。
    // だとすれば L3 は「開く」を担当しなくてよく、「映して押す」だけで足りる
    public static void RunMenuOpen()
    {
        Open("/tmp/unibridge-probe-l3-menu.txt");
        W("==== UnibridgeProbeL3.RunMenuOpen " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " ====");
        W("isBatchMode = " + Application.isBatchMode + "  ← Falseでなければ意味がない");

        plan = new Queue<Action>();

        Step("M1 実行前に開いているツール由来のウィンドウ", () => DumpToolWindows("実行前"));

        // ★分かれ目の実験。
        // ツールが自分で開いたウィンドウはドックに載る＝撮れない（F22-8 / 単独タブでも落ちた）。
        // **先にこちらが「浮いた実体」を作っておけば、ツール側の GetWindow は
        // 新しく作らずそれを返すはず。**そうなら「初期化はツールに、置き場はこちらに」が成立する
        Step("M1b 先に ErrorReportWindow を浮かせて作っておく", () =>
        {
            var t = WindowTypes().FirstOrDefault(x => x.Name == "ErrorReportWindow");
            if (t == null) { W("  型が無い"); return; }
            var w = EditorWindow.GetWindow(t, true, "NDMF Console (先に作った)", false);
            W("  作った: parent=" + FiParent(w) + " position=" + w.position);
        });
        Wait(15);

        foreach (var path in new[] { "Tools/NDM Framework/Show NDMF Console" })
        {
            string p2 = path;
            Step("M2 " + p2 + " を実行", () =>
            {
                var logs = new List<string>();
                Application.LogCallback h = (c, st, t) =>
                {
                    if (t == LogType.Error || t == LogType.Exception)
                        if (logs.Count < 10) logs.Add("[" + t + "] " + Trim(c));
                };
                Application.logMessageReceived += h;
                bool enabled = false, ok = false;
                try { enabled = Menu.GetEnabled(p2); } catch { }
                try { ok = EditorApplication.ExecuteMenuItem(p2); }
                catch (Exception e) { W("  例外: " + e.GetType().Name + ": " + Trim(e.Message)); }
                Application.logMessageReceived -= h;
                W("  enabled=" + enabled + " execute=" + ok + " / エラーログ " + logs.Count + "件");
                foreach (var l in logs) W("      | " + l);
            });
            Wait(30);
            Step("M3 " + p2 + " の後の状態", () => DumpToolWindows("実行後"));
        }

        Step("M4 開いたウィンドウを撮ってみる（浮いているものだけ）", () =>
        {
            foreach (var w in Resources.FindObjectsOfTypeAll<EditorWindow>()
                         .Where(w => IsToolAsm(w.GetType().Assembly.GetName().Name)))
            {
                string parent = FiParent(w);
                W("  " + w.GetType().Name + " の親は " + parent);
                if (parent == "DockArea")
                {
                    // **F22-8で落ちたのはタブ29枚のうち「見えていない1枚」だった。**
                    // 1枚しか無い＝見えているドックでも落ちるのかを確かめる。
                    // ここが分かれ目: 「浮かせないと撮れない」なら、ツールが自分で開いた
                    // ウィンドウは撮れない（開き直すと初期化が失われる）
                    var fi = typeof(EditorWindow).GetField("m_Parent",
                        BindingFlags.Instance | BindingFlags.NonPublic);
                    object dock = fi.GetValue(w);
                    var panes = dock.GetType().GetProperty("m_Panes",
                        BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)
                        ?? dock.GetType().BaseType.GetProperty("m_Panes",
                            BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                    var panesF = dock.GetType().GetField("m_Panes",
                        BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                    object list = panes != null ? panes.GetValue(dock) : (panesF != null ? panesF.GetValue(dock) : null);
                    int count = -1;
                    if (list is System.Collections.ICollection c2) count = c2.Count;
                    var selF = dock.GetType().GetField("m_Selected",
                        BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                    W("      タブ数=" + count + " 選択中=" + (selF != null ? selF.GetValue(dock) : "?"));
                    W("      → このまま撮ってみる（落ちたらそれが答え）");
                }
                GrabPixelsTest(w, "menu-" + w.GetType().Name);
            }
        });

        Step("M5 後始末", () =>
        {
            foreach (var w in Resources.FindObjectsOfTypeAll<EditorWindow>()
                         .Where(w => IsToolAsm(w.GetType().Assembly.GetName().Name)).ToList())
                try { w.Close(); } catch { }
        });
        Wait(5);

        EditorApplication.update += Pump;
    }

    private static void DumpToolWindows(string label)
    {
        var open = Resources.FindObjectsOfTypeAll<EditorWindow>()
            .Where(w => IsToolAsm(w.GetType().Assembly.GetName().Name)).ToList();
        W("  " + label + ": ツール由来のウィンドウ " + open.Count + "件");
        foreach (var w in open)
            W("      " + w.GetType().Name + "  parent=" + FiParent(w)
              + " position=" + w.position + " title=" + w.titleContent.text);
    }

    // ================================================================ 入口3: モーダル（固まりうる）

    public static void RunModal()
    {
        Open("/tmp/unibridge-probe-l3-modal.txt");
        W("==== UnibridgeProbeL3.RunModal " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " ====");
        W("isBatchMode = " + Application.isBatchMode);

        // **保険を先に張る。** ShowModal が入れ子のイベントループを回すなら
        // update が生き続けるはずなので、そこから閉じられる。回らなければ固まる＝それが答え
        // **外さない。** 1回だけ外すと2つ目のモーダルに保険が無くなり、
        // 「ブロックした」のか「助けが居なかった」のか区別できなくなる（最初の測定でやった）
        int ticks = 0;
        int lastClose = 0;
        EditorApplication.update += () =>
        {
            ticks++;
            if (ticks - lastClose < 40) return;
            var w = Resources.FindObjectsOfTypeAll<ProbeImguiWindow>().FirstOrDefault();
            // **窓が見つからなくても鼓動だけは書く。**
            // ネイティブのダイアログ中に update が回るのかを、閉じられるかとは別に知りたい
            if (w == null) { lastClose = ticks; W("  [鼓動] tick " + ticks + "（閉じられる窓は無い）"); return; }
            lastClose = ticks;
            W("  [保険] tick " + ticks + " で開いたままのモーダルを閉じる");
            w.Close();
        };

        Run("S18 EditorWindow.ShowModal（返るか固まるか）", () =>
        {
            var w = ScriptableObject.CreateInstance<ProbeImguiWindow>();
            w.titleContent = new GUIContent("probe-modal");
            w.position = new Rect(200, 200, 300, 150);
            var sw = Stopwatch.StartNew();
            W("  ShowModal を呼ぶ（固まったらここで止まる）…");
            w.ShowModal();
            sw.Stop();
            W("  ★ShowModal から返った（" + sw.ElapsedMilliseconds + "ms。この間に update が " + ticks + "回 回った）");
        });

        Run("S18b ShowModalUtility", () =>
        {
            var w = ScriptableObject.CreateInstance<ProbeImguiWindow>();
            w.titleContent = new GUIContent("probe-modal-utility");
            w.position = new Rect(200, 200, 300, 150);
            var sw = Stopwatch.StartNew();
            W("  ShowModalUtility を呼ぶ…");
            w.ShowModalUtility();
            sw.Stop();
            W("  ★ShowModalUtility から返った（" + sw.ElapsedMilliseconds + "ms。update 累計 " + ticks + "回）");
            try { w.Close(); } catch { }
        });

        Run("S18c GUIモードでの DisplayDialog（F13はbatchmodeでの話）", () =>
        {
            var sw = Stopwatch.StartNew();
            W("  DisplayDialog を呼ぶ（GUIモードでは人が押すまで返らないはず）…");
            int before = ticks;
            bool r = EditorUtility.DisplayDialog("probeL3", "GUIモードでこれは返るか", "OK", "Cancel");
            sw.Stop();
            W("  ★DisplayDialog -> " + r + " (" + sw.ElapsedMilliseconds + "ms)");
            W("  　この間に update が回った回数 = " + (ticks - before)
              + "（0なら**保険を仕掛けても助からない**）");
        });

        W("");
        W("==== 完了（固まらずに返った） ====");
        EditorApplication.Exit(0);
    }

    // ================================================================ 入口5: インスペクタを浮かせて配信できるか

    // ★F24-3の検証。FaceEmoの入口は MenuItem ではなく **CustomEditor のボタン**だった。
    // インスペクタ自身も EditorWindow なので、**浮かせて撮って押せる**なら、
    // ツール名を一切知らずに種類Dへ到達できる（＝制約を守ったまま）。
    // 副産物として、独自インスペクタを持つツール全部が同じ導線に乗る。
    //
    // 2パスで測る:
    //   1回目 … クリック座標なしで撮るだけ。出てきたPNGを人が見てボタンの位置を決める
    //   2回目 … UNIBRIDGE_PROBE_CLICK="x,y"（**点**単位・ウィンドウローカル）で押す
    // これは製品での動き（人が絵を見て座標を返す）と同じ形にしてある。
    public static void RunInspector()
    {
        Open("/tmp/unibridge-probe-l3-inspector.txt");
        W("==== UnibridgeProbeL3.RunInspector " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " ====");
        W("isBatchMode = " + Application.isBatchMode + "  ← Falseでなければ意味がない");

        plan = new Queue<Action>();

        Step("N1 先に MainWindow を浮かせて作っておく（F24-4: Launch は FindObjectsOfTypeAll で拾う）", () =>
        {
            var t = WindowTypes().FirstOrDefault(
                x => x.Name == "MainWindow" && IsToolAsm(x.Assembly.GetName().Name));
            if (t == null) { W("  MainWindow 型が見つからない"); return; }
            W("  型 = " + t.FullName + " (" + t.Assembly.GetName().Name + ")");
            // **GetWindow ではなく CreateInstance + ShowUtility。**
            // GetWindow は既存のドック済み実体を拾ってしまうことがある
            var w = ScriptableObject.CreateInstance(t) as EditorWindow;
            if (w == null) { W("  CreateInstance が EditorWindow でない"); return; }
            w.titleContent = new GUIContent("(先に作った)");
            var su = t.GetMethod("ShowUtility", BindingFlags.Instance | BindingFlags.Public);
            if (su != null) su.Invoke(w, null); else w.ShowUtility();
            W("  作った: parent=" + FiParent(w) + " position=" + w.position);
        });
        Wait(5);

        Step("N2 FaceEmo/New Menu を実行（F24-1: シーンにGameObjectを作るだけのはず）", () =>
        {
            bool r = EditorApplication.ExecuteMenuItem("FaceEmo/New Menu");
            W("  execute=" + r);
        });
        Wait(5);

        Step("N3 作られたGameObjectを選択する", () =>
        {
            // ツール由来のアセンブリの Component を持つ GameObject を探す（型名は名指ししない）
            var go = UnityEngine.Object.FindObjectsOfType<GameObject>()
                .FirstOrDefault(g => g.GetComponents<Component>()
                    .Any(c => c != null && IsToolAsm(c.GetType().Assembly.GetName().Name)));
            if (go == null) { W("  ツール由来のComponentを持つGameObjectが無い"); return; }
            Selection.activeGameObject = go;
            W("  選択した: " + go.name);
            foreach (var c in go.GetComponents<Component>().Where(c => c != null))
                W("      Component: " + c.GetType().FullName);
        });
        Wait(5);

        Step("N4 インスペクタを**浮かせて**開く", () =>
        {
            var t = typeof(EditorWindow).Assembly.GetType("UnityEditor.InspectorWindow");
            if (t == null) { W("  UnityEditor.InspectorWindow が無い"); return; }
            var w = ScriptableObject.CreateInstance(t) as EditorWindow;
            if (w == null) { W("  CreateInstance に失敗"); return; }
            w.titleContent = new GUIContent("probe-inspector");
            w.ShowUtility();
            w.position = new Rect(80, 80, 420, 760);
            inspector = w;
            W("  parent=" + FiParent(w) + " position=" + w.position);
        });
        WaitSeconds(2.0);      // OnInspectorGUI が何度か回る猶予

        Step("N5 浮いたインスペクタを撮る", () =>
        {
            if (inspector == null) { W("  インスペクタが無い"); return; }
            W("  parent=" + FiParent(inspector) + " position=" + inspector.position);
            GrabPixelsTest(inspector, "inspector");
        });

        Step("N5b シーンに何が居るか（アバターが要るか判断するため）", () =>
        {
            foreach (var go in UnityEngine.SceneManagement.SceneManager.GetActiveScene().GetRootGameObjects())
            {
                var comps = string.Join(", ", go.GetComponents<Component>()
                    .Where(c => c != null).Select(c => c.GetType().Name));
                W("      root: " + go.name + "  [" + comps + "]");
            }
        });

        Step("N5c ターゲットアバターを差す（プローブ限定の近道。製品ではピッカーを配信して人が選ぶ）", () =>
        {
            if (Environment.GetEnvironmentVariable("UNIBRIDGE_PROBE_SETAVATAR") != "1")
            { W("  指定されていないので差さない"); return; }

            var desc = UnityEngine.Object.FindObjectsOfType<Component>()
                .FirstOrDefault(c => c != null && c.GetType().Name == "VRCAvatarDescriptor");
            if (desc == null) { W("  シーンに VRCAvatarDescriptor が無い"); return; }
            W("  見つけた: " + desc.gameObject.name);

            var launcher = UnityEngine.Object.FindObjectsOfType<Component>()
                .FirstOrDefault(c => c != null && c.GetType().Name == "FaceEmoLauncherComponent");
            if (launcher == null) { W("  FaceEmoLauncherComponent が無い"); return; }

            var so = new SerializedObject(launcher);
            var it = so.GetIterator();
            bool set = false;
            while (it.NextVisible(true))
            {
                if (it.propertyType != SerializedPropertyType.ObjectReference) continue;
                if (it.objectReferenceValue != null) continue;
                try
                {
                    it.objectReferenceValue = desc;
                    so.ApplyModifiedPropertiesWithoutUndo();
                    so.Update();
                    if (it.objectReferenceValue == desc)
                    { W("  ★差さった: プロパティ = " + it.propertyPath); set = true; break; }
                }
                catch (Exception e) { W("      " + it.propertyPath + ": " + e.GetType().Name); }
            }
            if (!set) W("  差せるObjectReferenceプロパティが無かった");
            if (inspector != null) inspector.Repaint();
        });
        WaitSeconds(2.0);

        Step("N5d アバターを差した後のインスペクタを撮る", () =>
        {
            GrabPixelsTest(inspector, "inspector-avatar");
        });

        Step("N6 指定座標を押す（UNIBRIDGE_PROBE_CLICK 未指定なら飛ばす）", () =>
        {
            var v = Environment.GetEnvironmentVariable("UNIBRIDGE_PROBE_CLICK");
            if (string.IsNullOrEmpty(v)) { W("  座標が指定されていないので押さない（1パス目）"); return; }
            var parts = v.Split(',');
            var at = new Vector2(float.Parse(parts[0]), float.Parse(parts[1]));
            W("  押す座標（点・ウィンドウローカル）= " + at);
            SendClick(inspector, at);
            sentAtTick = guiTick;
        });
        WaitSeconds(3.0);

        Step("N6a インスペクタの中身の実レイアウトを見る（座標の当てずっぽうをやめる）", () =>
        {
            if (inspector == null) { W("  無い"); return; }
            Describe("inspector", inspector);
            var root = inspector.rootVisualElement;
            W("      panel.visualTree.layout = " + (root.panel == null ? "(panel null)"
                : root.panel.visualTree.layout.ToString()));
            int n = 0;
            DumpTree(root, 0, ref n);
            W("      （要素 " + n + "件 まで出した）");

            // IMGUIContainer が本体。その worldBound の中心が正しい狙い所
            imgui = Find(root, e => e is IMGUIContainer && e.worldBound.height > 100);
            if (imgui == null) { W("      ★IMGUIContainer が見つからない"); return; }
            W("      ★IMGUIContainer worldBound = " + imgui.worldBound);
        });

        Step("N6b 対照: 自作IMGUI窓を同じ SendEvent で押す（F22-5の再現）", () =>
        {
            var w = ScriptableObject.CreateInstance<ProbeImguiWindow>();
            w.titleContent = new GUIContent("probe-control");
            w.ShowUtility();
            w.position = new Rect(600, 80, 300, 120);
            control = w;
            W("  parent=" + FiParent(w) + " OnGuiCalls=" + ProbeImguiWindow.OnGuiCalls);
        });
        Wait(10);

        Step("N6c 対照窓のボタンを押す", () =>
        {
            ProbeImguiWindow.Clicks = 0;
            var c = ProbeImguiWindow.ButtonRect.center;
            SendClick(control, c);
            W("  → Clicks=" + ProbeImguiWindow.Clicks + " OnGuiCalls=" + ProbeImguiWindow.OnGuiCalls);
        });
        Wait(10);
        Step("N6d 対照の結果", () =>
            W("  ★対照窓 Clicks=" + ProbeImguiWindow.Clicks
              + "（0なら送り方そのものが壊れている / 1以上ならインスペクタ固有の問題）"));

        // ★本命の切り分け: 実際にイベントを配っているのは EditorWindow ではなく
        // m_Parent（GUIView）のほう。**internal な GUIView.SendEvent を直に叩く。**
        Step("N6e インスペクタに GUIView.SendEvent で送る", () =>
        {
            var v = Environment.GetEnvironmentVariable("UNIBRIDGE_PROBE_CLICK");
            if (string.IsNullOrEmpty(v) || inspector == null) { W("  飛ばす"); return; }
            var parts = v.Split(',');
            var at = new Vector2(float.Parse(parts[0]), float.Parse(parts[1]));

            var fi = typeof(EditorWindow).GetField("m_Parent",
                BindingFlags.Instance | BindingFlags.NonPublic);
            object parent = fi == null ? null : fi.GetValue(inspector);
            if (parent == null) { W("  m_Parent が無い"); return; }

            // GUIView の SendEvent を、継承をたどって探す
            MethodInfo se = null;
            for (Type t = parent.GetType(); t != null && se == null; t = t.BaseType)
                se = t.GetMethod("SendEvent",
                    BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic
                    | BindingFlags.DeclaredOnly, null, new[] { typeof(Event) }, null);
            if (se == null) { W("  ★GUIView.SendEvent(Event) が見つからない"); return; }
            W("  見つけた: " + se.DeclaringType.FullName + "." + se.Name);

            inspector.Focus();
            foreach (var et in new[] { EventType.MouseDown, EventType.MouseUp })
            {
                var e = new Event { type = et, mousePosition = at, button = 0, clickCount = 1 };
                object r = se.Invoke(parent, new object[] { e });
                W("  GUIView.SendEvent(" + et + "@" + at + ") -> " + r);
            }
        });
        WaitSeconds(2.0);

        Step("N6f GUIView経由で送った後を撮る", () => GrabPixelsTest(inspector, "inspector-guiview"));

        // ★★決定的な対照: インスペクタと同じ「UIToolkitパネルの中のIMGUI」に、
        // 同じ3経路で送ってみる。ここが通ればインスペクタ固有、
        // ここも通らなければ**この構造そのものにイベントを送れない**が結論になる
        Step("N6x 対照2: UIToolkitパネル内IMGUI（インスペクタと同じ構造）を作る", () =>
        {
            var w = ScriptableObject.CreateInstance<ProbeHybridWindow>();
            w.titleContent = new GUIContent("probe-hybrid");
            w.ShowUtility();
            w.position = new Rect(600, 300, 300, 160);
            hybrid = w;
            W("  parent=" + FiParent(w) + " GuiCalls=" + ProbeHybridWindow.GuiCalls);
        });
        Wait(10);

        Step("N6y 対照2を3経路で押す", () =>
        {
            var at = ProbeHybridWindow.ButtonRect.center;
            W("  --- 経路A: EditorWindow.SendEvent");
            ProbeHybridWindow.Clicks = 0;
            SendClick(hybrid, at);
            W("      Clicks=" + ProbeHybridWindow.Clicks);

            W("  --- 経路B: GUIView.SendEvent");
            ProbeHybridWindow.Clicks = 0;
            var fi = typeof(EditorWindow).GetField("m_Parent",
                BindingFlags.Instance | BindingFlags.NonPublic);
            object parent = fi.GetValue(hybrid);
            MethodInfo se = null;
            for (Type t = parent.GetType(); t != null && se == null; t = t.BaseType)
                se = t.GetMethod("SendEvent", BindingFlags.Instance | BindingFlags.Public
                    | BindingFlags.NonPublic | BindingFlags.DeclaredOnly,
                    null, new[] { typeof(Event) }, null);
            if (se != null)
                foreach (var et in new[] { EventType.MouseDown, EventType.MouseUp })
                    W("      " + et + " -> " + se.Invoke(parent,
                        new object[] { new Event { type = et, mousePosition = at, button = 0, clickCount = 1 } }));
            W("      Clicks=" + ProbeHybridWindow.Clicks);

            W("  --- 経路C: IMGUIContainer.HandleIMGUIEvent");
            ProbeHybridWindow.Clicks = 0;
            var c = ProbeHybridWindow.Container;
            if (c == null) { W("      Container が null"); }
            else
            {
                var h = c.GetType().GetMethod("HandleIMGUIEvent",
                    BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic,
                    null, new[] { typeof(Event), typeof(bool) }, null);
                var wb = c.worldBound;
                var local = new Vector2(at.x - wb.x, at.y - wb.y);
                W("      worldBound=" + wb + " local=" + local);
                foreach (var et in new[] { EventType.MouseDown, EventType.MouseUp })
                    W("      " + et + " -> " + h.Invoke(c,
                        new object[] { new Event { type = et, mousePosition = local, button = 0, clickCount = 1 }, true }));
            }
            W("      Clicks=" + ProbeHybridWindow.Clicks);
        });
        Wait(12);
        Step("N6z 対照2の結果", () =>
            W("  ★UIToolkit内IMGUI: 累計 GuiCalls=" + ProbeHybridWindow.GuiCalls
              + " 最後の経路の Clicks=" + ProbeHybridWindow.Clicks));

        // ★UIToolkitのパネル越しではなく、**IMGUIContainer 本人に渡す**。
        // FaceEmoの独自インスペクタは IMGUIContainer の中のIMGUIなので、
        // ここに届けば「押せる」が成立する。IMGUIContainer は型なので**ツール名に依らない**
        Step("N6g IMGUIContainer に直接イベントを渡す", () =>
        {
            if (imgui == null) { W("  IMGUIContainer が無い"); return; }
            var t = imgui.GetType();
            foreach (var m in t.GetMethods(BindingFlags.Instance | BindingFlags.Public
                                           | BindingFlags.NonPublic)
                         .Where(m => m.Name.IndexOf("Handle", StringComparison.OrdinalIgnoreCase) >= 0
                                     || m.Name.IndexOf("DoIMGUI", StringComparison.OrdinalIgnoreCase) >= 0))
                W("      候補: " + m.DeclaringType.Name + "." + m.Name + "("
                  + string.Join(", ", m.GetParameters().Select(x => x.ParameterType.Name)) + ")");

            var wb = imgui.worldBound;
            var v = Environment.GetEnvironmentVariable("UNIBRIDGE_PROBE_CLICK");
            var parts = (string.IsNullOrEmpty(v) ? "60,480" : v).Split(',');
            var win = new Vector2(float.Parse(parts[0]), float.Parse(parts[1]));
            var local = new Vector2(win.x - wb.x, win.y - wb.y);   // IMGUIContainer ローカルへ
            W("      ウィンドウ座標 " + win + " → IMGUIContainerローカル " + local);

            var h = t.GetMethod("HandleIMGUIEvent",
                BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic,
                null, new[] { typeof(Event), typeof(bool) }, null);
            if (h == null) { W("      ★HandleIMGUIEvent(Event, bool) が無い"); return; }

            foreach (var et in new[] { EventType.MouseDown, EventType.MouseUp })
            {
                var e = new Event { type = et, mousePosition = local, button = 0, clickCount = 1 };
                object r = h.Invoke(imgui, new object[] { e, true });
                W("      HandleIMGUIEvent(" + et + ") -> " + r);
            }
            inspector.Repaint();
        });
        WaitSeconds(2.0);

        Step("N6h IMGUIContainer経由の後を撮る", () => GrabPixelsTest(inspector, "inspector-imgui"));

        // ★対照2が3経路とも通った以上、構造は無罪。残る容疑は**x座標**。
        // EditorGUILayout.Foldout は既定でラベルを押しても反応せず、矢印しか効かない。
        // 同じ行を左から掃いて、**どこが効くか**を実測で出す
        Step("N6i 同じ行(y)を左から掃いて、効く x を探す", () =>
        {
            if (inspector == null) return;
            var v = Environment.GetEnvironmentVariable("UNIBRIDGE_PROBE_CLICK");
            var parts = (string.IsNullOrEmpty(v) ? "60,480" : v).Split(',');
            float y = float.Parse(parts[1]);
            foreach (float x in new float[] { 8, 12, 16, 20, 24, 30, 40, 60, 100, 200 })
            {
                var at = new Vector2(x, y);
                bool d = inspector.SendEvent(new Event
                    { type = EventType.MouseDown, mousePosition = at, button = 0, clickCount = 1 });
                bool u = inspector.SendEvent(new Event
                    { type = EventType.MouseUp, mousePosition = at, button = 0, clickCount = 1 });
                W("      x=" + x + " y=" + y + " -> down=" + d + " up=" + u);
                if (d || u) { W("      ★ここが効いた: x=" + x); hitX = x; break; }
            }
            if (hitX < 0) W("      ★この行はどこを押しても効かなかった");
            inspector.Repaint();
        });
        WaitSeconds(2.0);

        Step("N6j 掃いた後を撮る（折りたたみが開いていれば絵が変わる）", () =>
            GrabPixelsTest(inspector, "inspector-sweep"));

        Step("N7 押した後に何が開いたか", () =>
        {
            DumpToolWindows("押した後");
            foreach (var w in Resources.FindObjectsOfTypeAll<EditorWindow>()
                         .Where(w => IsToolAsm(w.GetType().Assembly.GetName().Name)).ToList())
            {
                W("  --- " + w.GetType().Name + " parent=" + FiParent(w));
                if (FiParent(w) == "DockArea")
                {
                    W("      ドックに載っている → 撮ると落ちる（F23-1）ので撮らない");
                    continue;
                }
                GrabPixelsTest(w, "launched-" + w.GetType().Name);
            }
            // インスペクタ側も、押した後の見た目を撮っておく
            GrabPixelsTest(inspector, "inspector-after");
        });

        Step("N8 後始末", () =>
        {
            foreach (var w in Resources.FindObjectsOfTypeAll<EditorWindow>()
                         .Where(w => IsToolAsm(w.GetType().Assembly.GetName().Name)
                                     || w == inspector).ToList())
                try { w.Close(); } catch { }
        });
        Wait(5);

        EditorApplication.update += Pump;
    }


    private static VisualElement imgui;

    private static void DumpTree(VisualElement e, int depth, ref int n)
    {
        if (n > 60 || depth > 8) return;
        n++;
        W("      " + new string(' ', depth * 2) + "- " + e.GetType().Name
          + (string.IsNullOrEmpty(e.name) ? "" : " #" + e.name)
          + " world=" + e.worldBound);
        foreach (var c in e.Children()) DumpTree(c, depth + 1, ref n);
    }

    private static VisualElement Find(VisualElement e, Func<VisualElement, bool> pred)
    {
        if (pred(e)) return e;
        foreach (var c in e.Children()) { var r = Find(c, pred); if (r != null) return r; }
        return null;
    }

    private static EditorWindow inspector;
    private static EditorWindow control;
    private static EditorWindow hybrid;
    private static float hitX = -1;
}
