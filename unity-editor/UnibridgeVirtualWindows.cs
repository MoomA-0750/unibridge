// =============================================================================
// UnibridgeVirtualWindows.cs
// batch の常駐で、ツールの窓を「仮の窓」として扱う（画面なし・本物の窓は作らない）。
//
// batch で EditorWindow を Show すると、表示先を作れずにプロセスごと落ちる（Vulkan:
// No DRI3）。そこで Show 系を横取りして本物の窓は作らず、窓の中身（rootVisualElement）を
// EditorPanel.FindOrCreate(窓) の panel に載せて配置を計算する。GUI で開いたときと同じ
// 配置になる（FaceEmo のメイン窓で実測）。
//
// 描くのは画面なし:
//   - IMGUI（窓の OnGUI・中の IMGUIContainer・ダイアログ）は、こちらで IMGUI の文脈を作って
//     呼ぶ。描画の行き着く先は記録だけ取って実際には描かない（UnibridgeImgui.cs の prefix）
//   - そのために GUIUtility.CheckOnGUI と Event.current の読み出しを差し替える
//     （どちらもエンジン本体の guiDepth を見ていて、窓の外では「OnGUI の外」と判定される）
//   - ID の状態は持ち主ごと（BeginContainerFromOwner / IMGUIContainer の guiState）。
//     無いと回ごとに ID がずれてクリックが成立しない
//
// 押すのは:
//   - 押した位置が IMGUIContainer（か IMGUI の窓）なら、IMGUI のイベントとして同じ文脈で回す
//   - UI Toolkit の部品なら、panel にポインタ／キーのイベントを送る
//
// ツールのモーダル（ShowModal）と EditorUtility.DisplayDialog は、仮の窓として一覧に出し、
// 答えが来るまで入れ子でこちらの要求を回して待つ（GUI の常駐のモーダル中と同じ通り道）。
// batch の DisplayDialog はそのままだと**既定の答えを即座に返す**（確認が勝手に通る）ので、
// 要求の処理中だけは必ず横取りする。
//
// Harmony が無いプロジェクトでは何もしない（窓は扱えないと返す）。
//
// 配置先: Assets/Editor/UnibridgeVirtualWindows.cs
// =============================================================================

using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Threading;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

public static partial class UnibridgeTools
{
    private static readonly List<EditorWindow> virtualWindows = new List<EditorWindow>();
    private static readonly Dictionary<int, Vector2> virtualSizes = new Dictionary<int, Vector2>();
    private static readonly HashSet<int> virtualCreatedGui = new HashSet<int>();
    private static readonly Vector2 VirtualDefaultSize = new Vector2(1000, 750);
    /// <summary>Unity が新しい窓に付ける既定の大きさ。これのままなら「決まっていない」とみなす</summary>
    private static readonly Vector2 UnityNewWindowSize = new Vector2(320, 550);
    private static bool virtualInstalled;
    private static string virtualError;

    /// <summary>キー入力の送り先（最後に押した IMGUI の場所）</summary>
    private static EditorWindow virtualKeyWindow;
    private static IMGUIContainer virtualKeyContainer;

    private const BindingFlags StaticAny = BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic;
    private const BindingFlags InstanceAny = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;

    private static MethodInfo vBeginGui, vEndGui, vBeginOwner, vBeginContainer, vEndContainer, vEditorPanelFindOrCreate;
    private static MethodInfo vPushParentClip, vPopParentClip;
    private static PropertyInfo vGuiState;
    private static FieldInfo vEventCurrent;
    /// <summary>EditorGUIUtility.currentViewWidth の上書き。窓が無いと画面の幅（640）が返る</summary>
    private static FieldInfo vOverriddenViewWidth;

