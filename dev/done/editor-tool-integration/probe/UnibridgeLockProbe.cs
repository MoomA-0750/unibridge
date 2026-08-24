// 使い捨ての検証用（L3-a2）。`InspectorWindow.isLocked` で
// **`Selection` を汚さずに対象を保持できるか**を測る。D22との衝突の解消案1。
//
// ★測り方の肝: 各ステップを **別々のMenuItem** にして、**常駐へ別々のリクエストとして**
// 投げる。F28-1で「-executeMethod から測ると本番と違う」ことを踏んだので、
// ここは最初から本番の呼ばれ方（update の中 / リクエスト境界を跨ぐ）で測る。
using System;
using System.IO;
using System.Linq;
using System.Reflection;
using UnityEditor;
using UnityEngine;

public static class UnibridgeLockProbe
{
    private const string LogPath = "/tmp/unibridge-lock-probe.txt";
    private const string Title = "probe-inspector";
    private const string KeyHash = "unibridge.lockprobe.hash";
    private const string KeyTarget = "unibridge.lockprobe.target";

    private static void W(string s)
    {
        Debug.Log("[LockProbe] " + s);
        try { File.AppendAllText(LogPath, s + "\n"); } catch { }
    }

    private static Type InspectorType()
    {
        return typeof(EditorWindow).Assembly.GetType("UnityEditor.InspectorWindow");
    }

    /// <summary>
    /// **タイトルでは探せない。** InspectorWindow は描画時に自分でタイトルを
    /// 書き換える（対象名になる）。型と「浮いているか」で探す
    /// </summary>
    private static EditorWindow FindProbeInspector()
    {
        Type t = InspectorType();
        var all = Resources.FindObjectsOfTypeAll<EditorWindow>()
            .Where(w => w != null && w.GetType() == t).ToList();
        W("      InspectorWindow は " + all.Count + "件:");
        foreach (var w in all)
            W("        title=" + (w.titleContent != null ? w.titleContent.text : "?")
              + " parent=" + ParentName(w) + " position=" + w.position);
        // 浮いているもの（HostView 直下）を選ぶ。ドックに載ったものは撮れない（F22-8）
        return all.FirstOrDefault(w => ParentName(w) == "HostView") ?? all.FirstOrDefault();
    }

    private static string ParentName(EditorWindow w)
    {
        var fi = typeof(EditorWindow).GetField("m_Parent", BindingFlags.Instance | BindingFlags.NonPublic);
        object p = fi == null ? null : fi.GetValue(w);
        return p == null ? "(null)" : p.GetType().Name;
    }

    /// <summary>isLocked がどこに居るのかを探して報告する（プロパティかフィールドか）</summary>
    private static PropertyInfo FindIsLocked(EditorWindow w)
    {
        for (Type t = w.GetType(); t != null && t != typeof(EditorWindow); t = t.BaseType)
        {
            var p = t.GetProperty("isLocked",
                BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly);
            if (p != null)
            {
                W("      isLocked を見つけた: " + t.FullName + "  get=" + (p.GetGetMethod(true) != null)
                  + " set=" + (p.GetSetMethod(true) != null));
                return p;
            }
        }
        W("      ★isLocked というプロパティが見つからない");
        return null;
    }

    private static object InspectedObject(EditorWindow w)
    {
        for (Type t = w.GetType(); t != null && t != typeof(EditorWindow); t = t.BaseType)
        {
            var m = t.GetMethod("GetInspectedObject",
                BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly,
                null, Type.EmptyTypes, null);
            if (m == null) continue;
            try { return m.Invoke(w, null); }
            catch (Exception e) { W("      GetInspectedObject が例外: " + e.GetType().Name); return null; }
        }
        return null;
    }

