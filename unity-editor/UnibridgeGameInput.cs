using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using UnityEngine;
using UnityEditor;

// ---------------------------------------------------------------------------
// Play 中のゲームへのキー・マウスの入力（Game パネルから）。
//
// 画面なしの Unity には Game ビューも OS の入力も無いので、Unity の Input System（新しい入力）に
// 端末の状態を入れる。古い Input Manager（Input.GetKey）には外から入れる口が無いので、Input System を
// 使っていないプロジェクトでは送れない（そう答える）。ワールドの ClientSim は Input System で動く。
//
// Input System はパッケージで、入っていないプロジェクトもあるので、型は名前で引いてリフレクションで使う。
//
//   GameInput -stateFile <json>
//     {"keys":["W","LeftShift"],"dx":3,"dy":-1,"x":400,"y":300,"left":true,"right":false,"middle":false,"scroll":0}
//     keys は今押しているキー（Input System の Key の名前）。毎回、押している全部を渡す（離したキーは入らない）
//     → [UnibridgeGameInput] {"ok":true,"pressed":["W"]} / {"ok":false,"reason":"not_playing|no_input_system"}
// ---------------------------------------------------------------------------
public static partial class UnibridgeTools
{
    [Serializable]
    private class GameInputState
    {
        public string[] keys = new string[0];
        public float dx;
        public float dy;
        public float x;
        public float y;
        /// <summary>x・y を測ったパネルの大きさ（0 なら直さない）</summary>
        public float vw;
        public float vh;
        public bool left;
        public bool right;
        public bool middle;
        public float scroll;
    }

    [Serializable]
    private class GameInputResult
    {
        public bool ok;
        public string reason = "";
        public string[] pressed = new string[0];
        /// <summary>Input System が今押していると見ているキー（入れた入力は次のコマで読まれるので、前の回までの分）</summary>
        public string[] actual = new string[0];
        /// <summary>Unity の画面（Screen）の大きさ。押す位置はこの大きさに直して入れる</summary>
        public int screenWidth;
        public int screenHeight;
        /// <summary>確かめ用: 今のコマの番号（Play 中に進んでいるか）と、Input System が見ているマウス</summary>
        public int frame;
        public Vector2 mouse;
        public bool mouseLeft;
        /// <summary>確かめ用: 入れる前に EventSystem がフォーカス無しの扱いだったか</summary>
        public bool eventSystemUnfocused;
    }

    private static Type InputType(string name) =>
        Type.GetType($"UnityEngine.InputSystem.{name}, Unity.InputSystem", false);

    private static bool gameInputSettingsApplied;

    /// <summary>
    /// 画面なしの Unity はアプリにフォーカスが無いので、Input System は既定では入力を捨てる。
    /// Play 中の入力はいつもゲームに届くように設定する（Game ビューの有無・フォーカスに関係なく）
    /// </summary>
    private static void ApplyGameInputSettings(Type inputSystem)
    {
        if (gameInputSettingsApplied) return;
        object settings = inputSystem.GetProperty("settings", BindingFlags.Static | BindingFlags.Public)?.GetValue(null);
        if (settings == null) return;
        void SetEnum(string prop, string value)
        {
            PropertyInfo p = settings.GetType().GetProperty(prop);
            if (p == null || !p.CanWrite) return;
            try { p.SetValue(settings, Enum.Parse(p.PropertyType, value)); } catch (Exception) { /* 版によって無い値 */ }
        }
        SetEnum("editorInputBehaviorInPlayMode", "AllDeviceInputAlwaysGoesToGameView");
        SetEnum("backgroundBehavior", "IgnoreFocus");
        gameInputSettingsApplied = true;
    }

    /// <summary>
    /// ★uGUI の EventSystem は、アプリにフォーカスが無いと押したことを捨てる（StandaloneInputModule の
    ///   ShouldIgnoreEventsOnNoFocus）。画面なしの Unity にはフォーカスが無いので、ClientSim の Accept などの
    ///   UI を押せなかった。入力を入れるたびに、フォーカスありの扱いに戻す。戻り値は、戻す前に無しだったか
    /// </summary>
    private static bool FocusEventSystems()
    {
        Type es = Type.GetType("UnityEngine.EventSystems.EventSystem, UnityEngine.UI", false);
        FieldInfo hasFocus = es?.GetField("m_HasFocus", BindingFlags.Instance | BindingFlags.NonPublic);
        if (hasFocus == null) return false;
        bool unfocused = false;
        foreach (UnityEngine.Object o in UnityEngine.Object.FindObjectsByType(es, FindObjectsSortMode.None))
        {
            if (hasFocus.GetValue(o) is bool f && !f) unfocused = true;
            hasFocus.SetValue(o, true);
        }
        return unfocused;
    }