    /// <summary>仮の窓の仕組みを差し込む（batch の常駐で1回）。失敗したら理由を返す</summary>
    private static string EnsureVirtualWindows()
    {
        if (!Application.isBatchMode) return "not in batch mode";
        if (virtualInstalled) return null;
        if (virtualError != null) return virtualError;
        string err = EnsureImguiPatched();
        if (err != null) return virtualError = err;

        try
        {
            vBeginGui = typeof(GUIUtility).GetMethod("BeginGUI", StaticAny);
            vEndGui = typeof(GUIUtility).GetMethod("EndGUI", StaticAny);
            vBeginOwner = typeof(GUIUtility).GetMethod("BeginContainerFromOwner", StaticAny);
            vBeginContainer = typeof(GUIUtility).GetMethods(StaticAny)
                .FirstOrDefault(m => m.Name == "BeginContainer" && m.GetParameters().Length == 1
                                     && m.GetParameters()[0].ParameterType.Name == "ObjectGUIState");
            vEndContainer = typeof(GUIUtility).GetMethod("EndContainer", StaticAny);
            vGuiState = typeof(IMGUIContainer).GetProperty("guiState", InstanceAny);
            vEventCurrent = typeof(Event).GetField("s_Current", StaticAny);
            vOverriddenViewWidth = typeof(EditorGUIUtility).GetField("s_OverriddenViewWidth", StaticAny);
            Type clipType = typeof(GUI).Assembly.GetType("UnityEngine.GUIClip");
            vPushParentClip = clipType?.GetMethods(StaticAny).FirstOrDefault(m => m.Name == "Internal_PushParentClip" && m.GetParameters().Length == 2);
            vPopParentClip = clipType?.GetMethod("Internal_PopParentClip", StaticAny);
            Type editorPanel = AppDomain.CurrentDomain.GetAssemblies()
                .Select(a => a.GetType("UnityEditor.UIElements.EditorPanel")).FirstOrDefault(t => t != null);
            vEditorPanelFindOrCreate = editorPanel?.GetMethod("FindOrCreate", StaticAny);

            if (vBeginGui == null || vEndGui == null || vBeginOwner == null || vBeginContainer == null
                || vEndContainer == null || vGuiState == null || vEventCurrent == null || vEditorPanelFindOrCreate == null
                || vPushParentClip == null || vPopParentClip == null)
                return virtualError = "Unity internals for virtual windows not found";

            PatchPrefix(typeof(GUIUtility).GetMethod("CheckOnGUI", StaticAny), nameof(VirtualCheckOnGUIPrefix));
            PatchPrefix(typeof(Event).GetProperty("current").GetGetMethod(), nameof(VirtualEventCurrentPrefix));

            foreach (MethodInfo m in typeof(EditorWindow).GetMethods(InstanceAny | BindingFlags.DeclaredOnly))
            {
                if (m.IsAbstract) continue;
                switch (m.Name)
                {
                    case "Show":
                    case "ShowUtility":
                    case "ShowPopup":
                    case "ShowAuxWindow":
                    case "ShowAsDropDown":
                    case "ShowTab":
                        PatchPrefix(m, nameof(VirtualShowPrefix));
                        break;
                    case "ShowModal":
                    case "ShowModalUtility":
                        PatchPrefix(m, nameof(VirtualShowModalPrefix));
                        break;
                    case "Focus":
                        PatchPrefix(m, nameof(VirtualFocusPrefix));
                        break;
                }
            }

            foreach (MethodInfo m in typeof(EditorUtility).GetMethods(BindingFlags.Static | BindingFlags.Public))
            {
                ParameterInfo[] ps = m.GetParameters();
                if (m.Name == "DisplayDialog" && ps.Length == 4 && ps.All(p => p.ParameterType == typeof(string)))
                    PatchPrefix(m, nameof(VirtualDisplayDialogPrefix));
                if (m.Name == "DisplayDialogComplex" && ps.Length == 5 && ps.All(p => p.ParameterType == typeof(string)))
                    PatchPrefix(m, nameof(VirtualDisplayDialogComplexPrefix));
            }

            virtualInstalled = true;
            Debug.Log($"{WindowTag} 仮の窓を使えるようにしました（batch では本物の窓を作らず、画面なしで描きます）");
            return null;
        }
        catch (Exception e)
        {
            Exception inner = e.InnerException ?? e;
            return virtualError = $"{inner.GetType().Name}: {inner.Message}";
        }
    }

    private static bool IsVirtualWindow(EditorWindow w)
    {
        return Application.isBatchMode && w != null && virtualWindows.Contains(w);
    }

    // --- prefix ---------------------------------------------------------------

    private static bool VirtualCheckOnGUIPrefix() => imguiHeadlessDepth == 0;

