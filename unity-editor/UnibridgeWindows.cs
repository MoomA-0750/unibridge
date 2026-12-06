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
// このファイルが前提にしている実測（dev/done/editor-tool-integration/findings.md）:
//   F22-2 同じ型の窓が同時に何枚も開きうる。**指すのは型名ではなくid**
//   F22-6 `ReadScreenPixel` は使わない（他の窓が被る／画面外だと撮れない）
//   F22-8 **ドック（`DockArea`）に載った窓を撮ると try/catch 不能のSIGSEGV**。
//         エディタごと落ちる。だから「`HostView` だと確認できた場合だけ撮る」と
//         **肯定形で**書く。否定形（`DockArea` なら断る）だと、反射が失敗して
//         判定できない時に素通りして撮りにいってしまう
//   F22   `GrabPixels` の出力は上下反転（RenderTextureの原点が左下）。
//         ただし反転して届くのはUVの原点が上のAPIだけ（OpenGLでは正しい向き）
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

    // 撮影のついでに描いた要素を記録するか（-elementsOut）。記録は UnibridgeImgui.cs
    private static bool windowRecordElements;
    private static ImguiElement[] windowLastElements;
    private static string windowElementsError;
    private static EditorWindow windowRecordTarget;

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
        // batch の仮の窓。本物の親は無いが、画面なしで描いて押せる
        if (IsVirtualWindow(w)) { kind = "Virtual"; return w; }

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
        return parentKind == "HostView" || parentKind == "Virtual";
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
        // batch では本物の窓を作らず、仮の窓（UnibridgeVirtualWindows.cs）で扱う
        string err = EnsureVirtualWindows();
        if (err == null) return true;
        // 目印の "needs-gui" を backend が読み、画面が GUI モードへ切り替える（window-gate.ts）
        Debug.LogError($"{WindowTag} needs-gui: EditorWindows are not available in the batchmode daemon ({err})");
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
            throw new UnibridgeError("windows.window_id_required", $"-windowId is required (got: {raw ?? "(none)"})", "value", raw ?? "(none)");
        return id;
    }

    /// <summary>色を選ぶ窓が HDR の色の欄から開いたか（ColorPicker の m_HDR）</summary>
    private static bool PickerIsHdr(EditorWindow w)
    {
        if (w == null || w.GetType().FullName != "UnityEditor.ColorPicker") return false;
        FieldInfo f = w.GetType().GetField("m_HDR", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
        return f != null && f.GetValue(w) is bool b && b;
    }

    /// <summary>色を選ぶ窓の今の色（"r,g,b,a"）。色の窓でなければ空</summary>
    private static string PickerColorValue(EditorWindow w)
    {
        if (w == null || w.GetType().FullName != "UnityEditor.ColorPicker") return "";
        try
        {
            PropertyInfo prop = w.GetType().GetProperty("color", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic);
            if (prop?.GetValue(null) is Color c)
                return string.Join(",", new[] { c.r, c.g, c.b, c.a }.Select(v => v.ToString("R", System.Globalization.CultureInfo.InvariantCulture)));
        }
        catch { }
        return "";
    }

    private static OpenWindowEntry DescribeWindow(EditorWindow w)
    {
        string kind;
        WindowParentOf(w, out kind);
        Rect r = w.position;
        return new OpenWindowEntry
        {
            colorHdr = PickerIsHdr(w),
            colorValue = PickerColorValue(w),
            id = w.GetInstanceID(),
            generation = WindowGeneration,
            type = w.GetType().FullName,
            assembly = w.GetType().Assembly.GetName().Name,
            // 窓が自分で書き換える（F29-6）。表示用にだけ載せる。同一性の判定には使わない
            title = w.titleContent != null ? w.titleContent.text : "",
            parentKind = kind,
            capturable = WindowCapturable(kind),
            focused = EditorWindow.focusedWindow == w,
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
                throw new UnibridgeError("windows.window_type_required", "-windowType is required");

            Type t = ResolveWindowType(typeName);
            if (t == null)
                throw new UnibridgeError("windows.window_type_not_found", $"EditorWindow type not found: {typeName}", "type", typeName);

            var w = ScriptableObject.CreateInstance(t) as EditorWindow;
            if (w == null)
                throw new UnibridgeError("windows.create_failed", $"Could not create an EditorWindow: {t.FullName}", "type", t.FullName);

            ShowOpenedWindow(w, t);
        }
        catch (Exception e)
        {
            Debug.LogError($"{WindowTag} OpenEditorWindow failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    /// <summary>作った窓を浮かせて出し、id などを返す行を書く（OpenEditorWindow・DetachInspectorPreview）</summary>
    private static void ShowOpenedWindow(EditorWindow w, Type t)
    {
        w.ShowUtility();

        if (IsVirtualWindow(w))
        {
            // 仮の窓には本物の窓が無い。大きさだけを仮の窓の大きさとして使う
            Vector2 size = VirtualSize(w);
            virtualSizes[w.GetInstanceID()] = new Vector2(FloatArg("-width", size.x), FloatArg("-height", size.y));
            HostVirtualWindow(w);
        }
        else
        {
            // 位置と大きさは呼ぶ側が決められる（省略時はUnityの既定のまま）。
            // ★これは「頼んだ値」であって確定値ではない。**確定値は毎回のキャプチャが返す**（F29-6）
            Rect r = w.position;
            float x = FloatArg("-x", r.x);
            float y = FloatArg("-y", r.y);
            float width = FloatArg("-width", r.width);
            float height = FloatArg("-height", r.height);
            w.position = new Rect(x, y, width, height);
        }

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

    /// <summary>
    /// Inspector のプレビュー（下の帯）を別の窓にする（本家の、プレビューの見出しの右クリックの
    /// 「Convert to Floating Window」と同じ）。Unity の内部の PreviewWindow を作り、親の Inspector を差す。
    /// 親の Inspector はプレビューを自分では描かなくなり、PreviewWindow を閉じると戻る（Unity と同じ）。
    ///   DetachInspectorPreview -windowId <Inspector の窓の id>
    ///   → [UnibridgeWindows] window {...}（作った PreviewWindow）
    /// </summary>
    public static void DetachInspectorPreview()
    {
        try
        {
            if (!RequireWindowMode()) { Done(1); return; }
            EditorWindow inspector = FindWindowById(WindowIdArg());
            if (inspector == null || inspector.GetType().FullName != "UnityEditor.InspectorWindow")
                throw new UnibridgeError("windows.inspector_not_found", "Inspector window not found");
            const BindingFlags Any = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
            // すでに出してあれば、それを返す（2枚にしない）
            FieldInfo previewField = inspector.GetType().GetField("m_PreviewWindow", Any);
            EditorWindow existing = previewField?.GetValue(inspector) as EditorWindow;
            if (existing != null)
            {
                Debug.Log($"{WindowTag} window {JsonUtility.ToJson(DescribeWindow(existing))}");
                Done(0);
                return;
            }
            Type previewType = typeof(EditorWindow).Assembly.GetType("UnityEditor.PreviewWindow");
            MethodInfo setParent = previewType?.GetMethod("SetParentInspector", Any);
            if (previewType == null || setParent == null)
                throw new UnibridgeError("windows.preview_unsupported", "This Unity version can't open the preview in a window (PreviewWindow is missing)");
            var w = (EditorWindow)ScriptableObject.CreateInstance(previewType);
            setParent.Invoke(w, new object[] { inspector });
            previewField?.SetValue(inspector, w);
            ShowOpenedWindow(w, previewType);
            inspector.Repaint();
        }
        catch (Exception e)
        {
            Exception inner = e is TargetInvocationException tie && tie.InnerException != null ? tie.InnerException : e;
            Debug.LogError($"{WindowTag} DetachInspectorPreview failed: {inner}");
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
                // batch では、表示していない窓（Unity が使い回し用に裏で作っておく選択窓など）は
                // 出さない。撮れも押せもせず、閉じた選択窓が一覧に残って見えた
                if (Application.isBatchMode && !IsVirtualWindow(w)) continue;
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
                throw new UnibridgeError("windows.out_required", "-out is required");

            EditorWindow w = FindWindowById(id);
            if (w == null)
                throw new UnibridgeError("windows.window_closed", $"The window is no longer open: id={id}. Reload the list.", "id", id);

            string kind;
            object parent = WindowParentOf(w, out kind);
            if (!WindowCapturable(kind))
            {
                // ここで返す文言はそのまま画面に出る。**なぜ撮らないのかを書く**
                throw new UnibridgeError("windows.not_capturable", $"This window can't be captured (parent: {kind}). Only floating windows (HostView) can be captured.", "kind", kind);
            }
            if (parent == null)
                throw new UnibridgeError("windows.parent_unreadable", "Can't capture the window (couldn't read its parent)");

            if (kind == "Virtual")
            {
                CaptureVirtualWindow(w, id, outPath);
                Done(0);
                return;
            }

            MethodInfo grab = WindowGrabMethod(parent);
            if (grab == null)
            {
                Debug.LogError($"{WindowTag} " + UnibridgeError.Text("windows.grab_not_found", $"GrabPixels(RenderTexture, Rect) not found ({parent.GetType().FullName})", "type", parent.GetType().FullName));
                Done(1);
                return;
            }
            MethodInfo repaintNow = WindowRepaintNowMethod(parent);
            if (repaintNow == null)
            {
                Debug.LogError($"{WindowTag} " + UnibridgeError.Text("windows.repaint_not_found", $"RepaintImmediately() not found ({parent.GetType().FullName})", "type", parent.GetType().FullName));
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
            // 描いた要素の一覧も欲しい場合（ブラウザで描き直す）。撮る描き直しと
            // 同じ1回を記録するので、画像と一覧は同じ瞬間のものになる
            string elementsOut = GetArg("-elementsOut");
            windowRecordElements = !string.IsNullOrEmpty(elementsOut);
            windowRecordTarget = w;
            windowLastElements = null;
            windowElementsError = null;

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

            if (windowRecordElements)
            {
                var list = new ImguiElementList
                {
                    ok = windowElementsError == null && windowLastElements != null,
                    reason = windowElementsError ?? "",
                    elements = windowLastElements ?? new ImguiElement[0],
                };
                File.WriteAllText(elementsOut, JsonUtility.ToJson(list));
                windowRecordElements = false;
            }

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
    /// 仮の窓（batch）を「撮る」。絵は無いので、描いた要素の一覧だけを返す。
    /// 画像のファイルは 1x1 の空の PNG を置く（受け取る側の形をそろえるため）
    /// </summary>
    private static void CaptureVirtualWindow(EditorWindow w, int id, string outPath)
    {
        string elementsOut = GetArg("-elementsOut");
        ImguiElement[] elements = RecordVirtualWindow(w);
        Vector2 size = VirtualSize(w);

        // UI Toolkit の部分は Unity に描かせた絵を敷く（描かれるものが無ければ 1x1 の空の PNG）。
        // 配色は画面に合わせる（-uiTheme light|dark。無ければ Unity の配色のまま）
        byte[] png = RenderVirtualUiLayer(w, size, GetArg("-uiTheme") ?? "");
        bool uiLayer = png != null;
        if (png == null)
        {
            var blank = new Texture2D(1, 1, TextureFormat.RGBA32, false);
            blank.SetPixel(0, 0, new Color(0, 0, 0, 0));
            blank.Apply();
            png = blank.EncodeToPNG();
            UnityEngine.Object.DestroyImmediate(blank);
        }
        Directory.CreateDirectory(Path.GetDirectoryName(outPath));
        File.WriteAllBytes(outPath, png);

        if (!string.IsNullOrEmpty(elementsOut))
        {
            File.WriteAllText(elementsOut, JsonUtility.ToJson(new ImguiElementList
            {
                ok = true,
                elements = elements,
            }));
        }

        var meta = new WindowCaptureMeta
        {
            ok = true,
            generation = WindowGeneration,
            id = id,
            type = w.GetType().FullName,
            title = w.titleContent != null ? w.titleContent.text : "",
            parentKind = "Virtual",
            widthPx = Mathf.RoundToInt(size.x),
            heightPx = Mathf.RoundToInt(size.y),
            pixelsPerPoint = 1,
            x = 0,
            y = 0,
            width = size.x,
            height = size.y,
            // 絵を敷いたときは絵も含める（円形メニューの切り替わりは部品の一覧に現れない）
            hash = WindowHash(System.Text.Encoding.UTF8.GetBytes(string.Join("|", elements.Select(e => $"{e.style}:{e.text}:{e.on}:{e.x}:{e.y}"))
                                                                  + (uiLayer ? WindowHash(png) : ""))),
            colors = 2,
            blank = elements.Length == 0,
            attempts = 1,
            bytes = png.Length,
            isVirtual = true,
            uiLayer = uiLayer,
            contentHeight = VirtualContentHeight(w),
            componentsTop = VirtualComponentsTop(w),
        };
        Debug.Log($"{WindowTag} capture {JsonUtility.ToJson(meta)}");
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
            if (windowRecordElements)
            {
                windowElementsError = BeginImguiRecording();
                try { repaintNow.Invoke(parent, null); }
                finally
                {
                    if (windowElementsError == null)
                    {
                        var all = new List<ImguiElement>(EndImguiRecording());
                        try { all.AddRange(CollectUieElements(windowRecordTarget)); }
                        catch (Exception e) { Debug.LogWarning($"{WindowTag} UI Toolkit の部品を拾えませんでした: {e.Message}"); }
                        windowLastElements = all.ToArray();
                    }
                }
            }
            else
            {
                repaintNow.Invoke(parent, null);
            }
            // 撮る範囲の単位は OS で違う。macOS（Metal・Retina）はポイントで渡して正しく撮れた（F22-7）。
            // Windows（表示倍率150%・OpenGL）ではピクセルとして扱われ、窓の 1/1.5 しか撮れず残りが白かった
            // （2026-10-15 実測）。倍率が1の Linux ではどちらでも同じ
            Rect grabRect = Application.platform == RuntimePlatform.OSXEditor
                ? new Rect(0, 0, rect.width, rect.height)
                : new Rect(0, 0, widthPx, heightPx);
            grab.Invoke(parent, new object[] { rt, grabRect });

            RenderTexture.active = rt;
            tex = new Texture2D(widthPx, heightPx, TextureFormat.RGBA32, false);
            tex.ReadPixels(new Rect(0, 0, widthPx, heightPx), 0, 0);
            tex.Apply();
            RenderTexture.active = previous;

            // 上下反転を戻す（F22）。**反転して届くかはグラフィックスAPI次第。**
            // macOS（Metal）では反転して届いたが、Linux のGUI常駐（-force-glcore）では
            // 正しい向きで届き、ここで反転させて**逆さまの絵**にしていた（押す座標の上下も
            // 逆になる。2026-10-05に実測）。UVの原点が上のAPI（Metal/D3D/Vulkan）だけ戻す
            Color32[] px = tex.GetPixels32();
            Color32[] flipped = px;
            if (SystemInfo.graphicsUVStartsAtTop)
            {
                flipped = new Color32[px.Length];
                for (int y = 0; y < heightPx; y++)
                    Array.Copy(px, y * widthPx, flipped, (heightPx - 1 - y) * widthPx, widthPx);
                tex.SetPixels32(flipped);
                tex.Apply();
            }

            colors = WindowColorSample(flipped);
            // 要素の一覧と一緒に返す絵は、ブラウザでは切り抜き（アイコン・サムネイル・
            // スライダー）にしか使わない。PNG だと FaceEmo の窓で数百KBになり、
            // 遠くから使うと押すたびに待たされるので JPEG にする
            return windowRecordElements ? tex.EncodeToJPG(80) : tex.EncodeToPNG();
        }
        catch (Exception e)
        {
            Exception inner = e.InnerException ?? e;
            Debug.LogError($"{WindowTag} " + UnibridgeError.Text("windows.capture_failed", $"Capture failed: {inner.GetType().Name}: {inner.Message}", "detail", $"{inner.GetType().Name}: {inner.Message}"));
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
    /// <summary>
    /// 窓の大きさを変える（画面のタブの幅に合わせる）。仮の窓は中身を組み直す。
    /// ツールが決めた最小の大きさより小さくはしない
    /// </summary>
    public static void ResizeEditorWindow()
    {
        try
        {
            if (!RequireWindowMode()) { Done(1); return; }

            int id = WindowIdArg();
            EditorWindow w = FindWindowById(id);
            if (w == null) throw new UnibridgeError("windows.not_found", $"Window not found: id={id}", "id", id);

            if (IsVirtualWindow(w))
            {
                Vector2 now = VirtualSize(w);
                var size = new Vector2(FloatArg("-width", now.x), FloatArg("-height", now.y));
                size = Vector2.Max(size, w.minSize);
                virtualSizes[w.GetInstanceID()] = size;
                HostVirtualWindow(w);
                // ★Inspector は、選んだときに窓の外にあったコンポーネントの中身を描かないまま持ち続ける。
                //   低い窓で選んでから伸ばしても、Pipeline Manager・VQT の中身が畳まれたまま（見出しだけ）で、
                //   中身の高さも伸びなかった。伸ばしたときは中身を作り直させる
                if (size.y > now.y + 1 && w.GetType().FullName == "UnityEditor.InspectorWindow")
                {
                    (w.GetType().GetProperty("tracker", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)
                        ?.GetValue(w) as ActiveEditorTracker)?.ForceRebuild();
                    HostVirtualWindow(w);
                }
            }
            else
            {
                Rect r = w.position;
                w.position = new Rect(r.x, r.y, FloatArg("-width", r.width), FloatArg("-height", r.height));
            }
            w.Repaint();
            Debug.Log($"{WindowTag} resized {{\"id\":{id}}}");
        }
        catch (Exception e)
        {
            Debug.LogError($"{WindowTag} ResizeEditorWindow failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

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
    // 対象を差す（L3-a2 の実装。F29）
    //
    // インスペクタは `Selection` を見て中身を決めるが、D22は
    // 「`Selection` はリクエストを跨いで持ち越さない」を要求する。そのままだと
    // **次のリクエストで撮った瞬間に空になる**（F31-3で実際に空を撮っている）。
    //
    // F29で実測した解決策がこれ: **立てて、描かせて、施錠して、戻す**。
    // 施錠したインスペクタは `Selection` が空でも対象を保持し、
    // 別のものが選ばれても追従しない（F29-2 / F29-3 / F29-4）。
    // つまりD22を1文字も変えずに、L3の対象だけが跨いで残る。
    //
    // ★「描かせて」が要る。`Selection` を立てただけでは窓はまだ拾っておらず、
    //   その状態で施錠すると**空を固定してしまう**。F29のプローブが
    //   施錠の前に1枚撮っていたのは、実はこの再描画を挟んでいたということ
    // =========================================================================

    /// <summary>
    /// 施錠のプロパティ。`InspectorWindow` 自身が持っている（基底ではない。F29-1）ので
    /// 型を上へ辿って探す。**持っていない型は施錠できない**＝正直に失敗する
    /// </summary>
    private static PropertyInfo WindowLockProperty(EditorWindow w)
    {
        for (Type t = w.GetType(); t != null && t != typeof(EditorWindow); t = t.BaseType)
        {
            PropertyInfo p = t.GetProperty("isLocked",
                BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic
                | BindingFlags.DeclaredOnly);
            if (p != null && p.GetSetMethod(true) != null) return p;
        }
        return null;
    }

    /// <summary>今その窓が何を見ているか。**施錠が効いたことの裏取り**にだけ使う</summary>
    private static UnityEngine.Object WindowInspectedObject(EditorWindow w)
    {
        for (Type t = w.GetType(); t != null && t != typeof(EditorWindow); t = t.BaseType)
        {
            MethodInfo m = t.GetMethod("GetInspectedObject",
                BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic
                | BindingFlags.DeclaredOnly, null, Type.EmptyTypes, null);
            if (m == null) continue;
            try { return m.Invoke(w, null) as UnityEngine.Object; }
            catch { return null; }
        }
        return null;
    }

    /// <summary>
    /// 撮る時と同じ経路で1回描かせる。**`Repaint()` では足りない**
    /// （あれは次のフレームに回す予約で、リクエストの中ではフレームが進まない）
    /// </summary>
    private static bool WindowRepaintNow(object parent)
    {
        MethodInfo m = WindowRepaintNowMethod(parent);
        if (m == null) return false;
        try { m.Invoke(parent, null); return true; }
        catch (Exception e)
        {
            Exception inner = e.InnerException ?? e;
            Debug.LogWarning($"{WindowTag} 再描画に失敗しました: {inner.GetType().Name}: {inner.Message}");
            return false;
        }
    }

    private static MethodInfo FindMethodInHierarchy(Type t, string name)
    {
        for (Type cur = t; cur != null; cur = cur.BaseType)
        {
            MethodInfo m = cur.GetMethod(name, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly);
            if (m != null) return m;
        }
        return null;
    }

    /// <summary>Inspector が見ている物の数（最初のエディターの targets）。分からなければ 0</summary>
    private static int InspectedCount(EditorWindow w)
    {
        try
        {
            var tracker = w.GetType().GetProperty("tracker", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)
                ?.GetValue(w) as ActiveEditorTracker;
            Editor[] eds = tracker?.activeEditors;
            return eds != null && eds.Length > 0 ? eds[0].targets.Length : 0;
        }
        catch
        {
            return 0;
        }
    }

    /// <summary>
    /// 窓に対象を差して固定する。`-targetId` を省くと**施錠を外す**（追従に戻す）。
    ///
    /// ★ここは特定のツールの話を一切していない。Unity本体の
    /// 「インスペクタの南京錠」を外から掛けているだけなので、
    /// 独自インスペクタを持つツール全部が同じ導線に乗る（F24-3）
    /// </summary>
    public static void SetEditorWindowTarget()
    {
        try
        {
            if (!RequireWindowMode()) { Done(1); return; }

            int id = WindowIdArg();
            string targetId = GetArg("-targetId");

            EditorWindow w = FindWindowById(id);
            if (w == null)
                throw new UnibridgeError("windows.window_closed", $"The window is no longer open: id={id}. Reload the list.", "id", id);

            string kind;
            object parent = WindowParentOf(w, out kind);
            // 撮れない窓に対象を差しても見えない。撮る側と同じ肯定形の門で揃える
            if (!WindowCapturable(kind) || parent == null)
                throw new UnibridgeError("windows.target_not_supported", $"Can't set a target for this window (parent: {kind}). Only floating windows (HostView) support it.", "kind", kind);

            PropertyInfo locker = WindowLockProperty(w);
            if (locker == null)
                throw new UnibridgeError("windows.lock_not_supported", $"This window can't be locked ({w.GetType().FullName} has no isLocked)", "type", w.GetType().FullName);

            UnityEngine.Object target = null;
            // アセット（Project で選んだもの）。Unity と同じく Inspector にそのアセットを出す
            string assetPath = GetArg("-assetPath");
            if (!string.IsNullOrEmpty(assetPath))
            {
                target = AssetDatabase.LoadMainAssetAtPath(assetPath);
                if (target == null)
                    throw new UnibridgeError("windows.asset_not_found", $"Asset not found: {assetPath}", "path", assetPath);
            }
            else if (!string.IsNullOrEmpty(targetId))
            {
                GlobalObjectId gid;
                if (!GlobalObjectId.TryParse(targetId, out gid))
                    throw new UnibridgeError("windows.invalid_object_id", $"Invalid GlobalObjectId: {targetId}", "id", targetId);
                target = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
                if (target == null)
                    throw new UnibridgeError("windows.gameobject_not_found", $"GameObject not found: {targetId}", "id", targetId);
            }

            // 複数（Hierarchy で複数選んでいる）。Unity と同じく、Inspector はまとめて直す表示になる
            UnityEngine.Object[] many = null;
            // 複数のアセット（Project で複数選んでいる。「|」区切り）。テクスチャの取り込み設定をまとめて直すなど
            string assetPaths = GetArg("-assetPaths");
            if (!string.IsNullOrEmpty(assetPaths))
            {
                var list = new List<UnityEngine.Object>();
                foreach (string one in assetPaths.Split('|'))
                {
                    UnityEngine.Object o = AssetDatabase.LoadMainAssetAtPath(one.Trim());
                    if (o != null) list.Add(o);
                }
                if (list.Count == 0) throw new UnibridgeError("windows.asset_not_found", $"Asset not found: {assetPaths}", "path", assetPaths);
                many = list.ToArray();
                target = many[many.Length - 1];
            }
            string targetIds = GetArg("-targetIds");
            if (string.IsNullOrEmpty(assetPath) && !string.IsNullOrEmpty(targetIds))
            {
                var list = new List<UnityEngine.Object>(GameObjectsOfIds(targetIds));
                if (list.Count == 0) throw new UnibridgeError("windows.gameobject_not_found", $"GameObject not found: {targetIds}", "id", targetIds);
                many = list.ToArray();
                target = many[many.Length - 1];
            }

            bool locked;
            if (target == null)
            {
                // 施錠を外す。**外すのに Selection は触らない**（触ると D22 の範囲が広がるだけ）
                locker.SetValue(w, false);
                locked = (bool)locker.GetValue(w);
            }
            else
            {
                // ★前の対象に固定したままだと、選択を変えても窓は追従しない（Costume_Dress を選んでも
                //   Plum のままだった）。いったん外してから選び、固定し直す
                locker.SetValue(w, false);
                // ★複数のときは、Inspector の「物をまとめて固定する」口（SetObjectsLocked。Unity の
                //   Properties… と同じ）を使う。選択を立てて固定するやり方では、窓は最後の1つしか
                //   見なかった（まとめて直す表示にならない）
                MethodInfo lockMany = many != null ? FindMethodInHierarchy(w.GetType(), "SetObjectsLocked") : null;
                if (lockMany != null)
                {
                    lockMany.Invoke(w, new object[] { new List<UnityEngine.Object>(many) });
                    // 固定した物から中身を作り直させる（作り直すまでは空のまま）
                    (w.GetType().GetProperty("tracker", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)
                        ?.GetValue(w) as ActiveEditorTracker)?.ForceRebuild();
                    WindowRepaintNow(parent);
                }
                // ★D22そのもの。立てて、戻す。戻すのは Dispose が引き受ける
                else using (many != null ? new SelectionScope(many) : new SelectionScope(target))
                {
                    // 施錠する前に**窓に拾わせる**。ここを飛ばすと空のまま固定される
                    WindowRepaintNow(parent);
                    locker.SetValue(w, true);
                }
                locked = (bool)locker.GetValue(w);
                // 戻した後の姿でもう一度描かせておく（次のキャプチャが1枚目にならないように）
                WindowRepaintNow(parent);
            }

            UnityEngine.Object inspected = WindowInspectedObject(w);
            var result = new WindowTargetResult
            {
                ok = true,
                generation = WindowGeneration,
                id = id,
                type = w.GetType().FullName,
                locked = locked,
                targetId = targetId ?? "",
                targetName = target != null ? target.name : "",
                // **頼んだものではなく、窓が実際に見ているもの**を返す。
                // 施錠が空を掴んでいたらここで分かる
                inspectedName = inspected != null ? inspected.name : "",
                inspectedType = inspected != null ? inspected.GetType().FullName : "",
                selectionAfter = Selection.activeObject != null ? Selection.activeObject.name : "",
                inspectedCount = InspectedCount(w),
            };
            Debug.Log($"{WindowTag} target {JsonUtility.ToJson(result)}");

            if (target != null && inspected == null)
                Debug.LogWarning($"{WindowTag} 施錠はしましたが、窓は何も見ていません（id={id}）。"
                                 + "対象が拾われる前に固定された可能性があります");
        }
        catch (Exception e)
        {
            Debug.LogError($"{WindowTag} SetEditorWindowTarget failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // =========================================================================
    // 押す（L3-c）
    //
    // `EditorWindow.SendEvent` に**窓ローカルの点座標**で投げる。F26で決着済み:
    //   - 送り口は最初から正しかった。届かなかった原因は**x座標**だった（F26-2）
    //   - `SendEvent` の `False` は「経路が違う」ではなく
    //     **「そこに押せるものが無い」**でもある。だから **False を失敗にしない**
    //   - 画像ピクセル ÷ `pixelsPerPoint` ＝ 窓の点座標。その換算は呼ぶ側でやる
    //     （`pixelsPerPoint` は毎回のキャプチャに載っている）
    //
    // ★世代IDを必須で受け取る（7.2.2）。常駐は9つ以上の経路で勝手に落ちて上がり直す。
    //   落ちて作り直された窓へ**古いスクリーンショットの座標でクリックが飛ぶ**と、
    //   ユーザーが見ていたのとは違うUIを押すことになる。
    //   `WindowGeneration` は static の初期化子なので**ドメインリロードでも変わる**
    //
    // ⚠ 押した先が `EditorUtility.DisplayDialog` を呼ぶことがある（F24-5に実例）。
    //   GUIモードのそれは**本当にメインスレッドを止める**（F13 / F24-5）。
    //   救済はここではなくモーダル脱出フック（F28-6）が持っている
    // =========================================================================

    /// <summary>1リクエストで送れるイベント数の上限。押し続けを1往復に詰め込ませない</summary>
    private const int MaxInputEvents = 64;

    /// <summary>
    /// 入力を1回ぶん送る。**押し下げと離しは同じリクエストにまとめて送る**
    /// （別リクエストに割ると、間に他のジョブが挟まって押しっぱなしになりうる）
    /// </summary>
    /// <summary>打つ1文字（改行は確定なので除く）</summary>
    private static bool IsTypedChar(WindowInputEvent e) =>
        e.type == "KeyDown" && !string.IsNullOrEmpty(e.character) && e.character != "\n" && string.IsNullOrEmpty(e.key);

    /// <summary>
    /// 入力中の欄（Unity が使い回す文字の編集器）に、events[from..to-1] の文字をまとめて入れる。
    /// 欄が入力中でなければ false（呼ぶ側は1文字ずつ送る）
    /// </summary>
    private static bool TryPrefillFocusedText(WindowInputEvent[] events, int from, int to)
    {
        try
        {
            var field = typeof(EditorGUI).GetField("s_RecycledEditor", BindingFlags.Static | BindingFlags.NonPublic);
            var editor = field?.GetValue(null) as TextEditor;
            // ★仮の窓は描く回ごとに GUI の状態を入れ替えるので、回の外では keyboardControl が 0 になる。
            //   入力中かどうかは「文字の欄を編集中か」と、使い回しの編集器が欄に付いているかで見る
            if (editor == null || editor.controlID == 0 || !EditorGUIUtility.editingTextField) return false;
            var sb = new System.Text.StringBuilder();
            for (int i = from; i < to; i++) sb.Append(events[i].character);
            // 全選択されていれば置き換え、そうでなければカーソルの位置に足す（本物の打ち込みと同じ）
            string text = editor.text ?? "";
            int a = Math.Min(editor.cursorIndex, editor.selectIndex);
            int b = Math.Max(editor.cursorIndex, editor.selectIndex);
            a = Mathf.Clamp(a, 0, text.Length);
            b = Mathf.Clamp(b, 0, text.Length);
            string next = text.Substring(0, a) + sb + text.Substring(b);
            editor.text = next;
            editor.cursorIndex = editor.selectIndex = a + sb.Length;
            return true;
        }
        catch
        {
            return false;
        }
    }

    public static void SendEditorWindowInput()
    {
        try
        {
            if (!RequireWindowMode()) { Done(1); return; }

            int id = WindowIdArg();

            string generation = GetArg("-generation");
            if (string.IsNullOrEmpty(generation))
                throw new UnibridgeError("windows.generation_required", "-generation is required (pass the generation ID from the capture)");
            if (!string.Equals(generation, WindowGeneration, StringComparison.Ordinal))
                throw new Exception($"stale_generation: generation mismatch"
                                    + $" (got {generation}, current {WindowGeneration})."
                                    + " The daemon was restarted. Capture again before sending input.");

            string inputPath = GetArg("-inputPath");
            if (string.IsNullOrEmpty(inputPath))
                throw new UnibridgeError("windows.input_path_required", "-inputPath is required");
            if (!File.Exists(inputPath))
                throw new UnibridgeError("windows.input_unreadable", $"Can't read the input file: {inputPath}", "path", inputPath);

            WindowInputRequest req = JsonUtility.FromJson<WindowInputRequest>(
                File.ReadAllText(inputPath));
            if (req == null || req.events == null || req.events.Length == 0)
                throw new UnibridgeError("windows.no_events", "No events to send");
            if (req.events.Length > MaxInputEvents)
                throw new UnibridgeError("windows.too_many_events", $"Up to {MaxInputEvents} events can be sent at once (got {req.events.Length})", "max", MaxInputEvents, "count", req.events.Length);

            EditorWindow w = FindWindowById(id);
            if (w == null)
                throw new UnibridgeError("windows.window_closed", $"The window is no longer open: id={id}. Reload the list.", "id", id);

            string kind;
            object parent = WindowParentOf(w, out kind);
            // ★撮れない窓は押さない。**見えないものを押させない**という規則で、
            //   撮る側の門（F22-8）と同じ肯定形で揃える。
            //   ドック配下へ `SendEvent` が通るかどうかは測っていないが、
            //   通ったとしても、ユーザーがその窓を見る手段が無い以上は撮り先が無い
            if (!WindowCapturable(kind) || parent == null)
                throw new UnibridgeError("windows.input_not_supported", $"Can't send input to this window (parent: {kind}). Only floating windows (HostView) accept input.", "kind", kind);

            string windowType = w.GetType().FullName;
            virtualShownDuringInput.Clear();
            virtualPingedDuringInput = 0;
            var before = new HashSet<int>();
            foreach (EditorWindow other in Resources.FindObjectsOfTypeAll<EditorWindow>())
                if (other != null) before.Add(other.GetInstanceID());

            // 仮の窓は、撮ったあとで配置が動くことがある。押そうとした部品を今の配置で探し、
            // 動いていたら押す点も同じだけずらす（見当たらなければ押さない）
            Vector2 anchorShift = Vector2.zero;
            if (IsVirtualWindow(w) && req.anchor != null && !string.IsNullOrEmpty(req.anchor.style))
                anchorShift = ResolveVirtualAnchor(w, req.anchor);

            var steps = new List<WindowInputStep>();
            int used = 0;
            bool closed = false;
            var sw = System.Diagnostics.Stopwatch.StartNew();

            for (int ei = 0; ei < req.events.Length; ei++)
            {
                WindowInputEvent spec = req.events[ei];
                spec.x += anchorShift.x;
                spec.y += anchorShift.y;
                // ★続けて打つ文字（KeyDown の character）は、最後の1文字の手前までを欄の文字として直接入れ、
                //   最後の1文字だけを送る。Unity の数の欄は1文字ごとに値を書き換え、「0.」で値が 0 に
                //   変わった時点で欄の入力が切れて、あとの「25」が届かなかった（0.25 が 0、1.5 が 1 になった）。
                //   値の書き換えを1回にする。欄が入力中でなければ、今までどおり1文字ずつ送る
                if (IsTypedChar(spec))
                {
                    int end = ei;
                    while (end + 1 < req.events.Length && IsTypedChar(req.events[end + 1])) end++;
                    if (end > ei && TryPrefillFocusedText(req.events, ei, end))
                    {
                        for (int k = ei; k < end; k++)
                            steps.Add(new WindowInputStep { type = "KeyDown", x = spec.x, y = spec.y, used = true });
                        ei = end;
                        spec = req.events[ei];
                        spec.x += anchorShift.x;
                        spec.y += anchorShift.y;
                    }
                }
                // アセットを落とす（Project から窓へドラッグしたのと同じ）。1件で
                // DragUpdated → DragPerform を送るので、ほかのイベントとは別に扱う
                // 色を選ぶ窓（ColorPicker）に色を入れ、開いた元の色の欄へ「色が変わった」を届ける。
                // ★Unity の色の窓は色の輪や R/G/B を独自に描くので部品として拾えない。色は画面で選んで渡す
                if (spec.type == "SetColor")
                {
                    bool set = SetPickerColor(w, spec.color, spec.intensity);
                    if (set) used++;
                    steps.Add(new WindowInputStep { type = spec.type, x = spec.x, y = spec.y, used = set });
                    continue;
                }
                if (spec.type == "DropAsset")
                {
                    bool accepted = DropAssetInto(w, spec);
                    if (accepted) used++;
                    steps.Add(new WindowInputStep { type = spec.type, x = spec.x, y = spec.y, used = accepted });
                    continue;
                }

                // 種類が分からないイベントは**送らずに止める**。ここまでに送った分は
                // 結果に残っているので、どこで止まったかは呼ぶ側から見える
                Event e = BuildInputEvent(spec);

                bool got;
                try
                {
                    got = IsVirtualWindow(w) ? VirtualSendEvent(w, e) : w.SendEvent(e);
                }
                catch (Exception ex)
                {
                    Exception inner = ex.InnerException ?? ex;
                    throw new UnibridgeError("windows.send_failed", $"Couldn't send {spec.type}: {inner.GetType().Name}: {inner.Message}", "type", spec.type, "detail", $"{inner.GetType().Name}: {inner.Message}");
                }

                if (got) used++;
                steps.Add(new WindowInputStep
                {
                    type = spec.type,
                    x = spec.x,
                    y = spec.y,
                    used = got,
                });

                // 押した結果その窓自身が閉じることがある（ボタンが窓を閉じる等）。
                // 気づかずに次を送ると `MissingReferenceException` になる
                if (w == null)
                {
                    closed = true;
                    break;
                }
            }
            sw.Stop();

            // 押した結果**新しく開いた窓**を返す。◉ を押して選択窓が出る、のような
            // 「押したら別の窓が出た」を、呼ぶ側が一覧を取り直さずに知れる。
            // ここでも型名は判断に使っていない（差分を返すだけ）
            var opened = new List<OpenWindowEntry>();
            var stillOpen = new HashSet<int>();
            foreach (EditorWindow other in Resources.FindObjectsOfTypeAll<EditorWindow>())
            {
                if (other == null) continue;
                int otherId = other.GetInstanceID();
                stillOpen.Add(otherId);
                if (Application.isBatchMode && !IsVirtualWindow(other)) continue;
                if (!before.Contains(otherId) || (virtualShownDuringInput.Contains(otherId) && otherId != id))
                    opened.Add(DescribeWindow(other));
            }
            var closedIds = new List<int>();
            foreach (int b in before)
                if (!stillOpen.Contains(b)) closedIds.Add(b);

            if (!closed) w.Repaint();

            // 指し示された物（欄の真ん中を押した）。アセットならパス、シーンの物なら GlobalObjectId
            string pingedAsset = "", pingedSceneId = "";
            if (virtualPingedDuringInput != 0)
            {
                UnityEngine.Object pinged = EditorUtility.InstanceIDToObject(virtualPingedDuringInput);
                if (pinged != null)
                {
                    if (EditorUtility.IsPersistent(pinged)) pingedAsset = AssetDatabase.GetAssetPath(pinged);
                    else
                    {
                        GameObject go = pinged as GameObject ?? (pinged as Component)?.gameObject;
                        if (go != null) pingedSceneId = GlobalObjectId.GetGlobalObjectIdSlow(go).ToString();
                    }
                }
            }

            var result = new WindowInputResult
            {
                ok = true,
                generation = WindowGeneration,
                id = id,
                type = windowType,
                sent = steps.Count,
                used = used,
                windowClosed = closed,
                steps = steps.ToArray(),
                opened = opened.ToArray(),
                closedIds = closedIds.ToArray(),
                pingedAsset = pingedAsset,
                pingedSceneId = pingedSceneId,
                elapsedMs = (int)sw.ElapsedMilliseconds,
            };
            Debug.Log($"{WindowTag} input {JsonUtility.ToJson(result)}");

            // ★**「効かなかった」は失敗ではない**（F26-2）。押せるものが無かっただけ。
            // 事実として言い、終了コードは0のままにする
            if (used == 0)
                Debug.LogWarning($"{WindowTag} 送った{steps.Count}件はどれも受け取られませんでした"
                                 + $"（id={id}）。その座標に押せるものが無かった可能性があります");
        }
        catch (Exception e)
        {
            Debug.LogError($"{WindowTag} SendEditorWindowInput failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    /// <summary>
    /// アセットを窓の点に落とす。Project からドラッグしてきたときと同じく、
    /// `DragAndDrop` に持たせてから DragUpdated を送り、窓が受けると言ったら（visualMode）
    /// DragPerform を送る。物を入れる欄なら差し込まれ、Inspector の空いた所にスクリプトなら
    /// コンポーネントとして付く。受けなければ何もしない（false）
    /// </summary>
    private static bool SetPickerColor(EditorWindow w, string hex, float intensity = 0f)
    {
        if (w.GetType().FullName != "UnityEditor.ColorPicker")
            throw new UnibridgeError("windows.set_color_wrong_window", "SetColor can only be sent to the Color Picker window");
        if (string.IsNullOrEmpty(hex) || !ColorUtility.TryParseHtmlString("#" + hex.TrimStart('#'), out Color c))
            throw new UnibridgeError("windows.set_color_invalid", $"Invalid SetColor color: {hex}", "color", hex);
        PropertyInfo prop = w.GetType().GetProperty("color", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic);
        if (prop == null || !prop.CanWrite) throw new UnibridgeError("windows.color_property_not_found", "ColorPicker.color not found");
        // HDR の欄なら明るさを掛ける（Unity の色の窓の Intensity と同じ。2 の何乗倍か）
        if (intensity != 0f && PickerIsHdr(w))
        {
            float k = Mathf.Pow(2f, intensity);
            c = new Color(c.r * k, c.g * k, c.b * k, c.a);
        }
        try { prop.SetValue(null, c); }
        catch (TargetInvocationException e) when (e.InnerException is ExitGUIException) { }
        // 色の欄は、開いた元の窓に届く "ColorPickerChanged" で ColorPicker.color を読みに行く
        if (!virtualOpeners.TryGetValue(w.GetInstanceID(), out var opener)) return false;
        DeliverCommand(opener.window, opener.container, "ColorPickerChanged");
        return true;
    }

    private static bool DropAssetInto(EditorWindow w, WindowInputEvent spec)
    {
        // ★Hierarchy の物（objectId）も落とせる。FaceEmo の Target Avatar のような、シーンの物を入れる欄に
        //   Hierarchy から運んでも入らなかった（2026-12-06、本人の報告）
        UnityEngine.Object obj;
        if (!string.IsNullOrEmpty(spec.objectId))
        {
            obj = ObjectOfId(spec.objectId);
            if (obj == null)
                throw new UnibridgeError("windows.object_not_found", $"GameObject not found: {spec.objectId}", "id", spec.objectId);
        }
        else
        {
            if (string.IsNullOrEmpty(spec.assetPath))
                throw new UnibridgeError("windows.drop_asset_path_required", "DropAsset requires assetPath");
            obj = AssetDatabase.LoadMainAssetAtPath(spec.assetPath);
            if (obj == null)
                throw new UnibridgeError("windows.asset_not_found", $"Asset not found: {spec.assetPath}", "path", spec.assetPath);
        }

        var pos = new Vector2(spec.x, spec.y);
        Func<Event, bool> send = ev => IsVirtualWindow(w) ? VirtualSendEvent(w, ev) : w.SendEvent(ev);
        DragAndDrop.PrepareStartDrag();
        DragAndDrop.objectReferences = new[] { obj };
        DragAndDrop.paths = string.IsNullOrEmpty(spec.objectId) ? new[] { spec.assetPath } : new string[0];
        DragAndDrop.visualMode = DragAndDropVisualMode.None;
        try
        {
            // 受ける部品は DragUpdated を使う（Use）か、visualMode を立てる。
            // ★画面の無い Unity では本物のドラッグが無いので visualMode が残らないことがある。両方見る
            bool updated = send(new Event { type = EventType.DragUpdated, mousePosition = pos });
            bool accepted = updated
                            || (DragAndDrop.visualMode != DragAndDropVisualMode.None
                                && DragAndDrop.visualMode != DragAndDropVisualMode.Rejected);
            if (!accepted) return false;
            send(new Event { type = EventType.DragPerform, mousePosition = pos });
            return true;
        }
        finally
        {
            send(new Event { type = EventType.DragExited, mousePosition = pos });
            DragAndDrop.PrepareStartDrag();
        }
    }

    /// <summary>
    /// 送ってよいイベントだけを組み立てる。**肯定形の白名簿**で、
    /// 知らない種類は組み立てずに投げる（`Repaint` や `ExecuteCommand` を
    /// 外から送らせない）
    /// </summary>
    private static Event BuildInputEvent(WindowInputEvent spec)
    {
        EventType type;
        switch (spec.type)
        {
            case "MouseDown":   type = EventType.MouseDown;   break;
            case "MouseUp":     type = EventType.MouseUp;     break;
            // ★`MouseMove` は**受け取られない**（F34-2）。IMGUIの窓は
            //   `wantsMouseMove` を立てないとこれを見ないため、送っても
            //   `used=false` で絵も変わらない。白名簿には残すが、当てにしない
            case "MouseMove":   type = EventType.MouseMove;   break;
            case "MouseDrag":   type = EventType.MouseDrag;   break;
            case "ScrollWheel": type = EventType.ScrollWheel; break;
            case "KeyDown":     type = EventType.KeyDown;     break;
            case "KeyUp":       type = EventType.KeyUp;       break;
            // フォーカス中のテキスト欄の中身を全選択する。キー（Ctrl+A / Cmd+A）は
            // OSで違うので、エディタのコマンドで送る。欄をクリックしても、すでに
            // フォーカスを持っている欄は全選択にならず、打った文字が後ろに足された
            case "SelectAll":
            {
                var cmd = EditorGUIUtility.CommandEvent("SelectAll");
                cmd.mousePosition = new Vector2(spec.x, spec.y);
                return cmd;
            }
            default:
                throw new UnibridgeError("windows.unknown_input_type", $"Unsupported input type: {spec.type ?? "(none)"} (MouseDown / MouseUp / MouseMove / MouseDrag / ScrollWheel / KeyDown / KeyUp)", "type", spec.type ?? "(none)");
        }

        EventModifiers mods = EventModifiers.None;
        if (spec.shift) mods |= EventModifiers.Shift;
        if (spec.ctrl) mods |= EventModifiers.Control;
        if (spec.alt) mods |= EventModifiers.Alt;
        if (spec.command) mods |= EventModifiers.Command;

        var e = new Event();
        e.type = type;
        // **窓ローカルの点**。画像ピクセルからの換算は呼ぶ側の仕事（F26-4）
        e.mousePosition = new Vector2(spec.x, spec.y);
        e.delta = new Vector2(spec.deltaX, spec.deltaY);
        e.button = spec.button;
        e.clickCount = spec.clickCount > 0 ? spec.clickCount : 1;
        e.modifiers = mods;

        if (type == EventType.KeyDown || type == EventType.KeyUp)
        {
            if (!string.IsNullOrEmpty(spec.key))
            {
                KeyCode kc;
                if (!Enum.TryParse<KeyCode>(spec.key, false, out kc))
                    throw new UnibridgeError("windows.unknown_key", $"Unknown key name: {spec.key} (use a UnityEngine.KeyCode name)", "key", spec.key);
                e.keyCode = kc;
            }
            // IMGUIのテキスト欄が見るのは `keyCode` ではなく **`character`** のほう。
            // 文字を打つときは `key` を空にして `character` だけ送る。
            //
            // ★裏取り済み（F34-3）。名前欄に `character:"Z"` を2回送ると `ZZ` に
            //   なり、同じ場所へ `key:"Y"`（`character` 無し）を送っても**絵は
            //   1ドットも変わらなかった**。なお `used` は後者でも `true` を返す
            //   ので、**打てたかどうかの判定には使えない**（F32-4と同じ罠）。
            //
            // ★テキスト欄をクリックすると**中身が全選択される**。そこへ1文字目を
            //   打つと元の値は消える（`Plum` → `Z`）。足したいなら先に `End` を
            //   送るなどして選択を解くこと
            if (!string.IsNullOrEmpty(spec.character))
                e.character = spec.character[0];
        }

        return e;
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
        /// <summary>
        /// いま前面（`EditorWindow.focusedWindow`）か。ツールの確認ダイアログが
        /// 開いている間は、それが前面になる。**どれがダイアログかを型名で決めない**ための材料
        /// </summary>
        public bool focused;
        public float x;
        public float y;
        public float width;
        public float height;
        public float pixelsPerPoint;
        /// <summary>色を選ぶ窓のとき: HDR の色の欄から開いたか</summary>
        public bool colorHdr;
        /// <summary>色を選ぶ窓のとき: 今の色（"r,g,b,a"）</summary>
        public string colorValue;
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
        /// <summary>batch の仮の窓。絵は無く、要素の一覧だけで描く</summary>
        public bool isVirtual;
        /// <summary>仮の窓で、UI Toolkit の部分を Unity に描かせた絵を返したか（画面はそれを下に敷く）</summary>
        public bool uiLayer;
        /// <summary>
        /// 仮の窓で、中で送らずに全部見せるのに要る高さ（窓の中の一番大きなスクロール域の中身から測る。
        /// 無ければ 0）。画面は窓をこの高さまで伸ばし、送るのはブラウザに任せる
        /// </summary>
        public float contentHeight;
        /// <summary>
        /// Inspector で、GameObject の見出しと Transform の下端（コンポーネントが始まる位置）。
        /// 分からない・GameObject でないときは 0
        /// </summary>
        public float componentsTop;
    }

    /// <summary>
    /// 送るイベント1件。**JsonUtilityが読める形**（publicフィールドのみ）。
    /// 座標は**窓ローカルの点**（画像ピクセルではない）
    /// </summary>
    [Serializable]
    private class WindowInputEvent
    {
        /// <summary>MouseDown / MouseUp / MouseMove / MouseDrag / ScrollWheel / KeyDown / KeyUp / SelectAll / DropAsset</summary>
        public string type;
        public float x;
        public float y;
        public int button;
        public int clickCount;
        /// <summary>`ScrollWheel` の量。マウス移動系では移動量</summary>
        public float deltaX;
        public float deltaY;
        /// <summary>`UnityEngine.KeyCode` の名前（KeyDown / KeyUp のみ）</summary>
        public string key;
        /// <summary>打ちたい文字。**IMGUIのテキスト欄はこちらしか見ない**</summary>
        public string character;
        /// <summary>落とすアセットのパス（DropAsset のみ。`Assets/...`）</summary>
        public string assetPath;
        /// <summary>落とすシーンの物の id（DropAsset のみ。GlobalObjectId。assetPath の代わり）</summary>
        public string objectId;
        /// <summary>入れる色（SetColor のみ。"RRGGBBAA"）</summary>
        public string color;
        /// <summary>HDR の色の明るさ（SetColor のみ。2 の何乗倍か。HDR の欄のときだけ効く）</summary>
        public float intensity;
        public bool shift;
        public bool ctrl;
        public bool alt;
        public bool command;
    }

    [Serializable]
    private class WindowInputRequest
    {
        public WindowInputEvent[] events;
        /// <summary>押そうとした部品（撮ったときの種類・文字・位置）。style が空なら無し</summary>
        public WindowInputAnchor anchor;
    }

    [Serializable]
    private class WindowInputAnchor
    {
        public string style;
        public string text;
        public float x, y, w, h;
    }

    [Serializable]
    private class WindowInputStep
    {
        public string type;
        public float x;
        public float y;
        /// <summary>`SendEvent` の戻り。**false は失敗ではない**（F26-2）</summary>
        public bool used;
    }

    [Serializable]
    private class WindowInputResult
    {
        public bool ok;
        public string generation;
        public int id;
        public string type;
        public int sent;
        /// <summary>受け取られた件数。0でも失敗ではない</summary>
        public int used;
        /// <summary>押した結果、その窓自身が閉じた</summary>
        public bool windowClosed;
        public WindowInputStep[] steps;
        /// <summary>押した結果あらたに開いた窓（◉ → 選択窓、のような連鎖）</summary>
        public OpenWindowEntry[] opened;
        public int[] closedIds;
        /// <summary>押した結果 Unity が指し示した（PingObject）アセットのパス。無ければ空</summary>
        public string pingedAsset;
        /// <summary>同じく、指し示したシーンの物（GlobalObjectId）。無ければ空</summary>
        public string pingedSceneId;
        public int elapsedMs;
    }

    [Serializable]
    private class WindowTargetResult
    {
        public bool ok;
        public string generation;
        public int id;
        public string type;
        /// <summary>施錠できたか。false は追従に戻したということ</summary>
        public bool locked;
        public string targetId;
        /// <summary>窓が見ている物の数（複数ならまとめて直す表示）</summary>
        public int inspectedCount;
        public string targetName;
        /// <summary>★頼んだものではなく**窓が実際に見ているもの**（施錠の裏取り）</summary>
        public string inspectedName;
        public string inspectedType;
        /// <summary>D22が守られたことの裏取り。空でないなら持ち越している</summary>
        public string selectionAfter;
    }
}
