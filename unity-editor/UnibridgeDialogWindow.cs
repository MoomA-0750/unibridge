// =============================================================================
// UnibridgeDialogWindow.cs
// batch の常駐で EditorUtility.DisplayDialog を横取りしたときに出す、仮の窓のダイアログ。
// 普通の IMGUI の窓として書いてあるので、仮の窓の仕組み（UnibridgeVirtualWindows.cs）で
// ほかの窓と同じように描いて押せる。
//
// ScriptableObject なので、ファイル名とクラス名をそろえてある。
//
// 配置先: Assets/Editor/UnibridgeDialogWindow.cs
// =============================================================================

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
