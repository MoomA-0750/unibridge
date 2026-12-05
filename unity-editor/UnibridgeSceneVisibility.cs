using System;
using System.Collections.Generic;
using System.Text;
using UnityEngine;
using UnityEditor;
using UnityEditor.SceneManagement;

// ---------------------------------------------------------------------------
// Hierarchy の目（Scene で隠す）と、押せなくする印（Scene で押しても選ばれない）。
// Unity の SceneVisibilityManager をそのまま使う。印はシーンのファイルには入らず、Unity が
// Library に覚える（Unity と同じ。アップロードにも Play にも効かない）。
//
// 呼び出し:
//   GetSceneVisibility
//     → [UnibridgeVisibility] {"hidden":[id..],"unpickable":[id..]}
//   SetSceneVisibility -ids a,b -what hidden|picking -value 1|0 [-children 1|0]
//     value 1 は「隠す」「押せなくする」。children 1 で子もまとめて（Unity の目を押したのと同じ）
// ---------------------------------------------------------------------------
public static partial class UnibridgeTools
{
    public static void GetSceneVisibility()
    {
        try
        {
            TryLoadScene(out string _);
            var hidden = new List<string>();
            var unpickable = new List<string>();
            SceneVisibilityManager svm = SceneVisibilityManager.instance;
            for (int s = 0; s < UnityEngine.SceneManagement.SceneManager.sceneCount; s++)
            {
                UnityEngine.SceneManagement.Scene scene = UnityEngine.SceneManagement.SceneManager.GetSceneAt(s);
                if (!scene.isLoaded) continue;
                foreach (GameObject root in scene.GetRootGameObjects())
                    foreach (Transform t in root.GetComponentsInChildren<Transform>(true))
                    {
                        GameObject go = t.gameObject;
                        if ((go.hideFlags & HideFlags.HideInHierarchy) != 0) continue;
                        bool h = svm.IsHidden(go, false);
                        bool p = svm.IsPickingDisabled(go, false);
                        if (!h && !p) continue;
                        string id = GlobalObjectId.GetGlobalObjectIdSlow(go).ToString();
                        if (h) hidden.Add(id);
                        if (p) unpickable.Add(id);
                    }
            }
            Debug.Log("[UnibridgeVisibility] {\"hidden\":" + JsonArray(hidden) + ",\"unpickable\":" + JsonArray(unpickable) + "}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] GetSceneVisibility failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    public static void SetSceneVisibility()
    {
        try
        {
            TryLoadScene(out string _);
            string what = GetArg("-what") ?? "";
            bool on = GetArg("-value") == "1";
            bool children = GetArg("-children") != "0";
            List<GameObject> targets = GameObjectsOfIds(GetArg("-ids"));
            if (targets.Count == 0)
            {
                Debug.LogError("[UnibridgeTools] SetSceneVisibility failed: " + UnibridgeError.Text("scene_visibility.no_objects", "No objects found"));
                Done(1);
                return;
            }
            SceneVisibilityManager svm = SceneVisibilityManager.instance;
            GameObject[] arr = targets.ToArray();
            if (what == "hidden")
            {
                if (on) svm.Hide(arr, children);
                else svm.Show(arr, children);
            }
            else if (what == "picking")
            {
                if (on) svm.DisablePicking(arr, children);
                else svm.EnablePicking(arr, children);
            }
            else
            {
                Debug.LogError("[UnibridgeTools] SetSceneVisibility failed: " + UnibridgeError.Text("scene_visibility.invalid_what", $"-what must be hidden or picking: {what}", "what", what));
                Done(1);
                return;
            }
            Debug.Log("[UnibridgeVisibility] set ok");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] SetSceneVisibility failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    private static string JsonArray(List<string> items)
    {
        var sb = new StringBuilder("[");
        for (int i = 0; i < items.Count; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append('"').Append(EscapeJson(items[i])).Append('"');
        }
        return sb.Append(']').ToString();
    }
}
