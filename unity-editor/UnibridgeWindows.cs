// =============================================================================
// UnibridgeWindows.cs
// `EditorWindow` を開く・一覧する・撮る・閉じる。L3-b。
//
// UnibridgeTools の一部（partial）。分けた理由は他の分割と同じで
// **中身が変わる理由が違う**。ここだけが Unity の internal に手を伸ばしている
// （`m_Parent` / `GrabPixels` / `RepaintImmediately`）ので、Unityを上げた時に
// 最初に壊れるのはこのファイルになる。爆風を1本に閉じ込める。
//
// ★このファイルの決めごと: **反射をここから外へ漏らさない。**
//   反射が解決できなかった場合は、黙って続けずに「読めなかった」と返して失敗する。
//
// このファイルが前提にしている実測（dev/active/editor-tool-integration/findings.md）:
//   F22-2 同じ型の窓が同時に何枚も開きうる。**指すのは型名ではなくid**
//   F22-6 `ReadScreenPixel` は使わない（他の窓が被る／画面外だと撮れない）
//   F22-8 **ドック（`DockArea`）に載った窓を撮ると try/catch 不能のSIGSEGV**。
//         エディタごと落ちる。だから「`HostView` だと確認できた場合だけ撮る」と
//         **肯定形で**書く。否定形（`DockArea` なら断る）だと、反射が失敗して
//         判定できない時に素通りして撮りにいってしまう
//   F22   `GrabPixels` の出力は上下反転（RenderTextureの原点が左下）
//   F29-6 **開いた直後の1枚目は真っ白**（色数1）。描かせてから撮る
//   F29-6 `position` はリクエストを跨いで動く。**毎回のキャプチャに載せる**
//   F29-6 タイトルは窓が自分で書き換える。**同一性の判定に使えない**
//
// 配置先: Assets/Editor/UnibridgeWindows.cs
// =============================================================================

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using UnityEditor;
using UnityEngine;

public static partial class UnibridgeTools
{
    private const string WindowTag = "[UnibridgeWindows]";

    // =========================================================================
    // 世代ID（7.2.2）
    //
    // 常駐は9つ以上の経路で勝手に落ちて上がり直す（7.2.1）。落ちて作り直された窓へ
    // **古いスクリーンショットの座標でクリックが飛ぶ**と、ユーザーが見ていたのとは
    // 違うUIを押すことになる。キャプチャは必ずこの値を返し、入力側（L3-c）は
    // 必須で受け取って照合する。
    //
    // ★staticの初期化子なので、**プロセスの起動だけでなくドメインリロードでも変わる**。
    // 窓自体はリロードを跨いで生き残るが `GetInstanceID()` は保証されないので、
    // 世代が変わったら座標もidも信じない、で正しい。
    // =========================================================================
    private static readonly string WindowGeneration = Guid.NewGuid().ToString("N").Substring(0, 12);

    // =========================================================================
    // 反射（この節から外へ出さない）
    // =========================================================================

    /// <summary>
    /// 窓の親（`GUIView` 系）。**撮れるかどうかはこれで決まる**（F22-8）。
    /// kind は次のいずれか:
    ///   "HostView"  … 浮いている窓。撮ってよい唯一の形
    ///   "DockArea"  … ドックに載っている。撮ると死ぬ
    ///   "none"      … まだ親が付いていない
    ///   "unknown"   … **反射が解決できなかった**。判定不能なので撮らない
    ///   その他       … 将来Unityが増やした型。知らない形は撮らない
    /// </summary>
    private static object WindowParentOf(EditorWindow w, out string kind)
    {
        FieldInfo fi = typeof(EditorWindow).GetField(
            "m_Parent", BindingFlags.Instance | BindingFlags.NonPublic);
        if (fi == null)
        {
            // Unityの内部構造が変わった。**「たぶん大丈夫」で続けない**
            kind = "unknown";
            return null;
        }

        object parent;
        try { parent = fi.GetValue(w); }
        catch { kind = "unknown"; return null; }