    private static bool VirtualEventCurrentPrefix(ref Event __result)
    {
        if (imguiHeadlessDepth == 0) return true;
        __result = (Event)vEventCurrent.GetValue(null);
        return false;
    }

    /// <summary>batch では本物の窓を作らない（作ると落ちる）。仮の窓として一覧に載せる</summary>
    private static bool VirtualShowPrefix(EditorWindow __instance)
    {
        if (!Application.isBatchMode) return true;
        RegisterVirtualWindow(__instance);
        return false;
    }

    private static bool VirtualFocusPrefix(EditorWindow __instance) => !Application.isBatchMode;

    /// <summary>モーダルは、閉じるまで入れ子でこちらの要求を回して待つ</summary>
    private static bool VirtualShowModalPrefix(EditorWindow __instance)
    {
        if (!Application.isBatchMode) return true;
        RegisterVirtualWindow(__instance);
        RunVirtualModal(__instance);
        return false;
    }

    private static bool ShouldVirtualizeDialog()
    {
        // 要求の処理中だけ（ユーザーが答えられる経路がある時だけ）。起動中の読み込みなどで
        // 出たものまで待つと、誰も答えられずに常駐が止まる
        return Application.isBatchMode && virtualInstalled && daemonCurrentMethod != null;
    }

    private static bool VirtualDisplayDialogPrefix(string title, string message, string ok, string cancel, ref bool __result)
    {
        if (!ShouldVirtualizeDialog()) return true;
        var buttons = string.IsNullOrEmpty(cancel) ? new[] { ok } : new[] { ok, cancel };
        __result = ShowVirtualDialog(title, message, buttons) == 0;
        return false;
    }

    private static bool VirtualDisplayDialogComplexPrefix(string title, string message, string ok, string cancel, string alt, ref int __result)
    {
        if (!ShouldVirtualizeDialog()) return true;
        int r = ShowVirtualDialog(title, message, new[] { ok, cancel, alt });
        // 0=ok / 1=cancel / 2=alt。答えずに閉じたら cancel
        __result = r < 0 ? 1 : r;
        return false;
    }

    // --- 仮の窓 ---------------------------------------------------------------

    private static void RegisterVirtualWindow(EditorWindow w)
    {
        if (w == null) return;
        virtualWindows.RemoveAll(x => x == null);
        if (!virtualWindows.Contains(w)) virtualWindows.Add(w);
        try { HostVirtualWindow(w); }
        catch (Exception e) { Debug.LogWarning($"{WindowTag} 仮の窓を組み立てられませんでした: {w.GetType().FullName}: {(e.InnerException ?? e).Message}"); }
    }

    /// <summary>
    /// 仮の窓の大きさ。開くときに指定された大きさ → ツールが自分で決めた大きさ（position）→
    /// 既定（ツールの最小の大きさより小さくしない）の順
    /// </summary>
    private static Vector2 VirtualSize(EditorWindow w)
    {
        if (virtualSizes.TryGetValue(w.GetInstanceID(), out Vector2 s)) return s;
        Vector2 size = w.position.size;
        if (size.x < 50 || size.y < 50 || size == UnityNewWindowSize)
            size = Vector2.Max(VirtualDefaultSize, w.minSize);
        return size;
    }

    /// <summary>窓の中身を画面なしの panel に載せ、配置を計算する</summary>
    private static IPanel HostVirtualWindow(EditorWindow w)
    {
        VisualElement root = w.rootVisualElement;
        var panel = (IPanel)vEditorPanelFindOrCreate.Invoke(null, new object[] { w });
        Vector2 size = VirtualSize(w);
        // ツールは窓の大きさを position から読んで中身の幅を決めることがある。Unity の既定
        // （320x550）のままだと、panel の大きさと食い違って中身が狭く組まれた。
        // 本物の窓が無いとき、position の設定は値をしまうだけ（UnityEditor の IL で確認）
        if (w.position.size != size) w.position = new Rect(0, 0, size.x, size.y);
        VisualElement tree = panel.visualTree;
        tree.style.width = size.x;
        tree.style.height = size.y;
        if (root.panel != panel)
        {
            root.RemoveFromHierarchy();
            tree.Add(root);
        }
        root.style.position = Position.Absolute;
        root.style.left = 0;
        root.style.top = 0;
        root.style.width = size.x;
        root.style.height = size.y;

        // UI Toolkit で中身を作る窓は、表示されたときに CreateGUI が呼ばれる。本物の窓が
        // 無いので代わりに1回だけ呼ぶ
        int id = w.GetInstanceID();
        if (!virtualCreatedGui.Contains(id))
        {
            virtualCreatedGui.Add(id);
            MethodInfo createGui = FindWindowMethod(w.GetType(), "CreateGUI");
            if (createGui != null) createGui.Invoke(w, null);
        }

        UpdateVirtualPanel(panel);
        return panel;
    }

