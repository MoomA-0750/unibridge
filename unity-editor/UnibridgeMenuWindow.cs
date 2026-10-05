// =============================================================================
// UnibridgeMenuWindow.cs
// batch の常駐で、選択式の欄やツールのメニュー（EditorUtility.DisplayCustomMenu・
// GenericMenu）を横取りしたときに出す、仮の窓のメニュー。
// OS のメニューは batch では出ないので、選択肢をボタンとして並べ、選ばれたら元の
// 受け口（callback）へ返す（UnibridgeVirtualWindows.cs の VirtualMenuPrefix）。
//
// ScriptableObject なので、ファイル名とクラス名をそろえてある。
//
// 配置先: Assets/Editor/UnibridgeMenuWindow.cs
// =============================================================================

using System;
using UnityEditor;
using UnityEngine;

public class UnibridgeMenuWindow : EditorWindow
{
    public string[] options = new string[0];
    public bool[] enabledItems = new bool[0];
    public bool[] separators = new bool[0];
    public int[] selectedItems = new int[0];

    /// <summary>選ばれたときに呼ぶ（窓は直列化されないので、開いている間だけ持つ）</summary>
    [NonSerialized] public Action<int> onSelect;

    private Vector2 scroll;

    private void OnGUI()
    {
        using (var s = new GUILayout.ScrollViewScope(scroll))
        {
            scroll = s.scrollPosition;
            for (int i = 0; i < options.Length; i++)
            {
                // 区切りは前の項目との間の線。空の項目（GenericMenu の区切り）は描かない
                if (i < separators.Length && separators[i] && i > 0) GUILayout.Space(6);
                if (string.IsNullOrEmpty(options[i])) continue;
                bool enabled = i >= enabledItems.Length || enabledItems[i];
                bool on = Array.IndexOf(selectedItems, i) >= 0;
                using (new EditorGUI.DisabledScope(!enabled))
                {
                    // 選ばれている項目には印を付ける（OS のメニューのチェックと同じ）
                    string label = (on ? "✓ " : "   ") + options[i];
                    if (GUILayout.Button(label, EditorStyles.miniButton, GUILayout.Height(22)))
                    {
                        Action<int> select = onSelect;
                        onSelect = null;
                        Close();
                        select?.Invoke(i);
                        GUIUtility.ExitGUI();
                    }
                }
            }
        }
    }
}
