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

    /// <summary>こちらで入れた親の切り抜き（入れ子のモーダルの間は外して、閉じたら戻す）</summary>
    private struct ParentClip { public Matrix4x4 transform; public Rect rect; }
    private static readonly Stack<ParentClip> virtualParentClips = new Stack<ParentClip>();

    /// <summary>キー入力の送り先（最後に押した IMGUI の場所）</summary>
    private static EditorWindow virtualKeyWindow;
    private static IMGUIContainer virtualKeyContainer;

    private const BindingFlags StaticAny = BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic;
    private const BindingFlags InstanceAny = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;

    private static MethodInfo vBeginGui, vEndGui, vBeginOwner, vBeginContainer, vEndContainer, vEditorPanelFindOrCreate;
    /// <summary>GUILayout の配置の控えを入れ物ごとに切り替える・入れ物の大きさで配置する</summary>
    private static MethodInfo vLayoutBeginContainer, vLayoutFromContainer;
    private static PropertyInfo vContainerLayoutCache;
    private static FieldInfo vLayoutCurrent;
    /// <summary>窓の OnGUI 用の配置の控え（IMGUIContainer は自分で持っている）</summary>
    private static readonly Dictionary<int, object> virtualLayoutCaches = new Dictionary<int, object>();
    private static MethodInfo vPushParentClip, vPopParentClip, vClipCount, vClipPop, vClipPush, vClipTopRect;
    /// <summary>各回で BeginGUI の直後の切り抜きの数（入れ子のモーダルで外側の分だけ外すため）</summary>
    private static readonly Stack<int> virtualClipBaseline = new Stack<int>();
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
            Type layoutCacheType = typeof(GUILayoutUtility).GetNestedType("LayoutCache", BindingFlags.NonPublic | BindingFlags.Public);
            vLayoutBeginContainer = layoutCacheType == null ? null
                : typeof(GUILayoutUtility).GetMethod("BeginContainer", StaticAny, null, new[] { layoutCacheType }, null);
            vLayoutFromContainer = typeof(GUILayoutUtility).GetMethod("LayoutFromContainer", StaticAny, null, new[] { typeof(float), typeof(float) }, null);
            vContainerLayoutCache = typeof(IMGUIContainer).GetProperty("cache", InstanceAny);
            vLayoutCurrent = typeof(GUILayoutUtility).GetField("current", StaticAny);
            vBeginOwner = typeof(GUIUtility).GetMethod("BeginContainerFromOwner", StaticAny);
            vBeginContainer = typeof(GUIUtility).GetMethods(StaticAny)
                .FirstOrDefault(m => m.Name == "BeginContainer" && m.GetParameters().Length == 1
                                     && m.GetParameters()[0].ParameterType.Name == "ObjectGUIState");
            vEndContainer = typeof(GUIUtility).GetMethod("EndContainer", StaticAny);
            vGuiState = typeof(IMGUIContainer).GetProperty("guiState", InstanceAny);
            vEventCurrent = typeof(Event).GetField("s_Current", StaticAny);
            vOverriddenViewWidth = typeof(EditorGUIUtility).GetField("s_OverriddenViewWidth", StaticAny);
            Type clipType = typeof(GUI).Assembly.GetType("UnityEngine.GUIClip");
            // 描く変換・入力の変換・切り抜きの3つを取る方
            vPushParentClip = clipType?.GetMethods(StaticAny).FirstOrDefault(m => m.Name == "Internal_PushParentClip" && m.GetParameters().Length == 3);
            vPopParentClip = clipType?.GetMethod("Internal_PopParentClip", StaticAny);
            vClipCount = clipType?.GetMethod("Internal_GetCount", StaticAny);
            vClipPop = clipType?.GetMethod("Internal_Pop", StaticAny);
            vClipPush = clipType?.GetMethod("Internal_Push", StaticAny);
            vClipTopRect = clipType?.GetMethod("GetTopRect", StaticAny);
            Type editorPanel = AppDomain.CurrentDomain.GetAssemblies()
                .Select(a => a.GetType("UnityEditor.UIElements.EditorPanel")).FirstOrDefault(t => t != null);
            vEditorPanelFindOrCreate = editorPanel?.GetMethod("FindOrCreate", StaticAny);

            if (vBeginGui == null || vEndGui == null || vBeginOwner == null || vBeginContainer == null
                || vEndContainer == null || vGuiState == null || vEventCurrent == null || vEditorPanelFindOrCreate == null
                || vPushParentClip == null || vPopParentClip == null
                || vClipCount == null || vClipPop == null || vClipPush == null || vClipTopRect == null
                || vLayoutBeginContainer == null || vLayoutFromContainer == null || vContainerLayoutCache == null
                || vLayoutCurrent == null)
                return virtualError = "Unity internals for virtual windows not found";

            PatchPrefix(typeof(GUIUtility).GetMethod("CheckOnGUI", StaticAny), nameof(VirtualCheckOnGUIPrefix));
            Type recycled = typeof(EditorGUI).GetNestedType("RecycledTextEditor", BindingFlags.NonPublic);
            vRecycledActuallyEditing = recycled?.GetField("s_ActuallyEditing", StaticAny);
            if (vRecycledActuallyEditing != null)
                PatchPrefix(recycled.GetMethod("IsEditingControl", InstanceAny), nameof(VirtualIsEditingControlPrefix));
            // ★「今の窓にキー入力のフォーカスがあるか」も GUIView.current を見て、窓が無いと false。
            //   確定してから反映する文字欄（DelayedTextField。Inspector の名前など）は、これが false だと
            //   打った文字を毎回元の値に戻し、Return でも確定しなかった。小さいので呼び出し元
            //   （HasKeyboardFocus）に埋め込まれることがあり、両方に差す
            PatchPrefix(typeof(EditorGUIUtility).GetMethod("HasCurrentWindowKeyFocus", StaticAny), nameof(VirtualHasWindowFocusPrefix));
            PatchPrefix(typeof(EditorGUI).GetMethod("HasKeyboardFocus", StaticAny), nameof(VirtualHasKeyboardFocusPrefix));
            PatchPrefix(typeof(Event).GetProperty("current").GetGetMethod(), nameof(VirtualEventCurrentPrefix));
            // ★UI Toolkit が IMGUI の入れ物の大きさを測るとき（自分で DoOnGUI を呼ぶ）、Unity 本体が
            //   シーンの描画の準備（HandleUtility.BeginHandles）を挟む。窓が無いと中で null を踏み、
            //   大きさが測れずに中身が出なかった（NDMF Console など、高さが中身で決まる入れ物）。
            //   batch では描かないので、準備と片付けを飛ばす
            PatchPrefix(typeof(HandleUtility).GetMethod("BeginHandles", StaticAny, null, Type.EmptyTypes, null), nameof(VirtualSkipInBatchPrefix));
            // ★GUI を通らずに Graphics から直接描くものもある（プレハブで上書きした値の横の線。
            //   EditorGUI.DrawMarginLineForRect → Graphics.DrawTexture）。窓が無いと描き先が無く、
            //   Vulkan が壊れて Unity ごと落ちた（衣装の Inspector を撮ったとき）。画面なしの間は飛ばす
            foreach (MethodInfo m in typeof(Graphics).GetMethods(StaticAny))
                if (m.Name == "DrawTextureImpl" && m.GetMethodBody() != null) PatchPrefix(m, nameof(VirtualSkipWhileHeadlessPrefix));
            PatchPrefix(typeof(HandleUtility).GetMethod("EndHandles", StaticAny, null, Type.EmptyTypes, null), nameof(VirtualSkipInBatchPrefix));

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
                    // ★内部の口。Unity の選択窓（◉ で開く ObjectSelector）はここから開き、横取りして
                    //   いなかったので本物の窓を作ろうとして Unity ごと落ちた（DRI3 が無い）
                    case "ShowWithMode":
                    case "ShowPopupWithMode":
                        PatchPrefix(m, nameof(VirtualShowPrefix));
                        break;
                    case "ShowModal":
                    case "ShowModalUtility":
                        PatchPrefix(m, nameof(VirtualShowModalPrefix));
                        break;
                    case "Focus":
                        PatchPrefix(m, nameof(VirtualFocusPrefix));
                        break;
                    case "Close":
                        if (m.GetParameters().Length == 0) PatchPrefix(m, nameof(VirtualClosePrefix));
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
            // ★選択式の欄（EditorGUI.Popup・EnumPopup）とツールのメニュー（GenericMenu）は、最後に
            //   OS のメニューへ渡す口（DisplayCustomMenuWithSeparators の2つの版）を通る。batch では
            //   OS のメニューが出ず、押しても何も起きなかった（値を変えられない）。仮の窓で出す
            // ★物を入れる欄の真ん中を押すと、Unity はその物を Project・Hierarchy で光らせる（PingObject）。
            //   batch では光らせる窓が無いので、何を指したかを控えて画面に返す（画面の Project が光らせる）
            foreach (MethodInfo m in typeof(EditorGUIUtility).GetMethods(BindingFlags.Static | BindingFlags.Public))
                if (m.Name == "PingObject" && m.GetParameters().Length == 1 && m.GetMethodBody() != null)
                    PatchPrefix(m, m.GetParameters()[0].ParameterType == typeof(int)
                        ? nameof(VirtualPingIdPrefix) : nameof(VirtualPingObjectPrefix));
            MethodInfo selectorSend = typeof(EditorWindow).Assembly.GetType("UnityEditor.ObjectSelector")
                ?.GetMethod("SendEvent", InstanceAny, null, new[] { typeof(string), typeof(bool) }, null);
            if (selectorSend != null) PatchPrefix(selectorSend, nameof(VirtualSelectorSendEventPrefix));

            foreach (MethodInfo m in typeof(EditorUtility).GetMethods(StaticAny))
            {
                if (m.Name != "DisplayCustomMenuWithSeparators" || m.GetMethodBody() == null) continue;
                string[] names = m.GetParameters().Select(p => p.Name).ToArray();
                if (names.Length == 7 && names[2] == "separator" && names[6] == "showHotkey")
                    PatchPrefix(m, nameof(VirtualMenuShortPrefix));
                else if (names.Length == 10 && names[2] == "enabled")
                    PatchPrefix(m, nameof(VirtualMenuLongPrefix));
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

    // --- 仮の窓のメニュー --------------------------------------------------------

    /// <summary>今描いている入れ物（virtualDrawing と同じ順。窓の OnGUI は null）</summary>
    private static readonly List<IMGUIContainer> virtualDrawingContainers = new List<IMGUIContainer>();

    /// <summary>描き終わってから回す処理（メニューで選ばれたものを元の欄へ返す）</summary>
    private static readonly List<Action> virtualPending = new List<Action>();

    private static bool VirtualMenuShortPrefix(string[] options, bool[] separator, int[] selected,
        EditorUtility.SelectMenuItemFunction callback, object userData)
        => !ShowVirtualMenu(options, null, separator, selected, callback, userData);

    private static bool VirtualMenuLongPrefix(string[] options, bool[] enabled, bool[] separator, int[] selected,
        EditorUtility.SelectMenuItemFunction callback, object userData)
        => !ShowVirtualMenu(options, enabled, separator, selected, callback, userData);

    /// <summary>メニューを仮の窓として出す。出したら true（元の処理は飛ばす）</summary>
    private static bool ShowVirtualMenu(string[] options, bool[] enabled, bool[] separator, int[] selected,
        EditorUtility.SelectMenuItemFunction callback, object userData)
    {
        if (!ShouldVirtualizeDialog() || options == null) return false;
        EditorWindow src = virtualDrawing.Count > 0 ? virtualDrawing[virtualDrawing.Count - 1] : virtualKeyWindow;
        IMGUIContainer srcContainer = virtualDrawingContainers.Count > 0
            ? virtualDrawingContainers[virtualDrawingContainers.Count - 1] : virtualKeyContainer;

        var menu = ScriptableObject.CreateInstance<UnibridgeMenuWindow>();
        menu.titleContent = new GUIContent("Menu");
        menu.options = options;
        menu.enabledItems = enabled ?? new bool[0];
        menu.separators = separator ?? new bool[0];
        menu.selectedItems = selected ?? new int[0];
        menu.onSelect = i => virtualPending.Add(() =>
        {
            // ツールの受け口を呼び、選択式の欄には「選んだ」の合図を送る（本物の窓では
            // 受け口が GUIView.current へ送るが、窓が無いので届かない）
            try { callback?.Invoke(userData, options, i); }
            catch (Exception ex)
            {
                Exception inner = ex.InnerException ?? ex;
                Debug.LogWarning($"{WindowTag} メニューの受け口で例外: {inner.GetType().Name}: {inner.Message}");
            }
            DeliverCommand(src, srcContainer, "PopupMenuChanged");
        });
        int longest = options.Length == 0 ? 0 : options.Max(o => o?.Length ?? 0);
        virtualSizes[menu.GetInstanceID()] = new Vector2(
            Mathf.Clamp(longest * 7 + 48, 200, 520),
            Mathf.Clamp(options.Length * 24 + 16, 60, 640));
        RegisterVirtualWindow(menu);
        Debug.Log($"{WindowTag} メニューを仮の窓で出しました（{options.Length}件）");
        return true;
    }

    /// <summary>描き終わってから回す処理を回す（いちばん外側の入力のあと）</summary>
    private static void FlushVirtualPending()
    {
        if (imguiHeadlessDepth != 0) return;
        while (virtualPending.Count > 0)
        {
            Action a = virtualPending[0];
            virtualPending.RemoveAt(0);
            a();
        }
    }

    private static bool IsVirtualWindow(EditorWindow w)
    {
        return Application.isBatchMode && w != null && virtualWindows.Contains(w);
    }

    // --- prefix ---------------------------------------------------------------

    private static bool VirtualCheckOnGUIPrefix() => imguiHeadlessDepth == 0;

    private static bool VirtualSkipInBatchPrefix() => !Application.isBatchMode;

    private static bool VirtualSkipWhileHeadlessPrefix() => imguiHeadlessDepth == 0;

    private static FieldInfo vRecycledActuallyEditing;

    private static bool VirtualHasWindowFocusPrefix(ref bool __result)
    {
        if (imguiHeadlessDepth == 0) return true;
        __result = true;
        return false;
    }

    private static bool VirtualHasKeyboardFocusPrefix(int controlID, ref bool __result)
    {
        if (imguiHeadlessDepth == 0) return true;
        __result = GUIUtility.keyboardControl == controlID;
        return false;
    }

    /// <summary>
    /// ★テキスト欄が「編集中か」の判定は、最後に今の窓（GUIView.current）にフォーカスがあるかを
    ///   見る。窓が無いと null で例外になり、欄を押したあと Inspector の見出し（名前の欄）が
    ///   描けなくなった。画面なしで描いている間は、窓にフォーカスがあるとみなす
    /// </summary>
    private static bool VirtualIsEditingControlPrefix(TextEditor __instance, int id, ref bool __result)
    {
        if (imguiHeadlessDepth == 0) return true;
        __result = GUIUtility.keyboardControl == id && __instance.controlID == id
                   && (bool)vRecycledActuallyEditing.GetValue(null);
        return false;
    }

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
        // 開いた元（今描いている窓と入れ物）を控える。選択窓などが結果の合図を返す先
        // 選択窓は1つを使い回すので、開くたびに上書きする
        if (virtualDrawing.Count > 0)
            virtualOpeners[__instance.GetInstanceID()] = (virtualDrawing[virtualDrawing.Count - 1],
                virtualDrawingContainers[virtualDrawingContainers.Count - 1]);
        RegisterVirtualWindow(__instance);
        virtualShownDuringInput.Add(__instance.GetInstanceID());
        return false;
    }

    /// <summary>
    /// 入力を送っている間に開かれた（開き直された）窓。★選択窓（◉）は Unity が1つを使い回すので、
    /// 前に開いたものが残っていると「新しく開いた窓」に数えられず、◉ を押しても何も出なかった
    /// </summary>
    internal static readonly HashSet<int> virtualShownDuringInput = new HashSet<int>();

    /// <summary>入力を送っている間に指し示された（PingObject）物の instanceID。無ければ 0</summary>
    internal static int virtualPingedDuringInput;

    // 引数は位置（__0）で受ける（Unity の版で引数名が違ってもよいように。__args はこの Harmony では使えない）
    private static void VirtualPingIdPrefix(int __0)
    {
        if (Application.isBatchMode && __0 != 0) virtualPingedDuringInput = __0;
    }

    private static void VirtualPingObjectPrefix(UnityEngine.Object __0)
    {
        if (Application.isBatchMode && __0 != null) virtualPingedDuringInput = __0.GetInstanceID();
    }

    /// <summary>仮の窓を開いた元（窓と入れ物。窓の OnGUI なら入れ物は null）</summary>
    /// <summary>入れ物（窓の OnGUI なら窓）ごとのキー入力のフォーカス</summary>
    private static readonly Dictionary<object, int> virtualKeyboardControls = new Dictionary<object, int>();

    /// <summary>仮の窓のキー入力のフォーカスを外し、描き直させる（Undo のあと。打ちかけの文字を残さない）</summary>
    internal static void ClearVirtualKeyboardFocus()
    {
        virtualKeyboardControls.Clear();
        foreach (EditorWindow w in virtualWindows.ToArray())
            if (w != null) w.Repaint();
    }

    private static readonly Dictionary<int, (EditorWindow window, IMGUIContainer container)> virtualOpeners
        = new Dictionary<int, (EditorWindow, IMGUIContainer)>();

    /// <summary>
    /// ★選択窓は、選び直した・閉じたを開いた元の画面（GUIView）へ合図で送る。窓が無いと送り先が
    ///   null で、選んでも元の欄に届かなかった。開いた元へ描き終わってから届ける
    /// </summary>
    private static void VirtualSelectorSendEventPrefix(EditorWindow __instance, string eventName)
    {
        if (!Application.isBatchMode || !virtualOpeners.TryGetValue(__instance.GetInstanceID(), out var opener)) return;
        virtualPending.Add(() => DeliverCommand(opener.window, opener.container, eventName));
    }

    private static void DeliverCommand(EditorWindow w, IMGUIContainer container, string commandName)
    {
        if (w == null) return;
        if (container == null && FindWindowMethod(w.GetType(), "OnGUI") == null) return;
        Event cmd = EditorGUIUtility.CommandEvent(commandName);
        HeadlessImguiEvent(w, container, cmd, null);
        UpdateVirtualPanel(HostVirtualWindow(w));
    }

    private static bool VirtualFocusPrefix(EditorWindow __instance) => !Application.isBatchMode;

    /// <summary>
    /// ★仮の窓には入れ物の窓（m_Parent）が無いので、本来の Close はそこで例外になって窓が
    ///   残った（FaceEmo の確認ダイアログが OK を押しても閉じず、モーダルの待ちが終わらない）。
    ///   仮の窓は一覧から外して壊す
    /// </summary>
    private static bool VirtualClosePrefix(EditorWindow __instance)
    {
        if (!IsVirtualWindow(__instance)) return true;
        virtualWindows.Remove(__instance);
        if (virtualKeyWindow == __instance) { virtualKeyWindow = null; virtualKeyContainer = null; }
        // 自分を描いている途中（ボタンの処理の中）で壊すと、描き終わりの片付けが壊れた状態を
        // 触る（"the GUIStateObj is deleted, but is accessed"）。描き終わってから壊す
        virtualPendingClose.Add(__instance);
        FlushVirtualCloses();
        return false;
    }

    private static readonly List<EditorWindow> virtualPendingClose = new List<EditorWindow>();
    /// <summary>今描いている仮の窓（入れ子になる。モーダルの待ちの間の外側の窓も含む）</summary>
    private static readonly List<EditorWindow> virtualDrawing = new List<EditorWindow>();

    private static void FlushVirtualCloses()
    {
        for (int i = virtualPendingClose.Count - 1; i >= 0; i--)
        {
            EditorWindow w = virtualPendingClose[i];
            if (w != null && virtualDrawing.Contains(w)) continue;
            virtualPendingClose.RemoveAt(i);
            if (w != null) UnityEngine.Object.DestroyImmediate(w, true);
        }
    }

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
        bool installed = Application.isBatchMode ? virtualInstalled : guiDialogPatched;
        return installed && daemonCurrentMethod != null;
    }

    /// <summary>batch は仮の窓のダイアログ、GUI は窓を作らずに画面の答えを待つ</summary>
    private static int AskDialog(string title, string message, string[] buttons)
        => Application.isBatchMode ? ShowVirtualDialog(title, message, buttons) : WaitGuiDialogAnswer(title, message, buttons);

    private static bool VirtualDisplayDialogPrefix(string title, string message, string ok, string cancel, ref bool __result)
    {
        if (!ShouldVirtualizeDialog()) return true;
        var buttons = string.IsNullOrEmpty(cancel) ? new[] { ok } : new[] { ok, cancel };
        __result = AskDialog(title, message, buttons) == 0;
        return false;
    }

    private static bool VirtualDisplayDialogComplexPrefix(string title, string message, string ok, string cancel, string alt, ref int __result)
    {
        if (!ShouldVirtualizeDialog()) return true;
        int r = AskDialog(title, message, new[] { ok, cancel, alt });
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
        // ◉ の選択窓は Unity が 200x390 で開く。本物は使う人が広げられるが、ここでは広げられず、
        // 名前にアイコンが重なって読めなかった
        if (w.GetType().FullName == "UnityEditor.ObjectSelector")
            size = Vector2.Max(size, new Vector2(420, 560));
        // 色を選ぶ窓は、画面なしでは大きさが付かず既定（1000x750）になり、本物（幅 233）の4倍の幅に
        // 色の輪と横長の溝が間延びして並んだ。本物と同じ大きさにする（中身の高さは 475 で収まる）
        else if (w.GetType().FullName == "UnityEditor.ColorPicker")
            size = new Vector2(Mathf.Max(233, w.minSize.x), Mathf.Max(475, w.minSize.y));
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

    /// <summary>
    /// 仮の窓の UI Toolkit の部分を Unity 自身に描かせて PNG にする（背景は透明）。
    ///
    /// ★文字・ボタン・画像は部品として拾えるが、ツールが自分で頂点を組んで描く部品
    ///   （Gesture Manager の円形メニューの GmgCircleElement など）や、角丸・回転した背景は
    ///   部品の値からは描き直せない。panel の描き直し（Repaint）を RenderTexture に向けると、
    ///   batch でも Unity がそのまま描く（実測: 足した赤い箱も円形メニューも描かれた）。
    ///   IMGUI の入れ物は画面なしでは描かれない（記録だけ）ので、その部分は透明のまま残る。
    ///   何も描かれなければ null（呼ぶ側は従来どおり 1x1 の空の PNG を置く）
    /// </summary>
    private static bool renderingUiLayer;

    /// <summary>
    /// UI Toolkit の配色（テーマのスタイルシート）を、描く間だけ画面の配色に合わせて差し替える。
    /// ★Unity は自分の配色（このエディタは暗い配色）で描くので、明るい画面に敷くと、暗い配色の
    ///   薄い色の字が白地に乗って読めなかった（VRC Scene Descriptor。2026-11-18、本人の指摘）。
    ///   IMGUI の部分は画面が自分の配色で描き直しているので、合っていないのはここだけだった。
    ///   並び順を変えない（テーマのシートは先頭。後ろに回すとツールのシートより強くなる）。
    ///   返した控えで RestoreUiTheme が戻す
    /// </summary>
    private static List<KeyValuePair<VisualElement, StyleSheet[]>> SwapUiTheme(EditorWindow w, string theme)
    {
        var undo = new List<KeyValuePair<VisualElement, StyleSheet[]>>();
        if (theme != "light" && theme != "dark") return undo;
        bool wantDark = theme == "dark";
        if (EditorGUIUtility.isProSkin == wantDark) return undo;
        try
        {
            Type util = typeof(UnityEditor.UIElements.PropertyField).Assembly.GetType("UnityEditor.UIElements.UIElementsEditorUtility");
            var dark = util?.GetMethod("GetCommonDarkStyleSheet", StaticAny)?.Invoke(null, null) as StyleSheet;
            var light = util?.GetMethod("GetCommonLightStyleSheet", StaticAny)?.Invoke(null, null) as StyleSheet;
            if (dark == null || light == null) return undo;
            StyleSheet from = wantDark ? light : dark, to = wantDark ? dark : light;
            for (VisualElement ve = w.rootVisualElement; ve != null; ve = ve.hierarchy.parent)
            {
                int n = ve.styleSheets.count;
                var before = new StyleSheet[n];
                bool has = false;
                for (int i = 0; i < n; i++)
                {
                    before[i] = ve.styleSheets[i];
                    if (before[i] == from) has = true;
                }
                if (!has) continue;
                ve.styleSheets.Clear();
                foreach (StyleSheet sheet in before) ve.styleSheets.Add(sheet == from ? to : sheet);
                undo.Add(new KeyValuePair<VisualElement, StyleSheet[]>(ve, before));
            }
        }
        catch (Exception e)
        {
            Debug.LogWarning($"[UnibridgeTools] UI Toolkit の配色を差し替えられませんでした: {(e.InnerException ?? e).Message}");
            RestoreUiTheme(undo);
            undo.Clear();
        }
        return undo;
    }

    private static void RestoreUiTheme(List<KeyValuePair<VisualElement, StyleSheet[]>> undo)
    {
        foreach (var kv in undo)
        {
            kv.Key.styleSheets.Clear();
            foreach (StyleSheet sheet in kv.Value) kv.Key.styleSheets.Add(sheet);
        }
    }

    private static bool loggedPanelScaleProps;

    private static byte[] RenderVirtualUiLayer(EditorWindow w, Vector2 size, string theme = "", float scale = 1f)
    {
        // ★ダイアログ（モーダル）の入れ子のループの中では描かない。ループの中で Unity に panel を描かせたら
        //   常駐の main thread が戻らなくなった（Modular Avatar の Setup Outfit のエラーの窓で実測。23分止まった）。
        //   描いている途中に同じ処理が呼ばれた場合も描かない
        if (renderingUiLayer || DaemonInModal()) return null;
        // 一度に描けるのは 4096 まで。それより大きな窓（縦に長い Inspector）は絵を敷かない
        // （画面は絵を窓の大きさに引き伸ばして敷くので、切った絵では位置がずれる。文字は部品として出る）
        if (size.x > 4096 || size.y > 4096) return null;
        // 倍率を上げて描く（絵の大きさが上限を越えるなら上げない）
        if (size.x * scale > 4096 || size.y * scale > 4096) scale = 1f;
        var panel = w.rootVisualElement?.panel;
        MethodInfo repaint = panel?.GetType().GetMethod("Repaint", InstanceAny, null, new[] { typeof(Event) }, null);
        if (repaint == null) return null;
        int pw = Mathf.Clamp(Mathf.RoundToInt(size.x * scale), 1, 4096), ph = Mathf.Clamp(Mathf.RoundToInt(size.y * scale), 1, 4096);
        // panel の倍率（点 → 画素）を上げて、倍の大きさの絵いっぱいに描かせる。書き換えられなければ等倍で描く
        PropertyInfo panelPpp = scale > 1f ? panel.GetType().GetProperty("pixelsPerPoint", InstanceAny) : null;
        object pppBefore = null;
        if (panelPpp != null && panelPpp.CanWrite)
        {
            try { pppBefore = panelPpp.GetValue(panel); panelPpp.SetValue(panel, scale); }
            catch { pppBefore = null; }
        }
        if (scale > 1f && pppBefore == null)
        {
            // 調べ: panel の型で書き換えられる倍率の口（一度だけ出す）
            if (!loggedPanelScaleProps)
            {
                loggedPanelScaleProps = true;
                var names = new List<string>();
                for (Type t = panel.GetType(); t != null; t = t.BaseType)
                    foreach (var pi in t.GetProperties(InstanceAny | BindingFlags.DeclaredOnly))
                        if (pi.Name.IndexOf("ixel", StringComparison.OrdinalIgnoreCase) >= 0 || pi.Name.IndexOf("scale", StringComparison.OrdinalIgnoreCase) >= 0)
                            names.Add($"{t.Name}.{pi.Name}{(pi.GetSetMethod(true) != null ? "(set)" : "")}");
                Debug.Log($"[UnibridgeWindows] panel の倍率の口: {string.Join(", ", names)}");
            }
            pw = Mathf.Clamp(Mathf.RoundToInt(size.x), 1, 4096);
            ph = Mathf.Clamp(Mathf.RoundToInt(size.y), 1, 4096);
        }
        // ★Linear で描かせる。sRGB にすると、Unity が描いた（もう sRGB の）色をもう一度 sRGB に直して
        //   書き込み、暗い欄（#2a2a2a）が灰色（#6e6e6e）に、字が白っぽく浮いた（色空間が Linear のプロジェクト）
        RenderTexture rt = RenderTexture.GetTemporary(pw, ph, 24, RenderTextureFormat.ARGB32, RenderTextureReadWrite.Linear);
        RenderTexture prev = RenderTexture.active;
        // ★IMGUI の入れ物は描かせない（部品として別に拾っている）。描かせると Inspector の OnGUI が
        //   窓の外で走り「AddCursorRect called outside an editor OnGUI」がログに何十回も出た。
        //   visible は配置を変えないので、隠して描いて戻す
        var hidden = new List<IMGUIContainer>();
        w.rootVisualElement.Query<IMGUIContainer>().ForEach(c =>
        {
            if (c.visible) { c.visible = false; hidden.Add(c); }
        });
        imguiHeadlessDepth++;
        renderingUiLayer = true;
        var themeUndo = SwapUiTheme(w, theme);
        try
        {
            if (themeUndo.Count > 0) UpdateVirtualPanel(panel);
            RenderTexture.active = rt;
            GL.Clear(true, true, new Color(0, 0, 0, 0));
            GL.Viewport(new Rect(0, 0, pw, ph));
            repaint.Invoke(panel, new object[] { new Event { type = EventType.Repaint } });
            RenderTexture.active = rt;
            Texture2D t2 = ScratchTexture(pw, ph);
            t2.ReadPixels(new Rect(0, 0, pw, ph), 0, 0);
            t2.Apply();
            bool any = false;
            foreach (Color32 c in t2.GetPixels32())
                if (c.a > 8) { any = true; break; }
            return any ? t2.EncodeToPNG() : null;
        }
        catch (Exception e)
        {
            Debug.LogWarning($"[UnibridgeTools] 仮の窓の UI Toolkit を描けませんでした: {(e.InnerException ?? e).Message}");
            return null;
        }
        finally
        {
            if (pppBefore != null)
            {
                try { panelPpp.SetValue(panel, pppBefore); } catch { }
            }
            if (themeUndo.Count > 0)
            {
                RestoreUiTheme(themeUndo);
                UpdateVirtualPanel(panel);
            }
            foreach (IMGUIContainer c in hidden) c.visible = true;
            renderingUiLayer = false;
            imguiHeadlessDepth--;
            RenderTexture.active = prev;
            RenderTexture.ReleaseTemporary(rt);
        }
    }

    /// <summary>
    /// 窓の中で送らずに全部見せるのに要る高さ。一番大きなスクロール域（Inspector なら中身の一覧）の
    /// 「見えている高さ」を「中身の高さ」に置き換えた窓の高さ。スクロール域が無ければ 0。
    /// ★窓の高さを枠に合わせて中で送らせていたが、仮の窓にはホイールが届かず、縦に長い Inspector の
    ///   下の方（Gesture Manager の円形メニューの下半分など）が見られなかった
    /// </summary>
    private static float VirtualContentHeight(EditorWindow w)
    {
        VisualElement root = w.rootVisualElement;
        if (root == null) return 0;
        ScrollView best = null;
        float bestArea = 0;
        root.Query<ScrollView>().ForEach(sv =>
        {
            if (sv.resolvedStyle.display == DisplayStyle.None) return;
            Rect r = sv.contentViewport.layout;
            float area = r.width * r.height;
            if (area > bestArea) { bestArea = area; best = sv; }
        });
        if (best == null) return 0;
        float viewport = best.contentViewport.layout.height;
        float content = best.contentContainer.layout.height;
        if (float.IsNaN(viewport) || float.IsNaN(content) || content <= 0) return 0;
        // ★中身が入りきっていても同じ式で返す（入りきったら 0 を返していたので、伸ばす → 0 → 戻す →
        //   入りきらない → 伸ばす、を繰り返して窓の大きさの変更が数百回届いた）
        // ぴったりだと Unity が縦のスクロールバーを出し、その分だけ中身が狭くなる。少し余裕を取る
        // ★上限は 4000 だった。ブレンドシェイプの多い物（体のメッシュ）は Inspector が 1万px を超え、
        //   4000 より下の欄（マテリアルの ◉ など）を押しても窓の外で、Unity に届かなかった。
        //   上限は描き込むテクスチャの限界（16384）より内側に置く
        return Mathf.Min(16000f, root.layout.height - viewport + content + 8);
    }

    /// <summary>
    /// Inspector で、GameObject の見出し（名前・有効・タグ・レイヤー）と Transform の下端
    /// （＝コンポーネントが始まる位置）。窓ローカルの点で、分からなければ 0。
    /// 画面はこれより上を自前で描き、下だけ Unity の描画を出す
    /// </summary>
    private static float VirtualComponentsTop(EditorWindow w)
    {
        if (w == null || w.GetType().FullName != "UnityEditor.InspectorWindow") return 0;
        VisualElement root = w.rootVisualElement;
        if (root == null) return 0;
        Type editorElement = typeof(Editor).Assembly.GetType("UnityEditor.UIElements.EditorElement");
        PropertyInfo editorProp = editorElement?.GetProperty("editor", InstanceAny);
        if (editorProp == null) return 0;
        float top = 0;
        bool sawGameObject = false;
        root.Query<VisualElement>().ForEach(e =>
        {
            if (!editorElement.IsInstanceOfType(e) || e.resolvedStyle.display == DisplayStyle.None) return;
            UnityEngine.Object target = (editorProp.GetValue(e) as Editor)?.target;
            if (target is GameObject) sawGameObject = true;
            else if (!(target is Transform)) return;
            Rect r = e.worldBound;
            float bottom = r.yMax - root.worldBound.y;
            if (!float.IsNaN(bottom) && bottom > top) top = bottom;
        });
        // GameObject 以外（アセット・マテリアル）は全部 Unity の描画で出す
        return sawGameObject ? top : 0;
    }

    private static void UpdateVirtualPanel(IPanel panel)
    {
        // ★配置の計算の中で、UI Toolkit は高さが中身で決まる IMGUI の入れ物を自分で描いて測る
        //   （IMGUIContainer.DoMeasure）。窓が無いと Event.current が null・CheckOnGUI が例外になり、
        //   測れずに例外が出ていた（VRC Avatar Descriptor の Inspector）。こちらの描画と同じく
        //   「画面なしで描いている間」として扱う
        imguiHeadlessDepth++;
        try
        {
            panel.GetType().GetMethod("UpdateWithoutRepaint", InstanceAny)?.Invoke(panel, null);
            panel.GetType().GetMethod("ValidateLayout", InstanceAny)?.Invoke(panel, null);
        }
        finally
        {
            imguiHeadlessDepth--;
        }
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

    private static object LayoutCacheFor(EditorWindow w, IMGUIContainer container)
    {
        if (container != null) return vContainerLayoutCache.GetValue(container);
        int id = w.GetInstanceID();
        if (!virtualLayoutCaches.TryGetValue(id, out object cache))
        {
            Type t = vContainerLayoutCache.PropertyType;
            ConstructorInfo ctor = t.GetConstructor(InstanceAny, null, Type.EmptyTypes, null);
            cache = ctor != null ? ctor.Invoke(null) : Activator.CreateInstance(t, InstanceAny, null, new object[] { id }, null);
            virtualLayoutCaches[id] = cache;
        }
        return cache;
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
        virtualDrawing.Add(w);
        virtualDrawingContainers.Add(container);
        // ★Repaint の回は、捨てる描き先を当てておく。GUI.DrawTexture と GUIStyle.Draw は記録の
        //   prefix が描かずに済ませるが、それ以外の描き方（色を選ぶ窓の色見本の
        //   GUI.DrawTextureWithTexCoords など）は本当に GPU へ描く。窓が無いと描き先が無く、Vulkan が
        //   「Missing Vulkan framebuffer attachment image?」を出したあと、次の読み出し（絵を画像にする
        //   ReadPixels）でドライバーごと落ちていた（Directional Light の色を押すたびに常駐が落ちた）
        RenderTexture sinkTarget = null;
        RenderTexture sinkPrevious = null;
        if (e.type == EventType.Repaint && imguiHeadlessDepth == 1)
        {
            sinkPrevious = RenderTexture.active;
            sinkTarget = RenderTexture.GetTemporary(Mathf.Max(1, Mathf.CeilToInt(area.width)), Mathf.Max(1, Mathf.CeilToInt(area.height)), 0);
            RenderTexture.active = sinkTarget;
        }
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
                // ★窓が無いと、BeginGUI は切り抜きの積み重ねを空にしない。前の回の分が下に
                //   溜まり、その大きさで切られていた（固定の幅447 に見えていたもの・モーダルの
                //   ダイアログが外側の入れ物の大きさで切られたもの）。描く途中で抜ける（ExitGUI）
                //   ときに外し損ねて溜まる。いちばん外側の回では、毎回空にする（本来の始まりは0）
                int clipCount = (int)vClipCount.Invoke(null, null);
                if (imguiHeadlessDepth == 1)
                    for (; clipCount > 0; clipCount--) vClipPop.Invoke(null, null);
                virtualClipBaseline.Push(clipCount);
                // 入れ物は (0,0) に置いて描き、位置のずれは記録したあとで足して戻す
                // （RecordVirtualWindow）。マウスは入れ物の内側の座標で渡す
                Vector2? local = mouse.HasValue ? mouse.Value - area.position : (Vector2?)null;

                // ★押すときは、親の切り抜きに「押す点を (0,0) に移す」変換を入れる。窓が無いと
                //   エンジン本体のマウスの絶対位置は (0,0) から動かず（入れる口も無い）、切り抜きは
                //   その点を含むときだけ有効になる（無効の中ではマウスのイベントが Ignore）。また
                //   変換が無いと切り抜きの座標の付け替えも素通しになり、スクロール領域の中と後ろの
                //   部品が押せなかった（FaceEmo の確認ダイアログのボタン・表情の一覧のチェック）。
                //   変換を入れると、エンジンが各切り抜きで正しい位置と有効・無効を計算する
                Matrix4x4 parentTransform = Matrix4x4.identity;
                if (local.HasValue)
                {
                    parentTransform = Matrix4x4.Translate(-(Vector3)local.Value);
                    e.mousePosition = local.Value;
                    Event.current = e;
                }
                // 親の切り抜きを入れ物の大きさにする（IMGUIContainer が描く前にしていること）
                Rect parentClip = new Rect(0, 0, area.width, area.height);
                vPushParentClip.Invoke(null, new object[] { parentTransform, parentTransform, parentClip });
                virtualParentClips.Push(new ParentClip { transform = parentTransform, rect = parentClip });
                // ★配置は IMGUIContainer と同じく、入れ物ごとの控えで組み、Layout のあとで入れ物の
                //   大きさに合わせる。GUILayout.BeginArea で囲むと、Layout のときだけ範囲の群が
                //   幅0で作られ、その中で「見えている幅」を読む部品が幅1で組んだ（TreeView の行。
                //   FaceEmo の表情パターンの一覧が、行の中身を1つも描かなかった）
                bool layoutEvent = e.type == EventType.Layout;
                // ★キー入力のフォーカスは入れ物ごと（本物の Unity では窓ごとに持つ）。Unity 全体で
                //   1つのままだと、選択窓を押した時点でフォーカスが移り、元の欄が選択の合図を
                //   受け取らなかった（◉ で選んだ Clip が FaceEmo の欄に入らなかった）
                object kbKey = (object)container ?? w;
                int outerKeyboard = GUIUtility.keyboardControl;
                GUIUtility.keyboardControl = virtualKeyboardControls.TryGetValue(kbKey, out int savedKb) ? savedKb : 0;
                vLayoutBeginContainer.Invoke(null, new[] { LayoutCacheFor(w, container) });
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
                if (layoutEvent)
                {
                    try { vLayoutFromContainer.Invoke(null, new object[] { area.width, area.height }); }
                    catch { /* ExitGUI で群が崩れていることがある */ }
                }
                virtualKeyboardControls[kbKey] = GUIUtility.keyboardControl;
                GUIUtility.keyboardControl = outerKeyboard;
                try { vPopParentClip.Invoke(null, null); virtualParentClips.Pop(); } catch { }
                if (virtualClipBaseline.Count > 0) virtualClipBaseline.Pop();
                // 0 = 窓としての配置はしない（上で入れ物の大きさで済ませた）
                try { vEndGui.Invoke(null, new object[] { 0 }); } catch { }
            }
            finally
            {
                vEndContainer.Invoke(null, null);
            }
        }
        finally
        {
            if (sinkTarget != null)
            {
                RenderTexture.active = sinkPrevious;
                RenderTexture.ReleaseTemporary(sinkTarget);
            }
            imguiHeadlessDepth--;
            virtualDrawing.RemoveAt(virtualDrawing.Count - 1);
            virtualDrawingContainers.RemoveAt(virtualDrawingContainers.Count - 1);
            if (vOverriddenViewWidth != null) vOverriddenViewWidth.SetValue(null, savedViewWidth);
            FlushVirtualCloses();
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

    /// <summary>
    /// 仮の窓を画面なしで描いて、要素を記録する。
    ///
    /// ★ツールは IMGUI で描くときに UI Toolkit 側の大きさを書き換えることがあり、1回描くと
    ///   次の配置が変わる（FaceEmo では撮るたびに表情の一覧が x=619 と 750 を行き来した）。
    ///   撮った配置と押すときの配置が食い違うと、押した点が別の場所になる。配置が落ち着くまで
    ///   描き直す（最大3回）
    /// </summary>
    private static ImguiElement[] RecordVirtualWindow(EditorWindow w, bool withImages = true)
    {
        // UI Toolkit 側の配置ではなく、記録した要素の位置で比べる（IMGUI の中の計算が
        // 2回目から変わる型もあった）
        ImguiElement[] result = RecordVirtualWindowOnce(w);
        for (int round = 0; round < 3; round++)
        {
            // ★ツールが窓の幅より広く組むことがある（FaceEmo は幅1000の窓に 1047 まで並べた）。
            //   はみ出した部品は panel の外で、押しても何にも当たらなかった（表情の Clip の ◉）。
            //   本物の窓なら広げれば済むので、仮の窓を中身の幅まで広げて撮り直す
            if (GrowToContent(w, result)) { result = RecordVirtualWindowOnce(w); continue; }
            ImguiElement[] again = RecordVirtualWindowOnce(w);
            bool same = ElementSignature(again) == ElementSignature(result);
            result = again;
            if (same) break;
        }
        if (withImages) AttachImages(result);
        return result;
    }

    /// <summary>中身が仮の窓の幅を超えていたら、その幅まで広げる（広げたら true）</summary>
    private static bool GrowToContent(EditorWindow w, ImguiElement[] elements)
    {
        Vector2 size = VirtualSize(w);
        float right = 0;
        foreach (ImguiElement e in elements) right = Mathf.Max(right, Mathf.Min(e.x + e.w, e.cx + e.cw));
        if (right <= size.x + 1 || right > 2400) return false;
        virtualSizes[w.GetInstanceID()] = new Vector2(Mathf.Ceil(right) + 8, size.y);
        Debug.Log($"{WindowTag} 中身が窓の幅を超えていたので、仮の窓を {size.x} から {Mathf.Ceil(right) + 8} に広げました: {w.GetType().Name}");
        return true;
    }

    private static string ElementSignature(ImguiElement[] elements)
    {
        var sb = new System.Text.StringBuilder();
        foreach (ImguiElement e in elements)
            sb.Append(e.style).Append(Mathf.RoundToInt(e.x)).Append(',').Append(Mathf.RoundToInt(e.y)).Append(';');
        return sb.ToString();
    }

    private static ImguiElement[] RecordVirtualWindowOnce(EditorWindow w)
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
        return all.ToArray();
    }

    /// <summary>1回の撮影で画像にする絵の上限（これより多いものは絵を付けない）</summary>
    private const int MaxImagesPerCapture = 160;

    /// <summary>画像にする絵の長い辺の上限（px）。プレビューを高精細の画面でぼかさない大きさ</summary>
    private const int MaxImageSide = 512;

    /// <summary>
    /// 絵を画像にする。撮影の最後の1回だけ（配置が落ち着くまでの描き直しのたびにはしない）
    /// </summary>
    private static void AttachImages(ImguiElement[] elements)
    {
        int converted = 0;
        // ★大きい絵から画像にする。部品は上から順に並ぶので、上限に当たると一番下のプレビューに絵が付かなかった
        foreach (ImguiElement el in elements.OrderByDescending(e => e.w * e.h))
        {
            if (el.texture == null || !string.IsNullOrEmpty(el.imageData)) continue;
            if (converted >= MaxImagesPerCapture) break;
            el.imageData = TextureDataUrl(el.texture, el.w, el.h);
            el.stretch = el.texture.width * el.texture.height <= 64;
            converted++;
        }
    }

    private static readonly Dictionary<string, string> textureDataCache = new Dictionary<string, string>();

    /// <summary>
    /// テクスチャを、要素の大きさに収まる PNG（data URL）にする。batch でも GPU は使えるので
    /// Blit して読み出す。縦横比は保つ（ブラウザ側は contain で置く）
    /// </summary>
    /// <summary>
    /// ★画像を読み出す作業用の絵は、大きさごとに1枚を使い回す。batch では1回の要求が終わるまで
    ///   描画の区切りが来ず、作っては壊した絵の GPU 側の領域が溜まり、Vulkan が中断して Unity ごと
    ///   落ちた（Modular Avatar の部品が並ぶ衣装の Inspector を撮ったとき）
    /// </summary>
    private static readonly Dictionary<long, Texture2D> scratchTextures = new Dictionary<long, Texture2D>();

    private static Texture2D ScratchTexture(int w, int h)
    {
        long key = ((long)w << 32) | (uint)h;
        if (!scratchTextures.TryGetValue(key, out Texture2D t) || t == null)
        {
            t = new Texture2D(w, h, TextureFormat.RGBA32, false) { hideFlags = HideFlags.HideAndDontSave };
            scratchTextures[key] = t;
        }
        return t;
    }

    private static string TextureDataUrl(Texture tex, float w, float h)
    {
        try
        {
            float scale = Mathf.Min(Mathf.Max(1f, w) / Mathf.Max(1, tex.width), Mathf.Max(1f, h) / Mathf.Max(1, tex.height));
            scale *= 2f; // 高精細の画面向けに倍で作る
            // ★大きすぎる絵は、縦横比を保ったまま長い辺を上限に収める。幅と高さを別々に切っていたので、
            //   横長のプレビュー（Material の球を描く 460×200 など）が正方形に潰れ、縦長に見えていた
            scale = Mathf.Min(scale, MaxImageSide / (float)Mathf.Max(1, Mathf.Max(tex.width, tex.height)));
            int pw = Mathf.Max(1, Mathf.RoundToInt(tex.width * scale));
            int ph = Mathf.Max(1, Mathf.RoundToInt(tex.height * scale));
            // 数ピクセルの色塗り用の絵（選んだ行の強調など）は元の大きさのまま送る。画面が引き伸ばす
            if (tex.width * tex.height <= 64) { pw = tex.width; ph = tex.height; }
            string key = $"{tex.GetInstanceID()}/{pw}x{ph}/{tex.imageContentsHash}";
            if (!(tex is RenderTexture) && textureDataCache.TryGetValue(key, out string cached)) return cached;

            RenderTexture rt = RenderTexture.GetTemporary(pw, ph, 0, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
            RenderTexture prev = RenderTexture.active;
            try
            {
                Graphics.Blit(tex, rt);
                RenderTexture.active = rt;
                Texture2D t2 = ScratchTexture(pw, ph);
                t2.ReadPixels(new Rect(0, 0, pw, ph), 0, 0);
                t2.Apply();
                // 小さなアイコンと透明のある絵は PNG、大きくて透明の無い絵（サムネイル）は JPEG。
                // PNG のままだとサムネイル1枚で約120KBになった。★透明のある絵を JPEG にすると
                // 塗りつぶしになり、半透明の強調（選んだ行の色）が文字を隠した
                bool large = pw * ph > 64 * 64;
                bool transparent = false;
                if (large)
                {
                    foreach (Color32 c in t2.GetPixels32())
                        if (c.a < 250) { transparent = true; break; }
                }
                string url = large && !transparent
                    ? "data:image/jpeg;base64," + Convert.ToBase64String(t2.EncodeToJPG(85))
                    : "data:image/png;base64," + Convert.ToBase64String(t2.EncodeToPNG());
                if (!(tex is RenderTexture)) textureDataCache[key] = url;
                return url;
            }
            finally
            {
                RenderTexture.active = prev;
                RenderTexture.ReleaseTemporary(rt);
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
        bool used = VirtualSendEventCore(w, original);
        FlushVirtualPending();
        return used;
    }

    private static bool VirtualSendEventCore(EditorWindow w, Event original)
    {
        // ★写しで扱う。panel の更新や先に回す Layout の回の途中で、渡されたイベントの種類が
        //   Ignore に書き換えられていた（押しても何も起きなかった）
        var e = new Event(original);
        IPanel panel = HostVirtualWindow(w);
        // ドラッグ＆ドロップ（Project からアセットを落とす）も、指した点の部品へ届ける
        bool drag = e.type == EventType.DragUpdated || e.type == EventType.DragPerform || e.type == EventType.DragExited;
        bool pointer = e.isMouse || e.type == EventType.ScrollWheel || drag;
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
            case EventType.DragUpdated: evt = DragUpdatedEvent.GetPooled(e); break;
            case EventType.DragPerform: evt = DragPerformEvent.GetPooled(e); break;
            case EventType.DragExited: evt = DragExitedEvent.GetPooled(e); break;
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
        OuterImguiState outer = SuspendOuterImgui();
        try
        {
            DateTime deadline = DateTime.UtcNow.AddMinutes(30);
            while (w != null && !daemonShutdownRequested && DateTime.UtcNow < deadline)
            {
                Interlocked.Exchange(ref daemonModalSeenTicks, DateTime.UtcNow.Ticks);
                // 画面からの「閉じる」（/escape-modal）。普段は EditorApplication.update で
                // 受けるが、この待ちの間は update が回らない
                if (daemonEscapeRequested)
                {
                    daemonEscapeRequested = false;
                    daemonEscapeResult = CloseWindowsOpenedSinceIdle();
                    daemonEscapeDone.Set();
                }
                // 画面のダイアログで押されたボタン（/answer-dialog）。同じく update が回らないのでここで拾う
                UnibridgeDialogWindow.ApplyPendingAnswer();
                PumpModalPassthrough();
                Thread.Sleep(10);
            }
        }
        finally
        {
            ResumeOuterImgui(outer);
        }
        virtualWindows.RemoveAll(x => x == null);
        if (w != null)
        {
            Debug.LogWarning($"{WindowTag} モーダルの仮の窓を待ちきれずに閉じます: {w.GetType().FullName}");
            try { w.Close(); } catch { }
        }
    }

    /// <summary>
    /// ★モーダルは、外側の IMGUI を描いている途中（ボタンの処理の中）で開かれる。入れ子で
    ///   ダイアログを描く間、外側の状態（今のイベント・GUILayout の配置の記録・こちらで入れた
    ///   親の切り抜き）が残っていると、ダイアログが外側の入れ物の大きさで切られて押せなかった
    ///   （FaceEmo のプリセットの Add → 確認ダイアログが 186x22 に切られた）。
    ///   待つ間はしまって外し、閉じたら戻す
    /// </summary>
    private sealed class OuterImguiState
    {
        public int depth;
        public Event ev;
        public object layoutCurrent, topLevel, layoutGroups, windows;
        public int skinMode, originalId;
        public ParentClip[] parentClips = new ParentClip[0];
        /// <summary>外した通常の切り抜き（上から順）</summary>
        public Rect[] clips = new Rect[0];
    }

    private static OuterImguiState SuspendOuterImgui()
    {
        var s = new OuterImguiState { depth = imguiHeadlessDepth };
        if (s.depth == 0) return s;
        try
        {
            s.ev = (Event)vEventCurrent.GetValue(null);
            object cur = vLayoutCurrent.GetValue(null);
            s.layoutCurrent = cur;
            Type ct = cur.GetType();
            s.topLevel = ct.GetField("topLevel", InstanceAny).GetValue(cur);
            object groups = ct.GetField("layoutGroups", InstanceAny).GetValue(cur);
            s.layoutGroups = CopyStack(groups);
            s.windows = ct.GetField("windows", InstanceAny).GetValue(cur);
            s.skinMode = (int)typeof(GUIUtility).GetField("s_SkinMode", StaticAny).GetValue(null);
            s.originalId = (int)typeof(GUIUtility).GetField("s_OriginalID", StaticAny).GetValue(null);
            // 外側の入れ物やグループの切り抜き（BeginGUI のあとに積まれた分）を外す
            int baseline = virtualClipBaseline.Count > 0 ? virtualClipBaseline.Peek() : 0;
            int count = (int)vClipCount.Invoke(null, null);
            var clips = new List<Rect>();
            for (int i = count; i > baseline; i--)
            {
                clips.Add((Rect)vClipTopRect.Invoke(null, null));
                vClipPop.Invoke(null, null);
            }
            s.clips = clips.ToArray();
            s.parentClips = virtualParentClips.ToArray(); // 上から順
            foreach (ParentClip _ in s.parentClips) vPopParentClip.Invoke(null, null);
            virtualParentClips.Clear();
        }
        catch (Exception e)
        {
            Debug.LogWarning($"{WindowTag} 外側の IMGUI の状態をしまえませんでした: {(e.InnerException ?? e).Message}");
        }
        imguiHeadlessDepth = 0;
        return s;
    }

    /// <summary>
    /// 積み重ねを同じ型で複製する。GUILayout の群は Stack の派生（GenericStack）で、
    /// Clone は素の Stack を返すため、戻すときに型が合わずに失敗していた
    /// </summary>
    private static object CopyStack(object groups)
    {
        if (!(groups is System.Collections.Stack st)) return groups;
        var copy = (System.Collections.Stack)Activator.CreateInstance(groups.GetType(), true);
        object[] items = st.ToArray(); // 上から順
        for (int i = items.Length - 1; i >= 0; i--) copy.Push(items[i]);
        return copy;
    }

    private static void ResumeOuterImgui(OuterImguiState s)
    {
        if (s.depth == 0) return;
        imguiHeadlessDepth = s.depth;
        try
        {
            for (int i = s.parentClips.Length - 1; i >= 0; i--)
            {
                vPushParentClip.Invoke(null, new object[] { s.parentClips[i].transform, s.parentClips[i].transform, s.parentClips[i].rect });
                virtualParentClips.Push(s.parentClips[i]);
            }
            // スクロールの位置までは戻せない（外側は描かないので、閉じたあとの判定にだけ効く）
            for (int i = s.clips.Length - 1; i >= 0; i--)
                vClipPush.Invoke(null, new object[] { s.clips[i], Vector2.zero, Vector2.zero, false });
            // 配置の控えは入れ物ごとなので、外側が使っていた控えそのものに戻す
            object cur = s.layoutCurrent ?? vLayoutCurrent.GetValue(null);
            vLayoutCurrent.SetValue(null, cur);
            Type ct = cur.GetType();
            ct.GetField("topLevel", InstanceAny).SetValue(cur, s.topLevel);
            ct.GetField("layoutGroups", InstanceAny).SetValue(cur, s.layoutGroups);
            ct.GetField("windows", InstanceAny).SetValue(cur, s.windows);
            typeof(GUIUtility).GetField("s_SkinMode", StaticAny).SetValue(null, s.skinMode);
            typeof(GUIUtility).GetField("s_OriginalID", StaticAny).SetValue(null, s.originalId);
            if (s.ev != null) Event.current = s.ev;
        }
        catch (Exception e)
        {
            Debug.LogWarning($"{WindowTag} 外側の IMGUI の状態を戻せませんでした: {(e.InnerException ?? e).Message}");
        }
    }

    /// <summary>
    /// ★押そうとした部品を今の配置で探し、撮ったときからのずれを返す。ツールは描くたびに
    ///   UI Toolkit 側の大きさを変えることがあり、撮った直後でも Unity の更新の合間に配置が
    ///   変わった（FaceEmo の窓を開いた直後の1枚目と2枚目で、プリセットの Add が 33 ずれ、
    ///   押しても空振りした）。種類と文字が同じ部品のうち、撮った位置にいちばん近いものを選ぶ
    /// </summary>
    private static Vector2 ResolveVirtualAnchor(EditorWindow w, WindowInputAnchor a)
    {
        ImguiElement best = null;
        float bestScore = float.MaxValue;
        foreach (ImguiElement e in RecordVirtualWindow(w, withImages: false))
        {
            if (e.style != a.style || e.text != (a.text ?? "")) continue;
            float score = Vector2.Distance(new Vector2(e.x, e.y), new Vector2(a.x, a.y));
            // 大きさまで同じものを優先する（同じ種類の空の部品が並んでいることがある）
            if (Mathf.Abs(e.w - a.w) > 1 || Mathf.Abs(e.h - a.h) > 1) score += 10000;
            if (score < bestScore) { bestScore = score; best = e; }
        }
        if (best == null)
            throw new Exception("押そうとした部品が今の窓に見当たりません。撮り直してください");
        Vector2 shift = new Vector2(best.x - a.x, best.y - a.y);
        if (shift.sqrMagnitude > 0.25f)
            Debug.Log($"{WindowTag} 撮ったあとで部品が動いていたので、押す点を ({shift.x},{shift.y}) ずらします: {a.style} '{a.text}'");
        return shift;
    }

    // --- GUI の常駐の確認ダイアログ --------------------------------------------------

    private static bool guiDialogPatched;
    private static string guiDialogError;

    /// <summary>
    /// GUI の常駐で、確認ダイアログ（DisplayDialog）だけを横取りする。失敗したら理由を返す。
    /// ★GUI では本物のダイアログが出て、その返事を待つ間 Unity が止まる。Linux は見えない画面の中、
    ///   Windows は本人の机の上に出て、画面からは答えられなかった（2026-10-15 に Windows で実測。
    ///   12分後に固まったとみなされて起動し直し、未保存の変更が消えた）。batch と同じく画面のダイアログで答える
    /// </summary>
    private static string EnsureGuiDialogPatched()
    {
        if (Application.isBatchMode || guiDialogPatched) return null;
        if (guiDialogError != null) return guiDialogError;
        string err = EnsureImguiPatched();
        if (err != null) return guiDialogError = err;
        try
        {
            foreach (MethodInfo m in typeof(EditorUtility).GetMethods(BindingFlags.Static | BindingFlags.Public))
            {
                ParameterInfo[] ps = m.GetParameters();
                if (m.Name == "DisplayDialog" && ps.Length == 4 && ps.All(p => p.ParameterType == typeof(string)))
                    PatchPrefix(m, nameof(VirtualDisplayDialogPrefix));
                if (m.Name == "DisplayDialogComplex" && ps.Length == 5 && ps.All(p => p.ParameterType == typeof(string)))
                    PatchPrefix(m, nameof(VirtualDisplayDialogComplexPrefix));
            }
            guiDialogPatched = true;
            return null;
        }
        catch (Exception e)
        {
            Exception inner = e.InnerException ?? e;
            return guiDialogError = $"{inner.GetType().Name}: {inner.Message}";
        }
    }

    /// <summary>
    /// 題・文・ボタンを画面に渡し、押されたボタンの番号を返す（閉じられたら -1）。窓は作らない。
    /// 待つ間は仮のモーダルと同じく、入れ子でこちらの要求を回す（RunVirtualModal）
    /// </summary>
    private static int WaitGuiDialogAnswer(string title, string message, string[] buttons)
    {
        string[] shown = buttons.Where(b => !string.IsNullOrEmpty(b)).ToArray();
        string previous = UnibridgeDialogWindow.currentJson;
        UnibridgeDialogWindow.currentJson =
            "{\"title\":\"" + EscapeJson(title ?? "") + "\""
            + ",\"message\":\"" + EscapeJson(message ?? "") + "\""
            + ",\"buttons\":[" + string.Join(",", shown.Select(b => "\"" + EscapeJson(b) + "\"")) + "]}";
        UnibridgeDialogWindow.TakePendingAnswer(); // 前の答えの残りを捨てる
        Debug.Log($"{WindowTag} ダイアログ「{title}」を画面に出しました。答えを待ちます");
        int result = -1;
        try
        {
            DateTime deadline = DateTime.UtcNow.AddMinutes(30);
            while (!daemonShutdownRequested && DateTime.UtcNow < deadline)
            {
                Interlocked.Exchange(ref daemonModalSeenTicks, DateTime.UtcNow.Ticks);
                // 画面からの「閉じる」（/escape-modal）は、答えずに閉じた（キャンセル）にする
                if (daemonEscapeRequested)
                {
                    daemonEscapeRequested = false;
                    daemonEscapeResult = "{\"ok\":true,\"closed\":1,\"windows\":[\"" + EscapeJson(title ?? "") + "\"],\"failed\":[]}";
                    daemonEscapeDone.Set();
                    break;
                }
                int a = UnibridgeDialogWindow.TakePendingAnswer();
                if (a >= 0 && a < shown.Length) { result = a; break; }
                PumpModalPassthrough();
                Thread.Sleep(10);
            }
        }
        finally
        {
            UnibridgeDialogWindow.currentJson = previous;
        }
        Debug.Log($"{WindowTag} ダイアログ「{title}」の答え: {(result >= 0 ? shown[result] : "(閉じた)")}");
        // 元のボタンの並び（空を抜く前）の番号に戻す
        if (result < 0) return -1;
        return Array.IndexOf(buttons, shown[result]);
    }

    /// <summary>ダイアログを仮の窓として出し、押されたボタンの番号を返す（閉じられたら -1）</summary>
    private static int ShowVirtualDialog(string title, string message, string[] buttons)
    {
        var dialog = ScriptableObject.CreateInstance<UnibridgeDialogWindow>();
        dialog.titleContent = new GUIContent(title ?? "");
        dialog.message = message ?? "";
        dialog.buttons = buttons.Where(b => !string.IsNullOrEmpty(b)).ToArray();
        virtualSizes[dialog.GetInstanceID()] = new Vector2(440, 180);
        // 画面が題・文・ボタンをそのまま出せるように渡す（絵ではなく、画面のダイアログで答えられる）
        string previous = UnibridgeDialogWindow.currentJson;
        UnibridgeDialogWindow.currentJson =
            "{\"title\":\"" + EscapeJson(title ?? "") + "\""
            + ",\"message\":\"" + EscapeJson(message ?? "") + "\""
            + ",\"buttons\":[" + string.Join(",", dialog.buttons.Select(b => "\"" + EscapeJson(b) + "\"")) + "]}";
        try
        {
            dialog.ShowModalUtility(); // 横取りされて、閉じるまでここで待つ
        }
        finally
        {
            UnibridgeDialogWindow.currentJson = previous;
        }
        int result = dialog != null ? dialog.result : UnibridgeDialogWindow.lastResult;
        Debug.Log($"{WindowTag} ダイアログ「{title}」の答え: {(result >= 0 && result < buttons.Length ? buttons[result] : "(閉じた)")}");
        return result;
    }
}