    private static void UpdateVirtualPanel(IPanel panel)
    {
        panel.GetType().GetMethod("UpdateWithoutRepaint", InstanceAny)?.Invoke(panel, null);
        panel.GetType().GetMethod("ValidateLayout", InstanceAny)?.Invoke(panel, null);
    }

    /// <summary>窓の型（EditorWindow より下）に宣言されたメソッド</summary>
    private static MethodInfo FindWindowMethod(Type t, string name)
    {
        for (; t != null && t != typeof(EditorWindow); t = t.BaseType)
        {
            MethodInfo m = t.GetMethod(name, InstanceAny | BindingFlags.DeclaredOnly, null, Type.EmptyTypes, null);
            if (m != null) return m;
        }
        return null;
    }

    private static Rect RelativeBound(EditorWindow w, VisualElement ve)
    {
        Rect b = ve.worldBound;
        Rect r = w.rootVisualElement.worldBound;
        return new Rect(b.x - r.x, b.y - r.y, b.width, b.height);
    }

    /// <summary>
    /// IMGUI を1回分、画面なしで回す。container が null なら窓の OnGUI。
    /// mouse は窓ローカルの点
    /// </summary>
    private static void HeadlessImguiPass(EditorWindow w, IMGUIContainer container, Event e, Vector2? mouse)
    {
        Rect area = container != null ? RelativeBound(w, container) : new Rect(Vector2.zero, VirtualSize(w));
        if (area.width <= 0 || area.height <= 0) return;

        Action draw;
        if (container != null)
        {
            draw = () => container.onGUIHandler?.Invoke();
        }
        else
        {
            MethodInfo onGui = FindWindowMethod(w.GetType(), "OnGUI");
            if (onGui == null) return;
            draw = () => onGui.Invoke(w, null);
        }

        imguiHeadlessDepth++;
        // 窓の幅を知るコード（EditorGUIUtility.currentViewWidth）に、入れ物の幅を返す。
        // 窓が無いと画面の幅（batch では 640）が返り、右側が切れていた
        object savedViewWidth = vOverriddenViewWidth?.GetValue(null);
        vOverriddenViewWidth?.SetValue(null, area.width);
        try
        {
            Event.current = e;
            // ID とスクロール位置などの状態は、入れ物ごと（IMGUIContainer と同じ）。
            // 窓1つにまとめると、別の入れ物のスクロール領域の大きさが混ざった
            if (container != null) vBeginContainer.Invoke(null, new[] { vGuiState.GetValue(container) });
            else vBeginOwner.Invoke(null, new object[] { w });
            try
            {
                vBeginGui.Invoke(null, new object[] { 1, w.GetInstanceID(), 1 });
                // ★入れ物は**必ず (0,0) に置く**。切り抜き（BeginArea）は作られた時点のマウスで
                //   「有効か」が決まり、無効の中ではマウスのイベントが Ignore になる。マウスは
                //   BeginGUI で (0,0) に戻るので、入れ物が (0,0) に無いと押しても何も起きなかった
                //   （Inspector の中身は y=174 から）。位置のずれは記録したあとで足して戻す
                //   （RecordVirtualWindow）。マウスは入れ物の内側の座標で渡す
                Vector2? local = mouse.HasValue ? mouse.Value - area.position : (Vector2?)null;
                if (local.HasValue) Event.current.mousePosition = local.Value;
                // 親の切り抜きを入れ物の大きさにする（IMGUIContainer が描く前にしていること）。
                // 入れないと、前に描いた入れ物の切り抜きが残り、別の入れ物の幅で切られた
                // （FaceEmo の表情の一覧が Inspector の幅 447 で切れ、サムネイルが落ちた）
                vPushParentClip.Invoke(null, new object[] { Matrix4x4.identity, new Rect(0, 0, area.width, area.height) });
                GUILayout.BeginArea(new Rect(0, 0, area.width, area.height));
                // ★窓が無いと、最上位の切り抜きがエンジン本体の固定の大きさ（実測で幅447）に
                //   なる（入れ物の大きさと無関係。外から変える口は見つからなかった）。実際には
                //   描かないので、記録の「見えている範囲」がこの端で切れていたら入れ物の端まで
                //   広げる（UnibridgeImgui.cs の Record）。広げないと、FaceEmo の表情の一覧の
                //   右側とサムネイルが落ちた
                Rect stale = imguiVisibleRect();
                imguiHeadlessStaleRight = stale.xMax;
                imguiHeadlessStaleBottom = stale.yMax;
                imguiHeadlessAreaSize = area.size;
                if (local.HasValue) Event.current.mousePosition = local.Value;
                try
                {
                    draw();
                }
                catch (Exception ex)
                {
                    Exception inner = ex is TargetInvocationException ? ex.InnerException ?? ex : ex;
                    if (!(inner is ExitGUIException))
                        Debug.LogWarning($"{WindowTag} 画面なしの描画で例外: {inner.GetType().Name}: {inner.Message}");
                }
                try { GUILayout.EndArea(); } catch { /* ExitGUI で群が崩れていることがある */ }
                try { vPopParentClip.Invoke(null, null); } catch { }
                try { vEndGui.Invoke(null, new object[] { 1 }); } catch { }
            }
            finally
            {
                vEndContainer.Invoke(null, null);
            }
        }
        finally
        {
            imguiHeadlessDepth--;
            if (vOverriddenViewWidth != null) vOverriddenViewWidth.SetValue(null, savedViewWidth);
        }
    }