    /// <summary>撮って、色数とハッシュを返す（絵が同じかを機械的に比べるため）</summary>
    private static string Capture(EditorWindow w, string tag)
    {
        var fi = typeof(EditorWindow).GetField("m_Parent", BindingFlags.Instance | BindingFlags.NonPublic);
        object parent = fi == null ? null : fi.GetValue(w);
        if (parent == null) { W("      m_Parent が null で撮れない"); return null; }
        Type pt = parent.GetType();
        var grab = pt.GetMethod("GrabPixels",
            BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic,
            null, new[] { typeof(RenderTexture), typeof(Rect) }, null);
        var now = pt.GetMethod("RepaintImmediately",
            BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic, null, Type.EmptyTypes, null);
        if (grab == null) { W("      GrabPixels が無い"); return null; }

        Rect r = w.position;
        float ppp = EditorGUIUtility.pixelsPerPoint;
        int wp = Mathf.RoundToInt(r.width * ppp), hp = Mathf.RoundToInt(r.height * ppp);
        var rt = new RenderTexture(wp, hp, 0, RenderTextureFormat.ARGB32);
        try
        {
            if (now != null) now.Invoke(parent, null);
            grab.Invoke(parent, new object[] { rt, new Rect(0, 0, r.width, r.height) });
            var prev = RenderTexture.active;
            RenderTexture.active = rt;
            var tex = new Texture2D(wp, hp, TextureFormat.RGBA32, false);
            tex.ReadPixels(new Rect(0, 0, wp, hp), 0, 0);
            tex.Apply();
            RenderTexture.active = prev;
            byte[] png = tex.EncodeToPNG();
            int colors = tex.GetPixels().Select(c => (c.r, c.g, c.b)).Distinct().Count();
            UnityEngine.Object.DestroyImmediate(tex);
            string hash;
            using (var md5 = System.Security.Cryptography.MD5.Create())
                hash = BitConverter.ToString(md5.ComputeHash(png)).Replace("-", "").Substring(0, 12);
            File.WriteAllBytes("/tmp/lock-" + tag + ".png", png);
            W("      撮れた: " + wp + "x" + hp + " 色数=" + colors + " hash=" + hash + " → /tmp/lock-" + tag + ".png");
            return hash;
        }
        catch (Exception e)
        {
            var inner = e.InnerException ?? e;
            W("      撮影が例外: " + inner.GetType().Name + ": " + inner.Message);
            return null;
        }
        finally { UnityEngine.Object.DestroyImmediate(rt); }
    }

    [MenuItem("UnibridgeProbe/Lock 1 Open And Lock")]
    public static void Step1()
    {
        W("");
        W("==== Lock 1 (" + DateTime.Now.ToString("HH:mm:ss") + ") isBatch=" + Application.isBatchMode + " ====");

        var scene = UnityEditor.SceneManagement.EditorSceneManager.GetActiveScene();
        var target = scene.GetRootGameObjects().FirstOrDefault();
        if (target == null) { W("  シーンにGameObjectが無い"); return; }
        W("  対象: " + target.name);
        SessionState.SetString(KeyTarget, target.name);

        var t = InspectorType();
        var w = ScriptableObject.CreateInstance(t) as EditorWindow;
        w.titleContent = new GUIContent(Title);
        w.ShowUtility();                       // ★ドックに載せない（F22-8。載せると撮った瞬間に死ぬ）
        w.position = new Rect(80, 80, 420, 760);
        W("  インスペクタを浮かせて開いた: " + w.GetType().FullName);

        Selection.activeGameObject = target;
        // **開いた直後は真っ白**（色数1）。RepaintImmediately を挟んでも1回では足りないので、
        // 撮る前に一度描かせる
        w.Repaint();
        W("  Selection を立てた: " + (Selection.activeGameObject != null ? Selection.activeGameObject.name : "null"));
        Capture(w, "1-selected");
        W("  この時点の inspected = " + Describe(InspectedObject(w)));

        var p = FindIsLocked(w);
        if (p == null) return;
        try
        {
            p.SetValue(w, true);
            W("  ★isLocked = true にした → 読み返し " + p.GetValue(w));
        }
        catch (Exception e) { W("  ★isLocked の設定が例外: " + (e.InnerException ?? e).Message); return; }

        // ★D22そのもの: リクエストの終わりに Selection を戻す
        Selection.activeGameObject = null;
        W("  Selection を戻した（D22）: " + (Selection.activeGameObject == null ? "null" : "?"));

        string hash = Capture(w, "2-locked-noselection");
        SessionState.SetString(KeyHash, hash ?? "");
        W("  inspected = " + Describe(InspectedObject(w)));
    }

    [MenuItem("UnibridgeProbe/Lock 2 Verify Across Requests")]
    public static void Step2()
    {
        W("");
        W("==== Lock 2 (" + DateTime.Now.ToString("HH:mm:ss") + ") 別リクエストから見る ====");
        var w = FindProbeInspector();
        if (w == null) { W("  ★窓が残っていない"); return; }
        W("  窓は残っている: " + w.GetType().FullName + " position=" + w.position);
        W("  Selection = " + (Selection.activeGameObject != null ? Selection.activeGameObject.name : "null"));

        var p = FindIsLocked(w);
        if (p != null) W("  isLocked = " + p.GetValue(w));
        W("  inspected = " + Describe(InspectedObject(w)));

        string before = SessionState.GetString(KeyHash, "");
        string after = Capture(w, "3-next-request");
        W("  前のリクエストの絵と " + (before == after ? "**同じ**" : "違う") + "（" + before + " vs " + after + "）");
        W("  → 期待: 同じ。`Selection` が空でも対象を保持できているということ");
    }