        if (parent == null) { kind = "none"; return null; }
        kind = parent.GetType().Name;
        return parent;
    }

    /// <summary>
    /// 撮ってよい形か。**肯定形**（F22-8）。
    /// `DockArea` は `HostView` を継承しているので、型の代入可能性ではなく
    /// **型名の完全一致**で見る。継承で見ると `DockArea` が通ってしまう
    /// </summary>
    private static bool WindowCapturable(string parentKind)
    {
        return parentKind == "HostView";
    }

    private static MethodInfo WindowGrabMethod(object parent)
    {
        return parent.GetType().GetMethod(
            "GrabPixels",
            BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic,
            null, new[] { typeof(RenderTexture), typeof(Rect) }, null);
    }

    private static MethodInfo WindowRepaintNowMethod(object parent)
    {
        return parent.GetType().GetMethod(
            "RepaintImmediately",
            BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic,
            null, Type.EmptyTypes, null);
    }

    // =========================================================================
    // 共通
    // =========================================================================

    /// <summary>
    /// 窓を扱えるモードか。batchmodeには本物の窓が無く、`ShowUtility` は
    /// 何も起きないまま成功したように見える。**先に断る**（backend側にも同じ門がある）
    /// </summary>
    private static bool RequireWindowMode()
    {
        if (!Application.isBatchMode) return true;
        Debug.LogError($"{WindowTag} batchmodeの常駐ではEditorWindowを扱えません"
                       + "（GUIモードで起動し直してください）");
        return false;
    }

    /// <summary>idで引く。**型名では引かない**（同じ型が何枚も開きうる。F22-2）</summary>
    private static EditorWindow FindWindowById(int id)
    {
        foreach (EditorWindow w in Resources.FindObjectsOfTypeAll<EditorWindow>())
        {
            if (w != null && w.GetInstanceID() == id) return w;
        }
        return null;
    }

    private static int WindowIdArg()
    {
        string raw = GetArg("-windowId");
        int id;
        if (string.IsNullOrEmpty(raw) || !int.TryParse(raw, out id))
            throw new Exception($"-windowId が必要です（受け取った値: {raw ?? "(なし)"}）");
        return id;
    }

    private static OpenWindowEntry DescribeWindow(EditorWindow w)
    {
        string kind;
        WindowParentOf(w, out kind);
        Rect r = w.position;
        return new OpenWindowEntry
        {
            id = w.GetInstanceID(),
            generation = WindowGeneration,
            type = w.GetType().FullName,
            assembly = w.GetType().Assembly.GetName().Name,
            // 窓が自分で書き換える（F29-6）。表示用にだけ載せる。同一性の判定には使わない
            title = w.titleContent != null ? w.titleContent.text : "",
            parentKind = kind,
            capturable = WindowCapturable(kind),
            x = r.x,
            y = r.y,
            width = r.width,
            height = r.height,
            pixelsPerPoint = EditorGUIUtility.pixelsPerPoint,
        };
    }

    // =========================================================================
    // 型の一覧
    // =========================================================================

