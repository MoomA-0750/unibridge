// =============================================================================
// UnibridgeDialogWindow.cs
// batch の常駐で EditorUtility.DisplayDialog を横取りしたときに出す、仮の窓のダイアログ。
// （GUI の常駐では窓は作らず、答えの受け渡し（RequestAnswer / TakePendingAnswer）だけを使う）
// 普通の IMGUI の窓として書いてあるので、仮の窓の仕組み（UnibridgeVirtualWindows.cs）で
// ほかの窓と同じように描いて押せる。
//
// ScriptableObject なので、ファイル名とクラス名をそろえてある。
//
// 配置先: Assets/Editor/UnibridgeDialogWindow.cs
// =============================================================================

using System.Threading;
using UnityEditor;
using UnityEngine;

public class UnibridgeDialogWindow : EditorWindow
{
    public string message = "";
    public string[] buttons = new string[0];
    /// <summary>押されたボタンの番号。押されずに閉じたら -1</summary>
    public int result = -1;

    /// <summary>窓は閉じると消えるので、答えはここにも残す</summary>
    public static int lastResult = -1;

    /// <summary>
    /// 開いているダイアログ（題・文・ボタン）の JSON。開いていなければ null。
    /// 常駐の `/status` がメインスレッドを通さずに読むので、組み立て済みの文字列で持つ
    /// </summary>
    public static volatile string currentJson;

    /// <summary>画面から押されたボタンの番号（メインスレッドが拾って閉じる）。無ければ -1</summary>
    private static int pendingAnswer = -1;

    /// <summary>常駐の HTTP の糸から呼ぶ。実際に閉じるのは ApplyPendingAnswer（メインスレッド）</summary>
    public static void RequestAnswer(int index)
    {
        Interlocked.Exchange(ref pendingAnswer, index);
    }

    /// <summary>頼まれた答えを受け取る（GUI の常駐。窓を作らずに待っているとき）。無ければ -1</summary>
    public static int TakePendingAnswer()
    {
        return Interlocked.Exchange(ref pendingAnswer, -1);
    }

    /// <summary>頼まれた答えがあれば、開いているダイアログに入れて閉じる（入れ子ループの中で回る）</summary>
    public static void ApplyPendingAnswer()
    {
        int i = Interlocked.Exchange(ref pendingAnswer, -1);
        if (i < 0) return;
        foreach (var d in Resources.FindObjectsOfTypeAll<UnibridgeDialogWindow>())
        {
            if (d == null || i >= d.buttons.Length) continue;
            d.result = i;
            lastResult = i;
            d.Close();
        }
    }

    private void OnEnable()
    {
        lastResult = -1;
    }

    private void OnGUI()
    {
        GUILayout.Space(8);
        GUILayout.Label(titleContent.text, EditorStyles.boldLabel);
        GUILayout.Space(4);
        GUILayout.Label(message, EditorStyles.wordWrappedLabel);
        GUILayout.FlexibleSpace();
        GUILayout.BeginHorizontal();
        GUILayout.FlexibleSpace();
        for (int i = 0; i < buttons.Length; i++)
        {
            if (GUILayout.Button(buttons[i], GUILayout.MinWidth(90), GUILayout.Height(24)))
            {
                result = i;
                lastResult = i;
                Close();
                GUIUtility.ExitGUI();
            }
        }
        GUILayout.EndHorizontal();
        GUILayout.Space(8);
    }
}