    /// <summary>
    /// ★窓ありの Unity（GUI モード）では、ゲームの UI を押す光線は本物の Game ビューの大きさ（Screen）で引かれる。
    ///   流している絵（パネルの大きさで描き直す）と縦横比が違うと、真ん中から離れた所ほど押す位置がずれた
    ///   （ClientSim のメニューで「Close Menu」を押すと隣の「Respawn」が押された。2026-11-06、tofu）。
    ///   Game ビューの縦横比をパネルに合わせる。画面なしの Unity には Game ビューが無いので何もしない
    /// </summary>
    private static void MatchGameViewAspect(float vw, float vh)
    {
        if (Application.isBatchMode || vw <= 0 || vh <= 0 || Screen.width <= 0 || Screen.height <= 0) return;
        float want = vw / vh;
        if (Mathf.Abs((float)Screen.width / Screen.height - want) < 0.01f * want) return;
        Type gameViewType = typeof(EditorWindow).Assembly.GetType("UnityEditor.GameView");
        if (gameViewType == null) return;
        foreach (UnityEngine.Object o in Resources.FindObjectsOfTypeAll(gameViewType))
        {
            if (!(o is EditorWindow w)) continue;
            Rect r = w.position;
            // 窓の高さには上の帯が入るので、絵の部分（Screen の高さ）との差を足す
            float bar = Mathf.Max(0f, r.height - Screen.height / EditorGUIUtility.pixelsPerPoint);
            w.position = new Rect(r.x, r.y, r.width, r.width / want + bar);
            w.Repaint();
        }
    }