    [MenuItem("UnibridgeProbe/Lock 3 Click While Locked")]
    public static void Step3()
    {
        W("");
        W("==== Lock 3 (" + DateTime.Now.ToString("HH:mm:ss") + ") 施錠したまま押せるか ====");
        var w = FindProbeInspector();
        if (w == null) { W("  ★窓が残っていない"); return; }

        string before = Capture(w, "4-before-click");
        // F26-2の教訓: 効かないときは経路ではなく座標。同じ行を左から掃く
        float[] xs = { 8, 12, 16, 20, 24, 30, 40, 60, 100 };
        float[] ys = { 40, 60, 80, 100, 120 };
        bool hit = false;
        foreach (float y in ys)
        {
            foreach (float x in xs)
            {
                var at = new Vector2(x, y);
                bool d = w.SendEvent(new Event { type = EventType.MouseDown, mousePosition = at, button = 0, clickCount = 1 });
                bool u = w.SendEvent(new Event { type = EventType.MouseUp, mousePosition = at, button = 0, clickCount = 1 });
                if (d || u) { W("  ★反応した座標: (" + x + ", " + y + ") down=" + d + " up=" + u); hit = true; break; }
            }
            if (hit) break;
        }
        if (!hit) W("  どの座標でも SendEvent は False（押せるものが無かった）");

        string after = Capture(w, "5-after-click");
        W("  絵は " + (before == after ? "変わらなかった" : "**変わった**") + "（" + before + " vs " + after + "）");
        W("  Selection = " + (Selection.activeGameObject != null ? Selection.activeGameObject.name : "null")
          + "  ← 押しても選択は汚れていないはず");
    }

    /// <summary>
    /// ★本命。L2のメニュー実行は `SelectionScope` で **別のオブジェクト** を選ぶ。
    /// 施錠したインスペクタがそれに引きずられないかを見る（引きずられたら共存できない）
    /// </summary>
    [MenuItem("UnibridgeProbe/Lock 5 Other Selection")]
    public static void Step5()
    {
        W("");
        W("==== Lock 5 (" + DateTime.Now.ToString("HH:mm:ss") + ") 別のものを選んでも追従しないか ====");
        var w = FindProbeInspector();
        if (w == null) { W("  ★窓が残っていない"); return; }

        string before = Capture(w, "6-before-other");
        W("  今の inspected = " + Describe(InspectedObject(w)));

        var scene = UnityEditor.SceneManagement.EditorSceneManager.GetActiveScene();
        var roots = scene.GetRootGameObjects();
        var other = roots.Skip(1).FirstOrDefault() ?? roots.FirstOrDefault();
        W("  別のものを選ぶ: " + (other != null ? other.name : "null"));

        // L2がやっているのと同じこと（try/finally で立てて戻す）
        var keep = Selection.activeGameObject;
        try
        {
            Selection.activeGameObject = other;
            W("  Selection = " + (Selection.activeGameObject != null ? Selection.activeGameObject.name : "null"));
            string during = Capture(w, "7-during-other");
            W("  inspected = " + Describe(InspectedObject(w)));
            W("  絵は " + (before == during ? "**同じ**（追従していない）" : "違う（追従してしまった）"));
        }
        finally
        {
            Selection.activeGameObject = keep;
        }

        string after = Capture(w, "8-after-other");
        W("  戻した後の inspected = " + Describe(InspectedObject(w)));
        W("  絵は " + (before == after ? "**同じ**" : "違う"));
    }

    [MenuItem("UnibridgeProbe/Lock 4 Cleanup")]
    public static void Step4()
    {
        W("");
        W("==== Lock 4 後始末 ====");
        var w = FindProbeInspector();
        if (w == null) { W("  窓は既に無い"); return; }
        var p = FindIsLocked(w);
        if (p != null) { try { p.SetValue(w, false); W("  isLocked を false に戻した"); } catch { } }
        try { w.Close(); W("  窓を閉じた"); } catch (Exception e) { W("  閉じられず: " + e.Message); }
    }

    private static string Describe(object o)
    {
        if (o == null) return "null";
        var uo = o as UnityEngine.Object;
        return uo != null ? uo.name + " (" + uo.GetType().Name + ")" : o.ToString();
    }
}