    /// <summary>
    /// 開ける `EditorWindow` の型を列挙する。
    ///
    /// **宣言元アセンブリごと返す**のは `ListMenuItems` と同じ理由で、
    /// 「どの型を開くか」の対応表をfrontendにもこのファイルにも持たせないため。
    /// どれを出すかの判断材料（アセンブリ名・本体かどうか）だけを渡し、
    /// 選ぶのは `~/.unibridge/tool-data/` 側のデータに任せる
    /// </summary>
    public static void ListEditorWindowTypes()
    {
        try
        {
            var items = new List<WindowTypeEntry>();
            int scanned = 0;

            foreach (Type t in TypeCache.GetTypesDerivedFrom<EditorWindow>())
            {
                scanned++;
                // `CreateInstance` に渡せない形は出さない（開けないものを一覧に出さない）
                if (t.IsAbstract || t.IsGenericTypeDefinition) continue;

                string asm = t.Assembly.GetName().Name;
                items.Add(new WindowTypeEntry
                {
                    type = t.FullName,
                    label = t.Name,
                    assembly = asm,
                    // 本体かパッケージ／プロジェクト側かの区別だけ付ける。
                    // 判定はアセンブリ名の接頭辞なので、**ここにもツール名は出てこない**
                    builtin = asm.StartsWith("UnityEditor", StringComparison.Ordinal)
                              || asm.StartsWith("UnityEngine", StringComparison.Ordinal),
                });
            }

            items.Sort((a, b) => string.Compare(a.type, b.type, StringComparison.Ordinal));

            WriteResultJson("editor-window-types.json", JsonUtility.ToJson(new WindowTypeCatalog
            {
                ok = true,
                generation = WindowGeneration,
                mode = CurrentEditorMode(),
                items = items.ToArray(),
                totalScanned = scanned,
            }, true));

            Debug.Log($"{WindowTag} EditorWindowの型: {items.Count}件"
                      + $"（走査{scanned}件 / 本体以外 {items.Count(i => !i.builtin)}件）");
        }
        catch (Exception e)
        {
            Debug.LogError($"{WindowTag} ListEditorWindowTypes failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // =========================================================================
    // 開く
    // =========================================================================

    /// <summary>
    /// 型を**浮かせて**開く（`ShowUtility`）。ドックに載せない理由はF22-8。
    ///
    /// ★`GetWindow` ではなく `CreateInstance` を使うので**重複排除が無い**。
    /// 同じ型を2回頼めば2枚できる。呼ぶ側が id で管理し、要らなくなったら
    /// `CloseEditorWindow` で閉じる（閉じないと溜まる一方）
    /// </summary>
    public static void OpenEditorWindow()
    {
        try
        {
            if (!RequireWindowMode()) { Done(1); return; }

            string typeName = GetArg("-windowType");
            if (string.IsNullOrEmpty(typeName))
                throw new Exception("-windowType が必要です");

            Type t = ResolveWindowType(typeName);
            if (t == null)
                throw new Exception($"EditorWindowの型が見つかりません: {typeName}");

            var w = ScriptableObject.CreateInstance(t) as EditorWindow;
            if (w == null)
                throw new Exception($"EditorWindowとして生成できませんでした: {t.FullName}");

            w.ShowUtility();

            // 位置と大きさは呼ぶ側が決められる（省略時はUnityの既定のまま）。
            // ★これは「頼んだ値」であって確定値ではない。**確定値は毎回のキャプチャが返す**（F29-6）
            Rect r = w.position;
            float x = FloatArg("-x", r.x);
            float y = FloatArg("-y", r.y);
            float width = FloatArg("-width", r.width);
            float height = FloatArg("-height", r.height);
            w.position = new Rect(x, y, width, height);

            // 開いた直後の1枚目は真っ白になる（F29-6）。ここで一度描かせておく
            w.Repaint();

            OpenWindowEntry entry = DescribeWindow(w);
            Debug.Log($"{WindowTag} window {JsonUtility.ToJson(entry)}");
            Debug.Log($"{WindowTag} {t.FullName} を浮かせて開きました"
                      + $"（id={entry.id} 親={entry.parentKind} 撮影可={entry.capturable}）");

            if (!entry.capturable)
            {
                // 開けたのに撮れない形。黙って成功にすると、次のキャプチャで
                // 理由の分からない失敗になる
                Debug.LogWarning($"{WindowTag} この窓は撮影できない形で開きました"
                                 + $"（親={entry.parentKind}）");
            }
        }
        catch (Exception e)
        {
            Debug.LogError($"{WindowTag} OpenEditorWindow failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    /// <summary>
    /// 型名から型を引く。`AssemblyQualifiedName` でも `FullName` でも受ける。
    /// 探索先は `EditorWindow` の派生に限る（任意の型を触らせない）
    /// </summary>
    private static Type ResolveWindowType(string name)
    {
        foreach (Type t in TypeCache.GetTypesDerivedFrom<EditorWindow>())
        {
            if (t.IsAbstract || t.IsGenericTypeDefinition) continue;
            if (t.FullName == name || t.AssemblyQualifiedName == name) return t;
        }
        return null;
    }

    private static float FloatArg(string name, float fallback)
    {
        string raw = GetArg(name);
        float v;
        if (string.IsNullOrEmpty(raw) || !float.TryParse(raw, out v)) return fallback;
        return v;
    }

    // =========================================================================
    // 一覧
    // =========================================================================

    /// <summary>
    /// 今開いている窓の一覧。**`HostView` か `DockArea` かを必ず返す**。
    /// 撮れない窓を撮ろうとしてエディタごと落とす事故を、呼ぶ側でも防げるようにする
    /// </summary>
    public static void ListEditorWindows()
    {
        try
        {
            var items = new List<OpenWindowEntry>();
            foreach (EditorWindow w in Resources.FindObjectsOfTypeAll<EditorWindow>())
            {
                if (w == null) continue;
                items.Add(DescribeWindow(w));
            }

            items.Sort((a, b) => string.Compare(a.type, b.type, StringComparison.Ordinal));

            WriteResultJson("editor-windows.json", JsonUtility.ToJson(new OpenWindowCatalog
            {
                ok = true,
                generation = WindowGeneration,
                mode = CurrentEditorMode(),
                items = items.ToArray(),
            }, true));

            Debug.Log($"{WindowTag} 開いている窓: {items.Count}件"
                      + $"（撮影可 {items.Count(i => i.capturable)}件 / 世代={WindowGeneration}）");
        }
        catch (Exception e)
        {
            Debug.LogError($"{WindowTag} ListEditorWindows failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // =========================================================================
    // 撮る
    // =========================================================================

    /// <summary>
    /// 窓を1枚撮ってPNGで書き出す。メタはログ行 `[UnibridgeWindows] capture {...}` に載せる
    /// （常駐の応答は ok/exitCode/elapsedMs/logs しか返せないため。preview と同じ形）。
    ///
    /// ★**親が `HostView` だと確認できた場合しか撮らない**（F22-8）。
    /// 判定不能（"unknown"）も撮らない。ここを否定形で書くと反射の失敗が
    /// そのままSIGSEGVになる
    /// </summary>
    public static void CaptureEditorWindow()
    {
        try
        {
            if (!RequireWindowMode()) { Done(1); return; }

            int id = WindowIdArg();
            string outPath = GetArg("-out");
            if (string.IsNullOrEmpty(outPath))
                throw new Exception("-out が必要です");

            EditorWindow w = FindWindowById(id);
            if (w == null)
                throw new Exception($"その窓はもう開いていません: id={id}"
                                    + "（一覧を取り直してください）");

            string kind;
            object parent = WindowParentOf(w, out kind);
            if (!WindowCapturable(kind))
            {
                // ここで返す文言はそのまま画面に出る。**なぜ撮らないのかを書く**
                throw new Exception($"この窓は撮影できません（親={kind}）。"
                                    + "撮影できるのは浮いている窓（HostView）だけです");
            }
            if (parent == null)
                throw new Exception("撮影できません（親を読めませんでした）");

            MethodInfo grab = WindowGrabMethod(parent);
            if (grab == null)
            {
                Debug.LogError($"{WindowTag} GrabPixels(RenderTexture, Rect) が見つかりません"
                               + $"（{parent.GetType().FullName}）");
                Done(1);
                return;
            }
            MethodInfo repaintNow = WindowRepaintNowMethod(parent);
            if (repaintNow == null)
            {
                Debug.LogError($"{WindowTag} RepaintImmediately() が見つかりません"
                               + $"（{parent.GetType().FullName}）");
                Done(1);
                return;
            }

            // ★撮る直前に位置を読む。リクエストを跨いで動く（F29-6）
            Rect rect = w.position;
            float ppp = EditorGUIUtility.pixelsPerPoint;
            int widthPx = Mathf.Max(1, Mathf.RoundToInt(rect.width * ppp));
            int heightPx = Mathf.Max(1, Mathf.RoundToInt(rect.height * ppp));

            byte[] png = null;
            int colors = 0;
            int attempts = 0;

            // 開いた直後の1枚目は真っ白（F29-6）。**真っ白を返さない**ために、
            // 単色だったら描かせ直して撮る。2回で足りることは実測済み
            while (attempts < 2)
            {
                attempts++;
                png = GrabWindowPng(parent, grab, repaintNow, rect, widthPx, heightPx, out colors);
                if (png == null) { Done(1); return; }
                if (colors > 1) break;
            }

            Directory.CreateDirectory(Path.GetDirectoryName(outPath));
            File.WriteAllBytes(outPath, png);

            var meta = new WindowCaptureMeta
            {
                ok = true,
                generation = WindowGeneration,
                id = id,
                type = w.GetType().FullName,
                title = w.titleContent != null ? w.titleContent.text : "",
                parentKind = kind,
                widthPx = widthPx,
                heightPx = heightPx,
                pixelsPerPoint = ppp,
                x = rect.x,
                y = rect.y,
                width = rect.width,
                height = rect.height,
                hash = WindowHash(png),
                colors = colors,
                // 2回撮っても単色。窓は在るが中身が描かれていない
                blank = colors <= 1,
                attempts = attempts,
                bytes = png.Length,
            };
            Debug.Log($"{WindowTag} capture {JsonUtility.ToJson(meta)}");

            if (meta.blank)
                Debug.LogWarning($"{WindowTag} 2回撮っても単色でした（id={id}）。"
                                 + "窓は開いていますが中身が描かれていません");
        }
        catch (Exception e)
        {
            Debug.LogError($"{WindowTag} CaptureEditorWindow failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    /// <summary>
    /// 実際に撮る。失敗したら null（呼ぶ側が失敗として返す）。
    /// 反射の呼び出しは `TargetInvocationException` に包まれるので、中身を出す
    /// </summary>
    private static byte[] GrabWindowPng(
        object parent, MethodInfo grab, MethodInfo repaintNow,
        Rect rect, int widthPx, int heightPx, out int colors)
    {
        colors = 0;
        var rt = new RenderTexture(widthPx, heightPx, 0, RenderTextureFormat.ARGB32);
        Texture2D tex = null;
        RenderTexture previous = RenderTexture.active;
        try
        {
            repaintNow.Invoke(parent, null);
            grab.Invoke(parent, new object[] { rt, new Rect(0, 0, rect.width, rect.height) });

            RenderTexture.active = rt;
            tex = new Texture2D(widthPx, heightPx, TextureFormat.RGBA32, false);
            tex.ReadPixels(new Rect(0, 0, widthPx, heightPx), 0, 0);
            tex.Apply();
            RenderTexture.active = previous;

            // 上下反転を戻す（F22。RenderTextureの原点は左下）
            Color32[] px = tex.GetPixels32();
            var flipped = new Color32[px.Length];
            for (int y = 0; y < heightPx; y++)
                Array.Copy(px, y * widthPx, flipped, (heightPx - 1 - y) * widthPx, widthPx);
            tex.SetPixels32(flipped);
            tex.Apply();

            colors = WindowColorSample(flipped);
            return tex.EncodeToPNG();
        }
        catch (Exception e)
        {
            Exception inner = e.InnerException ?? e;
            Debug.LogError($"{WindowTag} 撮影に失敗しました: {inner.GetType().Name}: {inner.Message}");
            return null;
        }
        finally
        {
            RenderTexture.active = previous;
            if (tex != null) UnityEngine.Object.DestroyImmediate(tex);
            UnityEngine.Object.DestroyImmediate(rt);
        }
    }

    /// <summary>
    /// 色の種類数（**上限付きの標本**）。真っ白かどうかが分かればよいので全画素は見ない。
    /// 840x1520 を全部数えると1枚ごとに無視できない時間がかかる（対話の速さが要る）
    /// </summary>
    private static int WindowColorSample(Color32[] px)
    {
        const int Cap = 64;
        const int Stride = 7;
        var seen = new HashSet<int>();
        for (int i = 0; i < px.Length; i += Stride)
        {
            Color32 c = px[i];
            seen.Add((c.r << 16) | (c.g << 8) | c.b);
            if (seen.Count >= Cap) break;
        }
        return seen.Count;
    }

    /// <summary>
    /// 絵のハッシュ（7.2.2）。「押しても絵が変わらなかった」を
    /// **失敗ではなく事実として**言うために要る（F26-2）
    /// </summary>
    private static string WindowHash(byte[] png)
    {
        using (var md5 = System.Security.Cryptography.MD5.Create())
            return BitConverter.ToString(md5.ComputeHash(png)).Replace("-", "").Substring(0, 16);
    }

    // =========================================================================
    // 閉じる
    // =========================================================================

    /// <summary>
    /// 閉じる。**無いと開いたものが溜まる一方**（`CreateInstance` に重複排除が無いため）
    /// </summary>
    public static void CloseEditorWindow()
    {
        try
        {
            if (!RequireWindowMode()) { Done(1); return; }

            int id = WindowIdArg();
            EditorWindow w = FindWindowById(id);
            if (w == null)
            {
                // 既に閉じているのは失敗ではない（何度呼んでも同じ結果になるべき）
                Debug.Log($"{WindowTag} closed {{\"id\":{id},\"alreadyClosed\":true}}");
                Debug.Log($"{WindowTag} その窓は既に閉じています: id={id}");
                Done(0);
                return;
            }

            string type = w.GetType().FullName;
            w.Close();
            Debug.Log($"{WindowTag} closed {{\"id\":{id},\"alreadyClosed\":false}}");
            Debug.Log($"{WindowTag} 窓を閉じました: {type}（id={id}）");
        }
        catch (Exception e)
        {
            Debug.LogError($"{WindowTag} CloseEditorWindow failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // =========================================================================
    // 返り値の形
    // =========================================================================

    [Serializable]
    private class WindowTypeEntry
    {
        public string type;
        public string label;
        public string assembly;
        /// <summary>Unity本体のアセンブリで宣言されているか（接頭辞判定）</summary>
        public bool builtin;
    }

    [Serializable]
    private class WindowTypeCatalog
    {
        public bool ok;
        public string generation;
        public string mode;
        public WindowTypeEntry[] items;
        public int totalScanned;
    }

    [Serializable]
    private class OpenWindowEntry
    {
        public int id;
        public string generation;
        public string type;
        public string assembly;
        /// <summary>表示用。**同一性の判定に使わない**（窓が自分で書き換える。F29-6）</summary>
        public string title;
        /// <summary>"HostView" / "DockArea" / "none" / "unknown" / その他の型名</summary>
        public string parentKind;
        /// <summary>`parentKind` が `HostView` の時だけ true（F22-8）</summary>
        public bool capturable;
        public float x;
        public float y;
        public float width;
        public float height;
        public float pixelsPerPoint;
    }

    [Serializable]
    private class OpenWindowCatalog
    {
        public bool ok;
        public string generation;
        public string mode;
        public OpenWindowEntry[] items;
    }

    [Serializable]
    private class WindowCaptureMeta
    {
        public bool ok;
        /// <summary>この2つが一致しない入力は受け付けない（7.2.2 / L3-c）</summary>
        public string generation;
        public int id;
        public string type;
        public string title;
        public string parentKind;
        public int widthPx;
        public int heightPx;
        /// <summary>frontendに定数2を焼き込まないために毎回返す</summary>
        public float pixelsPerPoint;
        public float x;
        public float y;
        public float width;
        public float height;
        public string hash;
        public int colors;
        public bool blank;
        public int attempts;
        public int bytes;
    }
}