    public static void GameInput()
    {
        var result = new GameInputResult();
        try
        {
            var st = JsonUtility.FromJson<GameInputState>(File.ReadAllText(GetArg("-stateFile") ?? "")) ?? new GameInputState();
            Type inputSystem = InputType("InputSystem");
            Type keyboardType = InputType("Keyboard");
            Type mouseType = InputType("Mouse");
            Type keyEnum = InputType("Key");
            Type kbState = InputType("LowLevel.KeyboardState");
            Type mouseState = InputType("LowLevel.MouseState");
            if (!EditorApplication.isPlaying) result.reason = "not_playing";
            else if (inputSystem == null || keyboardType == null || kbState == null || keyEnum == null) result.reason = "no_input_system";
            else
            {
                MatchGameViewAspect(st.vw, st.vh);
                ApplyGameInputSettings(inputSystem);
                result.eventSystemUnfocused = FocusEventSystems();
                MethodInfo addDevice = inputSystem.GetMethods(BindingFlags.Static | BindingFlags.Public)
                    .First(m => m.Name == "AddDevice" && m.IsGenericMethodDefinition && m.GetParameters().Length == 1);
                object Current(Type device)
                {
                    object cur = device.GetProperty("current", BindingFlags.Static | BindingFlags.Public)?.GetValue(null);
                    return cur ?? addDevice.MakeGenericMethod(device).Invoke(null, new object[] { null });
                }
                MethodInfo queue = inputSystem.GetMethods(BindingFlags.Static | BindingFlags.Public)
                    .First(m => m.Name == "QueueStateEvent" && m.IsGenericMethodDefinition);
                void Queue(object device, Type stateType, object state)
                {
                    var ps = queue.GetParameters();
                    var args = new object[ps.Length];
                    args[0] = device;
                    args[1] = state;
                    for (int i = 2; i < ps.Length; i++) args[i] = ps[i].HasDefaultValue ? ps[i].DefaultValue : null;
                    queue.MakeGenericMethod(stateType).Invoke(null, args);
                }

                // キーボード: 押しているキーの全部
                var keys = new List<object>();
                var known = new List<string>();
                foreach (string k in st.keys ?? new string[0])
                {
                    try
                    {
                        keys.Add(Enum.Parse(keyEnum, k));
                        known.Add(k);
                    }
                    catch (Exception) { /* 知らないキーは捨てる */ }
                }
                Array keyArray = Array.CreateInstance(keyEnum, keys.Count);
                for (int i = 0; i < keys.Count; i++) keyArray.SetValue(keys[i], i);
                ConstructorInfo kbCtor = kbState.GetConstructors().FirstOrDefault(c => c.GetParameters().Length == 1 && c.GetParameters()[0].ParameterType.IsArray);
                object kb = kbCtor != null ? kbCtor.Invoke(new object[] { keyArray }) : Activator.CreateInstance(kbState);

                // マウス: 動いた量・位置・ボタン・ホイール
                object ms = null;
                if (mouseType != null && mouseState != null)
                {
                    ms = Activator.CreateInstance(mouseState);
                    void SetField(string name, object value)
                    {
                        FieldInfo f = mouseState.GetField(name);
                        if (f != null) f.SetValue(ms, value);
                    }
                    // ★Game の絵はカメラを絵の大きさで描き直しているが、UI のボタンの当たり判定は Unity の画面
                    //   （Screen）の大きさで決まる。パネルの画素のままだと、ClientSim の Accept などを押せなかった
                    float px = st.x, py = st.y;
                    if (st.vw > 0 && st.vh > 0)
                    {
                        px = st.x / st.vw * Screen.width;
                        py = st.y / st.vh * Screen.height;
                    }
                    SetField("position", new Vector2(px, py));
                    SetField("delta", new Vector2(st.dx, st.dy));
                    SetField("scroll", new Vector2(0f, st.scroll));
                    ushort buttons = (ushort)((st.left ? 1 : 0) | (st.right ? 2 : 0) | (st.middle ? 4 : 0));
                    SetField("buttons", buttons);
                }
                void QueueAll()
                {
                    Queue(Current(keyboardType), kbState, kb);
                    if (ms != null) Queue(Current(mouseType), mouseState, ms);
                }
                // 入れた入力をその場で処理させる（画面なしの Unity では、Play 中のコマの更新で処理されない）。
                // ★窓ありの Unity（GUI モード）ではコマの更新が回っているので、その場では処理させない。処理させると
                //   マウスの動いた量（delta）がここで使われ、次のコマの頭で 0 に戻って、ClientSim の見回しに届かなかった
                QueueAll();
                if (Application.isBatchMode)
                {
                    MethodInfo update = inputSystem.GetMethod("Update", BindingFlags.Static | BindingFlags.Public, null, Type.EmptyTypes, null);
                    try { update?.Invoke(null, null); }
                    catch (Exception e) { Debug.LogWarning($"[UnibridgeTools] InputSystem.Update: {e.InnerException?.Message ?? e.Message}"); }
                }
                result.ok = true;
                result.pressed = known.ToArray();
                result.screenWidth = Screen.width;
                result.screenHeight = Screen.height;
                result.frame = Time.frameCount;
                object mcur = mouseType?.GetProperty("current", BindingFlags.Static | BindingFlags.Public)?.GetValue(null);
                if (mcur != null)
                {
                    object pos = mcur.GetType().GetProperty("position")?.GetValue(mcur);
                    if (pos?.GetType().GetMethod("ReadValue", Type.EmptyTypes)?.Invoke(pos, null) is Vector2 v) result.mouse = v;
                    object lb = mcur.GetType().GetProperty("leftButton")?.GetValue(mcur);
                    result.mouseLeft = lb?.GetType().GetProperty("isPressed")?.GetValue(lb) is bool b2 && b2;
                }
                // 今押していると見ているキー（確かめ用）
                object cur = keyboardType.GetProperty("current", BindingFlags.Static | BindingFlags.Public)?.GetValue(null);
                if (cur != null && cur.GetType().GetProperty("allKeys")?.GetValue(cur) is System.Collections.IEnumerable all)
                {
                    var on = new List<string>();
                    foreach (object key in all)
                    {
                        if (key == null) continue;
                        bool pressed = key.GetType().GetProperty("isPressed")?.GetValue(key) is bool b && b;
                        if (pressed) on.Add(key.GetType().GetProperty("keyCode")?.GetValue(key)?.ToString() ?? "?");
                    }
                    result.actual = on.ToArray();
                }
            }
        }
        catch (Exception e)
        {
            Exception inner = e is TargetInvocationException tie && tie.InnerException != null ? tie.InnerException : e;
            Debug.LogError($"[UnibridgeTools] GameInput failed: {inner}");
            result.ok = false;
            result.reason = "failed: " + inner.Message;
        }
        Debug.Log("[UnibridgeGameInput] " + JsonUtility.ToJson(result));
        Done(0);
    }
}