    /// <summary>Layout を回してから、その event を回す（GUILayout は Layout が先に要る）</summary>
    private static void HeadlessImguiEvent(EditorWindow w, IMGUIContainer container, Event e, Vector2? mouse)
    {
        if (e.type != EventType.Layout && e.type != EventType.Repaint)
            HeadlessImguiPass(w, container, new Event { type = EventType.Layout }, null);
        HeadlessImguiPass(w, container, e, mouse);
    }

    private static List<IMGUIContainer> VisibleContainers(EditorWindow w)
    {
        var list = new List<IMGUIContainer>();
        w.rootVisualElement.Query<IMGUIContainer>().ForEach(c =>
        {
            if (c.resolvedStyle.display == DisplayStyle.None || c.resolvedStyle.visibility == Visibility.Hidden) return;
            for (VisualElement p = c.parent; p != null; p = p.parent)
                if (p.resolvedStyle.display == DisplayStyle.None) return;
            Rect b = c.worldBound;
            if (b.width > 0 && b.height > 0) list.Add(c);
        });
        return list;
    }

    /// <summary>仮の窓を画面なしで描いて、要素を記録する</summary>
    private static ImguiElement[] RecordVirtualWindow(EditorWindow w)
    {
        IPanel panel = HostVirtualWindow(w);
        var all = new List<ImguiElement>();

        void RecordImgui(IMGUIContainer c)
        {
            HeadlessImguiPass(w, c, new Event { type = EventType.Layout }, null);
            string err = BeginImguiRecording();
            if (err != null) throw new Exception(err);
            ImguiElement[] got;
            try { HeadlessImguiPass(w, c, new Event { type = EventType.Repaint }, null); }
            finally { got = EndImguiRecording(); }
            // 入れ物は (0,0) に置いて描かせたので、窓の座標に戻す
            Vector2 o = c != null ? RelativeBound(w, c).position : Vector2.zero;
            foreach (ImguiElement el in got)
            {
                el.x += o.x; el.y += o.y;
                el.cx += o.x; el.cy += o.y;
            }
            all.AddRange(got);
        }

        // 窓の OnGUI（IMGUI だけの窓。UI Toolkit の窓では裏側に描かれる）
        if (FindWindowMethod(w.GetType(), "OnGUI") != null) RecordImgui(null);
        foreach (IMGUIContainer c in VisibleContainers(w)) RecordImgui(c);
        all.AddRange(CollectUieElements(w));

        foreach (ImguiElement el in all)
        {
            if (el.texture != null && string.IsNullOrEmpty(el.imageData))
                el.imageData = TextureDataUrl(el.texture, el.w, el.h);
        }
        return all.ToArray();
    }

