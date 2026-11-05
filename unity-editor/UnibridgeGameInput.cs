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
                ApplyGameInputSettings(inputSystem);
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
                Queue(Current(keyboardType), kbState, kb);

                // マウス: 動いた量・位置・ボタン・ホイール
                if (mouseType != null && mouseState != null)
                {
                    object ms = Activator.CreateInstance(mouseState);
                    void SetField(string name, object value)
                    {
                        FieldInfo f = mouseState.GetField(name);
                        if (f != null) f.SetValue(ms, value);
                    }
                    SetField("position", new Vector2(st.x, st.y));
                    SetField("delta", new Vector2(st.dx, st.dy));
                    SetField("scroll", new Vector2(0f, st.scroll));
                    ushort buttons = (ushort)((st.left ? 1 : 0) | (st.right ? 2 : 0) | (st.middle ? 4 : 0));
                    SetField("buttons", buttons);
                    Queue(Current(mouseType), mouseState, ms);
                }
                // ★画面なしの Unity では、入れた入力がコマの更新で処理されないことがある。その場で処理させる
                MethodInfo update = inputSystem.GetMethod("Update", BindingFlags.Static | BindingFlags.Public, null, Type.EmptyTypes, null);
                try { update?.Invoke(null, null); }
                catch (Exception e) { Debug.LogWarning($"[UnibridgeTools] InputSystem.Update: {e.InnerException?.Message ?? e.Message}"); }
                result.ok = true;
                result.pressed = known.ToArray();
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