    private static readonly Dictionary<string, string> textureDataCache = new Dictionary<string, string>();

    /// <summary>
    /// テクスチャを、要素の大きさに収まる PNG（data URL）にする。batch でも GPU は使えるので
    /// Blit して読み出す。縦横比は保つ（ブラウザ側は contain で置く）
    /// </summary>
    private static string TextureDataUrl(Texture tex, float w, float h)
    {
        try
        {
            float scale = Mathf.Min(Mathf.Max(1f, w) / Mathf.Max(1, tex.width), Mathf.Max(1f, h) / Mathf.Max(1, tex.height));
            scale *= 2f; // 高精細の画面向けに倍で作る
            int pw = Mathf.Clamp(Mathf.RoundToInt(tex.width * scale), 1, 256);
            int ph = Mathf.Clamp(Mathf.RoundToInt(tex.height * scale), 1, 256);
            string key = $"{tex.GetInstanceID()}/{pw}x{ph}/{tex.imageContentsHash}";
            if (!(tex is RenderTexture) && textureDataCache.TryGetValue(key, out string cached)) return cached;

            RenderTexture rt = RenderTexture.GetTemporary(pw, ph, 0, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
            RenderTexture prev = RenderTexture.active;
            Texture2D t2 = null;
            try
            {
                Graphics.Blit(tex, rt);
                RenderTexture.active = rt;
                t2 = new Texture2D(pw, ph, TextureFormat.RGBA32, false);
                t2.ReadPixels(new Rect(0, 0, pw, ph), 0, 0);
                t2.Apply();
                // 小さなアイコンは透明を保つため PNG、大きな絵（サムネイル）は JPEG。
                // PNG のままだとサムネイル1枚で約120KBになった
                bool large = pw * ph > 64 * 64;
                string url = large
                    ? "data:image/jpeg;base64," + Convert.ToBase64String(t2.EncodeToJPG(85))
                    : "data:image/png;base64," + Convert.ToBase64String(t2.EncodeToPNG());
                if (!(tex is RenderTexture)) textureDataCache[key] = url;
                return url;
            }
            finally
            {
                RenderTexture.active = prev;
                RenderTexture.ReleaseTemporary(rt);
                if (t2 != null) UnityEngine.Object.DestroyImmediate(t2);
            }
        }
        catch (Exception e)
        {
            Debug.LogWarning($"{WindowTag} 絵を画像にできませんでした: {tex?.name}: {e.Message}");
            return "";
        }
    }

    /// <summary>仮の窓に入力を1つ送る。受け取られたら true</summary>
    private static bool VirtualSendEvent(EditorWindow w, Event original)
    {
        // ★写しで扱う。panel の更新や先に回す Layout の回の途中で、渡されたイベントの種類が
        //   Ignore に書き換えられていた（押しても何も起きなかった）
        var e = new Event(original);
        IPanel panel = HostVirtualWindow(w);
        bool pointer = e.isMouse || e.type == EventType.ScrollWheel;
        bool hasOnGui = FindWindowMethod(w.GetType(), "OnGUI") != null;

        if (pointer)
        {
            Vector2 p = e.mousePosition;
            VisualElement picked = panel.Pick(p + w.rootVisualElement.worldBound.position);
            IMGUIContainer container = picked as IMGUIContainer ?? picked?.GetFirstAncestorOfType<IMGUIContainer>();
            bool onBackground = picked == null || picked == w.rootVisualElement || picked == panel.visualTree;
            string pickedName = picked == null ? "(none)" : $"{picked.GetType().Name}#{picked.name}";
            if (container != null || (onBackground && hasOnGui))
            {
                virtualKeyWindow = w;
                virtualKeyContainer = container;
                EventType sent = e.type;
                HeadlessImguiEvent(w, container, e, p);
                UpdateVirtualPanel(panel);
                Debug.Log($"{WindowTag} virtual input {sent} @({p.x},{p.y}) → IMGUI {(container != null ? container.name : "OnGUI")} [{pickedName}] used={e.type == EventType.Used} hot={GUIUtility.hotControl}");
                return e.type == EventType.Used;
            }
            virtualKeyWindow = null;
            virtualKeyContainer = null;
            bool got = DispatchVirtualUie(panel, e);
            Debug.Log($"{WindowTag} virtual input {e.type} @({p.x},{p.y}) → UI Toolkit [{pickedName}] used={got}");
            return got;
        }

        // キー・コマンドは、最後に押した IMGUI の場所へ。無ければ UI Toolkit のフォーカスへ
        if (virtualKeyWindow == w && (virtualKeyContainer != null || hasOnGui))
        {
            HeadlessImguiEvent(w, virtualKeyContainer, e, null);
            UpdateVirtualPanel(panel);
            return e.type == EventType.Used;
        }
        return DispatchVirtualUie(panel, e);
    }

    private static bool DispatchVirtualUie(IPanel panel, Event e)
    {
        EventBase evt;
        switch (e.type)
        {
            case EventType.MouseDown: evt = PointerDownEvent.GetPooled(e); break;
            case EventType.MouseUp: evt = PointerUpEvent.GetPooled(e); break;
            case EventType.MouseDrag:
            case EventType.MouseMove: evt = PointerMoveEvent.GetPooled(e); break;
            case EventType.ScrollWheel: evt = WheelEvent.GetPooled(e); break;
            case EventType.KeyDown: evt = KeyDownEvent.GetPooled(e); break;
            case EventType.KeyUp: evt = KeyUpEvent.GetPooled(e); break;
            case EventType.ExecuteCommand: evt = ExecuteCommandEvent.GetPooled(e); break;
            default: return false;
        }
        bool stopped;
        using (evt)
        {
            panel.visualTree.SendEvent(evt);
            stopped = evt.isPropagationStopped || evt.isDefaultPrevented;
        }
        UpdateVirtualPanel(panel);
        return stopped;
    }

    /// <summary>
    /// モーダルの仮の窓が閉じるまで、入れ子でこちらの要求（一覧・撮影・入力）を回す。
    /// backend からは GUI の常駐のモーダル中と同じに見える（inModal / PumpModalPassthrough）
    /// </summary>
    private static void RunVirtualModal(EditorWindow w)
    {
        if (daemonCurrentMethod == null)
        {
            Debug.LogWarning($"{WindowTag} 要求の処理中ではないので、モーダルの仮の窓を待てません: {w.GetType().FullName}");
            return;
        }
        Debug.Log($"{WindowTag} モーダルの仮の窓を開きました。閉じるまで待ちます: {w.GetType().FullName}");
        DateTime deadline = DateTime.UtcNow.AddMinutes(30);
        while (w != null && !daemonShutdownRequested && DateTime.UtcNow < deadline)
        {
            Interlocked.Exchange(ref daemonModalSeenTicks, DateTime.UtcNow.Ticks);
            PumpModalPassthrough();
            Thread.Sleep(10);
        }
        virtualWindows.RemoveAll(x => x == null);
        if (w != null)
        {
            Debug.LogWarning($"{WindowTag} モーダルの仮の窓を待ちきれずに閉じます: {w.GetType().FullName}");
            try { w.Close(); } catch { }
        }
    }

    /// <summary>ダイアログを仮の窓として出し、押されたボタンの番号を返す（閉じられたら -1）</summary>
    private static int ShowVirtualDialog(string title, string message, string[] buttons)
    {
        var dialog = ScriptableObject.CreateInstance<UnibridgeDialogWindow>();
        dialog.titleContent = new GUIContent(title ?? "");
        dialog.message = message ?? "";
        dialog.buttons = buttons.Where(b => !string.IsNullOrEmpty(b)).ToArray();
        virtualSizes[dialog.GetInstanceID()] = new Vector2(440, 180);
        dialog.ShowModalUtility(); // 横取りされて、閉じるまでここで待つ
        int result = dialog != null ? dialog.result : UnibridgeDialogWindow.lastResult;
        Debug.Log($"{WindowTag} ダイアログ「{title}」の答え: {(result >= 0 && result < buttons.Length ? buttons[result] : "(閉じた)")}");
        return result;
    }
}
